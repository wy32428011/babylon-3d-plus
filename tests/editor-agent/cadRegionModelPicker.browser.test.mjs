/* global window, document, HTMLDialogElement, PointerEvent, MouseEvent -- 页面回调由 Playwright 在隔离 Chrome 浏览器执行。 */
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import react from '@vitejs/plugin-react';
import { build } from 'vite';

const { chromium } = createRequire(import.meta.url)('playwright');
const projectRoot = process.cwd();

const harnessSource = `
import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { createEmptySceneDocument } from '/src/editor/model/SceneDocument';
import { useEditorStore } from '/src/editor/store/editorStore';
import {
  clearCadRegionSelection,
  getCadRegionSelectionSnapshot,
  requestCadRegionPlacement,
  startCadRegionSelection,
  subscribeCadRegionPlacementRequest,
  type CadRegionPlacementTriggerEvent,
} from '/src/editor/agent/cadRegionSelectionState';
import { useCadRegionSelection } from '/src/editor/panels/scene-view/useCadRegionSelection';
import { CadRegionModelPickerDialog } from '/src/editor/agent/ui/CadRegionModelPickerDialog';
import type { CadRegionModelChoiceSubmission } from '/electron/shared/editorAgent';

const cadEntityId = 'cad_browser_test_1';
const baseScene = createEmptySceneDocument('浏览器框选回归测试场景');
baseScene.entityIds.push(cadEntityId);
baseScene.entities[cadEntityId] = {
  id: cadEntityId,
  name: '测试厂房平面图',
  isFolder: false,
  visible: true,
  locked: true,
  parentId: null,
  childrenIds: [],
  components: {
    transform: {
      position: { x: 0, y: 0, z: 0 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
    },
    cadReference: {
      sourcePath: 'C:/Drawings/browser_test.dxf',
      sourceUrl: 'editor-asset://local/browser_test.dxf',
      sourceFileSizeBytes: 512,
      importMode: 'standard',
      sourceUnitCode: 4,
      sourceUnitName: '毫米 (mm)',
      unitDetection: 'insunits',
      unitScaleToMeters: 0.001,
      originMode: 'centered',
      lineColor: '#35d6ff',
      opacity: 0.85,
      layerStats: [],
      bounds: {
        min: { x: -40, y: 0, z: -40 },
        max: { x: 40, y: 0, z: 40 },
        center: { x: 0, y: 0, z: 0 },
        size: { x: 80, y: 0, z: 80 },
      },
      polylineCount: 0,
      pointCount: 0,
    },
  },
};

useEditorStore.setState({
  scene: baseScene,
  runtimeMode: 'edit',
  sceneSessionId: 'cad-picker-browser-session',
  hierarchySelectionIds: [],
});

const defaultAssets = [
  {
    id: 'asset_rack_1',
    name: '高位重型货架.glb',
    displayName: '高位重型货架',
    path: 'Assets/Models/rack/heavy_rack.glb',
    sourceUrl: 'editor-asset://local/heavy_rack.glb',
    kind: 'model',
    libraryKind: 'model',
    deviceType: 'rack',
    lengthUnit: 'meter',
    unitScaleToMeters: 1,
  },
  {
    id: 'asset_stacker_1',
    name: '双立柱堆垛机.glb',
    displayName: '双立柱堆垛机',
    path: 'Assets/Models/stacker/srm.glb',
    sourceUrl: 'editor-asset://local/srm.glb',
    kind: 'model',
    libraryKind: 'model',
    deviceType: 'stacker',
    lengthUnit: 'meter',
    unitScaleToMeters: 1,
  },
];

const state = {
  deferAssetLoad: false,
  pendingAssetResolve: null as null | (() => void),
  canvasPointerDowns: 0,
  canvasClicks: 0,
  canvasDblClicks: 0,
  canvasMouseUps: 0,
  canvasPointerUps: 0,
  dialogOpenEvents: [] as CadRegionPlacementTriggerEvent[],
  dialogCloses: 0,
  submissions: [] as CadRegionModelChoiceSubmission[],
  setBusy: (_next: boolean) => {},
  setKeepMounted: (_next: boolean) => {},
  openSync: (_ev: CadRegionPlacementTriggerEvent) => {},
  resetMetrics: () => {
    state.canvasPointerDowns = 0;
    state.canvasClicks = 0;
    state.canvasDblClicks = 0;
    state.canvasMouseUps = 0;
    state.canvasPointerUps = 0;
    state.dialogOpenEvents = [];
    state.dialogCloses = 0;
    state.submissions = [];
  },
  startSelection: () => {
    startCadRegionSelection({
      cadEntityId,
      drawingName: '测试厂房平面图',
      groundYMeters: 0,
      autoLaunchPlacementOnComplete: true,
    });
  },
  clearSelection: () => {
    clearCadRegionSelection();
  },
  getSelectionSnapshot: () => getCadRegionSelectionSnapshot(),
  resolveDeferredAssets: () => {
    const fn = state.pendingAssetResolve;
    state.pendingAssetResolve = null;
    fn?.();
  },
};

(window as unknown as Record<string, unknown>).editorApi = {
  listProjectAssets: async () => {
    if (state.deferAssetLoad) {
      await new Promise<void>((resolve) => {
        state.pendingAssetResolve = resolve;
      });
    }
    return { assets: defaultAssets, localAssets: [] };
  },
};

function App() {
  const scene = useEditorStore((s) => s.scene);
  const runtimeMode = useEditorStore((s) => s.runtimeMode);
  const sceneSessionId = useEditorStore((s) => s.sceneSessionId);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const viewportRef = useRef(null);
  const gizmoRef = useRef(null);
  const clickSnapshotRef = useRef(null);
  const runtimeRef = useRef({
    getHorizontalPlanePointAtCanvasPoint: (
      clientX: number,
      clientY: number,
      canvas: HTMLCanvasElement,
      planeY: number,
    ) => {
      const rect = canvas.getBoundingClientRect();
      const x = (clientX - rect.left) * 0.1;
      const z = (clientY - rect.top) * 0.1;
      return { x, y: planeY, z };
    },
  } as unknown as import('/src/runtime/babylon/SceneRuntime').SceneRuntime);

  const [promptEvent, setPromptEvent] = useState<CadRegionPlacementTriggerEvent | null>(null);
  const [busy, setBusy] = useState(false);
  const [keepMounted, setKeepMounted] = useState(false);

  state.setBusy = setBusy;
  state.setKeepMounted = setKeepMounted;
  state.openSync = (ev: CadRegionPlacementTriggerEvent) => {
    flushSync(() => {
      setPromptEvent(ev);
    });
  };

  useCadRegionSelection({
    sceneSessionId,
    runtimeMode,
    entities: scene.entities,
    runtimeReady: false,
    runtimeReadyGeneration: 0,
    canvasRef,
    viewportRef,
    runtimeRef,
    gizmoRef,
    clickSnapshotRef,
  });

  useEffect(() => {
    return subscribeCadRegionPlacementRequest((ev) => {
      state.dialogOpenEvents.push(ev);
      setPromptEvent(ev);
    });
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return undefined;
    const onPointerDown = () => {
      state.canvasPointerDowns += 1;
    };
    const onClick = () => {
      state.canvasClicks += 1;
    };
    const onDblClick = () => {
      state.canvasDblClicks += 1;
    };
    const onMouseUp = () => {
      state.canvasMouseUps += 1;
    };
    const onPointerUp = () => {
      state.canvasPointerUps += 1;
    };
    canvas.addEventListener('pointerdown', onPointerDown);
    canvas.addEventListener('click', onClick);
    canvas.addEventListener('dblclick', onDblClick);
    canvas.addEventListener('mouseup', onMouseUp);
    canvas.addEventListener('pointerup', onPointerUp);
    return () => {
      canvas.removeEventListener('pointerdown', onPointerDown);
      canvas.removeEventListener('click', onClick);
      canvas.removeEventListener('dblclick', onDblClick);
      canvas.removeEventListener('mouseup', onMouseUp);
      canvas.removeEventListener('pointerup', onPointerUp);
    };
  }, []);

  const manualBounds = {
    cadEntityId,
    drawingName: '测试厂房平面图',
    minX: 2,
    maxX: 16,
    minZ: 4,
    maxZ: 16,
    groundYMeters: 0,
    widthMeters: 14,
    depthMeters: 12,
    centerX: 9,
    centerZ: 10,
    label: '框选区域',
  };

  const dialogEl = (
    <CadRegionModelPickerDialog
      busy={busy}
      event={promptEvent}
      onClose={() => {
        state.dialogCloses += 1;
        setPromptEvent(null);
      }}
      onConfirm={(submission) => {
        state.submissions.push(submission);
        setPromptEvent(null);
      }}
      onReselectRegion={() => {
        setPromptEvent(null);
        state.startSelection();
      }}
    />
  );

  return (
    <div
      style={{
        position: 'relative',
        width: '100vw',
        height: '100vh',
        overflow: 'hidden',
        background: '#0b1220',
      }}
    >
      <canvas
        ref={canvasRef}
        data-test-cad-canvas="true"
        height={800}
        style={{ display: 'block', width: '100vw', height: '100vh' }}
        width={1280}
      />
      <button
        data-test-open-via-click="true"
        onClick={() => requestCadRegionPlacement('hud_button', manualBounds)}
        style={{ position: 'fixed', top: 12, left: 12, zIndex: 20 }}
        type="button"
      >
        外部按钮点击打开
      </button>
      <button
        data-test-open-via-pointerdown="true"
        onPointerDown={() =>
          flushSync(() => {
            setPromptEvent({
              regionBounds: manualBounds,
              cadEntityId,
              drawingName: '测试厂房平面图',
              source: 'hud_button',
            });
          })
        }
        style={{ position: 'fixed', top: 12, left: 170, zIndex: 20 }}
        type="button"
      >
        外部按钮PointerDown同步打开
      </button>
      <button
        data-test-open-via-pointerup="true"
        onPointerUp={() =>
          flushSync(() => {
            setPromptEvent({
              regionBounds: manualBounds,
              cadEntityId,
              drawingName: '测试厂房平面图',
              source: 'drag_complete',
            });
          })
        }
        style={{ position: 'fixed', top: 12, right: 12, zIndex: 20 }}
        type="button"
      >
        外部按钮PointerUp同步打开
      </button>
      {keepMounted ? dialogEl : promptEvent ? dialogEl : null}
    </div>
  );
}

(window as unknown as Record<string, unknown>).__cadPickerFixture = state;
createRoot(document.getElementById('root')!).render(<App />);
`;

async function createFixtureServer() {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), 'cad-picker-browser-test-'));
  const entryPath = path.join(tempDir, 'harness.tsx');
  const outDir = path.join(tempDir, 'bundle');

  await writeFile(entryPath, harnessSource, 'utf8');
  await build({
    configFile: false,
    root: projectRoot,
    plugins: [react()],
    publicDir: false,
    logLevel: 'error',
    resolve: {
      alias: [
        { find: 'react-dom', replacement: path.join(projectRoot, 'node_modules/react-dom') },
        { find: 'react', replacement: path.join(projectRoot, 'node_modules/react') },
      ],
    },
    define: { 'process.env.NODE_ENV': '"production"' },
    build: {
      lib: { entry: entryPath, formats: ['es'], fileName: 'fixture', cssFileName: 'fixture' },
      outDir,
      minify: false,
    },
  });

  const server = createServer(async (req, res) => {
    try {
      const pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
      if (pathname === '/') {
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.end(
          '<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;padding:0;}</style><link rel="stylesheet" href="/fixture.css"></head><body><div id="root"></div><script type="module" src="/fixture.js"></script></body></html>',
        );
        return;
      }
      const filePath = path.resolve(outDir, '.' + pathname);
      if (!filePath.startsWith(outDir + path.sep)) {
        res.statusCode = 403;
        res.end();
        return;
      }
      res.setHeader(
        'Content-Type',
        filePath.endsWith('.css')
          ? 'text/css; charset=utf-8'
          : 'application/javascript; charset=utf-8',
      );
      res.end(await readFile(filePath));
    } catch {
      res.statusCode = 404;
      res.end();
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));

  return {
    url: `http://127.0.0.1:${server.address().port}/`,
    async dispose() {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      await rm(tempDir, { recursive: true, force: true });
    },
  };
}

test('真实 Chrome（原生 closedby + 非原生回退）：靠边拖拽防闪退、尾随事件零穿透、遮罩/Esc/busy、常驻复用与搜索/回车提交守卫', async () => {
  const fixture = await createFixtureServer();
  let browser;
  const pageErrors = [];

  try {
    browser = await chromium.launch({ channel: 'chrome', headless: true });

    // =========================================================================
    // Suite A：原生支持 HTMLDialogElement.prototype.closedBy 的真实 Chrome
    // =========================================================================
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    page.setDefaultTimeout(10000);
    page.on('pageerror', (err) => pageErrors.push(`[native] ${err.message}`));

    await page.goto(fixture.url, { waitUntil: 'load' });
    await page.waitForFunction(() => Boolean(window.__cadPickerFixture));

    const nativeClosedBySupported = await page.evaluate(
      () => typeof HTMLDialogElement !== 'undefined' && 'closedBy' in HTMLDialogElement.prototype,
    );
    assert.equal(
      nativeClosedBySupported,
      true,
      '测试所用 Chrome 必须支持原生 HTMLDialogElement closedby，以确保真实验证原生 light-dismiss 路径',
    );

    const dialogLocator = page.locator('[data-cad-region-model-picker-dialog="true"]');

    // 1. 靠边鼠标拖拽松手（落点刻意位于居中 <dialog> 矩形外）
    //    -> 弹窗稳定打开不闪退，尾随 click/mouseup/dblclick 绝不穿透底层 canvas
    //    -> 静置后右键点遮罩不关闭，左键点外部遮罩一次正常轻退关闭
    await page.evaluate(() => {
      window.__cadPickerFixture.resetMetrics();
      window.__cadPickerFixture.startSelection();
    });
    await page.waitForFunction(
      () => document.querySelector('[data-test-cad-canvas="true"]')?.style.cursor === 'crosshair',
    );

    const dragStart = { x: 24, y: 90 };
    const dragEnd = { x: 148, y: 220 };
    await page.mouse.move(dragStart.x, dragStart.y);
    await page.mouse.down();
    await page.mouse.move(dragEnd.x, dragEnd.y, { steps: 10 });
    await page.mouse.up();

    await dialogLocator.waitFor({ state: 'visible' });

    const dialogRect = await dialogLocator.evaluate((el) => {
      const r = el.getBoundingClientRect();
      return { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
    });
    assert.ok(
      dragEnd.x < dialogRect.left,
      `拖拽松手 X=${dragEnd.x} 必须严格落在居中弹窗左边界(${dialogRect.left})之外`,
    );

    // 静置 200ms，确认保持打开不发生 ghost light-dismiss，且无尾随事件穿透
    await page.waitForTimeout(200);
    const afterDragState = await page.evaluate(() => {
      const el = document.querySelector('[data-cad-region-model-picker-dialog="true"]');
      return {
        dialogOpen: Boolean(el && el.open),
        closedByAttr: el?.getAttribute('closedby') ?? null,
        dialogCloses: window.__cadPickerFixture.dialogCloses,
        canvasPointerDowns: window.__cadPickerFixture.canvasPointerDowns,
        canvasClicks: window.__cadPickerFixture.canvasClicks,
        canvasDblClicks: window.__cadPickerFixture.canvasDblClicks,
        canvasMouseUps: window.__cadPickerFixture.canvasMouseUps,
        canvasPointerUps: window.__cadPickerFixture.canvasPointerUps,
      };
    });
    assert.equal(afterDragState.dialogOpen, true, '靠边拖拽松手后弹窗必须稳定保持打开');
    assert.equal(afterDragState.dialogCloses, 0, '靠边拖拽松手不得触发瞬闪轻退关闭');
    assert.equal(
      afterDragState.closedByAttr,
      'closerequest',
      '收到打开后的首个全新主左键按下前，应维持 closedby="closerequest" 防止长按松手闪退',
    );
    assert.equal(afterDragState.canvasPointerDowns, 0);
    assert.equal(afterDragState.canvasClicks, 0, '拖拽松手后的尾随 click 不得穿透到底层 canvas');
    assert.equal(afterDragState.canvasDblClicks, 0, '拖拽松手后的尾随 dblclick 不得穿透到底层 canvas');
    assert.equal(afterDragState.canvasMouseUps, 0, '拖拽松手后的尾随 mouseup 不得穿透到底层 canvas');
    assert.equal(afterDragState.canvasPointerUps, 0, '拖拽松手 pointerup 不得穿透到底层 canvas');

    // 右键点击外部遮罩不得关闭弹窗，也不应提前解锁轻退
    await page.mouse.click(20, 400, { button: 'right' });
    await page.waitForTimeout(60);
    assert.equal(await dialogLocator.evaluate((el) => el.open), true);

    // 左键点击弹窗外部遮罩 -> 捕获阶段同步解锁 closedby="any" 并一次正常轻退关闭
    await page.mouse.click(20, 400);
    await dialogLocator.waitFor({ state: 'detached' });
    assert.equal(
      await page.evaluate(() => window.__cadPickerFixture.dialogCloses),
      1,
      '点击外部遮罩必须触发正常轻退关闭',
    );

    // 退出框选后下一次真实点击 canvas 正常到达
    await page.evaluate(() => window.__cadPickerFixture.clearSelection());
    await page.mouse.click(80, 400);
    assert.equal(
      await page.evaluate(() => window.__cadPickerFixture.canvasClicks),
      1,
      '退出框选后的下一次真实点击 canvas 必须正常到达，不得被尾随拦截器误吞',
    );

    // 1.5 极速场景：弹窗刚挂载可见立即外部左键点击 -> 一次轻退关闭
    await page.evaluate(() => {
      window.__cadPickerFixture.resetMetrics();
      window.__cadPickerFixture.startSelection();
    });
    await page.waitForFunction(
      () => document.querySelector('[data-test-cad-canvas="true"]')?.style.cursor === 'crosshair',
    );
    await page.mouse.move(dragStart.x, dragStart.y);
    await page.mouse.down();
    await page.mouse.move(dragEnd.x, dragEnd.y, { steps: 6 });
    await page.mouse.up();
    await dialogLocator.waitFor({ state: 'visible' });
    await page.mouse.click(18, 360);
    await dialogLocator.waitFor({ state: 'detached' });
    assert.equal(await page.evaluate(() => window.__cadPickerFixture.dialogCloses), 1);

    // 1.6 拖拽松手后跨栈窗口内二次 pointerdown 以及尾随 click + dblclick 均零穿透
    await page.evaluate(() => {
      window.__cadPickerFixture.resetMetrics();
      window.__cadPickerFixture.clearSelection();
      window.__cadPickerFixture.startSelection();
    });
    await page.waitForFunction(
      () => document.querySelector('[data-test-cad-canvas="true"]')?.style.cursor === 'crosshair',
    );
    await page.evaluate(() => {
      const canvas = document.querySelector('[data-test-cad-canvas="true"]');
      canvas.dispatchEvent(
        new PointerEvent('pointerdown', {
          bubbles: true,
          cancelable: true,
          isPrimary: true,
          button: 0,
          pointerId: 1,
          clientX: 24,
          clientY: 90,
        }),
      );
      canvas.dispatchEvent(
        new PointerEvent('pointermove', {
          bubbles: true,
          cancelable: true,
          isPrimary: true,
          button: 0,
          pointerId: 1,
          clientX: 148,
          clientY: 220,
        }),
      );
      canvas.dispatchEvent(
        new PointerEvent('pointerup', {
          bubbles: true,
          cancelable: true,
          isPrimary: true,
          button: 0,
          pointerId: 1,
          clientX: 148,
          clientY: 220,
        }),
      );
      // 紧接着在 setTimeout(0) 完成选区前落到 canvas 的尾随 click/dblclick 与额外左键按下
      canvas.dispatchEvent(
        new MouseEvent('click', {
          bubbles: true,
          cancelable: true,
          button: 0,
          clientX: 148,
          clientY: 220,
        }),
      );
      canvas.dispatchEvent(
        new MouseEvent('dblclick', {
          bubbles: true,
          cancelable: true,
          button: 0,
          clientX: 148,
          clientY: 220,
        }),
      );
      canvas.dispatchEvent(
        new PointerEvent('pointerdown', {
          bubbles: true,
          cancelable: true,
          isPrimary: true,
          button: 0,
          pointerId: 2,
          clientX: 148,
          clientY: 220,
        }),
      );
    });
    await dialogLocator.waitFor({ state: 'visible' });
    const zeroPenetration = await page.evaluate(() => ({
      canvasPointerDowns: window.__cadPickerFixture.canvasPointerDowns,
      canvasClicks: window.__cadPickerFixture.canvasClicks,
      canvasDblClicks: window.__cadPickerFixture.canvasDblClicks,
    }));
    assert.deepEqual(
      zeroPenetration,
      { canvasPointerDowns: 0, canvasClicks: 0, canvasDblClicks: 0 },
      '跨栈完成选区窗口内的额外左键按下及尾随 click/dblclick 必须 100% 拦截，不得穿透 canvas',
    );
    await page.locator('[aria-label="关闭模型选择弹窗"]').click();
    await dialogLocator.waitFor({ state: 'detached' });

    // 2. 框选模式下误单击（位移 < 6px）不得向底层 canvas 穿透 click/mouseup
    await page.evaluate(() => {
      window.__cadPickerFixture.resetMetrics();
      window.__cadPickerFixture.clearSelection();
      window.__cadPickerFixture.startSelection();
    });
    await page.waitForFunction(
      () => document.querySelector('[data-test-cad-canvas="true"]')?.style.cursor === 'crosshair',
    );
    await page.mouse.click(80, 300);
    await page.waitForTimeout(80);
    const singleClickMetrics = await page.evaluate(() => ({
      canvasClicks: window.__cadPickerFixture.canvasClicks,
      canvasMouseUps: window.__cadPickerFixture.canvasMouseUps,
      phase: window.__cadPickerFixture.getSelectionSnapshot().phase,
      notice: window.__cadPickerFixture.getSelectionSnapshot().notice,
    }));
    assert.equal(singleClickMetrics.canvasClicks, 0);
    assert.equal(singleClickMetrics.canvasMouseUps, 0);
    assert.equal(singleClickMetrics.phase, 'selecting');
    assert.match(singleClickMetrics.notice ?? '', /勿单点/);
    await page.evaluate(() => window.__cadPickerFixture.clearSelection());

    // 3. 位于弹窗矩形外的按钮通过 pointerdown（长按 80ms 后外部松手）、pointerup 同步与 click 打开
    //    -> 均稳定保持打开不闪退；随后外部轻退 / Esc / 暂不摆放 / × / busy=true 行为全覆盖
    await page.evaluate(() => window.__cadPickerFixture.resetMetrics());
    const pdBox = await page.locator('[data-test-open-via-pointerdown="true"]').boundingBox();
    assert.ok(pdBox);
    await page.mouse.move(pdBox.x + 12, pdBox.y + 10);
    await page.mouse.down();
    await page.waitForTimeout(80);
    await page.mouse.up();
    await dialogLocator.waitFor({ state: 'visible' });
    await page.waitForTimeout(100);
    assert.equal(
      await page.evaluate(() => ({
        open: Boolean(document.querySelector('[data-cad-region-model-picker-dialog="true"]')?.open),
        closes: window.__cadPickerFixture.dialogCloses,
      })).then((r) => r.open && r.closes === 0),
      true,
      '弹窗外按钮在 pointerdown 同步打开并长按 80ms 松手时，手势边界保护必须阻断同手势闪退',
    );
    // 随后外部遮罩点击一次关闭
    await page.mouse.click(20, 400);
    await dialogLocator.waitFor({ state: 'detached' });

    await page.evaluate(() => window.__cadPickerFixture.resetMetrics());
    await page.locator('[data-test-open-via-pointerup="true"]').click();
    await dialogLocator.waitFor({ state: 'visible' });
    await page.waitForTimeout(120);
    assert.equal(await page.evaluate(() => window.__cadPickerFixture.dialogCloses), 0);
    // Esc 关闭
    await page.keyboard.press('Escape');
    await dialogLocator.waitFor({ state: 'detached' });

    // 从弹窗外按钮通过 click 打开，验证「暂不摆放」按钮关闭
    await page.evaluate(() => window.__cadPickerFixture.resetMetrics());
    await page.locator('[data-test-open-via-click="true"]').click();
    await dialogLocator.waitFor({ state: 'visible' });
    await page.waitForTimeout(100);
    assert.equal(await page.evaluate(() => window.__cadPickerFixture.dialogCloses), 0);
    await page.locator('[data-cad-picker-cancel-btn="true"]').click();
    await dialogLocator.waitFor({ state: 'detached' });

    // 验证 busy={true} 时外部遮罩点击与连续 3 次 Esc 均被阻断
    await page.evaluate(() => {
      window.__cadPickerFixture.resetMetrics();
      window.__cadPickerFixture.setBusy(true);
    });
    await page.locator('[data-test-open-via-click="true"]').click();
    await dialogLocator.waitFor({ state: 'visible' });
    await page.waitForTimeout(80);
    assert.equal(await dialogLocator.getAttribute('closedby'), 'none');
    await page.mouse.click(20, 400);
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(100);
    assert.equal(
      await dialogLocator.evaluate((el) => el.open),
      true,
      'busy={true} 时外部遮罩点击与连续多次 Esc 必须阻断关闭',
    );
    await page.evaluate(() => window.__cadPickerFixture.setBusy(false));
    await page.waitForFunction(
      () =>
        document
          .querySelector('[data-cad-region-model-picker-dialog="true"]')
          ?.getAttribute('closedby') !== 'none',
    );
    await page.locator('[aria-label="关闭模型选择弹窗"]').click();
    await dialogLocator.waitFor({ state: 'detached' });

    // 4. 键盘回车提交与主按钮禁用条件严格一致（含常驻复用首帧 loading 与搜索过滤可见性）：
    //    (a) 常驻挂载关闭后以异步加载重开 -> 同步首帧 loading=true 且 0 残留脏数据、0 提交
    await page.evaluate(() => {
      window.__cadPickerFixture.resetMetrics();
      window.__cadPickerFixture.setKeepMounted(true);
      window.__cadPickerFixture.deferAssetLoad = false;
    });
    await page.locator('[data-test-open-via-click="true"]').click();
    await dialogLocator.waitFor({ state: 'visible' });
    await page.waitForFunction(
      () => !document.querySelector('[data-cad-picker-submit-btn="true"]')?.disabled,
    );
    await page.locator('[aria-label="关闭模型选择弹窗"]').click();
    await dialogLocator.waitFor({ state: 'detached' });

    const keepMountedReopenState = await page.evaluate(() => {
      window.__cadPickerFixture.deferAssetLoad = true;
      window.__cadPickerFixture.openSync({
        regionBounds: {
          cadEntityId: 'cad_browser_test_1',
          drawingName: '测试厂房平面图',
          minX: 2,
          maxX: 16,
          minZ: 4,
          maxZ: 16,
          groundYMeters: 0,
          widthMeters: 14,
          depthMeters: 12,
          centerX: 9,
          centerZ: 10,
          label: '框选区域',
        },
        cadEntityId: 'cad_browser_test_1',
        drawingName: '测试厂房平面图',
        source: 'hud_button',
      });
      const btn = document.querySelector('[data-cad-picker-submit-btn="true"]');
      const form = document.querySelector('[data-cad-region-model-picker-dialog="true"] form');
      form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      return {
        disabled: Boolean(btn?.disabled),
        text: btn?.textContent ?? '',
        submissions: window.__cadPickerFixture.submissions.length,
      };
    });
    assert.equal(keepMountedReopenState.disabled, true, '常驻挂载重开首帧主按钮必须同步禁用');
    assert.match(keepMountedReopenState.text, /正在加载/);
    assert.equal(
      keepMountedReopenState.submissions,
      0,
      '常驻挂载重开首帧不得残留上一次模型目录并绕过 loading 提交',
    );

    //    (b) loading 期间：无补充要求 & 有补充要求按 Enter 均不得误提交
    const searchInput = dialogLocator.locator('input[type="search"]');
    await searchInput.focus();
    await page.keyboard.press('Enter');
    await page.waitForTimeout(50);
    assert.equal(await page.evaluate(() => window.__cadPickerFixture.submissions.length), 0);

    const noteInput = dialogLocator.locator('input[type="text"]');
    await noteInput.fill('请帮我放 2 台堆垛机');
    assert.equal(await page.locator('[data-cad-picker-chat-btn="true"]').isDisabled(), true);
    await noteInput.focus();
    await page.keyboard.press('Enter');
    await page.waitForTimeout(50);
    assert.equal(await page.evaluate(() => window.__cadPickerFixture.submissions.length), 0);

    //    (c) 释放加载 -> 搜索过滤出 0 项或隐藏当前已选模型时按 Enter 必须阻断，清空搜索后恢复可选并提交
    await noteInput.fill('');
    await page.evaluate(() => {
      window.__cadPickerFixture.deferAssetLoad = false;
      window.__cadPickerFixture.resolveDeferredAssets();
    });
    await page.waitForFunction(
      () => !document.querySelector('[data-cad-picker-submit-btn="true"]')?.disabled,
    );

    await searchInput.fill('不存在的模型关键字XYZ');
    assert.equal(
      await page.locator('[data-cad-picker-submit-btn="true"]').isDisabled(),
      true,
      '搜索结果为 0 项时主按钮必须禁用，不得提交隐藏的旧选中模型',
    );
    await searchInput.press('Enter');
    await page.waitForTimeout(60);
    assert.equal(
      await page.evaluate(() => window.__cadPickerFixture.submissions.length),
      0,
      '搜索结果为 0 项时在搜索框按 Enter 不得误提交隐藏模型',
    );

    await searchInput.fill('堆垛机');
    assert.equal(
      await page.locator('[data-cad-picker-submit-btn="true"]').isDisabled(),
      true,
      '搜索过滤隐藏原已选模型「高位重型货架」后主按钮必须禁用，防止误提交未展示模型',
    );
    await searchInput.press('Enter');
    await page.waitForTimeout(60);
    assert.equal(await page.evaluate(() => window.__cadPickerFixture.submissions.length), 0);

    await searchInput.fill('');
    assert.equal(
      await page.locator('[data-cad-picker-submit-btn="true"]').isDisabled(),
      false,
      '清空搜索关键词后，原已选模型重新可见并自动恢复主按钮可用态',
    );

    //    (d) 加载完成后切 auto_recommend 空白选区无补充要求按 Enter 不得派发 0 项请求；输入补充要求后按 Enter 走对话
    await page.locator('[data-cad-picker-mode="auto_recommend"]').click();
    assert.equal(await page.locator('[data-cad-picker-submit-btn="true"]').isDisabled(), true);
    await noteInput.focus();
    await page.keyboard.press('Enter');
    await page.waitForTimeout(60);
    assert.equal(await page.evaluate(() => window.__cadPickerFixture.submissions.length), 0);
    await dialogLocator.locator('form').evaluate((form) => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    assert.equal(await page.evaluate(() => window.__cadPickerFixture.submissions.length), 0);

    await noteInput.fill('请沿东侧放 2 台双立柱堆垛机');
    assert.equal(await page.locator('[data-cad-picker-submit-btn="true"]').isDisabled(), true);
    assert.equal(await page.locator('[data-cad-picker-chat-btn="true"]').isDisabled(), false);
    await noteInput.focus();
    await page.keyboard.press('Enter');
    await dialogLocator.waitFor({ state: 'detached' });

    const chatSubmissions = await page.evaluate(() => window.__cadPickerFixture.submissions);
    assert.equal(chatSubmissions.length, 1);
    assert.equal(chatSubmissions[0].mode, 'auto_recommend');
    assert.equal(chatSubmissions[0].dispatchAsChat, true);
    assert.equal(chatSubmissions[0].customInstruction, '请沿东侧放 2 台双立柱堆垛机');

    //    (e) specific_model 加载完成后无补充要求按 Enter -> 正常直接预览提交
    await page.evaluate(() => {
      window.__cadPickerFixture.resetMetrics();
      window.__cadPickerFixture.setKeepMounted(false);
    });
    await page.locator('[data-test-open-via-click="true"]').click();
    await dialogLocator.waitFor({ state: 'visible' });
    await page.waitForFunction(
      () => !document.querySelector('[data-cad-picker-submit-btn="true"]')?.disabled,
    );
    await dialogLocator.locator('input[type="search"]').focus();
    await page.keyboard.press('Enter');
    await dialogLocator.waitFor({ state: 'detached' });

    const directSubmissions = await page.evaluate(() => window.__cadPickerFixture.submissions);
    assert.equal(directSubmissions.length, 1);
    assert.equal(directSubmissions[0].mode, 'specific_model');
    assert.equal(directSubmissions[0].dispatchAsChat, undefined);
    assert.ok(directSubmissions[0].preferredAssetPath);

    await page.close();

    // =========================================================================
    // Suite B：模拟不支持原生 HTMLDialogElement.prototype.closedBy 的回退路径
    // =========================================================================
    const fallbackPage = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    fallbackPage.setDefaultTimeout(10000);
    fallbackPage.on('pageerror', (err) => pageErrors.push(`[fallback] ${err.message}`));
    await fallbackPage.addInitScript(() => {
      delete HTMLDialogElement.prototype.closedBy;
    });

    await fallbackPage.goto(fixture.url, { waitUntil: 'load' });
    await fallbackPage.waitForFunction(() => Boolean(window.__cadPickerFixture));
    assert.equal(
      await fallbackPage.evaluate(() => 'closedBy' in HTMLDialogElement.prototype),
      false,
      '回退测试页必须移除 HTMLDialogElement.prototype.closedBy 以命中回退轻退分支',
    );

    const fbDialog = fallbackPage.locator('[data-cad-region-model-picker-dialog="true"]');

    // B1. 回退路径：靠边拖拽松手稳定保持打开 -> 右键点遮罩不关闭 -> 弹窗内按住拖出到遮罩松手不关闭 -> 左键点遮罩一次轻退
    await fallbackPage.evaluate(() => {
      window.__cadPickerFixture.resetMetrics();
      window.__cadPickerFixture.startSelection();
    });
    await fallbackPage.waitForFunction(
      () => document.querySelector('[data-test-cad-canvas="true"]')?.style.cursor === 'crosshair',
    );
    await fallbackPage.mouse.move(dragStart.x, dragStart.y);
    await fallbackPage.mouse.down();
    await fallbackPage.mouse.move(dragEnd.x, dragEnd.y, { steps: 8 });
    await fallbackPage.mouse.up();
    await fbDialog.waitFor({ state: 'visible' });
    await fallbackPage.waitForTimeout(150);
    assert.equal(await fallbackPage.evaluate(() => window.__cadPickerFixture.dialogCloses), 0);

    // 右键点遮罩不得关闭
    await fallbackPage.mouse.click(20, 400, { button: 'right' });
    await fallbackPage.waitForTimeout(60);
    assert.equal(await fbDialog.evaluate((el) => el.open), true, '回退路径右键点遮罩不得关闭弹窗');

    // 弹窗内部按下拖到外部遮罩松手不得关闭
    const fbBox = await fbDialog.boundingBox();
    assert.ok(fbBox);
    await fallbackPage.mouse.move(fbBox.x + 80, fbBox.y + 80);
    await fallbackPage.mouse.down();
    await fallbackPage.mouse.move(20, 400, { steps: 4 });
    await fallbackPage.mouse.up();
    await fallbackPage.waitForTimeout(60);
    assert.equal(await fbDialog.evaluate((el) => el.open), true, '弹窗内部按下拖至外部松手不得关闭');

    // 外部遮罩按下拖入弹窗内部松手不得关闭
    await fallbackPage.mouse.move(20, 400);
    await fallbackPage.mouse.down();
    await fallbackPage.mouse.move(fbBox.x + 80, fbBox.y + 80, { steps: 4 });
    await fallbackPage.mouse.up();
    await fallbackPage.waitForTimeout(60);
    assert.equal(await fbDialog.evaluate((el) => el.open), true, '外部按下拖入弹窗内部松手不得关闭');

    // 左键点外部遮罩一次轻退关闭
    await fallbackPage.mouse.click(20, 400);
    await fbDialog.waitFor({ state: 'detached' });
    assert.equal(await fallbackPage.evaluate(() => window.__cadPickerFixture.dialogCloses), 1);

    // B2. 回退路径：pointerdown 同步打开并长按 80ms 外部松手不闪退 -> 随后外部轻退正常关闭
    await fallbackPage.evaluate(() => {
      window.__cadPickerFixture.resetMetrics();
      window.__cadPickerFixture.clearSelection();
    });
    const fbPdBox = await fallbackPage.locator('[data-test-open-via-pointerdown="true"]').boundingBox();
    assert.ok(fbPdBox);
    await fallbackPage.mouse.move(fbPdBox.x + 12, fbPdBox.y + 10);
    await fallbackPage.mouse.down();
    await fallbackPage.waitForTimeout(80);
    await fallbackPage.mouse.up();
    await fbDialog.waitFor({ state: 'visible' });
    await fallbackPage.waitForTimeout(80);
    assert.equal(await fallbackPage.evaluate(() => window.__cadPickerFixture.dialogCloses), 0);
    await fallbackPage.mouse.click(20, 400);
    await fbDialog.waitFor({ state: 'detached' });

    // B3. 回退路径：busy={true} 时外部左键点击不关闭，且即使底层强制触发 dialog.close() 也会立即恢复打开不回调 onClose
    await fallbackPage.evaluate(() => {
      window.__cadPickerFixture.resetMetrics();
      window.__cadPickerFixture.setBusy(true);
    });
    await fallbackPage.locator('[data-test-open-via-click="true"]').click();
    await fbDialog.waitFor({ state: 'visible' });
    await fallbackPage.mouse.click(20, 400);
    await fallbackPage.evaluate(() => {
      const el = document.querySelector('[data-cad-region-model-picker-dialog="true"]');
      el?.close();
    });
    await fallbackPage.waitForTimeout(80);
    assert.equal(await fbDialog.evaluate((el) => el.open), true, 'busy={true} 时强制关闭也应恢复打开态');
    assert.equal(await fallbackPage.evaluate(() => window.__cadPickerFixture.dialogCloses), 0);

    await fallbackPage.close();
    assert.deepEqual(pageErrors, [], '真实 Chrome 原生与回退交互过程不得出现未捕获页面异常');
  } catch (error) {
    if (pageErrors.length > 0 && error instanceof Error) {
      error.message += `\n浏览器错误：${pageErrors.join(' | ')}`;
    }
    throw error;
  } finally {
    await browser?.close();
    await fixture.dispose();
  }
});
