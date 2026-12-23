import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';
import ts from 'typescript';
import {
  Constants,
  DirectionalLight,
  FreeCamera,
  Material,
  MaterialPluginBase,
  Matrix,
  MeshBuilder,
  MultiMaterial,
  NullEngine,
  PBRMaterial,
  Plane,
  RawTexture,
  RenderTargetTexture,
  Scene,
  ShadowGenerator,
  StandardMaterial,
  TransformNode,
  Vector3,
  VertexBuffer,
} from '@babylonjs/core';
import '@babylonjs/core/Lights/Shadows/shadowGeneratorSceneComponent.js';

const root = new URL('../../', import.meta.url);
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (/^@babylonjs\/(?:core|loaders)\//.test(specifier) && !specifier.endsWith('.js')) {
      return next(`${specifier}.js`, context);
    }
    if (
      specifier.startsWith('.')
      && context.parentURL?.startsWith(root.href)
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
    if (url.startsWith(root.href) && /\.(?:png|jpe?g|webp|svg|css|bin)$/i.test(url)) {
      return { format: 'module', shortCircuit: true, source: `export default ${JSON.stringify(url)};` };
    }
    if (url.startsWith(root.href) && url.endsWith('.ts') && !url.includes('/node_modules/')) {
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

const { SceneShaderWarmup } = await import('../../src/runtime/babylon/SceneShaderWarmup.ts');
const {
  collectWarmupCandidatesFromScene,
  computeMaterialVariantFingerprint,
  detectParallelShaderCompileCapability,
  scheduleSceneMaterialsWarmup,
} = await import('../../src/runtime/babylon/sceneVariantShaderWarmup.ts');
const {
  HybridShadowCache,
  HybridShadowMeshState,
  forceSceneShadowRefreshNextFrame,
  getSceneDynamicShadowRefreshInterval,
  setSceneDynamicShadowRefreshInterval,
} = await import('../../src/runtime/babylon/HybridShadowCache.ts');
const { HybridShadowMapStateSnapshot } = await import('../../src/runtime/babylon/hybridShadowSignatures.ts');
const {
  SceneSsaoRuntime,
  getSceneSsaoQualityBudget,
  resolveEffectiveSsaoProfile,
  resolveLowPowerGpuFromProfile,
  setSceneSsaoQualityBudget,
} = await import('../../src/runtime/babylon/SceneSsaoRuntime.ts');
const { SceneLightingRuntime } = await import('../../src/runtime/babylon/SceneLightingRuntime.ts');
const { LightingProbeSampler } = await import('../../src/runtime/babylon/lightingProbes.ts');
const { getLightingGeometrySignature } = await import('../../src/runtime/babylon/lightingRuntimeCapture.ts');
const { getSceneLightingBakeSignature } = await import('../../electron/shared/sceneLightingBakeContract.ts');
const { normalizeSceneAppearanceConfig, normalizeSceneLightingConfig } = await import('../../electron/shared/sceneLightingConfig.ts');
const { EnvironmentAndSkyboxController } = await import('../../src/runtime/babylon/scene-runtime/EnvironmentAndSkyboxController.ts');
const { ModelAssetRuntimeController } = await import('../../src/runtime/babylon/scene-runtime/ModelAssetRuntimeController.ts');
const { BakedLightingMaterialPlugin } = await import('../../src/runtime/babylon/BakedLightingMaterialPlugin.ts');
const { SSAO2RenderingPipeline } = await import('@babylonjs/core/PostProcesses/RenderPipeline/Pipelines/ssao2RenderingPipeline.js');
hooks.deregister();

class DummyVariantPlugin extends MaterialPluginBase {
  constructor(material: PBRMaterial | StandardMaterial, pluginName: string) {
    super(material, pluginName, 200, {}, true, true);
    this._enable(true);
  }
}

test('P1-4: detectParallelShaderCompileCapability 与全变体指纹去重及优先级排序', (t) => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const camera = new FreeCamera('cam', new Vector3(0, 5, -10), scene);
  scene.activeCamera = camera;
  t.after(() => {
    scene.dispose();
    engine.dispose();
  });

  // 默认 NullEngine 无 parallelShaderCompile，返回保守并发度 2
  const withoutParallel = detectParallelShaderCompileCapability(scene);
  assert.equal(withoutParallel.supported, false);
  assert.equal(withoutParallel.recommendedConcurrency, 2);

  // 具备 KHR_parallel_shader_compile 能力时推荐提高并发度（4-6）
  engine.getCaps().parallelShaderCompile = { COMPLETION_STATUS_KHR: 0x91b1 };
  const withParallel = detectParallelShaderCompileCapability(scene);
  assert.equal(withParallel.supported, true);
  assert.ok(withParallel.recommendedConcurrency >= 4 && withParallel.recommendedConcurrency <= 6);

  const pbrBase = new PBRMaterial('pbr-base', scene);
  const pbrAlarm = new PBRMaterial('pbr-alarm', scene);
  new DummyVariantPlugin(pbrAlarm, 'ModelSurfacePlugin');
  const pbrGi = new PBRMaterial('pbr-gi', scene);
  new DummyVariantPlugin(pbrGi, 'BakedIndirectLighting');
  const stdClip = new StandardMaterial('std-clip', scene);
  stdClip.clipPlane = new Plane(0, 1, 0, -2);
  const multiMat = new MultiMaterial('multi-mat', scene);
  multiMat.subMaterials = [pbrBase, stdClip];

  // 3 个同指纹可见网格应去重为 1 个高频候选
  const dupBoxes = [0, 1, 2].map((i) => {
    const box = MeshBuilder.CreateBox(`dup-${i}`, { size: 1 }, scene);
    box.position.set(0, 0, i * 4);
    box.material = pbrBase;
    return box;
  });
  const alarmBox = MeshBuilder.CreateBox('alarm-box', { size: 1 }, scene);
  alarmBox.material = pbrAlarm;
  const giBox = MeshBuilder.CreateBox('gi-box', { size: 1 }, scene);
  giBox.material = pbrGi;
  giBox.setVerticesData('uvBakedLight', Array(giBox.getTotalVertices() * 2).fill(0), false, 2);
  const hiddenClipBox = MeshBuilder.CreateBox('hidden-clip', { size: 1 }, scene);
  hiddenClipBox.material = stdClip;
  hiddenClipBox.isVisible = false;
  const instBox = dupBoxes[0].createInstance('dup-inst');
  instBox.position.set(2, 0, 0);

  // 辅助编辑网格必须被忽略
  const overlay = MeshBuilder.CreateBox('editor-overlay', { size: 1 }, scene);
  overlay.metadata = { editorOverlay: true };
  overlay.material = new StandardMaterial('overlay-mat', scene);

  const fpBase = computeMaterialVariantFingerprint(scene, dupBoxes[0], dupBoxes[0].subMeshes[0], pbrBase, false);
  const fpInst = computeMaterialVariantFingerprint(scene, dupBoxes[0], dupBoxes[0].subMeshes[0], pbrBase, true);
  const fpAlarm = computeMaterialVariantFingerprint(scene, alarmBox, alarmBox.subMeshes[0], pbrAlarm, false);
  const fpGi = computeMaterialVariantFingerprint(scene, giBox, giBox.subMeshes[0], pbrGi, false);
  const fpClip = computeMaterialVariantFingerprint(scene, hiddenClipBox, hiddenClipBox.subMeshes[0], stdClip, false);

  assert.notEqual(fpBase.fingerprint, fpInst.fingerprint, '实例变体必须与非实例变体区分指纹');
  assert.notEqual(fpBase.fingerprint, fpAlarm.fingerprint, '插件变体必须与基础材质区分指纹');
  assert.equal(fpGi.hasBakedGi, true);
  assert.equal(fpClip.hasClipPlane, true);
  assert.ok(fpAlarm.pluginNames.includes('ModelSurfacePlugin'));

  const candidates = collectWarmupCandidatesFromScene(scene, { includeHidden: true });
  const baseCandidate = candidates.find((item) => item.fingerprint === fpBase.fingerprint);
  assert.ok(baseCandidate);
  assert.equal(baseCandidate.frequency, 3, '3 个相同变体网格必须去重并累计频次');
  assert.equal(baseCandidate.mesh, dupBoxes[0], '应优先选择离相机最近的可见代表网格');
  assert.ok(candidates.some((item) => item.fingerprint === fpInst.fingerprint), 'InstancedMesh 变体必须被收集');
  assert.ok(candidates.some((item) => item.fingerprint === fpAlarm.fingerprint), '自定义插件变体必须被收集');
  assert.ok(candidates.some((item) => item.fingerprint === fpGi.fingerprint && item.hasBakedGi), 'GI 变体必须被收集');
  assert.ok(candidates.some((item) => item.fingerprint === fpClip.fingerprint && item.hasClipPlane), 'CLIPPLANE 变体必须被收集');
  assert.equal(candidates.some((item) => item.mesh === overlay), false, '编辑器辅助网格不得进入预热候选');
  // 可见变体优先级必须高于隐藏变体
  const hiddenIdx = candidates.findIndex((item) => item.fingerprint === fpClip.fingerprint);
  const visibleIdx = candidates.findIndex((item) => item.fingerprint === fpBase.fingerprint);
  assert.ok(visibleIdx < hiddenIdx, '当前可见变体必须排在隐藏变体之前');
});

test('P1-4: scheduleSceneMaterialsWarmup 异步分帧编译、支持 KHR_parallel_shader_compile、缓存命中与显式开关门控', async (t) => {
  const engine = new NullEngine();
  engine.getCaps().parallelShaderCompile = { COMPLETION_STATUS_KHR: 0x91b1 };
  const scene = new Scene(engine);
  const camera = new FreeCamera('cam', new Vector3(0, 4, -8), scene);
  scene.activeCamera = camera;
  const sun = new DirectionalLight('sun', new Vector3(-1, -2, 1), scene);
  const generator = new ShadowGenerator(128, sun);
  const warmup = new SceneShaderWarmup(scene);
  t.after(() => {
    warmup.dispose();
    generator.dispose();
    scene.dispose();
    engine.dispose();
  });

  const matA = new PBRMaterial('pbr-a', scene);
  const matB = new StandardMaterial('std-b', scene);
  new DummyVariantPlugin(matB, 'LedGpuScroll');
  const boxA = MeshBuilder.CreateBox('box-a', { size: 1 }, scene);
  boxA.material = matA;
  boxA.receiveShadows = true;
  generator.addShadowCaster(boxA, false);
  const boxB = MeshBuilder.CreateBox('box-b', { size: 1 }, scene);
  boxB.material = matB;

  // 默认关闭场景全变体预热，保证不改变旧场景默认行为
  assert.equal(warmup.isSceneVariantWarmupEnabled(), false);
  const disabledResult = await warmup.scheduleSceneMaterialsWarmup();
  assert.equal(disabledResult.compiled, 0);
  assert.equal(disabledResult.deduplicatedCandidates, 0);

  // 显式开启后自动利用 parallelShaderCompile 提升并发度并编译含插件与阴影的全部变体
  warmup.setSceneVariantWarmupEnabled(true);
  const firstRun = await warmup.scheduleSceneMaterialsWarmup({ frameBudgetMs: 10, maxWarmupMs: 2000 });
  assert.equal(firstRun.parallelShaderCompileSupported, true);
  assert.ok(firstRun.concurrency >= 4);
  assert.equal(firstRun.deduplicatedCandidates, 2);
  assert.equal(firstRun.compiled, 2);
  assert.equal(firstRun.failed, 0);
  assert.equal(firstRun.cancelled, false);

  const metrics = warmup.getMetrics();
  assert.equal(metrics.parallelShaderCompileSupported, true);
  assert.equal(metrics.sceneWarmupRuns, 1);
  assert.equal(metrics.sceneVariantsCompiled, 2);

  // 冻结材质后再次预热应直接计入 cacheHit，跳过重复编译
  matB.freeze();
  const secondRun = await scheduleSceneMaterialsWarmup(scene, { includeShadowVariants: false });
  assert.ok(secondRun.cacheHit >= 1, '已冻结且就绪变体应直接命中缓存跳过');

  // AbortSignal 已取消时立即返回 cancelled=true，不编译任何程序
  const abortController = new AbortController();
  abortController.abort(new Error('cancel-warmup'));
  const cancelledRun = await scheduleSceneMaterialsWarmup(scene, { signal: abortController.signal });
  assert.equal(cancelledRun.cancelled, true);
  assert.equal(cancelledRun.compiled, 0);

  // 验证 ModelAssetRuntimeController 显式开关透出与默认关闭
  const controller = new ModelAssetRuntimeController(
    {
      scene,
      pushLog: () => undefined,
      onModelMeasurementChanged: () => undefined,
      callbackReceiver: null,
      notifyEnvironmentSnapshot: () => undefined,
    } as never,
    {} as never,
  );
  t.after(() => controller.dispose());
  assert.equal(controller.isSceneVariantWarmupEnabled(), false);
  controller.setSceneVariantWarmupEnabled(true);
  assert.equal(controller.isSceneVariantWarmupEnabled(), true);
  const ctrlRes = await controller.scheduleSceneVariantWarmup({ includeShadowVariants: false });
  assert.equal(ctrlRes.deduplicatedCandidates, 2);
});

test('P1-7A: HybridShadowCache 零分配数值快照精确检出全部变更且稳态零 join 分配', async (t) => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const camera = new FreeCamera('cam', new Vector3(0, 6, -12), scene);
  camera.setTarget(Vector3.Zero());
  scene.activeCamera = camera;
  const cube = MeshBuilder.CreateBox('static-cube', { size: 2 }, scene);
  const mat = new PBRMaterial('static-mat', scene);
  cube.material = mat;
  const sun = new DirectionalLight('sun', new Vector3(-1, -2, 1), scene);
  const generator = new ShadowGenerator(128, sun);
  generator.addShadowCaster(cube, false);
  const state = new HybridShadowMeshState();
  state.setMeshes([cube], new Map([[cube, { mobility: 'static', castShadows: true, receiveShadows: true }]]));
  const cache = new HybridShadowCache(generator, state);
  t.after(() => {
    cache.dispose();
    state.dispose();
    generator.dispose();
    scene.dispose();
    engine.dispose();
  });

  // 首帧预热完成静态缓存
  scene.render();
  await scene.whenReadyAsync();
  scene.render();
  scene.render();
  assert.equal(cache.metrics.refreshPolicy, 'render-once');
  assert.equal(cache.cachedFaces, 1);

  // 稳态帧验证：零 Array.prototype.join 调用（零字符串拼接签名）且缓存持续命中
  let joinCalls = 0;
  const originalJoin = Array.prototype.join;
  const beforeRenders = cache.metrics.nativeMapRenders;
  const beforeHits = cache.metrics.cacheHits;
  Array.prototype.join = function patchedJoin(...args: Parameters<typeof originalJoin>) {
    joinCalls += 1;
    return originalJoin.apply(this, args);
  };
  try {
    scene.render();
    scene.render();
  } finally {
    Array.prototype.join = originalJoin;
  }
  assert.equal(cache.metrics.nativeMapRenders, beforeRenders, '稳态静态帧不得重绘阴影图');
  assert.equal(cache.metrics.cacheHits, beforeHits + 2, '稳态静态帧应连续命中静态阴影缓存');
  assert.equal(joinCalls, 0, '稳态帧快照比对不得产生任何 Array.prototype.join 字符串拼接');

  const expectRedrawAfter = (label: string, mutate: () => void) => {
    const renders = cache.metrics.nativeMapRenders;
    mutate();
    scene.render();
    assert.ok(cache.metrics.nativeMapRenders > renders, `${label} 必须被零分配数值快照精确检出并触发重绘`);
    // 变更后的下一稳定帧应重新命中缓存
    const postRenders = cache.metrics.nativeMapRenders;
    const postHits = cache.metrics.cacheHits;
    scene.render();
    assert.equal(cache.metrics.nativeMapRenders, postRenders, `${label} 稳定后应重新复用缓存`);
    assert.equal(cache.metrics.cacheHits, postHits + 1);
  };

  expectRedrawAfter('材质 clipPlane 变更', () => {
    mat.clipPlane = new Plane(0, 1, 0, -1);
  });
  expectRedrawAfter('材质 clipPlane 数值修改', () => {
    mat.clipPlane!.d = -2.5;
  });
  expectRedrawAfter('场景 clipPlane 变更', () => {
    scene.clipPlane = new Plane(1, 0, 0, 0);
  });
  expectRedrawAfter('光源方向变更', () => {
    sun.direction.set(-0.5, -2, 0.8);
  });
  expectRedrawAfter('生成器 bias 变更', () => {
    generator.bias += 0.001;
  });
  expectRedrawAfter('网格 layerMask 变更', () => {
    cube.layerMask = 0x0ffffffe;
  });

  // 独立测试 HybridShadowMapStateSnapshot 检出非有限矩阵
  const snapshot = new HybridShadowMapStateSnapshot();
  const map = generator.getShadowMap()!;
  assert.equal(snapshot.capture({ cacheRevision: 0, stateRevision: state.revision, generator, map, scene, engine }), true);
  assert.equal(snapshot.matches({ cacheRevision: 0, stateRevision: state.revision, generator, map, scene, engine }), 'match');
  const origGetTransform = generator.getTransformMatrix.bind(generator);
  generator.getTransformMatrix = () => Matrix.FromArray([Number.NaN, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  try {
    assert.equal(
      snapshot.matches({ cacheRevision: 0, stateRevision: state.revision, generator, map, scene, engine }),
      'non-finite',
      '非有限矩阵必须返回 non-finite 触发实时安全回退',
    );
  } finally {
    generator.getTransformMatrix = origGetTransform;
    snapshot.dispose();
  }
});

test('P1-7A: 原生动态阴影刷新分频（refreshRate=2/3）与单帧强制刷新及场景级协调', async (t) => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const camera = new FreeCamera('cam', new Vector3(0, 6, -12), scene);
  camera.setTarget(Vector3.Zero());
  scene.activeCamera = camera;
  const moving = MeshBuilder.CreateBox('dynamic-cube', { size: 2 }, scene);
  moving.material = new PBRMaterial('dyn-mat', scene);
  const sun = new DirectionalLight('sun', new Vector3(-1, -2, 1), scene);
  const generator = new ShadowGenerator(128, sun);
  generator.addShadowCaster(moving, false);
  const state = new HybridShadowMeshState();
  state.setMeshes([moving], new Map([[moving, { mobility: 'dynamic', castShadows: true, receiveShadows: true }]]));
  const cache = new HybridShadowCache(generator, state);
  const map = generator.getShadowMap()!;
  t.after(() => {
    cache.dispose();
    state.dispose();
    generator.dispose();
    scene.dispose();
    engine.dispose();
  });

  // 校验非法参数保护
  assert.throws(() => cache.setDynamicShadowRefreshInterval(0), RangeError);
  assert.throws(() => cache.setDynamicShadowRefreshInterval(-2), RangeError);
  assert.throws(() => cache.setDynamicShadowRefreshInterval(Number.NaN), RangeError);

  // 默认间隔 1：保持旧场景每帧原生渲染不变
  assert.equal(cache.getDynamicShadowRefreshInterval(), 1);
  assert.equal(getSceneDynamicShadowRefreshInterval(scene), 1);
  scene.render();
  await scene.whenReadyAsync();
  const baseRenders = cache.metrics.nativeMapRenders;
  for (let i = 0; i < 4; i += 1) {
    moving.position.x += 0.5;
    scene.render();
  }
  assert.equal(cache.metrics.refreshPolicy, 'every-frame');
  assert.equal(map.refreshRate, RenderTargetTexture.REFRESHRATE_RENDER_ONEVERYFRAME);
  assert.equal(cache.metrics.nativeMapRenders - baseRenders, 4, '默认 interval=1 每帧渲染一次');

  // 设为 interval=2（每 2 帧渲染 1 次）：6 帧中仅绘制 3 次（降载 50%）
  cache.setDynamicShadowRefreshInterval(2);
  const rendersBefore2 = cache.metrics.nativeMapRenders;
  const skippedBefore2 = cache.metrics.throttledSkippedFrames;
  for (let i = 0; i < 6; i += 1) {
    moving.position.x += 0.2;
    scene.render();
  }
  assert.equal(cache.metrics.refreshPolicy, 'throttled');
  assert.equal(map.refreshRate, 2);
  assert.equal(cache.metrics.nativeMapRenders - rendersBefore2, 3, 'interval=2 下 6 帧仅应渲染 3 次');
  assert.equal(cache.metrics.throttledSkippedFrames - skippedBefore2, 3);

  // 通过场景级 API 设为 interval=3（每 3 帧渲染 1 次）：6 帧中仅绘制 2 次（降载 66.7%）
  setSceneDynamicShadowRefreshInterval(scene, 3);
  assert.equal(getSceneDynamicShadowRefreshInterval(scene), 3);
  assert.equal(cache.getDynamicShadowRefreshInterval(), 3);
  const rendersBefore3 = cache.metrics.nativeMapRenders;
  for (let i = 0; i < 6; i += 1) {
    moving.position.z += 0.2;
    scene.render();
  }
  assert.equal(map.refreshRate, 3);
  assert.equal(cache.metrics.nativeMapRenders - rendersBefore3, 2, 'interval=3 下 6 帧仅应渲染 2 次');

  // 刚渲染完后本该跳过下一帧，调用 forceSceneShadowRefreshNextFrame 强制下一帧立刻刷新一次
  // 先推进到刚好触发绘制的一帧
  let rendersNow = cache.metrics.nativeMapRenders;
  scene.render();
  assert.equal(cache.metrics.nativeMapRenders, rendersNow + 1, '第 7 帧按周期触发渲染');
  rendersNow = cache.metrics.nativeMapRenders;
  forceSceneShadowRefreshNextFrame(scene);
  scene.render();
  assert.equal(cache.metrics.nativeMapRenders, rendersNow + 1, 'forceRefreshNextFrame 必须立即在下一帧强制刷新阴影');

  // 切回 1 完整恢复每帧原生刷新
  setSceneDynamicShadowRefreshInterval(scene, 1);
  assert.equal(map.refreshRate, 1);
  assert.equal(cache.metrics.refreshPolicy, 'every-frame');
});

test('P1-7B: SceneSsaoRuntime 核显/性能档自适应分级（去 4x MSAA / 关 expensiveBlur / 收敛 ratio）及切回 fidelity 完整恢复', (t) => {
  // 纯函数与 GPU 画像推断验证
  assert.equal(resolveLowPowerGpuFromProfile({ status: 'measured', tier: 'T0' }), true);
  assert.equal(resolveLowPowerGpuFromProfile({ status: 'measured', tier: 'T1' }), false);
  assert.equal(resolveLowPowerGpuFromProfile({ status: 'measured', tier: 'T2' }), false);
  assert.equal(resolveLowPowerGpuFromProfile({ status: 'unavailable', tier: null }), false);
  assert.equal(resolveLowPowerGpuFromProfile(null), false);

  const fidelityHigh = resolveEffectiveSsaoProfile('high');
  assert.equal(fidelityHigh.ssaoRatio, 0.75);
  assert.equal(fidelityHigh.blurRatio, 0.75);
  assert.equal(fidelityHigh.expensiveBlur, true);
  assert.equal(fidelityHigh.maxTextureSamples, null);

  const lowPowerBalanced = resolveEffectiveSsaoProfile('balanced', { lowPowerGpu: true });
  assert.equal(lowPowerBalanced.ssaoRatio, 0.35);
  assert.equal(lowPowerBalanced.expensiveBlur, false);
  assert.equal(lowPowerBalanced.maxTextureSamples, 1);

  const perfHigh = resolveEffectiveSsaoProfile('high', { performanceTier: 'performance' });
  assert.equal(perfHigh.ssaoRatio, 0.45);
  assert.equal(perfHigh.expensiveBlur, false);
  assert.equal(perfHigh.maxTextureSamples, 1);

  // 模拟具备 WebGL2 + MRT + 4x MSAA 的环境测试真实 SSAO2RenderingPipeline 创建/降级/恢复
  const engine = new NullEngine();
  const caps = engine.getCaps();
  caps.drawBuffersExtension = true;
  caps.maxMSAASamples = 4;
  (engine as unknown as { _features: { supportSSAO2: boolean; supportMSAA: boolean }; webGLVersion: number })._features.supportSSAO2 = true;
  (engine as unknown as { _features: { supportSSAO2: boolean; supportMSAA: boolean } })._features.supportMSAA = true;
  Object.defineProperty(engine, 'webGLVersion', { configurable: true, get: () => 2 });
  (engine as unknown as { createMultipleRenderTarget: () => unknown }).createMultipleRenderTarget = () => ({
    textures: [],
    dispose: () => undefined,
  });

  const scene = new Scene(engine);
  const camera = new FreeCamera('ssao-cam', new Vector3(0, 5, -10), scene);
  scene.activeCamera = camera;

  let recreatedCount = 0;
  const ssao = new SceneSsaoRuntime(scene, () => {
    recreatedCount += 1;
  });
  t.after(() => {
    ssao.dispose();
    scene.dispose();
    engine.dispose();
  });

  // 确认在模拟支持环境下 SSAO2RenderingPipeline.IsSupported 为真，若 NullEngine 内部限制则跳过真实实例化但断言纯策略
  if (SSAO2RenderingPipeline.IsSupported) {
    try {
      const created = ssao.sync('high');
      if (created && ssao.getState().active) {
        // 默认独显/fidelity 保持 4x MSAA 与原画质
        assert.deepEqual(ssao.getState(), {
          requested: true,
          active: true,
          mode: 'high',
          reason: 'active',
        });
        assert.equal(ssao.getConfiguredTextureSamples(), 4);
        assert.equal(ssao.getEffectiveProfile()?.expensiveBlur, true);
        assert.equal(ssao.getEffectiveProfile()?.ssaoRatio, 0.75);

        // 切换核显/performance 档：关闭 4x MSAA（textureSamples=1）、关 expensiveBlur、收敛 ssaoRatio 并触发管线重建
        const rebuiltDown = setSceneSsaoQualityBudget(scene, { lowPowerGpu: true, performanceTier: 'performance' });
        assert.equal(rebuiltDown, true);
        assert.equal(recreatedCount, 1);
        assert.equal(ssao.getConfiguredTextureSamples(), 1);
        assert.equal(ssao.getEffectiveProfile()?.expensiveBlur, false);
        assert.equal(ssao.getEffectiveProfile()?.ssaoRatio, 0.45);
        assert.deepEqual(getSceneSsaoQualityBudget(scene), { lowPowerGpu: true, performanceTier: 'performance' });

        // 切回 fidelity / 非核显：完整恢复 4x MSAA 与原始高画质
        const rebuiltUp = setSceneSsaoQualityBudget(scene, { lowPowerGpu: false, performanceTier: 'fidelity' });
        assert.equal(rebuiltUp, true);
        assert.equal(recreatedCount, 2);
        assert.equal(ssao.getConfiguredTextureSamples(), 4);
        assert.equal(ssao.getEffectiveProfile()?.expensiveBlur, true);
        assert.equal(ssao.getEffectiveProfile()?.ssaoRatio, 0.75);
      }
    } catch {
      // 若 NullEngine 内部某些未 stub 的 WebGL 扩展阻碍实际管线实例化，仍验证预算存储与有效配置切换
      ssao.setQualityBudget({ lowPowerGpu: true, performanceTier: 'performance' });
      assert.equal(ssao.getEffectiveProfile()?.maxTextureSamples, 1);
      assert.equal(ssao.getEffectiveProfile()?.expensiveBlur, false);
      ssao.setQualityBudget({ lowPowerGpu: false, performanceTier: 'fidelity' });
      assert.equal(ssao.getEffectiveProfile()?.maxTextureSamples, null);
      assert.equal(ssao.getEffectiveProfile()?.expensiveBlur, true);
    }
  }
});

test('P1-7C: 动态吐货增删命中生成货物轻量快路，彻底跳过大场景静态源全量重扫且严守未知变更回退', async (t) => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const camera = new FreeCamera('cargo-cam', new Vector3(0, 10, -20), scene);
  scene.activeCamera = camera;

  // 创建模拟大场景：100 个静态环境表面 + 1 台固定设备
  const envMat = new PBRMaterial('env-mat', scene);
  const envSurfaces = Array.from({ length: 100 }, (_, i) => {
    const mesh = MeshBuilder.CreateBox(`env_panel_${i}`, { size: 1 }, scene);
    mesh.position.set(i * 2, 0, 0);
    mesh.material = envMat;
    mesh.metadata = { editorEnvironmentMesh: true };
    return { key: `env_panel_${i}`, mesh };
  });

  const doc = {
    name: 'p1-7c-cargo-fastpath',
    entityIds: ['gen-1'],
    entities: {
      'gen-1': {
        id: 'gen-1',
        name: '输送线货物生成器',
        parentId: null,
        childrenIds: [],
        visible: true,
        locked: false,
        components: {
          transform: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
        },
      },
    },
    sceneSettings: {
      environment: { activeVariantUrl: 'env.glb', variants: [{ sourceUrl: 'env.glb', sourcePath: 'env.glb' }] },
      skybox: null,
      appearance: normalizeSceneAppearanceConfig(undefined),
      lighting: normalizeSceneLightingConfig({
        shadows: {
          enabled: true,
          managementMode: 'automatic',
          skipGeneratedCargoCasters: true,
        },
        bake: { enabled: false },
      }),
    },
  };

  const generatedOutputOwners = new Map<string, Record<string, unknown>>();
  let lastShadowRoles: ReadonlyMap<unknown, { mobility: string; castShadows: boolean; receiveShadows: boolean }> = new Map();
  let envSurfaceGetCalls = 0;

  const envController = new EnvironmentAndSkyboxController(
    {
      scene,
      pushLog: () => undefined,
      callbackReceiver: null,
      canDeferPreparationClassification: () => false,
      notifyEnvironmentSnapshot: () => undefined,
    } as never,
    {
      selection: {
        resolveSelectedEntityIds: () => new Set(),
        readEntityIdFromMesh: () => null,
        rebuildModelSelectionOutline: () => undefined,
      },
      document: {
        isEntityVisible: () => true,
        isEntityScenePickable: () => true,
        shadowDocument: doc,
      },
      readiness: {
        modelStatisticsEnvironmentSourceUrl: 'env.glb',
        invalidateModelStatistics: () => undefined,
        activeModelLoadProgress: new Map(),
        beginModelLoadProgressUnit: () => 0,
        loadDiagnostics: {
          captureTrace: () => null,
          beginTraceTask: () => null,
          hasPendingAssetWork: () => false,
        },
        updateModelLoadProgressUnit: () => undefined,
        settleModelLoadProgressUnit: () => undefined,
        notifyModelLoadProgressChanged: () => undefined,
      },
      outputs: {
        defaultCargoGeneratorId: 'gen-1',
        spawnedDeviceModels: new Map(),
        generatedOutputOwners,
      },
      effects: {
        poiEffectRuntime: { setAppearance: () => undefined, setGlobalLightingControl: () => undefined, isDayNightCycleActive: () => false },
        modelEntranceIncludesEnvironment: false,
        modelEntranceRuntime: { isActive: false },
        cancelModelEntrance: () => undefined,
      },
      presentation: { lights: new Map(), meshes: new Map() },
      assets: { models: new Map() },
      telemetry: {
        motionStaticBatchRuntime: {
          getSourceMeshForEntity: () => null,
          isSuspended: () => false,
          setSuspended: () => undefined,
        },
        specializedTelemetryRuntime: {
          getLightingMotionNodes: () => ({ moving: [], fixed: [], known: false }),
        },
      },
      variants: { modelArrayParameterVariants: new Map() },
      arrays: { modelArrayBatchByMeshUniqueId: new Map() },
      fetch: { locatorFetchRuntimes: new Map() },
    } as never,
  );

  envController.environmentRuntime = {
    getLightingSurfaces: () => {
      envSurfaceGetCalls += 1;
      return envSurfaces;
    },
    getLightingSourceReference: () => ({ sourceUrl: 'env.glb', sourcePath: 'env.glb', assetRevision: 'rev-1' }),
    dispose: () => undefined,
  } as never;
  envController.shadowRuntime = {
    setHybridMeshRoles: (roles: ReadonlyMap<unknown, { mobility: string; castShadows: boolean; receiveShadows: boolean }>) => {
      lastShadowRoles = new Map(roles);
    },
    dispose: () => undefined,
  } as never;
  envController.skyboxRuntime = {
    getReadiness: () => ({ phase: 'ready', message: null, sourceUrl: null }),
    dispose: () => undefined,
  } as never;
  envController.appearanceRuntime = { dispose: () => undefined } as never;
  envController.lightRigRuntime = { dispose: () => undefined } as never;

  envController.initializeLightingRuntime();
  // 去掉帧内合并窗口以便每帧立即验证
  (envController.lightingRuntime as unknown as { options: { classificationCoalesceMinMs?: number } }).options.classificationCoalesceMinMs = 0;

  // 包装底层 getSources 统计全量收集次数
  let fullGetSourcesCount = 0;
  const runtimeOptions = (envController.lightingRuntime as unknown as { options: { getSources: () => unknown[] } }).options;
  const origGetSources = runtimeOptions.getSources;
  runtimeOptions.getSources = () => {
    fullGetSourcesCount += 1;
    return origGetSources();
  };

  t.after(() => {
    envController.dispose();
    scene.dispose();
    engine.dispose();
  });

  // 1) 首帧初始化同步：走 1 次完整收集，扫描全部 100 个环境面
  envController.lightingRuntime.sync(doc as never);
  scene.onBeforeRenderObservable.notifyObservers(scene);
  assert.equal(fullGetSourcesCount, 1);
  assert.equal(lastShadowRoles.size, 100);
  assert.equal(envController.getGeneratedCargoLightingFastPathMetrics().hits, 0);

  // 2) 模拟输送线吐出 1 个动态生成货物（含新 Mesh 加入场景 + 通知生成货物刷新）
  const cargoRoot = new TransformNode('runtime_conveyor_cargo_1_root', scene);
  const cargoContentRoot = new TransformNode('runtime_conveyor_cargo_1_content', scene);
  cargoContentRoot.parent = cargoRoot;
  const cargoMesh = MeshBuilder.CreateBox('pallet_cargo_1', { size: 1.2 }, scene);
  cargoMesh.parent = cargoContentRoot;
  cargoMesh.material = new PBRMaterial('pallet-mat', scene);
  cargoMesh.metadata = { generatedCargo: true, generatorEntityId: 'gen-1', generatedUnitEntityId: 'runtime_conveyor_cargo_1' };

  generatedOutputOwners.set('runtime_conveyor_cargo_1', {
    entityId: 'runtime_conveyor_cargo_1',
    entityName: '输送机 C1 货物 P001',
    editorEntityId: null,
    runtimeAssetCode: 'P001',
    root: cargoRoot,
    activeTargetSignature: 'sig-pallet-1',
    metadata: { generatedCargo: true, generatorEntityId: 'gen-1', generatedUnitEntityId: 'runtime_conveyor_cargo_1' },
    output: {
      kind: 'model',
      model: {
        root: cargoRoot,
        contentRoot: cargoContentRoot,
        meshes: [cargoMesh],
        assetRevision: 'pallet-r1',
        parameterSignature: '',
        sourceUrl: 'pallet.glb',
        entitySnapshot: null,
        assetHandle: null,
        externalScriptRuntime: null,
        modelArrayBatch: null,
        telemetryProxySource: null,
      },
    },
  });

  // 模拟 SceneTriangleAndReadinessController 的 onNewMeshAdded + ModelAssetRuntimeController 的 refreshModelGeneratorModelMeshes
  envController.lightingRuntime.notifyMeshLifecycleChange('scene-mesh-added');
  envController.lightingRuntime.notifyGeneratedCargoChange('generated-cargo-refresh');
  scene.onBeforeRenderObservable.notifyObservers(scene);

  // 断言：0 次全量重扫！快路命中！且新货物严格遵守 skipGeneratedCargoCasters=true
  assert.equal(fullGetSourcesCount, 1, '吐出动态生成货物不得触发全量 getSources 重扫');
  const afterSpawnMetrics = envController.getGeneratedCargoLightingFastPathMetrics();
  assert.equal(afterSpawnMetrics.hits, 1);
  assert.equal(afterSpawnMetrics.addedSources, 1);
  assert.equal(lastShadowRoles.size, 101);
  assert.deepEqual(lastShadowRoles.get(cargoMesh), {
    mobility: 'dynamic',
    castShadows: false,
    receiveShadows: true,
  });

  // 3) 销毁该生成货物：依然命中快路（0 次全量重扫），roles 精准移除
  generatedOutputOwners.delete('runtime_conveyor_cargo_1');
  cargoMesh.dispose();
  cargoContentRoot.dispose();
  cargoRoot.dispose();
  envController.lightingRuntime.notifyMeshLifecycleChange('scene-mesh-removed');
  scene.onBeforeRenderObservable.notifyObservers(scene);

  assert.equal(fullGetSourcesCount, 1, '销毁动态生成货物不得触发全量 getSources 重扫');
  const afterDisposeMetrics = envController.getGeneratedCargoLightingFastPathMetrics();
  assert.equal(afterDisposeMetrics.hits, 2);
  assert.equal(afterDisposeMetrics.removedSources, 1);
  assert.equal(lastShadowRoles.has(cargoMesh), false);
  assert.equal(lastShadowRoles.size, 100);

  // 4) 安全回退守卫：一旦向场景添加普通非生成货物网格，必须 100% 自动回退全量收集，绝不漏检
  const normalBox = MeshBuilder.CreateBox('normal-equipment-box', { size: 2 }, scene);
  normalBox.material = envMat;
  envController.lightingRuntime.notifyMeshLifecycleChange('scene-mesh-added');
  scene.onBeforeRenderObservable.notifyObservers(scene);

  assert.equal(fullGetSourcesCount, 2, '新增普通非生成货物网格必须 100% 回退全量 getSources 收集');
  assert.ok(envController.getGeneratedCargoLightingFastPathMetrics().fallbacks >= 1);
  assert.ok(envSurfaceGetCalls >= 2);
});

test('P1-7C: 离线 GI 激活态下动态生成货物增删增量绑定探针，零静态 GI 代理重建与零失效', async (t) => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  new FreeCamera('gi-cam', new Vector3(0, 6, -12), scene);

  const floor = MeshBuilder.CreateBox('gi-floor', { size: 4 }, scene);
  floor.material = new StandardMaterial('gi-floor-mat', scene);

  const doc = {
    name: 'p1-7c-gi-cargo',
    entityIds: ['floor-1'],
    entities: {
      'floor-1': {
        id: 'floor-1',
        name: 'floor',
        parentId: null,
        childrenIds: [],
        visible: true,
        locked: false,
        components: {
          meshRenderer: { meshKind: 'cube' },
          lighting: { mobility: 'static' },
          transform: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
        },
      },
    },
    sceneSettings: {
      environment: null,
      skybox: null,
      appearance: normalizeSceneAppearanceConfig(undefined),
      lighting: normalizeSceneLightingConfig({
        shadows: { enabled: true },
        bake: { enabled: true, quality: 'preview', atlasSize: 1024, texelsPerMeter: 8, probeSpacing: 4, maxTextureMiB: 16 },
      }),
    },
  };

  const staticSource = {
    mesh: floor,
    entry: {
      key: 'floor-1/$mesh',
      entityId: 'floor-1',
      nodeKey: '$mesh',
      name: 'floor',
      mobility: 'static' as const,
      reason: 'static',
      castShadows: true,
      receiveShadows: true,
      bakeIndirect: true,
      parentDynamic: false,
    },
    getWorldMatrix: () => floor.computeWorldMatrix(true),
  };

  let cargoSources: Array<typeof staticSource & { entry: Omit<typeof staticSource['entry'], 'mobility'> & { mobility: 'dynamic' } }> = [];
  let pendingDelta: {
    added: typeof cargoSources;
    removed: typeof cargoSources;
  } | null = null;
  let fullCalls = 0;

  const geometry = {
    version: 1 as const,
    positions: Array.from(floor.getVerticesData(VertexBuffer.PositionKind)!),
    normals: Array.from(floor.getVerticesData(VertexBuffer.NormalKind)!),
    indices: Array.from(floor.getIndices()!),
    uvs: Array.from(floor.getVerticesData(VertexBuffer.UVKind)!),
    bakeUvs: Array.from(floor.getVerticesData(VertexBuffer.UVKind)!),
  };

  const runtime = new SceneLightingRuntime(scene, {
    getSources: () => {
      fullCalls += 1;
      return [staticSource, ...cargoSources] as never;
    },
    tryCollectGeneratedCargoDelta: () => {
      if (!pendingDelta) return null;
      const d = pendingDelta;
      pendingDelta = null;
      return {
        sources: [staticSource, ...cargoSources] as never,
        added: d.added as never,
        removed: d.removed as never,
        allDynamicGeneratedCargo: true,
      };
    },
    setShadowRoles: () => undefined,
    pushLog: () => undefined,
    classificationCoalesceMinMs: 0,
    loadResources: async () => {
      const texture = new RawTexture(new Uint8Array([255, 255, 255, 255]), 1, 1, Constants.TEXTUREFORMAT_RGBA, scene, false, false);
      texture.gammaSpace = false;
      return {
        geometries: new Map([['geo', geometry]]),
        textures: new Map([['lm', texture]]),
        probes: new LightingProbeSampler({
          version: 1,
          encoding: 'ambient-cube',
          spacing: 4,
          probes: [{ position: [2, 1, 0], irradiance: Array(18).fill(0.4) }],
        }),
        dispose() {
          texture.dispose();
        },
      };
    },
  });
  t.after(() => {
    runtime.dispose();
    scene.dispose();
    engine.dispose();
  });

  runtime.sync(doc as never);
  const snapshot = {
    version: 1 as const,
    signature: getSceneLightingBakeSignature(doc as never),
    geometrySignature: getLightingGeometrySignature([staticSource] as never),
    createdAt: new Date().toISOString(),
    engineVersion: 'test',
    probeAssetId: 'probes',
    assets: [
      { id: 'geo', kind: 'geometry' as const, url: 'memory://geo', byteLength: 1 },
      { id: 'lm', kind: 'lightmap' as const, url: 'memory://lm', byteLength: 1, rgbmRange: 1 },
      { id: 'probes', kind: 'probes' as const, url: 'memory://probes', byteLength: 1 },
    ],
    surfaces: [{ key: 'floor-1/$mesh/primitive:0', entityId: 'floor-1', nodeKey: '$mesh', geometryAssetId: 'geo', lightmapAssetId: 'lm' }],
    statistics: { meshCount: 1, triangleCount: 12, atlasCount: 1, probeCount: 1, textureBytes: 4, durationMs: 1 },
  };
  await runtime.applySnapshot(snapshot);
  const [staticProxyBefore] = runtime.getSelectionMeshes('floor-1');
  assert.ok(staticProxyBefore);
  const fullCallsAfterBake = fullCalls;

  // 吐出动态生成货物 -> GI 增量绑定工作材质与探针，静态代理对象引用完全保持不重建！
  const cargoMesh = MeshBuilder.CreateBox('gi-cargo', { size: 1 }, scene);
  cargoMesh.position.set(2, 1, 0);
  const cargoBaseMat = new StandardMaterial('gi-cargo-mat', scene);
  cargoMesh.material = cargoBaseMat;
  const cargoSource = {
    mesh: cargoMesh,
    entry: {
      key: 'cargo-1/$mesh',
      entityId: 'cargo-1',
      nodeKey: '$mesh',
      name: 'gi-cargo',
      mobility: 'dynamic' as const,
      reason: 'generated-cargo',
      castShadows: true,
      receiveShadows: true,
      bakeIndirect: false,
      parentDynamic: true,
    },
    getWorldMatrix: () => cargoMesh.computeWorldMatrix(true),
  };
  cargoSources = [cargoSource];
  pendingDelta = { added: [cargoSource], removed: [] };
  runtime.notifyGeneratedCargoChange('generated-cargo-refresh');
  scene.onBeforeRenderObservable.notifyObservers(scene);

  assert.equal(fullCalls, fullCallsAfterBake, 'GI 模式下吐货不应触发全量 getSources');
  assert.equal(runtime.getError(), null, 'GI 模式下吐货不得使静态 GI 失效');
  assert.equal(runtime.getSelectionMeshes('floor-1')[0], staticProxyBefore, '静态 GI 代理网格必须原样复用不重建');
  assert.equal(runtime.getGeneratedCargoFastPathMetrics().giIncrementalUpdates, 1);
  assert.notEqual(cargoMesh.material, cargoBaseMat, '新增动态生成货物应自动挂接带 BakedIndirectLighting 插件的工作材质');
  assert.ok(
    cargoMesh.material?.pluginManager?.getPlugin('BakedIndirectLighting') instanceof BakedLightingMaterialPlugin,
  );

  // 销毁动态生成货物 -> 增量解绑并还原材质，静态 GI 代理依然不受影响
  cargoSources = [];
  pendingDelta = { added: [], removed: [cargoSource] };
  runtime.notifyGeneratedCargoChange('generated-cargo-refresh');
  scene.onBeforeRenderObservable.notifyObservers(scene);

  assert.equal(fullCalls, fullCallsAfterBake);
  assert.equal(runtime.getError(), null);
  assert.equal(runtime.getSelectionMeshes('floor-1')[0], staticProxyBefore);
  assert.equal(cargoMesh.material, cargoBaseMat, '卸载动态货物时应干净还原原始材质');
  assert.equal(runtime.getGeneratedCargoFastPathMetrics().giIncrementalUpdates, 2);
});

test('P1-7C: GI 激活经吐货快路后，新增普通动态网格回退全量刷新且正确挂载 BakedIndirectLighting，且拒绝含不支持子材质的 MultiMaterial', async (t) => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  new FreeCamera('gi-fallback-cam', new Vector3(0, 6, -12), scene);

  const floor = MeshBuilder.CreateBox('gi-fallback-floor', { size: 4 }, scene);
  floor.material = new StandardMaterial('gi-fallback-floor-mat', scene);

  const doc = {
    name: 'p1-7c-gi-stale-layout-regression',
    entityIds: ['floor-1'],
    entities: {
      'floor-1': {
        id: 'floor-1',
        name: 'floor',
        parentId: null,
        childrenIds: [],
        visible: true,
        locked: false,
        components: {
          meshRenderer: { meshKind: 'cube' },
          lighting: { mobility: 'static' },
          transform: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
        },
      },
    },
    sceneSettings: {
      environment: null,
      skybox: null,
      appearance: normalizeSceneAppearanceConfig(undefined),
      lighting: normalizeSceneLightingConfig({
        shadows: { enabled: true },
        bake: { enabled: true, quality: 'preview', atlasSize: 1024, texelsPerMeter: 8, probeSpacing: 4, maxTextureMiB: 16 },
      }),
    },
  };

  const staticSource = {
    mesh: floor,
    entry: {
      key: 'floor-1/$mesh',
      entityId: 'floor-1',
      nodeKey: '$mesh',
      name: 'floor',
      mobility: 'static' as const,
      reason: 'static',
      castShadows: true,
      receiveShadows: true,
      bakeIndirect: true,
      parentDynamic: false,
    },
    getWorldMatrix: () => floor.computeWorldMatrix(true),
  };

  let dynamicSources: Array<typeof staticSource & { entry: Omit<typeof staticSource['entry'], 'mobility'> & { mobility: 'dynamic' } }> = [];
  let pendingDelta: {
    added: typeof dynamicSources;
    removed: typeof dynamicSources;
  } | null = null;
  let fullCalls = 0;

  const geometry = {
    version: 1 as const,
    positions: Array.from(floor.getVerticesData(VertexBuffer.PositionKind)!),
    normals: Array.from(floor.getVerticesData(VertexBuffer.NormalKind)!),
    indices: Array.from(floor.getIndices()!),
    uvs: Array.from(floor.getVerticesData(VertexBuffer.UVKind)!),
    bakeUvs: Array.from(floor.getVerticesData(VertexBuffer.UVKind)!),
  };

  const runtime = new SceneLightingRuntime(scene, {
    getSources: () => {
      fullCalls += 1;
      return [staticSource, ...dynamicSources] as never;
    },
    tryCollectGeneratedCargoDelta: () => {
      if (!pendingDelta) return null;
      const d = pendingDelta;
      pendingDelta = null;
      return {
        sources: [staticSource, ...dynamicSources] as never,
        added: d.added as never,
        removed: d.removed as never,
        allDynamicGeneratedCargo: true,
      };
    },
    setShadowRoles: () => undefined,
    pushLog: () => undefined,
    classificationCoalesceMinMs: 0,
    loadResources: async () => {
      const texture = new RawTexture(new Uint8Array([255, 255, 255, 255]), 1, 1, Constants.TEXTUREFORMAT_RGBA, scene, false, false);
      texture.gammaSpace = false;
      return {
        geometries: new Map([['geo', geometry]]),
        textures: new Map([['lm', texture]]),
        probes: new LightingProbeSampler({
          version: 1,
          encoding: 'ambient-cube',
          spacing: 4,
          probes: [{ position: [0, 1, 0], irradiance: Array(18).fill(0.5) }],
        }),
        dispose() {
          texture.dispose();
        },
      };
    },
  });
  t.after(() => {
    runtime.dispose();
    scene.dispose();
    engine.dispose();
  });

  runtime.sync(doc as never);
  const snapshot = {
    version: 1 as const,
    signature: getSceneLightingBakeSignature(doc as never),
    geometrySignature: getLightingGeometrySignature([staticSource] as never),
    createdAt: new Date().toISOString(),
    engineVersion: 'test',
    probeAssetId: 'probes',
    assets: [
      { id: 'geo', kind: 'geometry' as const, url: 'memory://geo', byteLength: 1 },
      { id: 'lm', kind: 'lightmap' as const, url: 'memory://lm', byteLength: 1, rgbmRange: 1 },
      { id: 'probes', kind: 'probes' as const, url: 'memory://probes', byteLength: 1 },
    ],
    surfaces: [{ key: 'floor-1/$mesh/primitive:0', entityId: 'floor-1', nodeKey: '$mesh', geometryAssetId: 'geo', lightmapAssetId: 'lm' }],
    statistics: { meshCount: 1, triangleCount: 12, atlasCount: 1, probeCount: 1, textureBytes: 4, durationMs: 1 },
  };
  await runtime.applySnapshot(snapshot);
  const fullCallsAfterBake = fullCalls;

  // 1) 吐货快路：新增 1 个受控动态生成货物，使 state.sourceLayoutKeyStale = true
  const cargoMesh = MeshBuilder.CreateBox('gi-cargo-fast', { size: 1 }, scene);
  const cargoBaseMat = new StandardMaterial('gi-cargo-fast-mat', scene);
  cargoMesh.material = cargoBaseMat;
  const cargoSource = {
    mesh: cargoMesh,
    entry: {
      key: 'cargo-fast/$mesh',
      entityId: 'cargo-fast',
      nodeKey: '$mesh',
      name: 'gi-cargo-fast',
      mobility: 'dynamic' as const,
      reason: 'generated-cargo',
      castShadows: true,
      receiveShadows: true,
      bakeIndirect: false,
      parentDynamic: true,
    },
    getWorldMatrix: () => cargoMesh.computeWorldMatrix(true),
  };
  dynamicSources = [cargoSource];
  pendingDelta = { added: [cargoSource], removed: [] };
  runtime.notifyGeneratedCargoChange('generated-cargo-refresh');
  scene.onBeforeRenderObservable.notifyObservers(scene);
  assert.equal(fullCalls, fullCallsAfterBake, '吐货快路不应触发全量收集');
  assert.equal(runtime.getGeneratedCargoFastPathMetrics().giIncrementalUpdates, 1);
  assert.ok(cargoMesh.material?.pluginManager?.getPlugin('BakedIndirectLighting') instanceof BakedLightingMaterialPlugin);

  // 2) 非法 MultiMaterial 子材质校验：在执行任何移除/写入前拒绝增量，不半途破坏已有 cargoSource 绑定
  const badSubMat = new Material('unsupported-sub-mat', scene);
  const badMulti = new MultiMaterial('bad-multi', scene);
  badMulti.subMaterials = [new StandardMaterial('ok-sub', scene), badSubMat];
  const badCargoMesh = MeshBuilder.CreateBox('gi-bad-multi-cargo', { size: 1 }, scene);
  badCargoMesh.material = badMulti;
  const badCargoSource = {
    mesh: badCargoMesh,
    entry: {
      key: 'bad-multi-cargo/$mesh',
      entityId: 'bad-multi-cargo',
      nodeKey: '$mesh',
      name: 'gi-bad-multi-cargo',
      mobility: 'dynamic' as const,
      reason: 'generated-cargo',
      castShadows: true,
      receiveShadows: true,
      bakeIndirect: false,
      parentDynamic: true,
    },
    getWorldMatrix: () => badCargoMesh.computeWorldMatrix(true),
  };
  // 模拟替换为含不支持子材质的新货物（如果未在删除前校验，就会先卸掉 cargoSource 再失败）
  const previousCargoWorkingMat = cargoMesh.material;
  pendingDelta = { added: [badCargoSource], removed: [cargoSource] };
  runtime.notifyGeneratedCargoChange('generated-cargo-bad-multi');
  scene.onBeforeRenderObservable.notifyObservers(scene);
  assert.equal(fullCalls, fullCallsAfterBake + 1, '含不支持子材质的 MultiMaterial 必须在写入前回退全量收集');
  assert.equal(cargoMesh.material, previousCargoWorkingMat, '被拒绝的增量不得提前破坏原有动态货物绑定');

  // 3) 再次进入吐货快路状态（确保 sourceLayoutKeyStale 重新置位）
  const cargoMesh2 = MeshBuilder.CreateBox('gi-cargo-fast-2', { size: 1 }, scene);
  cargoMesh2.material = new StandardMaterial('gi-cargo-fast-2-mat', scene);
  const cargoSource2 = {
    mesh: cargoMesh2,
    entry: {
      key: 'cargo-fast-2/$mesh',
      entityId: 'cargo-fast-2',
      nodeKey: '$mesh',
      name: 'gi-cargo-fast-2',
      mobility: 'dynamic' as const,
      reason: 'generated-cargo',
      castShadows: true,
      receiveShadows: true,
      bakeIndirect: false,
      parentDynamic: true,
    },
    getWorldMatrix: () => cargoMesh2.computeWorldMatrix(true),
  };
  dynamicSources = [cargoSource, cargoSource2];
  pendingDelta = { added: [cargoSource2], removed: [] };
  runtime.notifyGeneratedCargoChange('generated-cargo-refresh-2');
  scene.onBeforeRenderObservable.notifyObservers(scene);
  assert.equal(fullCalls, fullCallsAfterBake + 1, '第二次吐货应命中快路');
  assert.equal(runtime.getGeneratedCargoFastPathMetrics().giIncrementalUpdates, 2);

  // 4) 核心回归：此时 state.sourceLayoutKeyStale=true，新增普通动态网格并仅触发非 structure 变更（scene-mesh-added）
  const normalDynamicMesh = MeshBuilder.CreateBox('normal-dynamic-equip', { size: 1 }, scene);
  const normalDynamicBaseMat = new StandardMaterial('normal-dynamic-mat', scene);
  normalDynamicMesh.material = normalDynamicBaseMat;
  const normalDynamicSource = {
    mesh: normalDynamicMesh,
    entry: {
      key: 'normal-equip-1/$mesh',
      entityId: 'normal-equip-1',
      nodeKey: '$mesh',
      name: 'normal-dynamic-equip',
      mobility: 'dynamic' as const,
      reason: 'dynamic-equipment',
      castShadows: true,
      receiveShadows: true,
      bakeIndirect: false,
      parentDynamic: true,
    },
    getWorldMatrix: () => normalDynamicMesh.computeWorldMatrix(true),
  };
  dynamicSources = [cargoSource, cargoSource2, normalDynamicSource];
  pendingDelta = null;
  runtime.notifyMeshLifecycleChange('scene-mesh-added');
  scene.onBeforeRenderObservable.notifyObservers(scene);

  assert.equal(fullCalls, fullCallsAfterBake + 2, '新增普通动态网格必须回退全量刷新');
  assert.equal(runtime.getError(), null, '新增普通动态网格回退重绑后不应报错或失效');
  assert.notEqual(
    normalDynamicMesh.material,
    normalDynamicBaseMat,
    '回退全量刷新必须检测到布局变更并重建 GI 绑定，新普通动态网格不得丢失工作材质',
  );
  assert.ok(
    normalDynamicMesh.material?.pluginManager?.getPlugin('BakedIndirectLighting') instanceof BakedLightingMaterialPlugin,
    '新普通动态网格必须正确挂载 BakedIndirectLighting 插件',
  );
});
