import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import {
  AssetContainer,
  MeshBuilder,
  NullEngine,
  RawTexture,
  Scene,
  Skeleton,
  StandardMaterial,
  VertexBuffer,
} from '@babylonjs/core';

import {
  estimateGeometryVramBytes,
  estimateTextureVramBytes,
} from '../../src/runtime/assets/vramBudgetEstimator.ts';
import {
  VramBudgetLedger,
  type VramPressureEvent,
} from '../../src/runtime/assets/vramBudgetLedger.ts';
import { EnvironmentAssetContainerCache } from '../../src/runtime/babylon/environmentAssetContainerCache.ts';
import { trimReadonlyViewerStaticCpuBuffers } from '../../src/player/viewerReadonlyMemoryTrim.ts';

function createBoxContainer(scene: Scene, name: string): AssetContainer {
  const container = new AssetContainer(scene);
  const mesh = MeshBuilder.CreateBox(name, { width: 4, height: 2, depth: 3 }, scene);
  const material = new StandardMaterial(`${name}-material`, scene);
  mesh.material = material;
  scene.removeMesh(mesh);
  scene.removeMaterial(material);
  container.meshes.push(mesh);
  container.materials.push(material);
  container.rootNodes.push(mesh);
  if (mesh.geometry) container.geometries.push(mesh.geometry);
  return container;
}

test('estimateTextureVramBytes 区分压缩与未压缩格式、Mipmap 及 CubeMap', () => {
  const etc1sNoMip = estimateTextureVramBytes({ width: 1024, height: 1024, format: 'etc1s', hasMipmaps: false });
  const ktx2NoMip = estimateTextureVramBytes({ width: 1024, height: 1024, format: 'uastc', hasMipmaps: false });
  const rgba8NoMip = estimateTextureVramBytes({ width: 1024, height: 1024, format: 'rgba8', hasMipmaps: false });
  const rgba16fNoMip = estimateTextureVramBytes({ width: 1024, height: 1024, format: 'rgba16f', hasMipmaps: false });
  const rgba8WithMip = estimateTextureVramBytes({ width: 1024, height: 1024, format: 'rgba8', hasMipmaps: true });
  const cubeRgba16f = estimateTextureVramBytes({
    width: 256,
    height: 256,
    format: 'rgba16f',
    isCube: true,
    hasMipmaps: false,
  });

  assert.equal(etc1sNoMip, 524_288);
  assert.equal(ktx2NoMip, 1_048_576);
  assert.equal(rgba8NoMip, 4_194_304);
  assert.equal(rgba16fNoMip, 8_388_608);
  assert.equal(rgba8WithMip, Math.ceil(rgba8NoMip * 1.333));
  assert.equal(cubeRgba16f, 256 * 256 * 8 * 6);
  assert.equal(estimateTextureVramBytes({ width: 0, height: 512, format: 'rgba8' }), 0);
  assert.equal(estimateTextureVramBytes({ width: -16, height: 512, format: 'rgba8' }), 0);
});

test('estimateGeometryVramBytes 支持统计输入与清空 CPU 缓存后的 Babylon Mesh', () => {
  const statsBytes = estimateGeometryVramBytes({
    vertexCount: 1000,
    indexCount: 3000,
    bytesPerVertex: 32,
    thinInstanceCount: 10,
  });
  assert.equal(statsBytes, 1000 * 32 + 3000 * 2 + 10 * 64);

  const engine = new NullEngine();
  const scene = new Scene(engine);
  try {
    const box = MeshBuilder.CreateBox('vram-box', { size: 2 }, scene);
    const beforeClear = estimateGeometryVramBytes(box);
    assert.ok(beforeClear > 0);

    box.geometry?.clearCachedData();
    const afterClear = estimateGeometryVramBytes(box);
    assert.ok(afterClear > 0, '清空 CPU 顶点副本后仍应按步长和索引数估算 GPU 缓冲');
  } finally {
    scene.dispose();
    engine.dispose();
  }
});

test('VramBudgetLedger 幂等记账、引用计数、分类占比及超限回调防重入', () => {
  let now = 1000;
  const ledger = new VramBudgetLedger({
    softLimitBytes: 1000,
    hardLimitBytes: 1500,
    now: () => now,
  });
  const events: VramPressureEvent[] = [];
  const unsubscribe = ledger.onPressure((event) => {
    events.push(event);
    // 回调内部释放空闲条目不应触发重入异常。
    ledger.remove('idle-temp');
  });

  ledger.record({ resourceKey: 'idle-temp', category: 'environment', bytes: 400, referenceCount: 0 });
  ledger.record({ resourceKey: 'tex:albedo', category: 'texture', bytes: 300, referenceCount: 1 });
  // 同 key 幂等更新不重复增加条目，保留引用计数。
  ledger.record({ resourceKey: 'tex:albedo', category: 'texture', bytes: 350 });
  assert.equal(ledger.getEntry('tex:albedo')?.referenceCount, 1);

  let snapshot = ledger.getSnapshot();
  assert.equal(snapshot.totalBytes, 750);
  assert.equal(snapshot.activeBytes, 350);
  assert.equal(snapshot.idleBytes, 400);
  assert.equal(snapshot.pressureLevel, 'normal');
  assert.equal(events.length, 0);

  now = 2000;
  // 新增 400 字节后总量 1150 >= 1000 软上限，触发 warning 并自动回收 idle-temp。
  ledger.record({ resourceKey: 'geo:factory', category: 'geometry', bytes: 400, referenceCount: 1 });
  assert.equal(events.length, 1);
  assert.equal(events[0].level, 'warning');
  assert.equal(events[0].excessSoftBytes, 150);
  assert.equal(ledger.getEntry('idle-temp'), null);

  snapshot = ledger.getSnapshot();
  assert.equal(snapshot.totalBytes, 750);
  assert.equal(snapshot.pressureLevel, 'normal');
  assert.equal(snapshot.byCategory.texture.bytes, 350);
  assert.equal(snapshot.byCategory.geometry.bytes, 400);

  // 引用计数 retain / release 行为。
  assert.equal(ledger.retain('tex:albedo'), 2);
  assert.equal(ledger.release('tex:albedo'), 1);
  assert.equal(ledger.release('tex:albedo', { removeWhenZero: false }), 0);
  assert.equal(ledger.getEntry('tex:albedo')?.referenceCount, 0);
  assert.equal(ledger.release('tex:albedo'), 0);
  assert.equal(ledger.getEntry('tex:albedo'), null);

  // 超过硬上限进入 critical。
  ledger.record({ resourceKey: 'env:giant', category: 'environment', bytes: 1200, referenceCount: 1 });
  snapshot = ledger.getSnapshot();
  assert.equal(snapshot.pressureLevel, 'critical');
  assert.equal(snapshot.exceedsHardLimit, true);
  assert.equal(events.length, 2);
  assert.equal(events[1].level, 'critical');

  unsubscribe();
  ledger.record({ resourceKey: 'env:extra', category: 'environment', bytes: 500, referenceCount: 1 });
  assert.equal(events.length, 2, '取消订阅后不再收到压力通知');
  ledger.dispose();
});

test('EnvironmentAssetContainerCache 按 LRU 淘汰空闲源，严守 R6 referenceCount === 0 租约并联动 VRAM 账本', async () => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const ledger = new VramBudgetLedger({ softLimitBytes: 250, hardLimitBytes: 300 });
  const sourceMeshes = new Map<string, AssetContainer['meshes'][number]>();
  const loadCounts = new Map<string, number>();

  const cache = new EnvironmentAssetContainerCache({
    maxIdleEntries: 2,
    maxIdleBytes: 250,
    vramLedger: ledger,
    estimateContainerBytes: () => 100,
  });

  const acquire = (key: string) => cache.acquireWorkingContainer({
    cacheKey: key,
    scene,
    loadSource: async () => {
      loadCounts.set(key, (loadCounts.get(key) ?? 0) + 1);
      const container = createBoxContainer(scene, key);
      sourceMeshes.set(key, container.meshes[0]);
      return container;
    },
  });

  try {
    // 1. 正在被使用的源容器（referenceCount > 0）绝对不会被预算淘汰或手动淘汰。
    const activeA = await acquire('env-a');
    const activeB = await acquire('env-b');
    const activeC = await acquire('env-c');
    assert.equal(cache.getMetrics().activeEntries, 3);
    assert.equal(cache.getMetrics().idleEntries, 0);

    const noopEviction = cache.evictIdleToBudget({
      maxIdleEntries: 0,
      maxIdleBytes: 0,
      targetBytesToFree: 10_000,
    });
    assert.equal(noopEviction.evictedCount, 0);
    assert.equal(sourceMeshes.get('env-a')!.isDisposed(), false);
    assert.equal(sourceMeshes.get('env-b')!.isDisposed(), false);
    assert.equal(sourceMeshes.get('env-c')!.isDisposed(), false);

    // 2. 释放 A 和 B 进入空闲队列（顺序：A 先于 B）。再次借用并归还 A，使 B 成为最久未用。
    activeA.dispose();
    activeB.dispose();
    const touchedA = await acquire('env-a');
    assert.equal(loadCounts.get('env-a'), 1);
    touchedA.dispose();

    // 3. 归还 C 后总空闲条目 = 3（B -> A -> C），超过 maxIdleEntries=2 且 300B > maxIdleBytes=250B，
    // 应按 LRU 仅淘汰最久未用的 B，保留 A 和 C。
    activeC.dispose();
    assert.equal(sourceMeshes.get('env-b')!.isDisposed(), true, '最久未用的空闲 B 应被淘汰');
    assert.equal(sourceMeshes.get('env-a')!.isDisposed(), false, '近期访问的 A 应保留');
    assert.equal(sourceMeshes.get('env-c')!.isDisposed(), false, '最新归还的 C 应保留');
    assert.equal(cache.getMetrics().evictedCount, 1);
    assert.equal(cache.getMetrics().evictedBytes, 100);
    assert.equal(cache.getMetrics().idleEntries, 2);
    assert.equal(ledger.getSnapshot().totalBytes, 200);

    // 4. 外部业务模型使 VRAM 账本越过 250B 软上限，自动触发回调淘汰最久空闲源 A，且绝不碰活跃源 C。
    const activeC2 = await acquire('env-c');
    ledger.record({ resourceKey: 'model:heavy', category: 'model', bytes: 120, referenceCount: 1 });
    assert.equal(sourceMeshes.get('env-a')!.isDisposed(), true, 'VRAM 压力应淘汰空闲 A');
    assert.equal(sourceMeshes.get('env-c')!.isDisposed(), false, '活跃 C 必须受 R6 保护');

    // 5. cache.dispose() 在活跃工作副本释放前不提前销毁源容器，待最后一个工作副本 dispose 后再释放。
    cache.dispose();
    assert.equal(sourceMeshes.get('env-c')!.isDisposed(), false);
    activeC2.dispose();
    assert.equal(sourceMeshes.get('env-c')!.isDisposed(), true);
  } finally {
    cache.dispose();
    ledger.dispose();
    scene.dispose();
    engine.dispose();
  }
});

test('Electron GPU 进程监控 IPC 校验可信主页面、KB->Bytes 转换、缺失字段兼容与 1s 限流缓存', async () => {
  const [trustedSource, gpuIpcSource, mainSource, preloadCtsSource, preloadTsSource] = await Promise.all([
    readFile(new URL('../../electron/ipc/trustedEditorIpc.ts', import.meta.url), 'utf8'),
    readFile(new URL('../../electron/ipc/gpuProcessMemoryIpc.ts', import.meta.url), 'utf8'),
    readFile(new URL('../../electron/main.ts', import.meta.url), 'utf8'),
    readFile(new URL('../../electron/preload.cts', import.meta.url), 'utf8'),
    readFile(new URL('../../electron/preload.ts', import.meta.url), 'utf8'),
  ]);

  // 确认 main.ts 注册了 registerGpuProcessMemoryIpc 且保留了 P0-4 改动。
  assert.match(mainSource, /registerGpuProcessMemoryIpc\(\);/);
  assert.match(mainSource, /X-Zending-Model-Script-Source-Verified/);

  // 确认 preload.cts 与 preload.ts 均受控暴露 getGpuProcessMemoryMetrics。
  for (const [label, source] of [['preload.cts', preloadCtsSource], ['preload.ts', preloadTsSource]] as const) {
    const compiled = ts.transpileModule(source, {
      fileName: label,
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
    }).outputText;
    let exposedApi: Record<string, (...args: unknown[]) => unknown> | undefined;
    const calls: Array<{ channel: string }> = [];
    runInNewContext(compiled, {
      exports: {},
      queueMicrotask,
      URL,
      process: { isMainFrame: true, argv: ['--editor-entry-url=' + encodeURIComponent('http://127.0.0.1:3000/')] },
      location: { href: 'http://127.0.0.1:3000/' },
      require: (name: string) => {
        assert.equal(name, 'electron');
        return {
          contextBridge: { exposeInMainWorld: (_name: string, value: Record<string, (...args: unknown[]) => unknown>) => { exposedApi = value; } },
          ipcRenderer: {
            invoke: (channel: string) => { calls.push({ channel }); return Promise.resolve({ available: true }); },
            on: () => undefined,
            removeListener: () => undefined,
          },
        };
      },
    });
    assert.ok(exposedApi && typeof exposedApi.getGpuProcessMemoryMetrics === 'function', `${label} 应暴露 getGpuProcessMemoryMetrics`);
    await exposedApi.getGpuProcessMemoryMetrics();
    assert.deepEqual(calls, [{ channel: 'system:get-gpu-process-memory' }]);
  }

  // 在沙箱内联调真实 trustedEditorIpc + gpuProcessMemoryIpc。
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
  const ipcMain = {
    handle: (channel: string, handler: (event: unknown, ...args: unknown[]) => unknown) => {
      handlers.set(channel, handler);
    },
    removeHandler: (channel: string) => {
      handlers.delete(channel);
    },
  };
  let appMetricCalls = 0;
  let nowMs = 10_000;
  const mockMetrics = [
    { pid: 100, type: 'Browser', memory: { workingSetSize: 1024, peakWorkingSetSize: 2048 } },
    { pid: 200, type: 'Tab', memory: { workingSetSize: 4096, peakWorkingSetSize: 8192 } },
    { pid: 300, type: 'GPU', memory: { workingSetSize: 2048, peakWorkingSetSize: 3072, privateBytes: 1536 } },
    { pid: 301, type: 'GPU', memory: { workingSetSize: 512 } },
  ];
  const mockElectron = {
    ipcMain,
    app: {
      getAppMetrics: () => {
        appMetricCalls += 1;
        return mockMetrics;
      },
    },
  };

  const trustedExports: Record<string, unknown> = {};
  const trustedJs = ts.transpileModule(trustedSource, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  runInNewContext(trustedJs, {
    exports: trustedExports,
    URL,
    require: (name: string) => {
      assert.equal(name, 'electron');
      return mockElectron;
    },
  });

  const gpuExports: Record<string, unknown> = {};
  const gpuJs = ts.transpileModule(gpuIpcSource, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  runInNewContext(gpuJs, {
    exports: gpuExports,
    require: (name: string) => {
      if (name === 'electron') return mockElectron;
      if (name === './trustedEditorIpc.js') return trustedExports;
      throw new Error(`Unexpected require: ${name}`);
    },
  });

  const registerGpuProcessMemoryIpc = gpuExports.registerGpuProcessMemoryIpc as (opts?: { now?: () => number }) => void;
  registerGpuProcessMemoryIpc({ now: () => nowMs });

  const handler = handlers.get('system:get-gpu-process-memory');
  assert.ok(handler, '应注册 system:get-gpu-process-memory IPC 通道');

  const frame = { url: 'http://127.0.0.1:3000/' };
  const sender = { mainFrame: frame, isDestroyed: () => false, getURL: () => frame.url };
  const windowMock = { webContents: sender, isDestroyed: () => false };
  (trustedExports.trustEditorWindow as (w: unknown, url: string) => void)(windowMock, frame.url);

  // 非受信任来源必须拒绝。
  assert.throws(
    () => handler({ sender, senderFrame: { url: 'https://evil.example/' } }),
    /可信编辑器主页面/,
  );

  // 受信任来源正常返回 KB->Bytes 转换后的 GPU 聚合指标。
  const first = handler({ sender, senderFrame: frame }) as {
    available: boolean;
    cached: boolean;
    gpuProcessCount: number;
    gpu: { workingSetBytes: number; peakWorkingSetBytes: number | null; privateBytes: number | null; processes: Array<{ pid: number; privateBytes: number | null }> };
    summary: { totalWorkingSetBytes: number; mainWorkingSetBytes: number; rendererWorkingSetBytes: number; gpuWorkingSetBytes: number; processCount: number };
  };
  assert.equal(first.available, true);
  assert.equal(first.cached, false);
  assert.equal(first.gpuProcessCount, 2);
  assert.equal(first.gpu.workingSetBytes, (2048 + 512) * 1024);
  assert.equal(first.gpu.peakWorkingSetBytes, 3072 * 1024);
  assert.equal(first.gpu.privateBytes, 1536 * 1024);
  assert.equal(first.gpu.processes[1].privateBytes, null);
  assert.equal(first.summary.mainWorkingSetBytes, 1024 * 1024);
  assert.equal(first.summary.rendererWorkingSetBytes, 4096 * 1024);
  assert.equal(first.summary.gpuWorkingSetBytes, 2560 * 1024);
  assert.equal(first.summary.totalWorkingSetBytes, (1024 + 4096 + 2048 + 512) * 1024);
  assert.equal(appMetricCalls, 1);

  // 1 秒内高频调用命中限流缓存，且外部修改返回值不污染内部缓存。
  first.gpu.workingSetBytes = 0;
  nowMs += 500;
  const second = handler({ sender, senderFrame: frame }) as typeof first;
  assert.equal(second.cached, true);
  assert.equal(second.gpu.workingSetBytes, (2048 + 512) * 1024);
  assert.equal(appMetricCalls, 1);

  // 超过 1 秒重新采集。
  nowMs += 600;
  const third = handler({ sender, senderFrame: frame }) as typeof first;
  assert.equal(third.cached, false);
  assert.equal(appMetricCalls, 2);
});

test('trimReadonlyViewerStaticCpuBuffers 仅清理只读静态非拾取环境壳体，保护可拾取/共享/形变网格且编辑器绝不调用', async () => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  try {
    // 1. 合格的只读静态环境壳体网格。
    const staticShell = MeshBuilder.CreateBox('env-shell', { size: 5 }, scene);
    staticShell.isPickable = false;
    staticShell.checkCollisions = false;
    staticShell.metadata = { editorEnvironmentMesh: true };

    // 2. 可拾取业务设备网格（绝对不能清）。
    const pickableDevice = MeshBuilder.CreateBox('device-motor', { size: 2 }, scene);
    pickableDevice.isPickable = true;
    pickableDevice.metadata = { editorEntityId: 'entity-1' };

    // 3. 形变环境网格（绝对不能清）。
    const riggedEnv = MeshBuilder.CreateBox('env-rigged', { size: 2 }, scene);
    riggedEnv.isPickable = false;
    riggedEnv.metadata = { editorEnvironmentMesh: true };
    riggedEnv.skeleton = new Skeleton('sk', 'sk', scene);

    // 4. 共享几何：静态环境壳体与可拾取网格共享同一 Geometry，整份 Geometry 必须保留。
    const sharedEnv = MeshBuilder.CreateBox('env-shared', { size: 3 }, scene);
    sharedEnv.isPickable = false;
    sharedEnv.metadata = { editorEnvironmentMesh: true };
    const sharedPickable = sharedEnv.clone('pickable-shared');
    assert.ok(sharedPickable);
    sharedPickable.isPickable = true;
    sharedPickable.metadata = { editorEntityId: 'entity-shared' };

    // 附带一个带 CPU _buffer 的纹理测试可选 cleanCachedTextureBuffer。
    const rawTex = RawTexture.CreateRGBATexture(new Uint8Array(16), 2, 2, scene);
    (rawTex as unknown as { _buffer?: Uint8Array })._buffer = new Uint8Array(64);

    // 非只读上下文必须跳过。
    const skippedNonReadonly = trimReadonlyViewerStaticCpuBuffers(scene, { readonlyViewer: false });
    assert.equal(skippedNonReadonly.applied, false);
    assert.equal(skippedNonReadonly.skippedReason, 'non-readonly-context');
    assert.ok(staticShell.getVerticesData(VertexBuffer.PositionKind)?.length);

    // 显式保留环境顶点（如开场回放/手动漫游）时跳过顶点释放。
    const skippedPreserved = trimReadonlyViewerStaticCpuBuffers(scene, {
      readonlyViewer: true,
      preserveEnvironmentVertexData: true,
      preserveVertexDataReason: 'opening-replay',
    });
    assert.equal(skippedPreserved.applied, false);
    assert.equal(skippedPreserved.skippedReason, 'opening-replay');
    assert.ok(staticShell.getVerticesData(VertexBuffer.PositionKind)?.length);

    // 正常只读 Viewer 执行释放。
    const trimmed = trimReadonlyViewerStaticCpuBuffers(scene, {
      readonlyViewer: true,
      cleanCachedTextureBuffer: true,
    });
    assert.equal(trimmed.applied, true);
    assert.equal(trimmed.trimmedMeshCount, 1);
    assert.equal(trimmed.trimmedGeometryCount, 1);
    assert.equal(trimmed.skippedSharedGeometryCount, 1);
    assert.ok(trimmed.estimatedFreedVertexBytes > 0);
    assert.equal(trimmed.textureBufferCleaned, true);
    assert.equal(trimmed.clearedTextureBufferCount, 1);
    assert.equal(trimmed.estimatedFreedTextureBufferBytes, 64);

    // 验证静态壳体 CPU 数据已清空而拓扑计数保留，其余网格 CPU 数据完好无损。
    assert.equal(staticShell.getVerticesData(VertexBuffer.PositionKind), null);
    assert.ok(staticShell.getTotalVertices() > 0);
    assert.ok(staticShell.getTotalIndices() > 0);
    assert.ok(pickableDevice.getVerticesData(VertexBuffer.PositionKind)?.length);
    assert.ok(riggedEnv.getVerticesData(VertexBuffer.PositionKind)?.length);
    assert.ok(sharedPickable.getVerticesData(VertexBuffer.PositionKind)?.length);
    assert.equal((rawTex as unknown as { _buffer?: unknown })._buffer, null);
  } finally {
    scene.dispose();
    engine.dispose();
  }

  // 静态红线 R8 检查：编辑器核心视口面板绝不能引入只读内存裁剪或清缓存调用。
  const sceneViewSource = await readFile(
    new URL('../../src/editor/panels/SceneViewPanel.tsx', import.meta.url),
    'utf8',
  );
  assert.equal(sceneViewSource.includes('clearCachedVertexData'), false);
  assert.equal(sceneViewSource.includes('cleanCachedTextureBuffer'), false);
  assert.equal(sceneViewSource.includes('trimReadonlyViewerStaticCpuBuffers'), false);
});

test('SceneRuntime 透出 VRAM 账本诊断、环境缓存淘汰且非 Electron 环境优雅返回 null', async () => {
  const root = new URL('../../', import.meta.url);
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (specifier.startsWith('@babylonjs/') && !/\.[cm]?js$/i.test(specifier)) {
        try {
          return next(`${specifier}.js`, context);
        } catch {
          return next(specifier, context);
        }
      }
      if (specifier.startsWith('.') && context.parentURL?.startsWith(root.href)) {
        const candidate = new URL(specifier, context.parentURL);
        if (!existsSync(candidate) && existsSync(new URL(candidate.href + '.ts'))) {
          return next(candidate.href + '.ts', context);
        }
        if (
          !existsSync(candidate)
          && candidate.href.endsWith('.js')
          && existsSync(new URL(candidate.href.replace(/\.js$/, '.ts')))
        ) {
          return next(candidate.href.replace(/\.js$/, '.ts'), context);
        }
      }
      return next(specifier, context);
    },
    load(url, context, next) {
      if (/\.(png|jpg|jpeg|svg|webp|ktx2|bin|glb|gltf|wasm|css|hdr|exr|env|txt)(\?.*)?$/i.test(url)) {
        return { format: 'module', shortCircuit: true, source: 'export default ' + JSON.stringify(url) };
      }
      if (url.startsWith(root.href) && url.endsWith('.ts')) {
        return {
          format: 'module',
          shortCircuit: true,
          source: ts.transpileModule(readFileSync(new URL(url), 'utf8'), {
            compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
          }).outputText,
        };
      }
      return next(url, context);
    },
  });

  try {
    const { SceneRuntime: SceneRuntimeCtor } = await import('../../src/runtime/babylon/SceneRuntime.ts');
    const engine = new NullEngine();
    const scene = new Scene(engine);
    const runtime = new SceneRuntimeCtor(scene);
    try {
    const mesh = MeshBuilder.CreateBox('runtime-box', { size: 2 }, scene);
    assert.ok(mesh.getTotalVertices() > 0);

    const synced = runtime.syncVramBudgetFromScene();
    assert.ok(synced.totalBytes > 0);
    assert.equal(synced.pressureLevel, 'normal');

    runtime.setVramBudgetLimits({ softLimitBytes: 16, hardLimitBytes: 32 });
    const pressured = runtime.getVramBudgetSnapshot();
    assert.equal(pressured.pressureLevel, 'critical');
    assert.equal(pressured.exceedsHardLimit, true);

    const optMetrics = runtime.getLargeSceneOptimizationMetrics();
    assert.equal(optMetrics.vramBudget.totalBytes, pressured.totalBytes);
    assert.equal(optMetrics.environmentCache.maxIdleEntries, 3);
    // 验证全部 P1 统一薄透出接口严格保持默认关闭，不改变旧场景默认行为。
    assert.equal(runtime.isStaticDeviceDtxBatchingEnabled(), false);
    assert.equal(runtime.getStaticDeviceDtxBatchController(), null);
    assert.equal(optMetrics.staticDeviceDtx.registeredFrameObserverCount, 0);
    assert.equal(optMetrics.clusteredLighting.enabled, false);
    assert.equal(optMetrics.clusteredLighting.minLightThreshold, 8);
    assert.equal(await runtime.setClusteredLightingEnabled(false), false);
    assert.equal(await runtime.syncClusteredLighting(), false);
    assert.equal(runtime.setWebGpuSnapshotRenderingMode('off'), false);
    assert.equal(optMetrics.webGpuSnapshotRendering.mode, 'off');
    assert.equal(optMetrics.webGpuSnapshotRendering.active, false);
    assert.equal(runtime.evaluateFrameGraphCompatibility().compatible, false);
    assert.deepEqual(await runtime.setExperimentalFrameGraphEnabled(false), { active: false, reasons: [] });
    assert.equal(optMetrics.frameGraph.enabled, false);
    assert.equal(runtime.isMeshBvhPickingEnabled(), false);
    assert.equal(optMetrics.meshBvhPicking.enabled, false);
    assert.equal(runtime.isSceneVariantWarmupEnabled(), false);
    assert.equal(runtime.getDynamicShadowRefreshInterval(), 1);
    assert.equal(optMetrics.dynamicShadowRefreshInterval, 1);
    assert.ok(runtime.getMaterialFragmentationDiagnostics());
    assert.ok(runtime.getSsaoQualityBudget());
    assert.ok(runtime.getGeneratedCargoLightingFastPathMetrics());

    // 验证静态设备 DTX 懒加载与薄开关可控切换且不抛错。
    runtime.setStaticDeviceDtxBatchingEnabled(true);
    assert.equal(runtime.isStaticDeviceDtxBatchingEnabled(), true);
    const loadedDtxController = await runtime.ensureStaticDeviceDtxBatchController();
    assert.ok(loadedDtxController);
    assert.equal(runtime.getStaticDeviceDtxBatchController(), loadedDtxController);
    assert.equal(loadedDtxController.isEnabled(), true);
    runtime.setStaticDeviceDtxBatchingEnabled(false);
    assert.equal(loadedDtxController.isEnabled(), false);

    runtime.setMeshBvhPickingEnabled(true, { minTriangles: 1024 });
    assert.equal(runtime.isMeshBvhPickingEnabled(), true);
    assert.equal(runtime.getMeshBvhPickingMetrics().minTriangles, 1024);

    runtime.setSceneVariantWarmupEnabled(true);
    assert.equal(runtime.isSceneVariantWarmupEnabled(), true);
    runtime.setSceneVariantWarmupEnabled(false);

    runtime.setDynamicShadowRefreshInterval(2);
    assert.equal(runtime.getDynamicShadowRefreshInterval(), 2);
    runtime.forceDynamicShadowRefresh();
    runtime.setDynamicShadowRefreshInterval(1);

    const eviction = runtime.evictIdleEnvironmentCache();
    assert.equal(eviction.evictedCount, 0);

    // Node / 非 Electron Web Viewer 环境下无 window.editorApi，必须优雅返回 null 不抛错。
    const gpuMetrics = await runtime.getGpuProcessMemoryMetrics();
    assert.equal(gpuMetrics, null);
    } finally {
      runtime.dispose();
      scene.dispose();
      engine.dispose();
    }
  } finally {
    hooks.deregister();
  }

  // 验证首屏拆包防回退：禁止静态值导入重型估算器与默认关闭控制器。
  const [ledgerSource, runtimeSource, playerSource] = await Promise.all([
    readFile(new URL('../../src/runtime/assets/vramBudgetLedger.ts', import.meta.url), 'utf8'),
    readFile(new URL('../../src/runtime/babylon/SceneRuntime.ts', import.meta.url), 'utf8'),
    readFile(new URL('../../src/player/PlayerApp.tsx', import.meta.url), 'utf8'),
  ]);
  assert.equal(/from\s+['"][^'"]*vramBudgetEstimator/.test(ledgerSource), false, 'vramBudgetLedger 不得静态导入或重导出 vramBudgetEstimator');
  assert.equal(/import\s+\{[^}]*\bStaticDeviceDataTextureBatchController\b/.test(runtimeSource), false);
  assert.equal(/import\s+\{[^}]*\bClusteredLightingController\b/.test(runtimeSource), false);
  assert.equal(/import\s+\{[^}]*\bSceneFrameGraphController\b/.test(runtimeSource), false);
  assert.equal(/import\s+\{[^}]*\bWebGpuSnapshotRenderingController\b/.test(runtimeSource), false);
  assert.equal(/import\s+\{[^}]*\bestimateSceneActiveVramBreakdown\b/.test(runtimeSource), false);
  assert.equal(/import\s+\{[^}]*\btrimReadonlyViewerStaticCpuBuffers\b/.test(playerSource), false);
});
