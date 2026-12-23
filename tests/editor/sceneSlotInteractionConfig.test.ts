import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'vite';
import {
  applySlotInteractionPreset,
  cloneSceneSlotInteractionSettings,
  DEFAULT_SCENE_SLOT_INTERACTION_SETTINGS,
  DEFAULT_SLOT_FOCUS_SETTINGS,
  DEFAULT_SLOT_HIGHLIGHT_STYLE_SETTINGS,
  normalizeSceneSlotInteractionSettings,
  resolveSceneSlotInteractionSettings,
  SLOT_INTERACTION_PRESETS,
} from '../../src/editor/model/sceneSlotInteraction.ts';
import { updateSceneSlotInteractionCommand } from '../../src/editor/commands/sceneSlotInteractionCommands.ts';
import type { SceneDocument } from '../../src/editor/model/SceneDocument.ts';

test('默认常量、内置预设与深拷贝契约完整准确', () => {
  assert.equal(DEFAULT_SCENE_SLOT_INTERACTION_SETTINGS.version, 1);
  assert.equal(DEFAULT_SCENE_SLOT_INTERACTION_SETTINGS.preset, 'tech-cyan');
  assert.equal(DEFAULT_SLOT_HIGHLIGHT_STYLE_SETTINGS.occlusionMode, 'occluded');
  assert.equal(DEFAULT_SLOT_HIGHLIGHT_STYLE_SETTINGS.edgeColor, '#00e5ff');
  assert.equal(DEFAULT_SLOT_HIGHLIGHT_STYLE_SETTINGS.edgeThicknessMeters, 0.008);
  assert.equal(DEFAULT_SLOT_HIGHLIGHT_STYLE_SETTINGS.fillColor, '#00b8ff');
  assert.equal(DEFAULT_SLOT_HIGHLIGHT_STYLE_SETTINGS.fillOpacity, 0.12);
  assert.equal(DEFAULT_SLOT_HIGHLIGHT_STYLE_SETTINGS.glowEnabled, true);
  assert.equal(DEFAULT_SLOT_HIGHLIGHT_STYLE_SETTINGS.glowSpreadMeters, 0.024);
  assert.equal(DEFAULT_SLOT_FOCUS_SETTINGS.angleMode, 'front-normal');
  assert.equal(DEFAULT_SLOT_FOCUS_SETTINGS.pitchDegrees, 22);
  assert.equal(DEFAULT_SLOT_FOCUS_SETTINGS.radiusScale, 1.35);
  assert.equal(DEFAULT_SLOT_FOCUS_SETTINGS.minRadiusMeters, 1.2);
  assert.equal(DEFAULT_SLOT_FOCUS_SETTINGS.maxRadiusMeters, 6.0);
  assert.equal(DEFAULT_SLOT_FOCUS_SETTINGS.durationMs, 600);
  assert.equal(DEFAULT_SLOT_FOCUS_SETTINGS.applyToExternalSearch, true);

  assert.ok(SLOT_INTERACTION_PRESETS['tech-cyan']);
  assert.ok(SLOT_INTERACTION_PRESETS['amber-alert']);
  assert.ok(SLOT_INTERACTION_PRESETS.emerald);
  assert.ok(SLOT_INTERACTION_PRESETS.legacy);

  const legacy = applySlotInteractionPreset('legacy');
  assert.equal(legacy.preset, 'legacy');
  assert.equal(legacy.highlight.occlusionMode, 'always-on-top');
  assert.equal(legacy.highlight.edgeColor, '#f0a500');
  assert.equal(legacy.highlight.fillColor, '#f0a500');
  assert.equal(legacy.highlight.edgeThicknessMeters, 0.03);
  assert.equal(legacy.highlight.fillOpacity, 0.22);
  assert.equal(legacy.highlight.sizeScale, 1.04);
  assert.equal(legacy.highlight.glowEnabled, false);
  assert.equal(legacy.focus.angleMode, 'preserve');
  assert.equal(legacy.focus.radiusScale, 1.4);
  assert.equal(legacy.focus.minRadiusMeters, 2.5);
  assert.equal(legacy.focus.maxRadiusMeters, 0);
  assert.equal(legacy.focus.applyToExternalSearch, false);

  // 返回独立深拷贝，修改不污染内置预设。
  legacy.highlight.edgeColor = '#112233';
  legacy.focus.radiusScale = 4.2;
  assert.equal(SLOT_INTERACTION_PRESETS.legacy.settings.highlight.edgeColor, '#f0a500');
  assert.equal(SLOT_INTERACTION_PRESETS.legacy.settings.focus.radiusScale, 1.4);

  assert.equal(cloneSceneSlotInteractionSettings(undefined), undefined);
  const resolved = resolveSceneSlotInteractionSettings(undefined);
  assert.deepEqual(resolved, DEFAULT_SCENE_SLOT_INTERACTION_SETTINGS);
  resolved.highlight.edgeColor = '#ffffff';
  assert.equal(DEFAULT_SCENE_SLOT_INTERACTION_SETTINGS.highlight.edgeColor, '#00e5ff');
});

test('归一化严格拒绝无效输入，钳制边界值并保持 maxRadiusMeters 约束', () => {
  assert.equal(normalizeSceneSlotInteractionSettings(undefined), undefined);
  assert.equal(normalizeSceneSlotInteractionSettings(null), undefined);
  assert.equal(normalizeSceneSlotInteractionSettings('invalid'), undefined);
  assert.equal(normalizeSceneSlotInteractionSettings([]), undefined);
  assert.equal(normalizeSceneSlotInteractionSettings({ version: 2 }), undefined);
  assert.equal(normalizeSceneSlotInteractionSettings({ unknownKey: 123 }), undefined);

  const normalized = normalizeSceneSlotInteractionSettings({
    version: 1,
    preset: 'not-a-preset',
    highlight: {
      occlusionMode: 'bad-mode',
      occludedOpacity: -1,
      edgeColor: '#AABBCC',
      edgeOpacity: 5,
      edgeThicknessMeters: 0.0001,
      fillColor: 'url(evil)',
      fillOpacity: 0.99,
      sizeScale: 0.5,
      glowEnabled: 'true',
      glowColor: '#123456',
      glowIntensity: 99,
      glowSpreadMeters: 10,
      pulseEnabled: true,
      pulseSpeed: Infinity,
    },
    focus: {
      angleMode: 'invalid',
      pitchDegrees: 120,
      radiusScale: 0.1,
      minRadiusMeters: 8,
      maxRadiusMeters: 3,
      durationMs: 450.6,
      applyToExternalSearch: false,
    },
  });

  assert.ok(normalized);
  assert.equal(normalized.preset, 'custom');
  assert.equal(normalized.highlight.occlusionMode, 'occluded');
  assert.equal(normalized.highlight.occludedOpacity, 0.05);
  assert.equal(normalized.highlight.edgeColor, '#aabbcc');
  assert.equal(normalized.highlight.edgeOpacity, 1);
  assert.equal(normalized.highlight.edgeThicknessMeters, 0.002);
  assert.equal(normalized.highlight.fillColor, '#00b8ff');
  assert.equal(normalized.highlight.fillOpacity, 0.8);
  assert.equal(normalized.highlight.sizeScale, 0.98);
  assert.equal(normalized.highlight.glowEnabled, true);
  assert.equal(normalized.highlight.glowColor, '#123456');
  assert.equal(normalized.highlight.glowIntensity, 3);
  assert.equal(normalized.highlight.glowSpreadMeters, 0.15);
  assert.equal(normalized.highlight.pulseEnabled, true);
  assert.equal(normalized.highlight.pulseSpeed, 1.2);
  assert.equal(normalized.focus.angleMode, 'front-normal');
  assert.equal(normalized.focus.pitchDegrees, 85);
  assert.equal(normalized.focus.radiusScale, 0.6);
  assert.equal(normalized.focus.minRadiusMeters, 8);
  // maxRadiusMeters 非零且小于 minRadiusMeters 时抬升至 minRadiusMeters。
  assert.equal(normalized.focus.maxRadiusMeters, 8);
  assert.equal(normalized.focus.durationMs, 451);
  assert.equal(normalized.focus.applyToExternalSearch, false);

  // maxRadiusMeters === 0 代表不限，不能被抬升。
  const unlimited = normalizeSceneSlotInteractionSettings({
    version: 1,
    focus: { minRadiusMeters: 5, maxRadiusMeters: 0 },
  });
  assert.equal(unlimited?.focus.minRadiusMeters, 5);
  assert.equal(unlimited?.focus.maxRadiusMeters, 0);
});

test('命令快照独立且撤销精准删除/恢复字段，不影响同级其他场景设置', () => {
  const after = applySlotInteractionPreset('emerald');
  const command = updateSceneSlotInteractionCommand(undefined, after);
  after.highlight.edgeColor = '#000000';

  const scene = {
    sceneSettings: {
      camera: { viewDistance: 2000 },
      marker: 'preserve',
    },
  } as unknown as SceneDocument;

  const executed = command.execute(scene);
  assert.equal(command.label, '修改虚拟货格交互配置');
  assert.equal(executed.sceneSettings.slotInteraction?.preset, 'emerald');
  assert.equal(executed.sceneSettings.slotInteraction?.highlight.edgeColor, '#10e898');

  const withOtherChange = {
    ...executed,
    sceneSettings: {
      ...executed.sceneSettings,
      camera: { ...executed.sceneSettings.camera, viewDistance: 5000 },
    },
  };
  const undone = command.undo(withOtherChange);
  assert.equal(undone.sceneSettings.slotInteraction, undefined);
  assert.equal(Object.hasOwn(undone.sceneSettings, 'slotInteraction'), false);
  assert.equal(undone.sceneSettings.camera.viewDistance, 5000);
  assert.equal((undone.sceneSettings as unknown as { marker: string }).marker, 'preserve');
});

const temporaryRoot = await mkdtemp(path.resolve('node_modules/.slot-interaction-test-'));
const previousWindow = globalThis.window;
globalThis.window ??= { addEventListener() {}, removeEventListener() {} } as unknown as Window & typeof globalThis;
after(async () => {
  if (previousWindow === undefined) Reflect.deleteProperty(globalThis, 'window');
  else globalThis.window = previousWindow;
  if (
    path.dirname(temporaryRoot) !== path.resolve('node_modules')
    || !path.basename(temporaryRoot).startsWith('.slot-interaction-test-')
  ) {
    throw new Error('测试临时目录范围无效');
  }
  await rm(temporaryRoot, { recursive: true, force: true });
});

const entry = path.join(temporaryRoot, 'entry.mjs');
await writeFile(
  entry,
  [
    "export { useEditorStore } from '../../src/editor/store/editorStore.ts';",
    "export { createEmptySceneDocument } from '../../src/editor/model/SceneDocument.ts';",
    "export { applySlotInteractionPreset, resolveSceneSlotInteractionSettings } from '../../src/editor/model/sceneSlotInteraction.ts';",
    "export { SceneSlotInteractionPanel } from '../../src/editor/panels/SceneSlotInteractionPanel.tsx';",
    "export { createElement } from 'react'; export { renderToStaticMarkup } from 'react-dom/server';",
    "export { serializeScene, deserializeScene, hasSceneDocumentChanges } from '../../src/editor/project/SceneSerializer.ts';",
    "export { createCommandHistory } from '../../src/editor/commands/CommandHistory.ts';",
  ].join('\n'),
);
await build({
  configFile: false,
  publicDir: false,
  logLevel: 'silent',
  ssr: { noExternal: ['@linkiez/dxf-renew', /^lodash\//] },
  build: {
    ssr: entry,
    outDir: path.join(temporaryRoot, 'ssr'),
    rolldownOptions: { output: { entryFileNames: 'modules.mjs' } },
  },
});

const {
  useEditorStore: store,
  createEmptySceneDocument,
  applySlotInteractionPreset: applyPresetFromBundle,
  resolveSceneSlotInteractionSettings: resolveFromBundle,
  SceneSlotInteractionPanel,
  createElement,
  renderToStaticMarkup,
  serializeScene,
  deserializeScene,
  hasSceneDocumentChanges,
  createCommandHistory,
} = await import(pathToFileURL(path.join(temporaryRoot, 'ssr/modules.mjs')).href);

const originalStoreState = store.getState();
after(() => store.setState(originalStoreState, true));

test('旧场景缺失 slotInteraction 时零漂移加载（不补键、hasSceneDocumentChanges=false），运行态采用新默认', () => {
  const emptyScene = createEmptySceneDocument('老场景兼容测试');
  const serialized = serializeScene(emptyScene);
  const parsed = JSON.parse(serialized);
  assert.equal(Object.hasOwn(parsed.scene.sceneSettings, 'slotInteraction'), false);

  const reopened = deserializeScene(serialized);
  assert.equal(reopened.sceneSettings.slotInteraction, undefined);
  assert.equal(Object.hasOwn(reopened.sceneSettings, 'slotInteraction'), false);
  assert.equal(hasSceneDocumentChanges(reopened, serialized), false);

  const resolved = resolveFromBundle(reopened.sceneSettings.slotInteraction);
  assert.equal(resolved.preset, 'tech-cyan');
  assert.equal(resolved.highlight.occlusionMode, 'occluded');
  assert.equal(resolved.highlight.glowEnabled, true);
  assert.equal(resolved.focus.angleMode, 'front-normal');
});

test('自定义配置序列化往返保真，Store 撤销/重做、恢复默认与预览门禁均正确', () => {
  const scene = createEmptySceneDocument('货格配置交互验收');
  store.setState({ scene, history: createCommandHistory(), runtimeMode: 'edit', logs: [] });

  // 未配置时恢复默认不写入撤销栈。
  store.getState().updateSceneSlotInteractionSettings(null, '恢复默认');
  assert.equal(store.getState().history.undoStack.length, 0);

  const amber = applyPresetFromBundle('amber-alert');
  store.getState().updateSceneSlotInteractionSettings(amber, '套用虚拟货格预设');
  // 相同配置再次提交不重复入栈。
  store.getState().updateSceneSlotInteractionSettings(amber, '套用虚拟货格预设');
  assert.equal(store.getState().history.undoStack.length, 1);

  const saved = store.getState().scene;
  const serialized = serializeScene(saved);
  const reopened = deserializeScene(serialized);
  assert.deepEqual(reopened.sceneSettings.slotInteraction, amber);
  assert.equal(hasSceneDocumentChanges(reopened, serialized), false);

  // 撤销仅回退货格配置，保留期间改动的相机可视距离。
  store.setState({
    scene: {
      ...saved,
      sceneSettings: {
        ...saved.sceneSettings,
        camera: { ...saved.sceneSettings.camera, viewDistance: 3200 },
      },
    },
  });
  store.getState().undo();
  assert.equal(store.getState().scene.sceneSettings.slotInteraction, undefined);
  assert.equal(Object.hasOwn(store.getState().scene.sceneSettings, 'slotInteraction'), false);
  assert.equal(store.getState().scene.sceneSettings.camera.viewDistance, 3200);

  store.getState().redo();
  assert.deepEqual(store.getState().scene.sceneSettings.slotInteraction, amber);

  // 运行预览态拒绝修改。
  store.setState({ runtimeMode: 'preview' });
  store.getState().updateSceneSlotInteractionSettings(applyPresetFromBundle('legacy'));
  assert.deepEqual(store.getState().scene.sceneSettings.slotInteraction, amber);

  // 编辑态点击恢复默认可清空并可撤销。
  store.setState({ runtimeMode: 'edit' });
  store.getState().updateSceneSlotInteractionSettings(null, '恢复虚拟货格默认配置');
  assert.equal(store.getState().scene.sceneSettings.slotInteraction, undefined);
  assert.equal(Object.hasOwn(store.getState().scene.sceneSettings, 'slotInteraction'), false);
  store.getState().undo();
  assert.deepEqual(store.getState().scene.sceneSettings.slotInteraction, amber);
});

test('SceneSlotInteractionPanel 条件显隐与毫米单位渲染准确', () => {
  const renderWithScene = (slotInteraction?: ReturnType<typeof applyPresetFromBundle>) => {
    const scene = createEmptySceneDocument('面板渲染验收');
    if (slotInteraction) scene.sceneSettings.slotInteraction = slotInteraction;
    store.setState({ scene, history: createCommandHistory(), runtimeMode: 'edit', logs: [] });
    const initial = store.getInitialState();
    const previousInitial = { ...initial };
    try {
      Object.assign(initial, store.getState());
      return renderToStaticMarkup(createElement(SceneSlotInteractionPanel));
    } finally {
      Object.assign(initial, previousInitial);
    }
  };

  // 默认配置：occluded（隐藏被遮挡透明度），glowEnabled=true（显示光晕子项），8mm / 24mm。
  const defaultHtml = renderWithScene(undefined);
  assert.match(defaultHtml, /虚拟货格高亮与聚焦/);
  assert.doesNotMatch(defaultHtml, /被遮挡透明度/);
  assert.match(defaultHtml, /光晕颜色/);
  assert.match(defaultHtml, /光晕扩散 \(mm\)/);
  assert.ok(defaultHtml.includes('value="8"'));
  assert.ok(defaultHtml.includes('value="24"'));
  assert.match(defaultHtml, /俯仰角 \(°\)/);

  // emerald 预设：xray 模式显示被遮挡透明度。
  const xrayHtml = renderWithScene(applyPresetFromBundle('emerald'));
  assert.match(xrayHtml, /被遮挡透明度/);

  // legacy 预设：glowEnabled=false 隐藏光晕项，angleMode='preserve' 隐藏俯仰角，边框粗细显示 30mm。
  const legacyHtml = renderWithScene(applyPresetFromBundle('legacy'));
  assert.doesNotMatch(legacyHtml, /光晕颜色/);
  assert.doesNotMatch(legacyHtml, /俯仰角 \(°\)/);
  assert.ok(legacyHtml.includes('value="30"'));
});
