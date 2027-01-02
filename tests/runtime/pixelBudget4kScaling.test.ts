import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';
import ts from 'typescript';
import { NullEngine } from '@babylonjs/core/Engines/nullEngine.js';
import { FreeCamera } from '@babylonjs/core/Cameras/freeCamera.js';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { Scene } from '@babylonjs/core/scene.js';
import {
  describeEffectiveBackbuffer,
  isKnownLowPowerGpuRenderer,
  LARGE_SCENE_PERFORMANCE_PRESETS,
  readRequestedStaticDtxBatch,
  resolveEffectivePerformancePresetForGpu,
  resolveLowPowerGpuForStartup,
  resolvePixelBudgetScalingLevel,
} from '../../src/runtime/babylon/largeScenePerformanceProfile.ts';
import { getDigitalTwinViewerHardwareScalingLevel } from '../../src/player/digitalTwinDisplayBridge.ts';
import { resolveEffectiveSsaoProfile } from '../../src/runtime/babylon/SceneSsaoRuntime.ts';
import { resolveEffectiveSsrProfile } from '../../src/runtime/babylon/SceneSsrRuntime.ts';
import { FrameRateGovernor } from '../../src/runtime/babylon/FrameRateGovernor.ts';

const repoRoot = new URL('../../', import.meta.url);
const tsResolveHooks = registerHooks({
  resolve(specifier, context, next) {
    if (/^@babylonjs\/(?:core|loaders)\//.test(specifier) && !specifier.endsWith('.js')) {
      return next(`${specifier}.js`, context);
    }
    if (
      specifier.startsWith('.')
      && context.parentURL?.startsWith(repoRoot.href)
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
    if (url.startsWith(repoRoot.href) && /\.(?:png|jpe?g|webp|svg|css|env|bin|wasm|txt|glsl|fx|glb|gltf)(?:\?.*)?$/i.test(url)) {
      return { format: 'module', shortCircuit: true, source: `export default ${JSON.stringify(url)};` };
    }
    if (url.startsWith(repoRoot.href) && /\.tsx?(?:\?.*)?$/.test(url) && !url.includes('/node_modules/')) {
      const cleanUrl = url.replace(/\?.*$/, '');
      return {
        format: 'module',
        shortCircuit: true,
        source: ts.transpileModule(readFileSync(new URL(cleanUrl), 'utf8'), {
          compilerOptions: {
            target: ts.ScriptTarget.ES2022,
            module: ts.ModuleKind.ESNext,
            jsx: ts.JsxEmit.ReactJSX,
          },
        }).outputText,
      };
    }
    return next(url, context);
  },
});
const { SceneRuntime } = await import('../../src/runtime/babylon/SceneRuntime.ts');
tsResolveHooks.deregister();

function assertClose(actual: number, expected: number, epsilon = 1e-3, message?: string): void {
  assert.ok(
    Math.abs(actual - expected) <= epsilon,
    `${message ?? '数值超出容差'}: actual=${actual}, expected=${expected}`,
  );
}

test('resolvePixelBudgetScalingLevel 在 1080p/2K/4K/5K + 多 DPR 下精确封顶，杜绝 4K 隐形超采到 8K', () => {
  const fidelity = LARGE_SCENE_PERFORMANCE_PRESETS.fidelity;
  const balanced = LARGE_SCENE_PERFORMANCE_PRESETS.balanced;
  const performance = LARGE_SCENE_PERFORMANCE_PRESETS.performance;

  // 1080p @ 1x DPR：所有档位均未超像素预算，保持 1.0
  assertClose(resolvePixelBudgetScalingLevel(1920, 1080, 1, fidelity), 1);
  assertClose(resolvePixelBudgetScalingLevel(1920, 1080, 1, balanced), 1);
  assertClose(resolvePixelBudgetScalingLevel(1920, 1080, 1, performance), 1);

  // 4K 屏（3840x2160 CSS）@ 2x DPR（高分缩放下若不封顶会渲染 7680x4320 = 33M 像素）：
  // fidelity 封顶 3840x2160（8.29M 像素），实际物理渲染不超 4K
  const fidelity4kAt2x = resolvePixelBudgetScalingLevel(3840, 2160, 2, fidelity);
  assertClose(fidelity4kAt2x, 1, 1e-3, 'fidelity 4K@2x 应封顶到 4K 等效像素');

  // balanced 在 4K@1x 下封顶 2560x1440（1.5x 缩放，像素数减少 55.6%）
  const balanced4k = resolvePixelBudgetScalingLevel(3840, 2160, 1, balanced);
  assertClose(balanced4k, 1.5, 1e-3, 'balanced 4K@1x 应封顶至 2560x1440');

  // performance（核显优先）在 4K@1x 下封顶 1920x1080（2.0x 缩放，像素着色填充率立降 75%）
  const perf4k = resolvePixelBudgetScalingLevel(3840, 2160, 1, performance);
  assertClose(perf4k, 2.0, 1e-3, 'performance 4K@1x 应封顶至 1920x1080');

  // 5K 屏（5120x2880）@ 1.5x DPR 在 balanced 下同样严格受控在 2560x1440 像素预算内
  const balanced5k = resolvePixelBudgetScalingLevel(5120, 2880, 1.5, balanced);
  const actualPixels5k = (5120 / balanced5k) * (2880 / balanced5k);
  assertClose(actualPixels5k, balanced.maxBackbufferPixels, 2000, '5K 下物理像素应精确落于预算上限');

  // 边界值：0、负数、NaN、undefined CSS 尺寸安全回退为 1 / clampedDpr
  assertClose(resolvePixelBudgetScalingLevel(0, 0, 1.5, balanced), 1 / 1.5);
  assertClose(resolvePixelBudgetScalingLevel(-100, Number.NaN, 2, fidelity), 0.5);
  assertClose(resolvePixelBudgetScalingLevel(undefined, undefined, undefined, performance), 1);

  // describeEffectiveBackbuffer 识别 4K 预算封顶
  const summary4k = describeEffectiveBackbuffer(2560, 1440, 3840, 2160, 1, balanced);
  assert.equal(summary4k.cappedByBudget, true);
  assert.equal(summary4k.label, '2560×1440 (4K预算封顶)');
  const summary1080 = describeEffectiveBackbuffer(1920, 1080, 1920, 1080, 1, balanced);
  assert.equal(summary1080.cappedByBudget, false);
  assert.equal(summary1080.label, '1920×1080');
});

test('getDigitalTwinViewerHardwareScalingLevel 支持 4K 像素预算并 100% 兼容旧无预算调用', () => {
  // 旧调用（无 cssWidth/maxBackbufferPixels）完全保持原行为
  assertClose(getDigitalTwinViewerHardwareScalingLevel({ devicePixelRatio: 2 }), 0.5);
  assertClose(getDigitalTwinViewerHardwareScalingLevel({ devicePixelRatio: 2, hostRenderPixelRatio: 1.25 }), 0.8);

  // 新调用（带 balanced 4K 预算）：3840x2160 视口下自动收紧至 2560x1440 等效
  const level4kBalanced = getDigitalTwinViewerHardwareScalingLevel({
    devicePixelRatio: 1.5,
    cssWidth: 3840,
    cssHeight: 2160,
    maxRenderPixelRatio: LARGE_SCENE_PERFORMANCE_PRESETS.balanced.maxRenderPixelRatio,
    maxBackbufferPixels: LARGE_SCENE_PERFORMANCE_PRESETS.balanced.maxBackbufferPixels,
  });
  assertClose(level4kBalanced, 1.5, 1e-3);

  // URL 参数 ?staticDtxBatch 覆写解析
  assert.equal(readRequestedStaticDtxBatch('?staticDtxBatch=1'), true);
  assert.equal(readRequestedStaticDtxBatch('?staticDtxBatch=0'), false);
  assert.equal(readRequestedStaticDtxBatch(''), null);
});

test('SSAO2 与 SSR 在 4K 物理高度及保帧调速器降载下自动封顶离屏像素预算，非 4K 默认零退化', () => {
  // 1080p fidelity 保持 100% 原参数
  const ssao1080 = resolveEffectiveSsaoProfile('high');
  assert.equal(ssao1080.ssaoRatio, 0.75);
  assert.equal(ssao1080.blurRatio, 0.75);

  // 4K（2160p）下即使 fidelity 也将 SSAO2 离屏采样高度封顶到 1080p 等效（ratio 减半，像素数立降 75%）
  const ssao4kFidelity = resolveEffectiveSsaoProfile('high', { renderHeight: 2160, postProcessMaxHeight: 1080 });
  assert.ok(ssao4kFidelity.ssaoRatio <= 0.38, `4K SSAO ratio 应被封顶，当前 ${ssao4kFidelity.ssaoRatio}`);
  assert.ok(ssao4kFidelity.blurRatio <= 0.38);

  // 保帧调速器触发 L1 / L2 后处理降档时平滑收紧
  const ssaoDeg2 = resolveEffectiveSsaoProfile('high', { performanceTier: 'balanced', governorDegradeLevel: 2 });
  assert.equal(ssaoDeg2.ssaoRatio, 0.25);
  assert.equal(ssaoDeg2.maxTextureSamples, 1);

  // SSR 在 4K（2160p）下自动将 downsample 抬升（>=1），在 L2 降档时自动暂停保帧
  const ssr1080High = resolveEffectiveSsrProfile('high');
  assert.equal(ssr1080High.ssrDownsample, 0);
  const ssr4kHigh = resolveEffectiveSsrProfile('high', { renderHeight: 2160, postProcessMaxHeight: 1080 });
  assert.equal(ssr4kHigh.suspended, false);
  assert.ok(ssr4kHigh.ssrDownsample >= 1, '4K 视口下 SSR 必须自动启用降采样');
  const ssrDeg2 = resolveEffectiveSsrProfile('high', { performanceTier: 'balanced', governorDegradeLevel: 2 });
  assert.equal(ssrDeg2.suspended, true, '保帧 L2 降载应暂停 SSR');
});

test('FrameRateGovernor 在 4K 持续重载触顶后联动触发 onPostProcessTierDegrade 并支持滞回恢复与 dispose 复位', () => {
  let currentLevel = 1.0;
  const postProcessLevels: Array<0 | 1 | 2> = [];
  const governor = new FrameRateGovernor(
    {
      getHardwareScalingLevel: () => currentLevel,
      setHardwareScalingLevel: (lvl) => { currentLevel = lvl; },
    },
    {
      targetFps: 45,
      maxScaleMultiplier: 1.2,
      scaleStep: 0.2,
      smoothingAlpha: 0.4,
      downgradeHoldMs: 250,
      upgradeHoldMs: 400,
      cooldownMs: 250,
      baseShadowRefreshInterval: 2,
      maxShadowRefreshInterval: 3,
      onShadowRefreshIntervalChange: () => undefined,
      onPostProcessTierDegrade: (level) => postProcessLevels.push(level),
    },
  );

  // 持续重载（45ms ≈ 22 FPS）：先降分辨率到 1.2x、阴影到 1/3，再继续重载应触发后处理降档 L1 -> L2
  for (let t = 500; t <= 6000; t += 100) {
    governor.update({ enabled: true, frameDeltaMs: 45, cameraMoving: false, now: t });
  }
  assert.ok(postProcessLevels.includes(1), '持续重载触顶应触发后处理 L1 降载');
  assert.ok(postProcessLevels.includes(2), '持续重载应进一步触发后处理 L2 降载');
  assert.equal(governor.getSnapshot().postProcessDegradeLevel, 2);

  // 帧率充裕且静止（12ms ≈ 83 FPS）：滞回逐步恢复 L2 -> L1 -> L0
  for (let t = 6100; t <= 16000; t += 100) {
    governor.update({ enabled: true, frameDeltaMs: 12, cameraMoving: false, now: t });
  }
  assert.equal(governor.getSnapshot().postProcessDegradeLevel, 0);
  assert.equal(postProcessLevels[postProcessLevels.length - 1], 0);

  // 在降载中触发视口 resize（setBaselineLevel）：必须复位阴影分频与后处理降档等级，保持状态与快照一致
  for (let t = 16100; t <= 20000; t += 100) {
    governor.update({ enabled: true, frameDeltaMs: 50, cameraMoving: false, now: t });
  }
  assert.ok(governor.getSnapshot().postProcessDegradeLevel > 0);
  currentLevel = 1.5;
  governor.setBaselineLevel(1.5);
  assert.equal(governor.getSnapshot().postProcessDegradeLevel, 0);
  assert.equal(governor.getSnapshot().shadowRefreshInterval, 2);
  assert.equal(governor.getSnapshot().status, 'holding');
  assert.equal(postProcessLevels[postProcessLevels.length - 1], 0);

  // 若在降载中 dispose，必须立即复位到 0
  for (let t = 20100; t <= 25000; t += 100) {
    governor.update({ enabled: true, frameDeltaMs: 50, cameraMoving: false, now: t });
  }
  assert.ok(governor.getSnapshot().postProcessDegradeLevel > 0);
  governor.dispose();
  assert.equal(postProcessLevels[postProcessLevels.length - 1], 0);
});

test('resolveEffectivePerformancePresetForGpu 在 T0 核显 + 默认平衡档自动收紧 4K 预算，独显与显式 URL 覆盖保持原行为', () => {
  // 1. T0 低功耗核显 + 默认 balanced（无 URL 覆写）：自动收紧为核显 4K 25–30+ FPS 预算
  const t0Balanced = resolveEffectivePerformancePresetForGpu('balanced', true, false);
  assert.equal(t0Balanced.id, 'balanced');
  assert.equal(t0Balanced.maxBackbufferPixels, 1920 * 1080);
  assert.equal(t0Balanced.maxRenderPixelRatio, 1);
  assert.equal(t0Balanced.fpsGovernorTargetFps, 30);
  assert.equal(t0Balanced.fpsGovernorMaxScale, 1.85);
  assert.equal(t0Balanced.enableOcclusionCulling, true);
  assert.equal(t0Balanced.dynamicShadowRefreshInterval, 3);
  assert.equal(t0Balanced.postProcessMaxHeight, 720);
  assert.equal(t0Balanced.opaqueCanvas, true);
  assert.equal(t0Balanced.enableStaticDeviceDtxBatch, true);
  assert.equal(t0Balanced.enableSpatialGridPvs, true);

  // 在 4K@1.5x 屏上，T0 核显平衡档实际缩放收敛至 1920×1080 等效（2.0x）
  const t0Scale4k = resolvePixelBudgetScalingLevel(3840, 2160, 1.5, t0Balanced);
  assertClose(t0Scale4k, 2.0, 1e-3, 'T0 核显平衡档在 4K 屏下应自动封顶至 1080p 等效');

  // 2. 独立显卡（lowPowerGpu = false）保持标准 balanced 1440p / 45 FPS / 1.5x DPR
  const discreteBalanced = resolveEffectivePerformancePresetForGpu('balanced', false, false);
  assert.deepEqual(discreteBalanced, LARGE_SCENE_PERFORMANCE_PRESETS.balanced);
  assert.equal(discreteBalanced.maxBackbufferPixels, 2560 * 1440);
  assert.equal(discreteBalanced.maxRenderPixelRatio, 1.5);
  assert.equal(discreteBalanced.fpsGovernorTargetFps, 45);
  assert.equal(discreteBalanced.enableOcclusionCulling, false);
  assert.equal(discreteBalanced.dynamicShadowRefreshInterval, 2);
  assert.equal(discreteBalanced.postProcessMaxHeight, 900);

  // 3. 显式 URL 覆盖（?perfProfile=fidelity 或 ?perfProfile=balanced）不自动改写用户选择
  const urlFidelity = resolveEffectivePerformancePresetForGpu('fidelity', true, 'fidelity');
  assert.deepEqual(urlFidelity, LARGE_SCENE_PERFORMANCE_PRESETS.fidelity);
  const urlBalanced = resolveEffectivePerformancePresetForGpu('balanced', true, true);
  assert.deepEqual(urlBalanced, LARGE_SCENE_PERFORMANCE_PRESETS.balanced);

  // 4. fidelity 与 performance 档位即使在 T0 核显上也保持各自原预设
  assert.deepEqual(
    resolveEffectivePerformancePresetForGpu('fidelity', true, false),
    LARGE_SCENE_PERFORMANCE_PRESETS.fidelity,
  );
  assert.deepEqual(
    resolveEffectivePerformancePresetForGpu('performance', true, false),
    LARGE_SCENE_PERFORMANCE_PRESETS.performance,
  );
});

test('isKnownLowPowerGpuRenderer 与 resolveLowPowerGpuForStartup 准确识别 Intel UHD 630 等核显并保护独显与实测画像优先级', () => {
  // 常见核显字符串
  assert.equal(isKnownLowPowerGpuRenderer('ANGLE (Intel, Intel(R) UHD Graphics 630 (0x00003E92) Direct3D11 vs_5_0 ps_5_0, D3D11)'), true);
  assert.equal(isKnownLowPowerGpuRenderer('Mesa Intel(R) UHD Graphics 630 (CFL GT2)'), true);
  assert.equal(isKnownLowPowerGpuRenderer('Intel(R) Iris(R) Xe Graphics'), true);
  assert.equal(isKnownLowPowerGpuRenderer('AMD Radeon(TM) Graphics'), true);
  assert.equal(isKnownLowPowerGpuRenderer('AMD Radeon 780M Graphics'), true);

  // 独立显卡与未知设备绝不误判为低功耗核显
  assert.equal(isKnownLowPowerGpuRenderer('ANGLE (NVIDIA, NVIDIA GeForce RTX 4070 Direct3D11 vs_5_0 ps_5_0, D3D11)'), false);
  assert.equal(isKnownLowPowerGpuRenderer('AMD Radeon RX 7800 XT'), false);
  assert.equal(isKnownLowPowerGpuRenderer('AMD Radeon PRO W7900'), false);
  assert.equal(isKnownLowPowerGpuRenderer('Intel(R) Arc(TM) A770 Graphics'), false);
  assert.equal(isKnownLowPowerGpuRenderer('ANGLE (Intel, Intel(R) Arc(TM) Pro A60 Graphics Direct3D11 vs_5_0 ps_5_0, D3D11)'), false);
  assert.equal(isKnownLowPowerGpuRenderer('Apple M2 Pro'), false);
  assert.equal(isKnownLowPowerGpuRenderer(''), false);
  assert.equal(isKnownLowPowerGpuRenderer(null), false);

  // 已测量的 GPU 画像优先于 renderer 字符串启发式
  assert.equal(resolveLowPowerGpuForStartup({ status: 'measured', tier: 'T0' }, 'NVIDIA GeForce RTX 4070'), true);
  assert.equal(resolveLowPowerGpuForStartup({ status: 'measured', tier: 'T1' }, 'Intel(R) UHD Graphics 630'), false);
  assert.equal(resolveLowPowerGpuForStartup({ status: 'measured', tier: 'T2' }, 'Intel(R) UHD Graphics 630'), false);

  // 尚未完成探针（null / unavailable）时回退识别明确核显
  assert.equal(resolveLowPowerGpuForStartup(null, 'Intel(R) UHD Graphics 630'), true);
  assert.equal(resolveLowPowerGpuForStartup({ status: 'unavailable', tier: null }, 'Intel(R) UHD Graphics 630'), true);
  assert.equal(resolveLowPowerGpuForStartup(null, 'NVIDIA GeForce RTX 4070'), false);
  assert.equal(resolveLowPowerGpuForStartup(null, null), false);
});

test('SceneRuntime.applyLargeScenePerformanceProfile 在 balanced + lowPowerGpu=true 下真实应用 1/3 阴影分频与 720p 后处理封顶', (t) => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  scene.activeCamera = new FreeCamera('cam', new Vector3(0, 6, -12), scene);
  const runtime = new SceneRuntime(scene);
  t.after(() => {
    runtime.dispose();
    scene.dispose();
    engine.dispose();
  });

  runtime.applyLargeScenePerformanceProfile('balanced', { lowPowerGpu: true, renderHeight: 1080 });
  const t0Metrics1080 = runtime.getLargeSceneOptimizationMetrics();
  assert.equal(t0Metrics1080.performanceProfile, 'balanced');
  assert.equal(t0Metrics1080.dynamicShadowRefreshInterval, 3);
  assert.equal(t0Metrics1080.ssaoQualityBudget.lowPowerGpu, true);
  assert.equal(t0Metrics1080.ssaoQualityBudget.renderHeight, 1080);
  assert.equal(t0Metrics1080.ssaoQualityBudget.postProcessMaxHeight, 720);
  assert.equal(t0Metrics1080.ssrQualityBudget.lowPowerGpu, true);
  assert.equal(t0Metrics1080.ssrQualityBudget.postProcessMaxHeight, 720);
  // 真实 4K 屏在核显平衡档被 resize() 封顶到 1080p 后，720p 后处理高度封顶仍必须实际收紧 SSAO2 离屏采样率
  const t0Ssao1080 = resolveEffectiveSsaoProfile('high', t0Metrics1080.ssaoQualityBudget);
  assert.ok(t0Ssao1080.ssaoRatio <= 0.3, `1080p 主画布下 720p 后处理封顶应生效，当前 ${t0Ssao1080.ssaoRatio}`);
  assert.ok(t0Ssao1080.blurRatio <= 0.34);

  runtime.applyLargeScenePerformanceProfile('balanced', { lowPowerGpu: true, renderHeight: 2160 });
  const t0Metrics = runtime.getLargeSceneOptimizationMetrics();
  assert.equal(t0Metrics.performanceProfile, 'balanced');
  assert.equal(t0Metrics.dynamicShadowRefreshInterval, 3);
  assert.equal(t0Metrics.ssaoQualityBudget.lowPowerGpu, true);
  assert.equal(t0Metrics.ssaoQualityBudget.postProcessMaxHeight, 720);
  assert.equal(t0Metrics.ssrQualityBudget.lowPowerGpu, true);
  assert.equal(t0Metrics.ssrQualityBudget.postProcessMaxHeight, 720);

  // 独显恢复标准 balanced（1/2 阴影分频 + 900p 后处理封顶）
  runtime.applyLargeScenePerformanceProfile('balanced', { lowPowerGpu: false, renderHeight: 2160 });
  const discreteMetrics = runtime.getLargeSceneOptimizationMetrics();
  assert.equal(discreteMetrics.dynamicShadowRefreshInterval, 2);
  assert.equal(discreteMetrics.ssaoQualityBudget.lowPowerGpu, undefined);
  assert.equal(discreteMetrics.ssaoQualityBudget.postProcessMaxHeight, 900);

  // T0 核显 + 显式 URL 覆盖（?perfProfile=balanced / ?perfProfile=fidelity）：不得注入 lowPowerGpu 或自动收紧后处理与阴影
  runtime.applyLargeScenePerformanceProfile('balanced', {
    lowPowerGpu: true,
    renderHeight: 2160,
    explicitUrlOverride: true,
  });
  const overrideMetrics = runtime.getLargeSceneOptimizationMetrics();
  assert.equal(overrideMetrics.dynamicShadowRefreshInterval, 2);
  assert.equal(overrideMetrics.ssaoQualityBudget.lowPowerGpu, undefined);
  assert.equal(overrideMetrics.ssaoQualityBudget.postProcessMaxHeight, 900);
  assert.equal(resolveEffectiveSsrProfile('high', overrideMetrics.ssrQualityBudget).suspended, false);

  runtime.applyLargeScenePerformanceProfile('fidelity', {
    lowPowerGpu: true,
    renderHeight: 1080,
    explicitUrlOverride: true,
  });
  const fidelityOverrideMetrics = runtime.getLargeSceneOptimizationMetrics();
  assert.equal(fidelityOverrideMetrics.dynamicShadowRefreshInterval, 1);
  assert.deepEqual(fidelityOverrideMetrics.ssaoQualityBudget, {});
  assert.deepEqual(fidelityOverrideMetrics.ssrQualityBudget, {});
  assert.equal(resolveEffectiveSsrProfile('high', fidelityOverrideMetrics.ssrQualityBudget).suspended, false);
});
