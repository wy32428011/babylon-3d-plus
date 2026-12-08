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
  "export { PROJECT_LIBRARIES, createPoiEffectLibraryItems } from '../../src/editor/assets/projectLibrary.ts';",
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
  sanitizePaintingLineRigDeclaration,
} = await import(pathToFileURL(path.join(temporaryRoot, 'ssr/modules.mjs')).href);
store = useEditorStore;
originalState = store.getState();
beforeEach(() => {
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
  next.drive = { mode: 'external', initialDistanceMeters: 1.4, speedMetersPerSecond: 0, direction: -1, playback: 'once' };
  store.getState().updateSelectedPaintingLineGenerator(next, '配置涂装线');
  const expected = { ...structuredClone(store.getState().scene.entities[id]), isFolder: false };
  const reopened = deserializeScene(serializeScene(store.getState().scene));
  assert.deepEqual(reopened.entities[id], expected);
  assert.equal(reopened.entities[id].components.paintingLineGenerator.drive.speedMetersPerSecond, 0);
  assert.equal(reopened.entities[id].components.paintingLineGenerator.drive.direction, -1);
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
