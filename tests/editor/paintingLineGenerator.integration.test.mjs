import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'vite';

const temporaryRoot = await mkdtemp(path.resolve('node_modules/.painting-line-editor-test-'));
const previousWindow = globalThis.window;
globalThis.window ??= { addEventListener() {}, removeEventListener() {} };
let store;
let originalState;
after(async () => {
  if (store && originalState) store.setState(originalState, true);
  if (previousWindow === undefined) delete globalThis.window;
  else globalThis.window = previousWindow;
  if (path.dirname(temporaryRoot) !== path.resolve('node_modules')
    || !path.basename(temporaryRoot).startsWith('.painting-line-editor-test-')) throw new Error('测试临时目录范围无效');
  await rm(temporaryRoot, { recursive: true, force: true });
});

const entry = path.join(temporaryRoot, 'entry.mjs');
await writeFile(entry, [
  "export { useEditorStore } from '../../src/editor/store/editorStore.ts';",
  "export { createEmptySceneDocument } from '../../src/editor/model/SceneDocument.ts';",
  "export { createCommandHistory } from '../../src/editor/commands/CommandHistory.ts';",
  "export { serializeScene, deserializeScene } from '../../src/editor/project/SceneSerializer.ts';",
  "export { createDefaultPaintingLineGeneratorConfig } from '../../src/editor/model/paintingLineGenerator.ts';",
  "export { sanitizePaintingLineRigDeclaration } from '../../src/editor/model/paintingLineRig.ts';",
  "export { getPaintingLineMapDeclaration } from '../../src/editor/model/paintingLineMap.ts';",
  "export { paintingLineOverlayStore } from '../../src/editor/model/paintingLineOverlay.ts';",
  "export { ScenePickingAndSelectionController } from '../../src/runtime/babylon/scene-runtime/ScenePickingAndSelectionController.ts';",
  "export { resolvePaintingLineSourceSegmentId } from '../../src/editor/model/paintingLineSourceSelection.ts';",
  "export { PROJECT_LIBRARIES, createPoiEffectLibraryItems } from '../../src/editor/assets/projectLibrary.ts';",
  "export { refreshSceneModelAssetsFromImportedAssets } from '../../src/editor/store/slices/projectAssetRefresh.ts';",
  "export { createDeploymentSceneSummary } from '../../src/editor/deployment/deploymentExport.ts';",
  "export const loadSceneRuntimeModule = () => import('../../src/runtime/babylon/SceneRuntime.ts');",
].join('\n'));
await build({
  configFile: false, publicDir: false, logLevel: 'silent',
  ssr: { noExternal: ['@linkiez/dxf-renew', /^lodash\//] },
  build: { ssr: entry, outDir: path.join(temporaryRoot, 'ssr'),
    rolldownOptions: { output: { entryFileNames: 'modules.mjs' } } },
});
const {
  useEditorStore, createEmptySceneDocument, createCommandHistory, serializeScene, deserializeScene,
  createDefaultPaintingLineGeneratorConfig, PROJECT_LIBRARIES, createPoiEffectLibraryItems,
  sanitizePaintingLineRigDeclaration, getPaintingLineMapDeclaration, paintingLineOverlayStore,
  ScenePickingAndSelectionController, resolvePaintingLineSourceSegmentId,
  refreshSceneModelAssetsFromImportedAssets, createDeploymentSceneSummary, loadSceneRuntimeModule,
} = await import(pathToFileURL(path.join(temporaryRoot, 'ssr/modules.mjs')).href);
store = useEditorStore;
originalState = store.getState();
beforeEach(() => {
  paintingLineOverlayStore.reset();
  store.setState(originalState, true);
  store.setState({ scene: createEmptySceneDocument('涂装线产生器测试'), history: createCommandHistory(),
    runtimeMode: 'edit', hierarchySelectionIds: [], entityClipboard: null, logs: [] });
});

const carrierMetadata = JSON.parse(await readFile(
  'SharedResources/Assets/Models/Model-2126240832634290178-涂装线小车/meta.json',
  'utf8',
));
const carrierAsset = {
  kind: 'model', libraryKind: 'model', id: 'painting-carrier', name: 'renamed-carrier.glb',
  displayName: '涂装线小车', path: 'fixtures/renamed-carrier.glb',
  sourceUrl: 'editor-asset://local/renamed-carrier.glb', lengthUnit: 'meter',
  metaExtensions: { paintingLineRig: carrierMetadata.paintingLineRig },
};

const mapMetadata = JSON.parse(await readFile(
  'SharedResources/Assets/Models/Model-2129821371589033986-涂装线线体/meta.json',
  'utf8',
));
const mapAsset = {
  kind: 'model', libraryKind: 'model', id: 'painting-line-map', name: 'renamed-line.glb',
  displayName: '涂装线线体', path: 'fixtures/renamed-line.glb',
  sourceUrl: 'editor-asset://local/renamed-line.glb', lengthUnit: 'meter',
  metaExtensions: { paintingLineMap: mapMetadata.paintingLineMap },
};

function addGenerator() {
  store.getState().createPaintingLineGenerator({ x: 2, y: 0, z: 3 });
  return store.getState().scene.selectedEntityId;
}

function selectedComponent() {
  const state = store.getState();
  return state.scene.entities[state.scene.selectedEntityId].components.paintingLineGenerator;
}

test('轮轴高度字符串恢复为数值并兼容旧数字声明', () => {
  const raw = carrierMetadata.paintingLineRig;
  assert.equal(typeof raw.defaultAxleHeightMeters, 'string');
  const sanitized = sanitizePaintingLineRigDeclaration(raw);
  assert.equal(sanitized.defaultAxleHeightMeters, 1.7141716480255127);
  assert.equal(typeof sanitized.defaultAxleHeightMeters, 'number');
  const legacy = sanitizePaintingLineRigDeclaration({
    ...raw,
    defaultAxleHeightMeters: 1.7141716480255127,
  });
  assert.equal(legacy.defaultAxleHeightMeters, sanitized.defaultAxleHeightMeters);
  for (const invalid of ['', 'Infinity', '0x10']) {
    assert.equal(sanitizePaintingLineRigDeclaration({ ...raw, defaultAxleHeightMeters: invalid }), null);
  }
});

test('POI 库登记、默认路线和完整配置支持保存重开', () => {
  const cards = createPoiEffectLibraryItems().filter(item => item.builtIn?.effectKind === 'painting-line-generator');
  const poiCards = PROJECT_LIBRARIES.find(library => library.key === 'poi').items
    .filter(item => item.builtIn?.kind === 'painting-line-generator');
  assert.equal(cards.length, 0);
  assert.equal(poiCards.length, 1);
  assert.equal(poiCards[0].name, '涂装线产生器');
  const id = addGenerator();
  const initial = createDefaultPaintingLineGeneratorConfig();
  assert.deepEqual(selectedComponent(), initial);
  assert.equal(initial.route.kind, 'straight');
  assert.equal(initial.route.straightLengthMeters, 12);
  assert.equal(initial.drive.speedMetersPerSecond, 0.6);
  const next = structuredClone(selectedComponent());
  next.route = { kind: 's-curve', heightMeters: 2.2, straightLengthMeters: 2, radiusMeters: 3, showPath: false };
  next.drive = { mode: 'external', initialDistanceMeters: 1.4, speedMetersPerSecond: 0, direction: -1, playback: 'once', vehicleGapMeters: 0.75 };
  store.getState().updateSelectedPaintingLineGenerator(next, '配置涂装线');
  const expected = { ...structuredClone(store.getState().scene.entities[id]), isFolder: false };
  const reopened = deserializeScene(serializeScene(store.getState().scene));
  assert.deepEqual(reopened.entities[id], expected);
  assert.equal(reopened.entities[id].components.paintingLineGenerator.drive.speedMetersPerSecond, 0);
  assert.equal(reopened.entities[id].components.paintingLineGenerator.drive.direction, -1);
  assert.equal(reopened.entities[id].components.paintingLineGenerator.drive.vehicleGapMeters, 0.75);
});

test('停止器 MQTT 驱动和额外车距支持保存重开，旧配置使用默认车距', () => {
  const id = addGenerator();
  const legacy = structuredClone(selectedComponent());
  delete legacy.drive.vehicleGapMeters;
  store.getState().updateSelectedPaintingLineGenerator(legacy, '读取旧配置');
  assert.equal(selectedComponent().drive.vehicleGapMeters, 0.5);
  const next = structuredClone(selectedComponent());
  next.drive.mode = 'stopper';
  next.drive.vehicleGapMeters = 1.25;
  store.getState().updateSelectedPaintingLineGenerator(next, '配置停止器驱动');
  const reopened = deserializeScene(serializeScene(store.getState().scene));
  assert.equal(reopened.entities[id].components.paintingLineGenerator.drive.mode, 'stopper');
  assert.equal(reopened.entities[id].components.paintingLineGenerator.drive.vehicleGapMeters, 1.25);
});

test('停止器点击绑定支持保存重开，旧涂装线场景首次编辑时补配置', () => {
  const id = addGenerator();
  assert.deepEqual(store.getState().scene.entities[id].components.clickEventBinding, {
    deviceSlots: [], events: [],
  });
  store.getState().updateSelectedClickEventBinding({
    deviceSlots: [],
    events: [{
      id: 'stopper-click', eventType: 'click', target: 'painting-line-stopper',
      effects: ['highlight', 'focus', 'show-chart'],
      chart: { id: 'stopper-chart', name: '停止器大屏' },
    }],
  }, '配置停止器点击');
  const reopened = deserializeScene(serializeScene(store.getState().scene));
  const binding = reopened.entities[id].components.clickEventBinding;
  assert.equal(binding.events[0].target, 'painting-line-stopper');
  assert.deepEqual(binding.events[0].effects, ['highlight', 'focus', 'show-chart']);

  const serialized = serializeScene(store.getState().scene);
  const legacy = JSON.parse(serialized);
  delete legacy.scene.entities[id].components.clickEventBinding;
  const migrated = deserializeScene(JSON.stringify(legacy));
  assert.equal(migrated.entities[id].components.clickEventBinding, undefined);
  assert.equal(store.getState().loadSceneFromContent(JSON.stringify(legacy), '旧涂装线场景'), true);
  store.getState().selectEntity(id);
  store.getState().updateSelectedClickEventBinding({
    deviceSlots: [],
    events: [{ eventType: 'click', target: 'painting-line-stopper', effects: ['highlight'] }],
  }, '补停止器绑定');
  assert.equal(store.getState().scene.entities[id].components.clickEventBinding.events[0].target,
    'painting-line-stopper');
});

test('场景线体主路线可选择、保存并在成组复制时重映射', () => {
  const declaration = getPaintingLineMapDeclaration(mapAsset);
  assert.equal(declaration.sourceNode, 'EQ_04_CarryTrack');
  assert.equal(declaration.referenceLayer, 'lower');
  assert.equal(declaration.version, 2);
  assert.equal(declaration.segments.length, 257);
  assert.equal(declaration.tracks[0].segmentIds.length, 13);
  assert.ok(declaration.segments.some(segment => segment.kind === 'junction'));
  assert.equal(declaration.segments.find(segment => segment.id === 'DC5FS_ST20').branch, 'FS');
  assert.equal(getPaintingLineMapDeclaration({ metaExtensions: { paintingLineMap: {
    ...mapMetadata.paintingLineMap, referenceLayer: 'upper',
  } } }), null);
  store.getState().importModelAsset(mapAsset, { x: 5, y: 0, z: 8 });
  const mapId = store.getState().scene.selectedEntityId;
  const generatorId = addGenerator();
  const next = structuredClone(selectedComponent());
  next.route = {
    ...next.route,
    kind: 'model',
    mapEntityId: mapId,
    trackId: 'main',
  };
  next.drive.playback = 'ping-pong';
  store.getState().updateSelectedPaintingLineGenerator(next, '选择线体地图');
  assert.equal(selectedComponent().route.mapEntityId, mapId);
  assert.equal(selectedComponent().route.trackId, 'main');
  const reopened = deserializeScene(serializeScene(store.getState().scene));
  assert.equal(reopened.entities[generatorId].components.paintingLineGenerator.route.mapEntityId, mapId);

  store.setState({ hierarchySelectionIds: [generatorId, mapId] });
  store.getState().copySelectedEntities();
  store.getState().pasteEntityClipboard();
  const state = store.getState();
  const copiedGenerator = state.hierarchySelectionIds.map(id => state.scene.entities[id])
    .find(entity => entity?.components.paintingLineGenerator && entity.id !== generatorId);
  assert.ok(copiedGenerator);
  assert.notEqual(copiedGenerator.components.paintingLineGenerator.route.mapEntityId, mapId);
  assert.ok(state.scene.entities[copiedGenerator.components.paintingLineGenerator.route.mapEntityId]);

  store.getState().selectEntity(copiedGenerator.id);
  const invalid = structuredClone(copiedGenerator.components.paintingLineGenerator);
  invalid.route.mapEntityId = copiedGenerator.id;
  const history = store.getState().history;
  store.getState().updateSelectedPaintingLineGenerator(invalid, '非法地图');
  assert.equal(store.getState().history, history);
  assert.match(store.getState().logs[0].message, /不能将自身作为地图/);
});

test('线体 ST/DC 子设备选择不写入场景文档并随实体切换清除', () => {
  store.getState().importModelAsset(mapAsset, { x: 0, y: 0, z: 0 });
  const mapId = store.getState().scene.selectedEntityId;
  const serialized = serializeScene(store.getState().scene);
  store.getState().selectPaintingLineDevice('ST17');
  assert.equal(store.getState().selectedPaintingLineDeviceId, 'ST17');
  assert.equal(store.getState().scene.selectedEntityId, mapId);
  assert.equal(serializeScene(store.getState().scene), serialized);
  const generatorId = addGenerator();
  assert.equal(store.getState().selectedPaintingLineDeviceId, null);
  store.getState().selectEntity(mapId);
  store.getState().selectPaintingLineDevice('segment:ST126_ST172');
  assert.equal(store.getState().selectedPaintingLineDeviceId, 'segment:ST126_ST172');
  store.getState().selectPaintingLineDevice('ST17');
  assert.equal(store.getState().selectedPaintingLineDeviceId, 'ST17');
  store.getState().selectPaintingLineDevice('not-a-device');
  assert.equal(store.getState().selectedPaintingLineDeviceId, null);
  assert.ok(store.getState().scene.entities[generatorId]);
});

test('线体选中不进入整体模型描边，普通模型保持原行为', () => {
  const controller = Object.create(ScenePickingAndSelectionController.prototype);
  controller.hierarchySelectionIds = null;
  const mapEntity = { id: 'map', components: { modelAsset: { metaExtensions: { paintingLineMap: mapMetadata.paintingLineMap } } } };
  const ordinaryEntity = { id: 'ordinary', components: { modelAsset: {} } };
  const mapModel = { entitySnapshot: mapEntity, highlighted: false };
  const ordinaryModel = { entitySnapshot: ordinaryEntity, highlighted: false };
  controller.applyModelSelection(mapModel, true);
  controller.applyModelSelection(ordinaryModel, true);
  assert.equal(mapModel.highlighted, false);
  assert.equal(ordinaryModel.highlighted, true);
  controller.applyModelSelection(mapModel, false);
  assert.equal(mapModel.highlighted, false);
});

test('原始 EQ_04_CarryTrack 子节点及 primitive 父链映射到业务线段', () => {
  const declaration = getPaintingLineMapDeclaration(mapAsset);
  const carryTrack = { name: 'EQ_04_CarryTrack', parent: null };
  const source = { name: 'ST126_ST172', parent: carryTrack };
  const primitive = { name: 'ST126_ST172_primitive0', parent: source };
  assert.equal(resolvePaintingLineSourceSegmentId(primitive, declaration), 'ST126_ST172');
  assert.equal(resolvePaintingLineSourceSegmentId(source, declaration), 'ST126_ST172');
  const other = { name: 'ST94_ST95', parent: { name: 'EQ_04_Other', parent: null } };
  assert.equal(resolvePaintingLineSourceSegmentId(other, declaration), null);
  const missing = { name: 'ST999_ST1000', parent: carryTrack };
  assert.equal(resolvePaintingLineSourceSegmentId(missing, declaration), null);
});

test('线体覆盖层开关跨选择保留但不写入场景文档', () => {
  store.getState().importModelAsset(mapAsset, { x: 0, y: 0, z: 0 });
  const mapId = store.getState().scene.selectedEntityId;
  const serialized = serializeScene(store.getState().scene);
  paintingLineOverlayStore.set(mapId, { persistentDevices: true, showPaths: true });
  assert.deepEqual(paintingLineOverlayStore.get(mapId), {
    persistentDevices: true,
    showPaths: true,
  });
  assert.equal(serializeScene(store.getState().scene), serialized);
  const generatorId = addGenerator();
  assert.ok(generatorId);
  assert.equal(paintingLineOverlayStore.get(mapId).persistentDevices, true);
  paintingLineOverlayStore.set(mapId, { showPaths: false });
  assert.deepEqual(paintingLineOverlayStore.get(mapId), {
    persistentDevices: true,
    showPaths: false,
  });
  paintingLineOverlayStore.reset();
  assert.equal(paintingLineOverlayStore.get(mapId), undefined);
  assert.deepEqual(paintingLineOverlayStore.ids(), []);
});

test('拖入小车在一次事务中导入并绑定，撤销和重做保持一致', () => {
  const generatorId = addGenerator();
  const accepted = store.getState().importPaintingLineCarrier(generatorId, carrierAsset, { x: 2, y: 0, z: 3 });
  assert.equal(accepted, true);
  let state = store.getState();
  const carId = state.scene.entities[generatorId].components.paintingLineGenerator.targetEntityId;
  assert.ok(state.scene.entities[carId]?.components.modelAsset);
  assert.equal(state.scene.entities[generatorId].components.paintingLineGenerator.defaultTarget.kind, 'model');
  assert.equal(state.scene.entities[generatorId].components.paintingLineGenerator.defaultTarget.modelAsset.sourceUrl, carrierAsset.sourceUrl);
  assert.equal(
    state.scene.entities[generatorId].components.paintingLineGenerator.route.heightMeters,
    Number(carrierMetadata.paintingLineRig.defaultAxleHeightMeters),
  );
  assert.equal(state.scene.selectedEntityId, generatorId);
  assert.equal(state.scene.entityIds.length, 2);
  store.getState().undo();
  state = store.getState();
  assert.equal(state.scene.entities[carId], undefined);
  assert.equal(state.scene.entities[generatorId].components.paintingLineGenerator.targetEntityId, null);
  assert.equal(state.scene.entities[generatorId].components.paintingLineGenerator.defaultTarget, null);
  store.getState().redo();
  state = store.getState();
  assert.ok(state.scene.entities[carId]);
  assert.equal(state.scene.entities[generatorId].components.paintingLineGenerator.targetEntityId, carId);
  const reopened = deserializeScene(serializeScene(state.scene));
  assert.equal(
    reopened.entities[generatorId].components.paintingLineGenerator.defaultTarget.modelAsset.sourceUrl,
    carrierAsset.sourceUrl,
  );
  assert.equal(store.getState().importPaintingLineCarrier(generatorId, {
    ...carrierAsset,
    name: 'ZYF_EQ_TZXC.glb',
    path: 'SharedResources/Assets/Models/Model-2126240832634290178-涂装线小车/ZYF_EQ_TZXC.glb',
    sourceUrl: 'editor-asset://local/ZYF_EQ_TZXC.glb',
    metaExtensions: undefined,
  }), false);
});

test('已有唯一小车直接复用，多候选时要求明确选择', () => {
  store.getState().importModelAsset(carrierAsset, { x: 0, y: 0, z: 0 });
  const existingId = store.getState().scene.selectedEntityId;
  const generatorId = addGenerator();
  assert.equal(store.getState().importPaintingLineCarrier(generatorId, carrierAsset), true);
  assert.equal(store.getState().scene.entityIds.length, 2);
  assert.equal(store.getState().scene.entities[generatorId].components.paintingLineGenerator.targetEntityId, existingId);

  store.getState().importModelAsset(carrierAsset, { x: 4, y: 0, z: 0 });
  store.getState().importModelAsset(carrierAsset, { x: 8, y: 0, z: 0 });
  const secondGeneratorId = addGenerator();
  assert.equal(store.getState().importPaintingLineCarrier(secondGeneratorId, carrierAsset), true);
  const ambiguous = store.getState().scene.entities[secondGeneratorId].components.paintingLineGenerator;
  assert.equal(ambiguous.targetEntityId, null);
  assert.equal(ambiguous.defaultTarget.modelAsset.sourceUrl, carrierAsset.sourceUrl);
  assert.equal(store.getState().scene.entityIds.length, 5);
  assert.match(store.getState().logs[0].message, /明确选择/);
});

test('同一小车不能被两个产生器绑定，单独复制产生器会解除引用', () => {
  const generatorId = addGenerator();
  store.getState().importPaintingLineCarrier(generatorId, carrierAsset);
  const carId = store.getState().scene.entities[generatorId].components.paintingLineGenerator.targetEntityId;
  const secondId = addGenerator();
  const requested = structuredClone(selectedComponent());
  requested.targetEntityId = carId;
  const history = store.getState().history;
  store.getState().updateSelectedPaintingLineGenerator(requested, '重复绑定');
  assert.equal(store.getState().history, history);
  assert.equal(selectedComponent().targetEntityId, null);
  assert.match(store.getState().logs[0].message, /已由/);

  store.getState().selectEntity(generatorId);
  store.getState().copySelectedEntities();
  store.getState().pasteEntityClipboard();
  const copiedId = store.getState().scene.selectedEntityId;
  assert.notEqual(copiedId, generatorId);
  assert.equal(selectedComponent().targetEntityId, null);
});

test('同时复制产生器和小车会重映射目标，旧版特效结构只读迁移为独立 POI', () => {
  const generatorId = addGenerator();
  store.getState().importPaintingLineCarrier(generatorId, carrierAsset);
  const carId = store.getState().scene.entities[generatorId].components.paintingLineGenerator.targetEntityId;
  store.setState(state => ({ hierarchySelectionIds: [generatorId, carId] }));
  store.getState().copySelectedEntities();
  store.getState().pasteEntityClipboard();
  const state = store.getState();
  const copiedGenerator = state.hierarchySelectionIds.map(id => state.scene.entities[id])
    .find(entity => entity?.components.paintingLineGenerator && entity.id !== generatorId);
  assert.ok(copiedGenerator);
  const copiedCarId = copiedGenerator.components.paintingLineGenerator.targetEntityId;
  assert.ok(copiedCarId && copiedCarId !== carId);
  assert.ok(state.scene.entities[copiedCarId]?.components.modelAsset);

  const raw = JSON.parse(serializeScene(store.getState().scene));
  const legacyConfig = raw.scene.entities[generatorId].components.paintingLineGenerator;
  delete raw.scene.entities[generatorId].components.paintingLineGenerator;
  raw.scene.entities[generatorId].components.poiEffect = {
    effectKind: 'painting-line-generator', enabled: true,
    primaryColor: '#20dfff', secondaryColor: '#ffb347', intensity: 1, speed: 1, density: 1,
    paintingLine: legacyConfig,
  };
  const reopened = deserializeScene(JSON.stringify(raw));
  assert.equal(reopened.entities[generatorId].components.poiEffect, undefined);
  assert.deepEqual(reopened.entities[generatorId].components.paintingLineGenerator, legacyConfig);
});

test('车型规则与货物颜色配置支持清洗、撤销重做和保存重开，旧配置补齐默认', () => {
  const generatorId = addGenerator();
  const initial = selectedComponent();
  assert.deepEqual(initial.skidTypeRules, []);
  assert.equal(initial.cargoPaint.enabled, true);
  assert.equal(initial.cargoPaint.defaultColor, null);
  assert.ok(initial.cargoPaint.meshKeywords.includes('运输'));

  const legacy = structuredClone(initial);
  delete legacy.skidTypeRules;
  delete legacy.cargoPaint;
  store.getState().updateSelectedPaintingLineGenerator(legacy, '读取旧版涂装线配置');
  assert.deepEqual(selectedComponent().skidTypeRules, []);
  assert.equal(selectedComponent().cargoPaint.defaultColor, null);

  const ruleTarget = {
    kind: 'model', assetId: 'painting-type-a', displayName: 'A 型小车',
    modelAsset: {
      sourcePath: carrierAsset.path, sourceUrl: carrierAsset.sourceUrl, lengthUnit: 'meter', unitScaleToMeters: 1,
      metaExtensions: { paintingLineRig: carrierMetadata.paintingLineRig },
    },
  };
  const noRigTarget = {
    kind: 'model', assetId: 'no-rig', displayName: '无装配声明',
    modelAsset: {
      sourcePath: 'fixtures/no-rig.glb', sourceUrl: 'editor-asset://local/no-rig.glb', lengthUnit: 'meter', unitScaleToMeters: 1,
    },
  };
  const next = structuredClone(selectedComponent());
  next.skidTypeRules = [
    { id: 'same', workpieceType: ' 1 ', target: ruleTarget },
    { id: 'same', workpieceType: 2, target: noRigTarget },
    { id: '', workpieceType: '', target: null },
  ];
  next.cargoPaint = {
    enabled: true,
    defaultColor: '#ABC',
    meshKeywords: ['运输', ' Chain ', '运输', ''],
    colorRules: [
      { id: 'c1', value: 7, color: '#FF0000' },
      { id: 'c2', value: 'bad-color-entry', color: 'not-a-color' },
    ],
  };
  store.getState().updateSelectedPaintingLineGenerator(next, '配置车型与货物颜色');
  const sanitized = selectedComponent();
  assert.equal(sanitized.skidTypeRules.length, 3);
  assert.equal(sanitized.skidTypeRules[0].workpieceType, '1');
  assert.equal(sanitized.skidTypeRules[0].target.displayName, 'A 型小车');
  assert.equal(sanitized.skidTypeRules[1].workpieceType, '2');
  assert.equal(sanitized.skidTypeRules[1].target, null, '缺少 paintingLineRig 的规则目标清洗为 null 回退');
  assert.equal(new Set(sanitized.skidTypeRules.map(rule => rule.id)).size, 3, '重复或空规则 ID 清洗后保持唯一');
  assert.equal(sanitized.cargoPaint.defaultColor, '#aabbcc');
  assert.deepEqual(sanitized.cargoPaint.meshKeywords, ['运输', 'Chain']);
  assert.deepEqual(sanitized.cargoPaint.colorRules, [{ id: 'c1', value: '7', color: '#ff0000' }]);

  const expectedEntity = { ...structuredClone(store.getState().scene.entities[generatorId]), isFolder: false };
  const reopened = deserializeScene(serializeScene(store.getState().scene));
  assert.deepEqual(reopened.entities[generatorId], expectedEntity, '序列化重开后配置完全一致');

  store.getState().undo();
  assert.deepEqual(selectedComponent().skidTypeRules, []);
  store.getState().redo();
  assert.deepEqual(selectedComponent(), sanitized);

  const tampered = JSON.parse(serializeScene(store.getState().scene));
  tampered.scene.entities[generatorId].components.paintingLineGenerator.skidTypeRules = 'bad-rules';
  assert.throws(() => deserializeScene(JSON.stringify(tampered)));
  tampered.scene.entities[generatorId].components.paintingLineGenerator.skidTypeRules = [
    { id: 'x', workpieceType: '1', target: { kind: 'mesh', meshKind: 'box' } },
  ];
  assert.throws(() => deserializeScene(JSON.stringify(tampered)));
});

test('行驶箭头特效配置支持默认值、清洗、撤销重做、旧场景兼容与非法类型拒绝', () => {
  const generatorId = addGenerator();
  const initial = selectedComponent();
  assert.equal(initial.motionArrows.enabled, true);
  assert.equal(initial.motionArrows.style, 'moving-double-arrow');
  assert.equal(initial.motionArrows.color, '#39d8ff');
  assert.equal(initial.motionArrows.intensity, 1.4);
  assert.equal(initial.motionArrows.opacity, 0.9);
  assert.equal(initial.motionArrows.width, 0.65);
  assert.equal(initial.motionArrows.heightOffsetMeters, 0.75);
  assert.equal(initial.motionArrows.maxLengthMeters, 0);
  assert.equal(initial.motionArrows.breathingEnabled, false);

  const legacyRaw = JSON.parse(serializeScene(store.getState().scene));
  delete legacyRaw.scene.entities[generatorId].components.paintingLineGenerator.motionArrows;
  const legacyReopened = deserializeScene(JSON.stringify(legacyRaw));
  assert.deepEqual(
    legacyReopened.entities[generatorId].components.paintingLineGenerator.motionArrows,
    initial.motionArrows,
    '旧场景缺失 motionArrows 时应在内存补齐默认配置',
  );

  const next = structuredClone(initial);
  next.motionArrows = {
    ...next.motionArrows,
    enabled: true,
    style: 'flow-arrows',
    color: '#F0A',
    intensity: 2.5,
    opacity: 0.75,
    width: 0.8,
    heightOffsetMeters: 0.5,
    arrowLength: 0.6,
    arrowWidth: 0.55,
    spacing: 0.3,
    speed: 2.0,
    maxLengthMeters: 15,
    breathingEnabled: true,
    breathingPeriod: 2.2,
    breathingStrength: 0.5,
  };
  store.getState().updateSelectedPaintingLineGenerator(next, '配置涂装线行驶箭头');
  const updated = selectedComponent();
  assert.equal(updated.motionArrows.style, 'flow-arrows');
  assert.equal(updated.motionArrows.color, '#ff00aa');
  assert.equal(updated.motionArrows.spacing, 0.62, '旧 4 款样式间距应不小于 arrowLength + 0.02');
  assert.equal(updated.motionArrows.maxLengthMeters, 15);
  assert.equal(updated.motionArrows.breathingEnabled, true);

  const reopened = deserializeScene(serializeScene(store.getState().scene));
  assert.deepEqual(
    reopened.entities[generatorId].components.paintingLineGenerator.motionArrows,
    updated.motionArrows,
  );

  store.getState().undo();
  assert.equal(selectedComponent().motionArrows.style, 'moving-double-arrow');
  store.getState().redo();
  assert.equal(selectedComponent().motionArrows.style, 'flow-arrows');

  const tamperedBase = JSON.parse(serializeScene(store.getState().scene));
  const cases = [
    { motionArrows: 'invalid' },
    { motionArrows: { enabled: 'yes' } },
    { motionArrows: { style: 'unknown-style' } },
    { motionArrows: { color: 123 } },
    { motionArrows: { intensity: 'bright' } },
    { motionArrows: { breathingEnabled: 1 } },
  ];
  for (const patch of cases) {
    const tampered = structuredClone(tamperedBase);
    tampered.scene.entities[generatorId].components.paintingLineGenerator = {
      ...tampered.scene.entities[generatorId].components.paintingLineGenerator,
      ...patch,
    };
    assert.throws(() => deserializeScene(JSON.stringify(tampered)));
  }
});

test('车型规则模板参与导入资产刷新与 Web 导出资源摘要统计', () => {
  const generatorId = addGenerator();
  store.getState().importPaintingLineCarrier(generatorId, carrierAsset, { x: 0, y: 0, z: 0 });
  const baseTarget = structuredClone(selectedComponent().defaultTarget);
  const makeTarget = (id, file, url) => ({
    ...structuredClone(baseTarget),
    assetId: id,
    displayName: id,
    modelAsset: {
      ...structuredClone(baseTarget.modelAsset),
      sourcePath: file,
      sourceUrl: url,
      assetRevision: undefined,
    },
  });
  const next = structuredClone(selectedComponent());
  next.skidTypeRules = [
    { id: 't1', workpieceType: '1', target: makeTarget('rule-model-a', 'fixtures-rule-a/rule-a.glb', 'editor-asset://local/rule-a.glb') },
    { id: 't2', workpieceType: '2', target: makeTarget('rule-model-b', 'fixtures-rule-b/rule-b.glb', 'editor-asset://local/rule-b.glb') },
    { id: 't3', workpieceType: '3', target: structuredClone(baseTarget) },
  ];
  store.getState().updateSelectedPaintingLineGenerator(next, '配置多车型模板资源');

  const summary = createDeploymentSceneSummary(store.getState().scene);
  assert.equal(summary.modelCount, 3, '共享模板与两个去重后的规则模型计入导出摘要，重复模板不重复计数');

  const updatedAssetA = {
    ...carrierAsset,
    id: 'rule-model-a',
    name: 'rule-a-v2.glb',
    path: 'fixtures-rule-a/rule-a.glb',
    sourceUrl: 'editor-asset://local/rule-a-v2.glb',
    assetRevision: 'rev-a-v2',
  };
  const refreshed = refreshSceneModelAssetsFromImportedAssets(store.getState().scene, [updatedAssetA]);
  assert.equal(refreshed.refreshedCount, 1);
  const rulesAfter = refreshed.scene.entities[generatorId].components.paintingLineGenerator.skidTypeRules;
  assert.equal(rulesAfter[0].target.modelAsset.sourceUrl, 'editor-asset://local/rule-a-v2.glb');
  assert.equal(rulesAfter[0].target.modelAsset.assetRevision, 'rev-a-v2');
  assert.equal(rulesAfter[1].target.modelAsset.sourceUrl, 'editor-asset://local/rule-b.glb', '未匹配的规则模板不被改写');
  assert.equal(rulesAfter[2].target.modelAsset.sourceUrl, carrierAsset.sourceUrl, '共享模板规则不被无关资产改写');
  assert.ok(rulesAfter[0].target.modelAsset.metaExtensions.paintingLineRig, '刷新后的规则模板保留 paintingLineRig 声明');
});

test('涂装线提升机 lift_tz 绑定恢复默认、修改与撤销重做并支持保存重开', () => {
  const id = 'lift_binding_entity';
  const entity = {
    id, name: 'ECB2', isFolder: false, visible: true, locked: false, parentId: null, childrenIds: [],
    components: {
      transform: { position: { x: -10, y: 0, z: 360 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
      modelAsset: {
        assetCode: 'ECB2', deviceType: 'other',
        sourcePath: 'D:/models/Model-2127948109300957186-涂装线提升机/ZYF_EQ_TZTSJ(1).glb',
        sourceUrl: 'editor-asset://local/Model-2127948109300957186/ZYF_EQ_TZTSJ(1).glb',
        lengthUnit: 'meter', unitScaleToMeters: 1,
      },
    },
  };
  const baseScene = store.getState().scene;
  store.setState({
    scene: { ...baseScene, entityIds: [...baseScene.entityIds, id], entities: { ...baseScene.entities, [id]: entity } },
  });
  store.getState().selectEntity(id);
  assert.equal(store.getState().scene.selectedEntityId, id);

  store.getState().restoreSelectedTelemetryBindingDefault();
  let binding = store.getState().scene.entities[id].components.telemetryBinding;
  assert.equal(binding?.deviceType, 'lift_tz');
  assert.equal(binding?.enabled, true);

  store.getState().updateSelectedTelemetryBinding({
    ...binding,
    upstreamStopperId: 'ST116',
    downstreamStopperId: 'ST117',
    paintingLineLiftMode: 'level',
    liftHoistSpeedMetersPerSecond: 0.9,
  }, '配置提升机上下游停止器');
  binding = store.getState().scene.entities[id].components.telemetryBinding;
  assert.equal(binding.upstreamStopperId, 'ST116');
  assert.equal(binding.paintingLineLiftMode, 'level');
  assert.equal(binding.liftHoistSpeedMetersPerSecond, 0.9);

  store.getState().undo();
  binding = store.getState().scene.entities[id].components.telemetryBinding;
  assert.equal(binding.upstreamStopperId, undefined);
  assert.equal(binding.downstreamStopperId, undefined);

  store.getState().redo();
  binding = store.getState().scene.entities[id].components.telemetryBinding;
  assert.equal(binding.upstreamStopperId, 'ST116');
  assert.equal(binding.downstreamStopperId, 'ST117');

  const reopened = deserializeScene(serializeScene(store.getState().scene));
  assert.equal(reopened.entities[id].components.telemetryBinding.upstreamStopperId, 'ST116');
  assert.equal(reopened.entities[id].components.telemetryBinding.downstreamStopperId, 'ST117');
  assert.equal(reopened.entities[id].components.telemetryBinding.liftHoistSpeedMetersPerSecond, 0.9);
});

test('SceneRuntime 同步将 lift_tz 提升机从模型阵列剥离为独立模型，禁用后恢复可逆', async t => {
  const prevWindow = globalThis.window;
  globalThis.window = { ...prevWindow, location: { protocol: 'http:', href: 'http://localhost/' } };
  const { SceneRuntime } = await loadSceneRuntimeModule();
  const { readFileSync } = await import('node:fs');
  const { NullEngine } = await import('@babylonjs/core/Engines/nullEngine.js');
  const { Scene } = await import('@babylonjs/core/scene.js');
  const { FreeCamera } = await import('@babylonjs/core/Cameras/freeCamera.js');
  const { Vector3 } = await import('@babylonjs/core/Maths/math.vector.js');

  const glbPath = 'SharedResources/Assets/Models/Model-2127948109300957186-涂装线提升机/ZYF_EQ_TZTSJ(1).glb';
  const glbBuffer = readFileSync(glbPath);
  const sourceUrl = 'editor-asset://local/lift-test/ZYF_EQ_TZTSJ(1).glb';
  const sourceBuffer = glbBuffer;

  const previousXHR = globalThis.XMLHttpRequest;
  globalThis.XMLHttpRequest = class {
    constructor() {
      this.readyState = 0; this.status = 0; this.response = null; this.responseText = '';
      this.responseType = ''; this.listeners = new Map(); this._aborted = false;
    }
    open(method, url) { this.method = method; this.url = String(url); this.readyState = 1; }
    setRequestHeader() {}
    overrideMimeType() {}
    getResponseHeader() { return null; }
    getAllResponseHeaders() { return ''; }
    addEventListener(type, cb) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(cb);
    }
    removeEventListener(type, cb) {
      const list = this.listeners.get(type) || [];
      this.listeners.set(type, list.filter(fn => fn !== cb));
    }
    _emit(type, event = {}) {
      const evt = { type, target: this, ...event };
      this[`on${type}`]?.(evt);
      for (const fn of this.listeners.get(type) || []) fn.call(this, evt);
    }
    abort() { this._aborted = true; }
    send() {
      const isMatch = this.url.split('?')[0] === sourceUrl;
      const buf = isMatch ? sourceBuffer : Buffer.from('not found');
      queueMicrotask(() => {
        if (this._aborted) return;
        this.status = isMatch ? 200 : 404;
        this.responseHeaders = {};
        this.readyState = 2;
        this._emit('readystatechange');
        if (this.responseType === 'arraybuffer') {
          this.response = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
        } else {
          this.responseText = buf.toString('utf8');
          this.response = this.responseText;
        }
        this.readyState = 4;
        this._emit('readystatechange');
        this._emit('load', { loaded: buf.length, total: buf.length });
        this._emit('loadend', { loaded: buf.length, total: buf.length });
      });
    }
  };
  const engine = new NullEngine();
  const scene = new Scene(engine);
  new FreeCamera('cam', new Vector3(0, 5, -20), scene);
  const runtime = new SceneRuntime(scene);
  t.after(() => {
    runtime.dispose();
    scene.dispose();
    engine.dispose();
    globalThis.XMLHttpRequest = previousXHR;
    if (prevWindow === undefined) delete globalThis.window;
    else globalThis.window = prevWindow;
  });

  const liftModel = {
    assetCode: 'ECB2',
    deviceType: 'other',
    sourcePath: 'D:/models/Model-2127948109300957186-涂装线提升机/ZYF_EQ_TZTSJ(1).glb',
    sourceUrl,
    lengthUnit: 'meter',
    unitScaleToMeters: 1,
  };
  const liftBinding = {
    enabled: true, sourceId: 'default', deviceType: 'lift_tz', expectedIntervalMs: 500, staleAfterMs: 2000,
    upstreamStopperId: 'ST116', downstreamStopperId: 'ST117',
  };
  const makeLiftEntity = (id, code, isInstance, enabled = true) => ({
    id, name: code, isFolder: false, visible: true, locked: false, parentId: null, childrenIds: [],
    components: {
      transform: { position: { x: isInstance ? 0 : 5, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
      modelAsset: { ...liftModel, assetCode: code },
      telemetryBinding: { ...liftBinding, enabled },
      ...(isInstance ? { modelArrayInstance: { sourceEntityId: 'lift_source' } } : {}),
    },
  });

  const base = createEmptySceneDocument('lift independent scene');
  const makeDoc = enabled => {
    const items = [makeLiftEntity('lift_source', 'ECB2', false, enabled), makeLiftEntity('lift_copy', 'ECB1', true, enabled)];
    return {
      ...base,
      entityIds: items.map(e => e.id),
      entities: Object.fromEntries(items.map(e => [e.id, e])),
      selectedEntityId: null,
    };
  };

  runtime.sync(makeDoc(true), [], { modelArrayIdentityMode: 'visual' });
  let ready = false;
  for (let attempt = 0; attempt < 150; attempt += 1) {
    await new Promise(r => setTimeout(r, 20));
    scene.render();
    const a = runtime.assets.models.get('lift_source');
    const b = runtime.assets.models.get('lift_copy');
    if (a?.assetHandle && a.measurementReady && b?.assetHandle && b.measurementReady) { ready = true; break; }
  }
  assert.ok(ready, '两台提升机均作为独立模型加载就绪');
  assert.equal(runtime.arrays.modelArrayInstanceEntities.size, 0, '独立提升机不进入阵列实例表');
  assert.ok(!runtime.document.syncedEntities.get('lift_copy').components.modelArrayInstance, '运行时同步文档剥离 modelArrayInstance');
  assert.equal(runtime.assets.models.get('lift_source').modelArrayBatch, null);

  const findCarriage = id => runtime.assets.models.get(id).root.getDescendants(false)
    .find(n => String(n.name).includes('Axis1_Lift_Carriage'));
  assert.ok(findCarriage('lift_source') && findCarriage('lift_copy'));
  assert.notEqual(findCarriage('lift_source'), findCarriage('lift_copy'), '两台提升机载货台节点实例不同');

  // 同组全部禁用提升机绑定后恢复回普通模型阵列。
  runtime.sync(makeDoc(false), [], { modelArrayIdentityMode: 'visual' });
  assert.equal(runtime.document.syncedEntities.get('lift_copy').components.modelArrayInstance?.sourceEntityId, 'lift_source');
  assert.ok(runtime.arrays.modelArrayInstanceEntities.has('lift_copy'));
});
