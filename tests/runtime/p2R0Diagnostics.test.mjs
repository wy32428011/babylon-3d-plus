import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { createEditorPerformanceRunSession } from '../../src/editor/runtime/editorPerformanceRunSession.ts';
import { startPlayerPerformanceSession } from '../../src/player/playerPerformanceDiagnostics.ts';

const telemetry = { frames: 0, candidateRebuilds: 0, contextSignatureBuilds: 0, diagnosticWrites: 0, lastFrameTimeMs: null, maxFrameTimeMs: null };
const sample = value => ({ sampledAt: new Date(3000).toISOString(), fps: 10,
  frameTimeMs: value, renderTimeMs: value, activeMeshesEvaluationMs: value,
  gpuFrameTimeMs: null, shaderCompilationMs: value, drawCalls: value,
  activeMeshes: 0, totalMeshes: 0, totalVertices: 0, thinInstances: 0,
  activeThinInstances: 0, estimatedActiveVertexInvocations: 0, estimatedActiveTriangleInvocations: 0,
  longTaskCount: 0, longTaskDurationMs: 0,
  gpuMaterialTotals: { doubleSidedVertexInvocations: 0, alphaTestedVertexInvocations: 0, alphaBlendedVertexInvocations: 0 },
  runtime: { modelArrayDetailedEntityCount: 0, modelArrayProxyEntityCount: 0, lastFullSyncDurationMs: 0, lastSelectionSyncDurationMs: 0, lastSelectionChangedEntityCount: 0 },
  editThinInstancePlan: { lastDurationMs: 0, entityCount: 0 } });

test('Editor 报告保留缺失计数器为 null，真实零值参与统计', () => {
  let now = 0;
  const session = createEditorPerformanceRunSession(telemetry, () => now);
  now = 3000;
  session.record(sample(null), telemetry);
  let report = JSON.parse(session.createReport());
  for (const field of ['frameTimeMs', 'renderTimeMs', 'activeMeshesEvaluationMs', 'shaderCompilationMs', 'drawCalls']) assert.equal(report.samples[0][field], null);
  assert.equal(report.summary.p95SampleFrameTimeMs, null);
  assert.equal(report.summary.maximumDrawCalls, null);
  session.record(sample(0), telemetry);
  report = JSON.parse(session.createReport());
  assert.equal(report.summary.p95SampleFrameTimeMs, 0);
  assert.equal(report.summary.maximumDrawCalls, 0);
});

test('Viewer 报告的分位与最大 Draw 排除缺失值而保留零值', () => {
  let onSample;
  const session = startPlayerPerformanceSession(true, () => ({ start: callback => { onSample = callback; }, dispose() {} }), () => {}, () => 3000);
  onSample(sample(null));
  let report = JSON.parse(session.createReport());
  assert.equal(report.samples[0].drawCalls, null);
  assert.equal(report.summary.p95SampleFrameTimeMs, null);
  assert.equal(report.summary.maximumDrawCalls, null);
  onSample(sample(0));
  report = JSON.parse(session.createReport());
  assert.equal(report.summary.p95SampleFrameTimeMs, 0);
  assert.equal(report.summary.maximumDrawCalls, 0);
  session.dispose();
});

// 执行实际 JSX；仅提供展示所需的受控快照，不替换指标归一化正文。
test('实际 Editor HUD 展示不可用，不崩溃或显示虚假零', () => {
  const hudFile = new URL('../../src/editor/panels/scene-view/ScenePerformanceHud.tsx', import.meta.url);
  const hudSource = readFileSync(hudFile, 'utf8');
  const module = { exports: {} };
  runInNewContext(ts.transpileModule(hudSource, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 } }).outputText,
    { exports: module.exports, module, require: createRequire(hudFile) });
  const props = { showPerformanceHud: true, isPerformanceHudExpanded: true, performanceSnapshot: sample(null),
    hasStoppedPerformanceReport: false, isPerformanceRun: false };
  const html = renderToStaticMarkup(React.createElement(module.exports.ScenePerformanceHud, props));
  assert.match(html, /N\/A DC/);
  assert.match(html, /Draw Calls<\/dt><dd>N\/A/);
  assert.doesNotMatch(html, /NaN|undefined/);
  const zeroHtml = renderToStaticMarkup(React.createElement(module.exports.ScenePerformanceHud, { ...props, performanceSnapshot: sample(0) }));
  assert.match(zeroHtml, /0 DC/);
  assert.match(zeroHtml, /Draw Calls<\/dt><dd>0/);
});

test('实际 Viewer 指标 JSX 对缺失 CPU/Draw 不调用 toFixed 或渲染空值', () => {
  const file = new URL('../../src/player/PlayerApp.tsx', import.meta.url);
  const source = readFileSync(file, 'utf8');
  const ast = ts.createSourceFile(file.pathname, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const paragraphs = [];
  const visit = node => { if (ts.isJsxElement(node) && node.openingElement.tagName.getText(ast) === 'p'
    && /CPU 帧|绘制.*GPU|活动网格评估|performanceSnapshot\.drawCalls/.test(node.getText(ast))) paragraphs.push(node); ts.forEachChild(node, visit); };
  visit(ast);
  assert.equal(paragraphs.length, 4);
  for (const paragraph of paragraphs) {
    const expression = ts.transpileModule('result = (' + paragraph.getText(ast) + ');', { compilerOptions: { jsx: ts.JsxEmit.React, target: ts.ScriptTarget.ES2022 } }).outputText;
    const context = { React, performanceSnapshot: sample(null), formatPlayerStatusFps: String, result: null };
    runInNewContext(expression, context);
    assert.match(renderToStaticMarkup(context.result), /不可用/);
    context.performanceSnapshot = { ...sample(0), gpuFrameTimeMs: 0 };
    runInNewContext(expression, context);
    assert.doesNotMatch(renderToStaticMarkup(context.result), /不可用|NaN|undefined/);
  }
});

test('PlayerApp 已将 FPS、性能诊断与开场进度高频状态隔离至独立 memo 子组件', () => {
  const file = new URL('../../src/player/PlayerApp.tsx', import.meta.url);
  const source = readFileSync(file, 'utf8');
  const ast = ts.createSourceFile(file.pathname, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const playerAppFn = ast.statements.find(
    node => ts.isFunctionDeclaration(node) && node.name?.text === 'PlayerApp',
  );
  assert.ok(playerAppFn, '应保留 PlayerApp 根组件导出');
  const rootBody = playerAppFn.getText(ast);
  assert.doesNotMatch(rootBody, /useState<number \| null>\(null\)/, 'playerFps 状态不应挂在 PlayerApp 顶层');
  assert.doesNotMatch(rootBody, /useState<PlayerPerformanceSample \| null>\(null\)/, 'performanceSnapshot 不应挂在 PlayerApp 顶层');
  assert.doesNotMatch(rootBody, /useState<OpeningSnapshot \| null>\(null\)/, 'openingSnapshot 不应挂在 PlayerApp 顶层');
  assert.match(source, /export const PlayerStatusFpsIndicator = memo\(/);
  assert.match(source, /export const PlayerPerformanceDiagnosticsOverlay = memo\(/);
  assert.match(source, /export const PlayerOpeningOverlayHost = memo\(/);

  // 直接转译并验证真实 createExternalValueStore 的同值去重、变更通知与完整退订
  const helperFile = new URL('../../src/player/playerBootstrapHelpers.ts', import.meta.url);
  const helperSource = readFileSync(helperFile, 'utf8');
  const helperAst = ts.createSourceFile(helperFile.pathname, helperSource, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const storeFn = helperAst.statements.find(
    node => ts.isFunctionDeclaration(node) && node.name?.text === 'createExternalValueStore',
  );
  assert.ok(storeFn, 'playerBootstrapHelpers 应导出 createExternalValueStore');
  const storeCode = ts.transpileModule(
    `${storeFn.getText(helperAst).replace(/^export /, '')}\ncreateExternalValueStore;`,
    { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } },
  ).outputText;
  const createStore = runInNewContext(storeCode, {});
  const store = createStore(null);
  let notifications = 0;
  const unsubscribe = store.subscribe(() => { notifications += 1; });
  store.set(null);
  assert.equal(notifications, 0);
  store.set({ phase: 'playing', progress: 0.25 });
  assert.equal(notifications, 1);
  assert.deepEqual(store.getSnapshot(), { phase: 'playing', progress: 0.25 });
  unsubscribe();
  store.set({ phase: 'playing', progress: 0.5 });
  assert.equal(notifications, 1);
});

test('SceneViewPanel 已剥离顶层高频性能快照，scenePerformanceHudStore 阻断隐藏态空转重绘', () => {
  const panelFile = new URL('../../src/editor/panels/SceneViewPanel.tsx', import.meta.url);
  const panelSource = readFileSync(panelFile, 'utf8');
  assert.doesNotMatch(panelSource, /useState<ScenePerformanceSnapshot \| null>\(null\)/, 'SceneViewPanel 顶层不得再持有 1Hz performanceSnapshot state');
  assert.doesNotMatch(panelSource, /useState<EditorPerformanceRunSnapshot \| null>\(null\)/, 'SceneViewPanel 顶层不得再持有 performanceRunSnapshot state');
  assert.match(panelSource, /useState\(createScenePerformanceHudStore\)/);

  const storeFile = new URL('../../src/editor/panels/scene-view/scenePerformanceHudStore.ts', import.meta.url);
  const storeModule = { exports: {} };
  runInNewContext(
    ts.transpileModule(readFileSync(storeFile, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText,
    { exports: storeModule.exports, module: storeModule, require: createRequire(storeFile) },
  );
  const hudFile = new URL('../../src/editor/panels/scene-view/ScenePerformanceHud.tsx', import.meta.url);
  const hudModule = { exports: {} };
  runInNewContext(
    ts.transpileModule(readFileSync(hudFile, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
    }).outputText,
    { exports: hudModule.exports, module: hudModule, require: createRequire(hudFile) },
  );

  const store = storeModule.exports.createScenePerformanceHudStore();
  let emitCount = 0;
  const unsub = store.subscribe(() => { emitCount += 1; });
  const firstSample = sample(12);
  store.setPerformanceSnapshot(firstSample);
  store.setPerformanceSnapshot(firstSample);
  assert.equal(emitCount, 1, '同引用快照不得重复广播');

  const stoppedRun = { phase: 'stopped', sampleCount: 7, telemetry };
  store.setPerformanceRunSnapshot(stoppedRun);
  const stoppedOnlyBefore = store.getStoppedReportOnlySnapshot();
  assert.equal(stoppedOnlyBefore.performanceSnapshot, null);
  assert.equal(stoppedOnlyBefore.performanceRunSnapshot, stoppedRun);

  // 后台继续 1Hz 刷新 performanceSnapshot 时，已停止报告专用快照必须保持恒等引用避免空转重绘
  store.setPerformanceSnapshot(sample(15));
  assert.equal(store.getStoppedReportOnlySnapshot(), stoppedOnlyBefore);

  const commonProps = {
    store,
    isPerformanceHudExpanded: false,
    isPerformanceRun: false,
    setPerformanceRunHudExpanded: () => {},
    setPerformanceHudExpanded: () => {},
    handleCopyPerformanceRunReport: async () => {},
    handleCopyPerformanceReport: async () => {},
  };
  // HUD 关闭且存在已停止报告时：只渲染复制报告按钮，不渲染 FPS 摘要
  const stoppedHtml = renderToStaticMarkup(React.createElement(hudModule.exports.ScenePerformanceHud, {
    ...commonProps,
    performanceHudVisible: false,
  }));
  assert.match(stoppedHtml, /复制上次性能运行报告（7 个样本）/);
  assert.doesNotMatch(stoppedHtml, /FPS/);

  // HUD 打开时：从外部 store 正常渲染 FPS 与 DC
  const visibleHtml = renderToStaticMarkup(React.createElement(hudModule.exports.ScenePerformanceHud, {
    ...commonProps,
    performanceHudVisible: true,
  }));
  assert.match(visibleHtml, /10 FPS/);
  assert.match(visibleHtml, /15 DC/);

  // 清除停止报告后且 HUD 关闭：完全不渲染内容
  store.reset();
  store.setPerformanceSnapshot(sample(20));
  const hiddenHtml = renderToStaticMarkup(React.createElement(hudModule.exports.ScenePerformanceHud, {
    ...commonProps,
    performanceHudVisible: false,
  }));
  assert.equal(hiddenHtml, '');
  unsub();
});
