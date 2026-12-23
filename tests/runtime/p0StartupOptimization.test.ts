import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import test from 'node:test';
import ts from 'typescript';
import {
  Color3,
  DracoCompression,
  DracoDecoder,
  FreeCamera,
  MeshBuilder,
  MeshoptCompression,
  NullEngine,
  PBRMaterial,
  Scene,
  TransformNode,
  Vector3,
} from '@babylonjs/core';
import { precompileModelScript, precompileModelScriptBytes } from '../../electron/ipc/modelScriptCompiler.ts';
import { digestModelScriptText } from '../../electron/shared/modelScriptCompilation.ts';

const projectRoot = new URL('../../', import.meta.url);
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (/^@babylonjs\/(?:core|loaders)\//.test(specifier) && !specifier.endsWith('.js')) {
      return next(`${specifier}.js`, context);
    }
    if (
      specifier.startsWith('.')
      && context.parentURL?.startsWith(projectRoot.href)
      && !context.parentURL.includes('/node_modules/')
    ) {
      const candidate = new URL(specifier, context.parentURL);
      if (!existsSync(candidate) && existsSync(new URL(`${candidate.href}.ts`))) {
        return { url: new URL(`${candidate.href}.ts`).href, shortCircuit: true };
      }
      if (
        !existsSync(candidate)
        && candidate.href.endsWith('.js')
        && existsSync(new URL(candidate.href.replace(/\.js$/, '.ts')))
      ) {
        return { url: new URL(candidate.href.replace(/\.js$/, '.ts')).href, shortCircuit: true };
      }
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url.startsWith(projectRoot.href) && /\.(?:png|jpg|webp|svg|bin)(?:\?.*)?$/.test(url)) {
      return { format: 'module', shortCircuit: true, source: `export default ${JSON.stringify(url)};` };
    }
    if (url.startsWith(projectRoot.href) && url.endsWith('.ts') && !url.includes('/node_modules/')) {
      const raw = readFileSync(new URL(url), 'utf8').replaceAll(
        'import.meta.env',
        "({ DEV: false, BASE_URL: '/' })",
      );
      return {
        format: 'module',
        shortCircuit: true,
        source: ts.transpileModule(raw, {
          compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
        }).outputText,
      };
    }
    return next(url, context);
  },
});

let SceneRuntime: typeof import('../../src/runtime/babylon/SceneRuntime.ts').SceneRuntime;
let ExternalModelScriptRuntime: typeof import('../../src/runtime/babylon/ExternalModelScriptRuntime.ts').ExternalModelScriptRuntime;
let getExternalModelScriptLoadDiagnostics: typeof import('../../src/runtime/babylon/ExternalModelScriptRuntime.ts').getExternalModelScriptLoadDiagnostics;
let getScriptStartMaterialDirtyGuardMetrics: typeof import('../../src/runtime/babylon/ExternalModelScriptRuntime.ts').getScriptStartMaterialDirtyGuardMetrics;
let isScriptStartMaterialDirtyGuardEnabled: typeof import('../../src/runtime/babylon/ExternalModelScriptRuntime.ts').isScriptStartMaterialDirtyGuardEnabled;
let setSceneScriptStartMaterialDirtyGuardEnabled: typeof import('../../src/runtime/babylon/ExternalModelScriptRuntime.ts').setSceneScriptStartMaterialDirtyGuardEnabled;
let warmupLocalBabylonDecoders: typeof import('../../src/runtime/babylon/localDecoderConfiguration.ts').warmupLocalBabylonDecoders;
let warmupLocalMeshoptDecoder: typeof import('../../src/runtime/babylon/localDecoderConfiguration.ts').warmupLocalMeshoptDecoder;
let scheduleLocalBabylonDecoderWarmup: typeof import('../../src/runtime/babylon/localDecoderConfiguration.ts').scheduleLocalBabylonDecoderWarmup;
let getLocalBabylonDecoderWarmupState: typeof import('../../src/runtime/babylon/localDecoderConfiguration.ts').getLocalBabylonDecoderWarmupState;
let installPublishedAssetCache: typeof import('../../src/runtime/assets/runtimeAssetFetch.ts').installPublishedAssetCache;
let createEmptySceneDocument: typeof import('../../src/editor/model/SceneDocument.ts').createEmptySceneDocument;
let createModelGeneratorEntity: typeof import('../../src/editor/model/SceneDocument.ts').createModelGeneratorEntity;

try {
  ({ SceneRuntime } = await import('../../src/runtime/babylon/SceneRuntime.ts'));
  ({
    ExternalModelScriptRuntime,
    getExternalModelScriptLoadDiagnostics,
    getScriptStartMaterialDirtyGuardMetrics,
    isScriptStartMaterialDirtyGuardEnabled,
    setSceneScriptStartMaterialDirtyGuardEnabled,
  } = await import('../../src/runtime/babylon/ExternalModelScriptRuntime.ts'));
  ({
    warmupLocalBabylonDecoders,
    warmupLocalMeshoptDecoder,
    scheduleLocalBabylonDecoderWarmup,
    getLocalBabylonDecoderWarmupState,
  } = await import('../../src/runtime/babylon/localDecoderConfiguration.ts'));
  ({ installPublishedAssetCache } = await import('../../src/runtime/assets/runtimeAssetFetch.ts'));
  ({ createEmptySceneDocument, createModelGeneratorEntity } = await import('../../src/editor/model/SceneDocument.ts'));
} finally {
  hooks.deregister();
}

function createNullScene() {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  new FreeCamera('cam', new Vector3(0, 5, -10), scene);
  return {
    engine,
    scene,
    dispose() {
      scene.dispose();
      engine.dispose();
    },
  };
}

async function driveRenderUntilSettled(promise: Promise<void>, scene: Scene): Promise<void> {
  let settled = false;
  void promise.then(
    () => { settled = true; },
    () => { settled = true; },
  );
  const deadline = performance.now() + 5_000;
  while (!settled) {
    assert.ok(performance.now() < deadline, '等待首帧就绪超时');
    scene.render();
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
  await promise;
}

test('P0-4.1: Node 与 NullEngine 环境下本地解码器预热静默回退，不报错且不提前实例化 Draco/Meshopt', async () => {
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const previousDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  try {
    Reflect.deleteProperty(globalThis, 'window');
    Reflect.deleteProperty(globalThis, 'document');
    DracoDecoder.ResetDefault(true);
    DracoCompression.ResetDefault(true);

    await warmupLocalBabylonDecoders({ includeMeshopt: true });
    await warmupLocalMeshoptDecoder();
    const cancel = scheduleLocalBabylonDecoderWarmup({ includeMeshopt: true });
    cancel();

    const { scene, dispose } = createNullScene();
    try {
      const runtime = new SceneRuntime(scene);
      assert.equal((DracoDecoder as unknown as { _Default?: unknown })._Default, null);
      assert.equal((DracoCompression as unknown as { _Default?: unknown })._Default, null);
      assert.equal((MeshoptCompression as unknown as { _Default?: unknown })._Default, null);
      runtime.dispose();
    } finally {
      dispose();
    }
    const state = getLocalBabylonDecoderWarmupState();
    assert.equal(state.dracoWarmed, false);
    assert.equal(state.meshoptWarmed, false);
  } finally {
    if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow);
    else Reflect.deleteProperty(globalThis, 'window');
    if (previousDocument) Object.defineProperty(globalThis, 'document', previousDocument);
    else Reflect.deleteProperty(globalThis, 'document');
  }
});

test('P0-4.1: 浏览器环境下 Draco/Meshopt 预热幂等、支持失败重试恢复，schedule 可在 dispose 前取消', async (t) => {
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const previousDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const previousDracoDefault = Object.getOwnPropertyDescriptor(DracoDecoder, 'Default');
  const previousCompressionDefault = Object.getOwnPropertyDescriptor(DracoCompression, 'Default');
  const previousMeshoptDefault = Object.getOwnPropertyDescriptor(MeshoptCompression, 'Default');
  const previousMeshoptPrivate = Object.getOwnPropertyDescriptor(MeshoptCompression, '_Default');
  const warnings: unknown[][] = [];
  t.mock.method(console, 'warn', (...args: unknown[]) => { warnings.push(args); });

  let dracoCalls = 0;
  let dracoFailOnce = true;
  let meshoptCalls = 0;
  let meshoptFailOnce = true;
  let disposedMeshopt = 0;

  try {
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {
        location: new URL('https://viewer.example.test/scene/index.html'),
        addEventListener() {},
        removeEventListener() {},
      },
    });
    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      value: {
        head: {},
        addEventListener() {},
        removeEventListener() {},
      },
    });
    Object.defineProperty(DracoDecoder, 'Default', {
      configurable: true,
      get() {
        return {
          async whenReadyAsync() {
            dracoCalls += 1;
            if (dracoFailOnce) {
              dracoFailOnce = false;
              throw new Error('temporary draco wasm load error');
            }
          },
        };
      },
    });
    Object.defineProperty(DracoCompression, 'Default', {
      configurable: true,
      get() {
        throw new Error('不应触达 DracoCompression.Default');
      },
    });
    Object.defineProperty(MeshoptCompression, 'Default', {
      configurable: true,
      get() {
        meshoptCalls += 1;
        const fail = meshoptFailOnce;
        meshoptFailOnce = false;
        const fakeInstance = {
          _decoderModulePromise: fail
            ? Promise.reject(new Error('temporary meshopt load error'))
            : Promise.resolve(),
          dispose() {
            disposedMeshopt += 1;
          },
        };
        (MeshoptCompression as unknown as { _Default: unknown })._Default = fakeInstance;
        return fakeInstance;
      },
    });

    // 验证 SceneRuntime 对真实渲染引擎（非 NullEngine）自动调度预热并在 dispose 前可取消。
    const { engine: fakeCanvasEngine, scene: fakeCanvasScene, dispose: disposeFakeCanvas } = createNullScene();
    try {
      const fakeCanvas = {};
      fakeCanvasEngine.getRenderingCanvas = () => fakeCanvas as HTMLCanvasElement;
      Object.defineProperty(fakeCanvasEngine, 'constructor', {
        configurable: true,
        value: { name: 'Engine' },
      });
      const originalIdle = Object.getOwnPropertyDescriptor(globalThis, 'requestIdleCallback');
      const originalCancelIdle = Object.getOwnPropertyDescriptor(globalThis, 'cancelIdleCallback');
      const scheduledIdle: Array<{ handle: number; cancelled: boolean }> = [];
      try {
        Object.defineProperty(globalThis, 'requestIdleCallback', {
          configurable: true,
          value: () => {
            const entry = { handle: scheduledIdle.length + 1, cancelled: false };
            scheduledIdle.push(entry);
            return entry.handle;
          },
        });
        Object.defineProperty(globalThis, 'cancelIdleCallback', {
          configurable: true,
          value: (handle: number) => {
            const target = scheduledIdle.find((item) => item.handle === handle);
            if (target) target.cancelled = true;
          },
        });
        const nonNullRuntime = new SceneRuntime(fakeCanvasScene);
        assert.equal(scheduledIdle.length, 1, '非 NullEngine 构造应通过空闲空隙调度预热');
        assert.equal(scheduledIdle[0].cancelled, false);
        nonNullRuntime.dispose();
        assert.equal(scheduledIdle[0].cancelled, true, 'dispose 应取消尚未执行的预热调度');
      } finally {
        if (originalIdle) Object.defineProperty(globalThis, 'requestIdleCallback', originalIdle);
        else Reflect.deleteProperty(globalThis, 'requestIdleCallback');
        if (originalCancelIdle) Object.defineProperty(globalThis, 'cancelIdleCallback', originalCancelIdle);
        else Reflect.deleteProperty(globalThis, 'cancelIdleCallback');
      }
    } finally {
      disposeFakeCanvas();
    }

    // 取消尚未执行的异步调度，确保不会触发真实预热。
    const cancel = scheduleLocalBabylonDecoderWarmup({ includeMeshopt: true });
    cancel();
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(dracoCalls, 0);
    assert.equal(meshoptCalls, 0);

    // 首次失败静默降级并清理失败缓存，允许第二次成功。
    await warmupLocalBabylonDecoders({ includeMeshopt: true });
    assert.equal(dracoCalls, 1);
    assert.equal(meshoptCalls, 1);
    assert.equal(disposedMeshopt, 1);
    assert.equal((MeshoptCompression as unknown as { _Default: unknown })._Default, null);
    assert.equal(warnings.length, 2);

    // 二次预热成功且后续调用保持幂等。
    await warmupLocalBabylonDecoders({ includeMeshopt: true });
    await warmupLocalBabylonDecoders({ includeMeshopt: true });
    assert.equal(dracoCalls, 2);
    assert.equal(meshoptCalls, 2);
    const state = getLocalBabylonDecoderWarmupState();
    assert.equal(state.dracoWarmed, true);
    assert.equal(state.meshoptWarmed, true);
  } finally {
    if (previousDracoDefault) Object.defineProperty(DracoDecoder, 'Default', previousDracoDefault);
    if (previousCompressionDefault) Object.defineProperty(DracoCompression, 'Default', previousCompressionDefault);
    if (previousMeshoptDefault) Object.defineProperty(MeshoptCompression, 'Default', previousMeshoptDefault);
    if (previousMeshoptPrivate) Object.defineProperty(MeshoptCompression, '_Default', previousMeshoptPrivate);
    if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow);
    else Reflect.deleteProperty(globalThis, 'window');
    if (previousDocument) Object.defineProperty(globalThis, 'document', previousDocument);
    else Reflect.deleteProperty(globalThis, 'document');
  }
});

test('P0-4.2: 准备期脚本材质脏检查保护接入生命周期、降低 SubMesh 扫描、补发 markDirty 且支持 A/B 与安全守卫', async () => {
  const { scene, dispose } = createNullScene();
  const { scene: otherScene, dispose: disposeOther } = createNullScene();
  const previousFetch = globalThis.fetch;

  const cloneScript = `
    import { Color3 } from '@babylonjs/core';
    export default class MotorScript {
      constructor(node) { this.node = node; }
      onStart() {
        const meshes = this.node.getChildMeshes(false);
        const base = meshes[0].material;
        base.alpha = 0.9;
        for (let i = 0; i < 4; i += 1) {
          const cloned = base.clone('motor-copy-' + i);
          cloned.albedoColor = new Color3(0.1 * i, 0.4, 0.7);
          cloned.roughness = 0.25 + 0.1 * i;
          cloned.metallic = 0.5;
          cloned.alpha = 0.85;
          if (i === 3) meshes[0].material = cloned;
        }
      }
    }
  `;
  const compiledArtifact = await precompileModelScriptBytes(Buffer.from(cloneScript, 'utf8'));

  try {
    assert.equal(isScriptStartMaterialDirtyGuardEnabled(), false, '模块全局默认仍为关闭');

    const runtime = new SceneRuntime(scene);
    const otherRuntime = new SceneRuntime(otherScene);
    assert.equal(runtime.getPreparationClassificationMetrics().enabled, false, 'SceneRuntime 构造默认关闭准备分类');
    assert.equal(runtime.isScriptStartMaterialDirtyGuardEnabled(), false);
    assert.equal(otherRuntime.isScriptStartMaterialDirtyGuardEnabled(), false);

    let preparing = true;
    runtime.setPreparationClassificationGate(() => preparing);
    runtime.setPreparationClassificationEnabled(true);
    assert.equal(runtime.isScriptStartMaterialDirtyGuardEnabled(), true, '进入准备期后自动激活保护');
    assert.equal(otherRuntime.isScriptStartMaterialDirtyGuardEnabled(), false, '场景隔离，不污染其他 SceneRuntime');
    assert.equal(isScriptStartMaterialDirtyGuardEnabled(), false, '不污染模块级默认全局开关');

    // 构造无关场景网格以观测 SubMesh.getMaterial 扫描次数。
    const unrelatedMat = new PBRMaterial('unrelated-mat', scene);
    let subMeshMaterialReads = 0;
    for (let i = 0; i < 16; i += 1) {
      const box = MeshBuilder.CreateBox(`unrelated-${i}`, { size: 1 }, scene);
      box.material = unrelatedMat;
      const sub = box.subMeshes[0];
      const orig = sub.getMaterial;
      sub.getMaterial = function (...args) {
        subMeshMaterialReads += 1;
        return Reflect.apply(orig, this, args);
      };
    }

    globalThis.fetch = async (input) => {
      const url = String(input);
      if (url.includes('modelScriptCompiled=1')) {
        return new Response(JSON.stringify(compiledArtifact), {
          status: 200,
          headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'X-Zending-Model-Script-Source-Verified': 'live-source',
          },
        });
      }
      return new Response(cloneScript, { status: 200 });
    };

    const runOneScript = async (label: string, enableGuard: boolean, customClone = false) => {
      const root = new TransformNode(`root-${label}`, scene);
      const mesh = MeshBuilder.CreateBox(`motor-${label}`, { size: 1 }, scene);
      mesh.parent = root;
      const baseMat = new PBRMaterial(`base-${label}`, scene);
      baseMat.albedoColor = new Color3(0.2, 0.3, 0.4);
      if (customClone) {
        const origClone = baseMat.clone.bind(baseMat);
        baseMat.clone = (name: string) => origClone(name);
      }
      mesh.material = baseMat;

      setSceneScriptStartMaterialDirtyGuardEnabled(scene, enableGuard);
      subMeshMaterialReads = 0;
      const scriptRuntime = new ExternalModelScriptRuntime(
        root,
        {
          assetCode: label,
          assetRevision: 'v1',
          sourcePath: 'motor.glb',
          sourceUrl: 'editor-asset://local/p0-dirty-guard/motor.glb',
          lengthUnit: 'meter',
          unitScaleToMeters: 1,
          scriptAssets: [
            {
              name: 'motor.model.ts',
              path: 'motor.model.ts',
              sourceUrl: 'editor-asset://local/p0-dirty-guard/motor.model.ts',
            },
          ],
        },
        { isScenePreparing: () => preparing },
      );
      await scriptRuntime.start();
      const reads = subMeshMaterialReads;
      assert.equal(scriptRuntime.getInitializationError(), null);
      assert.equal(scene.blockMaterialDirtyMechanism, false, '退出脚本初始化后必须恢复脏检查开关');
      assert.equal(baseMat.alpha, 0.9);
      assert.notEqual(mesh.material, baseMat);
      scriptRuntime.dispose();
      return { reads, baseMat, activeMat: mesh.material as PBRMaterial };
    };

    const metricsBefore = getScriptStartMaterialDirtyGuardMetrics(scene);
    const baseline = await runOneScript('baseline', false);
    const guarded = await runOneScript('guarded', true);
    const metricsAfterGuard = getScriptStartMaterialDirtyGuardMetrics(scene);

    assert.ok(baseline.reads > 0, '基线克隆应触发 SubMesh 扫描');
    assert.ok(
      guarded.reads < baseline.reads,
      `启用准备期保护应显著降低无关 SubMesh 扫描：guarded=${guarded.reads}, baseline=${baseline.reads}`,
    );
    assert.equal(metricsAfterGuard.guardedStarts, metricsBefore.guardedStarts + 1);
    assert.ok(
      metricsAfterGuard.flushedMaterialCount >= metricsBefore.flushedMaterialCount + 5,
      '新建材质和宿主既有材质均应补发 markDirty(true)',
    );

    // 安全守卫 1：宿主挂载定制 clone 材质时自动跳过保护。
    const skippedBefore = getScriptStartMaterialDirtyGuardMetrics(scene).skippedStarts;
    await runOneScript('custom-clone', true, true);
    assert.equal(
      getScriptStartMaterialDirtyGuardMetrics(scene).skippedStarts,
      skippedBefore + 1,
      '定制材质必须安全回退并记入 skippedStarts',
    );

    // 安全守卫 2：场景存在 onNewMaterialAddedObservable 观察者时自动跳过保护。
    const observer = scene.onNewMaterialAddedObservable.add(() => undefined);
    try {
      const skippedBeforeObs = getScriptStartMaterialDirtyGuardMetrics(scene).skippedStarts;
      await runOneScript('observed-scene', true);
      assert.equal(
        getScriptStartMaterialDirtyGuardMetrics(scene).skippedStarts,
        skippedBeforeObs + 1,
        '存在新建材质监听时必须安全跳过保护',
      );
    } finally {
      scene.onNewMaterialAddedObservable.remove(observer);
    }

    // 恢复自动跟随生命周期并验证退出准备期自动关闭、新会话重新开启、A/B 关闭锁定。
    setSceneScriptStartMaterialDirtyGuardEnabled(scene, null);
    runtime.setPreparationClassificationEnabled(true);
    assert.equal(runtime.isScriptStartMaterialDirtyGuardEnabled(), true);

    preparing = false;
    await driveRenderUntilSettled(runtime.waitForInitialRenderReady(), scene);
    assert.equal(runtime.isScriptStartMaterialDirtyGuardEnabled(), false, '退出准备期后应自动恢复关闭');

    preparing = true;
    runtime.beginSceneSession('p0-next-session');
    assert.equal(runtime.isScriptStartMaterialDirtyGuardEnabled(), true, '新场景会话应重新激活准备期保护');

    runtime.setScriptStartMaterialDirtyGuardEnabled(false);
    assert.equal(runtime.isScriptStartMaterialDirtyGuardEnabled(), false, 'A/B 显式关闭必须生效');
    runtime.beginSceneSession('p0-ab-off-session');
    assert.equal(runtime.isScriptStartMaterialDirtyGuardEnabled(), false, 'A/B 显式关闭后新会话不得覆盖');

    runtime.dispose();
    otherRuntime.dispose();
    assert.equal(
      getScriptStartMaterialDirtyGuardMetrics(scene).enabled,
      false,
      'dispose 后必须清理场景级覆盖状态',
    );
  } finally {
    globalThis.fetch = previousFetch;
    dispose();
    disposeOther();
  }
});

test('P0-4.3: Electron 单请求预编译消灭双请求，保留命名空间推导、安全校验、只读哈希拦截与 TS 回退', async () => {
  const previousFetch = globalThis.fetch;
  const { scene, dispose } = createNullScene();
  const baseScript = `
    import { Vector3 } from '@babylonjs/core';
    import { cloneDetachedModelMaterial } from 'zending-3d-runtime';
    export default class SingleReqComponent {
      constructor(node) { this.node = node; }
      onStart() {
        this.node.metadata = {
          vectorOk: typeof Vector3 === 'function',
          detachedHelperOk: typeof cloneDetachedModelMaterial === 'function',
          assetCode: this.assetCode,
        };
      }
    }
  `;
  const artifact = await precompileModelScriptBytes(Buffer.from(baseScript, 'utf8'));
  const expectedHash = await digestModelScriptText(baseScript);

  try {
    // 1. Electron 本地协议：3 并发只发 1 次 ?modelScriptCompiled=1 请求，0 次原始 .ts 请求。
    const electronRequests: string[] = [];
    globalThis.fetch = async (input) => {
      const url = String(input);
      electronRequests.push(url);
      if (url.includes('modelScriptCompiled=1')) {
        return new Response(JSON.stringify(artifact), {
          status: 200,
          headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'X-Zending-Model-Script-Source-Verified': 'live-source',
          },
        });
      }
      return new Response(baseScript, { status: 200 });
    };

    const diagBefore = getExternalModelScriptLoadDiagnostics();
    const nodes = [0, 1, 2].map((i) => new TransformNode(`single-req-${i}`, scene));
    const runtimes = nodes.map(
      (node, i) =>
        new ExternalModelScriptRuntime(node, {
          assetCode: `CODE-${i}`,
          assetRevision: 'rev-single-1',
          sourcePath: 'pump.glb',
          sourceUrl: 'editor-asset://local/p0-single-req/pump.glb',
          lengthUnit: 'meter',
          unitScaleToMeters: 1,
          scriptAssets: [
            {
              name: 'single.model.ts',
              path: 'single.model.ts',
              sourceUrl: 'editor-asset://local/p0-single-req/single.model.ts',
            },
          ],
        }),
    );
    await Promise.all(runtimes.map((item) => item.start()));

    assert.equal(electronRequests.length, 1, `应只发 1 次预编译请求，实际请求：${electronRequests.join(', ')}`);
    assert.ok(electronRequests[0].includes('modelScriptCompiled=1'));
    for (let i = 0; i < nodes.length; i += 1) {
      assert.equal(runtimes[i].getInitializationError(), null);
      assert.deepEqual(nodes[i].metadata, {
        vectorOk: true,
        detachedHelperOk: true,
        assetCode: `CODE-${i}`,
      });
      runtimes[i].dispose();
    }
    const diagAfter = getExternalModelScriptLoadDiagnostics();
    assert.ok(diagAfter.singleRequestPrecompiledHits > diagBefore.singleRequestPrecompiledHits);
    assert.equal(diagAfter.readRequests, diagBefore.readRequests, '单请求命中不应触发原 TS 读取');

    // 2. 只读模型 expectedScriptHashes 不符时立即拒绝，绝不执行脚本。
    const tamperNode = new TransformNode('tamper-check', scene);
    const mismatchRuntime = new ExternalModelScriptRuntime(
      tamperNode,
      {
        assetCode: 'MISMATCH',
        assetRevision: 'rev-single-mismatch',
        sourcePath: 'pump.glb',
        sourceUrl: 'editor-asset://local/p0-single-mismatch/pump.glb',
        lengthUnit: 'meter',
        unitScaleToMeters: 1,
        scriptAssets: [
          {
            name: 'mismatch.model.ts',
            path: 'mismatch.model.ts',
            sourceUrl: 'editor-asset://local/p0-single-mismatch/mismatch.model.ts',
          },
        ],
      },
      { expectedScriptHashes: { 'mismatch.model.ts': '0'.repeat(64) } },
    );
    await mismatchRuntime.start();
    assert.match(mismatchRuntime.getInitializationError() ?? '', /脚本内容已改变/);
    assert.equal(tamperNode.metadata, null, '哈希不符不得执行脚本');
    mismatchRuntime.dispose();

    // 校验正确 expectedScriptHashes 在单请求路径仍放行。
    const validHashNode = new TransformNode('valid-hash-check', scene);
    const validHashRuntime = new ExternalModelScriptRuntime(
      validHashNode,
      {
        assetCode: 'VALID',
        assetRevision: 'rev-single-valid',
        sourcePath: 'pump.glb',
        sourceUrl: 'editor-asset://local/p0-single-valid/pump.glb',
        lengthUnit: 'meter',
        unitScaleToMeters: 1,
        scriptAssets: [
          {
            name: 'valid.model.ts',
            path: 'valid.model.ts',
            sourceUrl: 'editor-asset://local/p0-single-valid/valid.model.ts',
          },
        ],
      },
      { expectedScriptHashes: { 'valid.model.ts': expectedHash } },
    );
    await validHashRuntime.start();
    assert.equal(validHashRuntime.getInitializationError(), null);
    assert.equal(validHashNode.metadata.assetCode, 'VALID');
    validHashRuntime.dispose();

    // 3. codeSha256 篡改时拒绝预编译产物，无缝回退拉取原 TS 并转译执行。
    const fallbackRequests: string[] = [];
    const corruptedArtifact = { ...artifact, code: 'throw new Error("corrupted code");' };
    globalThis.fetch = async (input) => {
      const url = String(input);
      fallbackRequests.push(url);
      if (url.includes('modelScriptCompiled=1')) {
        return new Response(JSON.stringify(corruptedArtifact), {
          status: 200,
          headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'X-Zending-Model-Script-Source-Verified': 'live-source',
          },
        });
      }
      return new Response(baseScript, { status: 200 });
    };
    const fallbackNode = new TransformNode('fallback-check', scene);
    const fallbackRuntime = new ExternalModelScriptRuntime(fallbackNode, {
      assetCode: 'FALLBACK',
      assetRevision: 'rev-fallback',
      sourcePath: 'pump.glb',
      sourceUrl: 'editor-asset://local/p0-fallback/pump.glb',
      lengthUnit: 'meter',
      unitScaleToMeters: 1,
      scriptAssets: [
        {
          name: 'fallback.model.ts',
          path: 'fallback.model.ts',
          sourceUrl: 'editor-asset://local/p0-fallback/fallback.model.ts',
        },
      ],
    });
    await fallbackRuntime.start();
    assert.equal(fallbackRuntime.getInitializationError(), null);
    assert.equal(fallbackNode.metadata.assetCode, 'FALLBACK');
    assert.equal(fallbackRequests.length, 2, '篡改产物应先尝试预编译 1 次，再回退拉原 TS 1 次（不重复第 3 次）');
    assert.ok(fallbackRequests[0].includes('modelScriptCompiled=1'));
    assert.ok(!fallbackRequests[1].includes('modelScriptCompiled=1'));
    fallbackRuntime.dispose();

    // 4. 发布 Viewer 安装 PublishedAssetCache 清单认证后，.compiled.json 走单请求 0 次原 TS 请求。
    const viewerCompiledUrl = 'https://viewer.example.test/project/assets/viewer.model.ts.compiled.json';
    const viewerRequests: string[] = [];
    const viewerArtifact = await precompileModelScript(baseScript);
    const uninstallCache = installPublishedAssetCache({
      accepts: (url: string) => url === viewerCompiledUrl,
      fetch: async (url: string) => {
        viewerRequests.push(url);
        return new Response(JSON.stringify(viewerArtifact), {
          status: 200,
          headers: { 'Content-Type': 'application/json; charset=utf-8' },
        });
      },
    } as never);
    try {
      const viewerNode = new TransformNode('viewer-single-req', scene);
      const viewerRuntime = new ExternalModelScriptRuntime(viewerNode, {
        assetCode: 'VIEWER',
        sourcePath: 'viewer.glb',
        sourceUrl: 'https://viewer.example.test/project/assets/viewer.glb',
        lengthUnit: 'meter',
        unitScaleToMeters: 1,
        scriptAssets: [
          {
            name: 'viewer.model.ts',
            path: 'viewer.model.ts',
            sourceUrl: 'https://viewer.example.test/project/assets/viewer.model.ts',
          },
        ],
      });
      await viewerRuntime.start();
      assert.equal(viewerRuntime.getInitializationError(), null);
      assert.equal(viewerNode.metadata.assetCode, 'VIEWER');
      assert.deepEqual(viewerRequests, [viewerCompiledUrl], '清单认证的 Viewer 预编译脚本应只发 1 次请求');
      viewerRuntime.dispose();
    } finally {
      uninstallCache();
    }

    // 5. 无清单认证的普通 HTTP 过期 sidecar 不走单请求盲信，必须回退读取原 TS 校验。
    const staleRequests: string[] = [];
    const staleArtifact = { ...viewerArtifact, sourceSha256: 'f'.repeat(64) };
    globalThis.fetch = async (input) => {
      const url = String(input);
      staleRequests.push(url);
      if (url.includes('.compiled.json')) {
        return new Response(JSON.stringify(staleArtifact), { status: 200 });
      }
      return new Response(baseScript, { status: 200 });
    };
    const staleNode = new TransformNode('stale-http-check', scene);
    const staleRuntime = new ExternalModelScriptRuntime(staleNode, {
      assetCode: 'STALE',
      sourcePath: 'stale.glb',
      sourceUrl: 'https://unverified.example.test/stale.glb',
      lengthUnit: 'meter',
      unitScaleToMeters: 1,
      scriptAssets: [
        {
          name: 'stale.model.ts',
          path: 'stale.model.ts',
          sourceUrl: 'https://unverified.example.test/stale.model.ts',
        },
      ],
    });
    await staleRuntime.start();
    assert.equal(staleRuntime.getInitializationError(), null);
    assert.equal(staleNode.metadata.assetCode, 'STALE');
    assert.ok(staleRequests.some((url) => !url.includes('.compiled.json')), '无认证 HTTP sidecar 必须核对原 TS');
    staleRuntime.dispose();

    // 6. 校验 electron/main.ts 的 live-source 响应头契约。
    const mainSource = await readFile(new URL('../../electron/main.ts', import.meta.url), 'utf8');
    assert.match(mainSource, /'X-Zending-Model-Script-Source-Verified':\s*'live-source'/);
  } finally {
    globalThis.fetch = previousFetch;
    dispose();
  }
});

test('P0-4.4: 编辑器与 Viewer 准备期配置对齐（并发 6、延迟 cargoPreload、开启准备期分类门且保留默认构造为 false）', async () => {
  const [panelSource, environmentControllerSource] = await Promise.all([
    readFile(new URL('../../src/editor/panels/SceneViewPanel.tsx', import.meta.url), 'utf8'),
    readFile(
      new URL('../../src/runtime/babylon/scene-runtime/EnvironmentAndSkyboxController.ts', import.meta.url),
      'utf8',
    ),
  ]);

  assert.match(panelSource, /runtime\.setAssetLoadConcurrency\(6\);/);
  assert.match(panelSource, /runtime\.setDeferCargoPreloadInInitialLoad\(true\);/);
  assert.match(
    panelSource,
    /runtime\.setPreparationClassificationGate\(\(\) => isScenePreparationActive\(\) && useEditorStore\.getState\(\)\.runtimeMode === 'edit'\);/,
  );
  assert.match(panelSource, /runtime\.setPreparationClassificationEnabled\(true\);/);
  assert.doesNotMatch(panelSource, /cargoPreload\.pendingCount === 0/);
  assert.match(environmentControllerSource, /environmentLoadScheduler = new AssetLoadScheduler\(1\)/);

  // 验证 setDeferCargoPreloadInInitialLoad(true) 运行时行为：动态货物预取挂起不阻塞首帧门控。
  const { scene, dispose } = createNullScene();
  let releaseCargo!: () => void;
  try {
    const runtime = new SceneRuntime(scene);
    assert.equal(runtime.getPreparationClassificationMetrics().enabled, false, 'SceneRuntime 构造默认值必须保持 false');
    runtime.setDeferCargoPreloadInInitialLoad(true);
    const internals = runtime as unknown as {
      assets: { loadAssetContainer: (...args: unknown[]) => Promise<unknown> };
    };
    internals.assets.loadAssetContainer = () =>
      new Promise((resolve) => {
        releaseCargo = () => resolve({ meshes: [], geometries: [], materials: [], rootNodes: [], dispose() {} });
      });

    const generatorEntity = createModelGeneratorEntity();
    generatorEntity.components.modelGenerator = {
      defaultTarget: {
        kind: 'model',
        assetId: 'cargo-box',
        displayName: 'cargo-box',
        modelAsset: {
          sourcePath: 'cargo-box.glb',
          sourceUrl: 'editor-asset://local/cargo-box.glb',
          assetRevision: 'r1',
          lengthUnit: 'meter',
          unitScaleToMeters: 1,
        },
      },
      rules: [],
    };
    const doc = {
      ...createEmptySceneDocument(),
      entityIds: [generatorEntity.id],
      entities: { [generatorEntity.id]: generatorEntity },
    };
    runtime.sync(doc);
    await new Promise((resolve) => setImmediate(resolve));

    assert.equal(runtime.getPerformanceMetrics().loading.cargoPreload.pendingCount, 1);

    // 动态货物模板仍在后台挂起时，waitForInitialRenderReady 应直接完成首帧渲染校验而不阻塞。
    await driveRenderUntilSettled(runtime.waitForInitialRenderReady(), scene);
    assert.equal(
      runtime.getPerformanceMetrics().loading.cargoPreload.pendingCount,
      1,
      '首帧就绪时货物预取仍在后台进行，证明未被强阻塞',
    );

    releaseCargo?.();
    runtime.dispose();
  } finally {
    dispose();
  }
});
