import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import {
  CascadedShadowGenerator,
  DirectionalLight,
  FreeCamera,
  ImageProcessingConfiguration,
  MeshBuilder,
  MultiMaterial,
  NullEngine,
  PBRMaterial,
  RawTexture,
  Scene,
  StandardMaterial,
  Texture,
  Vector3,
} from '@babylonjs/core';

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
    if (url.startsWith(root.href) && /\.(?:png|jpe?g|webp|svg|css|env|bin|wasm|txt|glsl|fx|glb|gltf)(?:\?.*)?$/i.test(url)) {
      return { format: 'module', shortCircuit: true, source: `export default ${JSON.stringify(url)};` };
    }
    if (url.startsWith(root.href) && /\.tsx?(?:\?.*)?$/.test(url) && !url.includes('/node_modules/')) {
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

const {
  DEFAULT_SCENE_APPEARANCE_CONFIG,
  DEFAULT_SCENE_LIGHTING_CONFIG,
  normalizeSceneAppearanceConfig,
  normalizeSceneLightingConfig,
} = await import('../../electron/shared/sceneLightingConfig.ts');
const {
  REALISTIC_LIGHTING_PRESETS,
  WAREHOUSE_LIGHTING_PRESETS,
  applyRealisticLightingPreset,
  applyWarehouseLightingPreset,
  applyWarehouseQualityTier,
  detectWarehouseQualityTier,
} = await import('../../electron/shared/warehouseLightingPresets.ts');
const { getSceneLightingBakeSignature } = await import('../../electron/shared/sceneLightingBakeContract.ts');
const {
  assertViewerTemplateSupportsScene,
  createViewerTemplateCapabilities,
  VIEWER_TEMPLATE_CAPABILITIES_PATH,
} = await import('../../electron/ipc/viewerTemplateCapabilities.ts');
const {
  applyMaterialRealismEnhancements,
  applySceneAnisotropyBudget,
  resolveMaterialAnisotropicFilteringLevel,
} = await import('../../src/runtime/babylon/materialRealismEnhancer.ts');
const {
  SceneSsrRuntime,
  getSceneSsrQualityBudget,
  isSsrHardwareSupported,
  resolveEffectiveSsrProfile,
  setSceneSsrQualityBudget,
} = await import('../../src/runtime/babylon/SceneSsrRuntime.ts');
const {
  SceneAppearanceRuntime,
  resolveBabylonToneMappingType,
  resolveBloomScaleForTier,
} = await import('../../src/runtime/babylon/SceneAppearanceRuntime.ts');
const { SceneShadowRuntime } = await import('../../src/runtime/babylon/SceneShadowRuntime.ts');
const { FrameRateGovernor } = await import('../../src/runtime/babylon/FrameRateGovernor.ts');
const {
  LARGE_SCENE_PERFORMANCE_PRESETS,
  resolveLargeScenePerformancePreset,
} = await import('../../src/runtime/babylon/largeScenePerformanceProfile.ts');
const { SceneRuntime } = await import('../../src/runtime/babylon/SceneRuntime.ts');
hooks.deregister();

test('写实外观与 PCSS 软影新增可选字段缺省零漂移、边界夹断且支持回退清理', () => {
  const defaultLighting = normalizeSceneLightingConfig(undefined);
  const defaultAppearance = normalizeSceneAppearanceConfig(undefined);
  assert.deepEqual(defaultLighting, DEFAULT_SCENE_LIGHTING_CONFIG);
  assert.deepEqual(defaultAppearance, DEFAULT_SCENE_APPEARANCE_CONFIG);
  assert.equal(Object.hasOwn(defaultLighting.shadows, 'softShadowMode'), false);
  for (const key of ['ssrMode', 'toneMappingType', 'ditheringEnabled', 'sharpenAmount', 'vignetteWeight', 'saturation', 'bloomThreshold']) {
    assert.equal(Object.hasOwn(defaultAppearance, key), false, `默认配置不应补出 ${key}`);
  }

  // 非法值或默认值应被自动省略，避免污染旧场景 JSON
  const cleanedAppearance = normalizeSceneAppearanceConfig({
    ssrMode: 'off',
    toneMappingType: 'aces',
    ditheringEnabled: false,
    sharpenAmount: 0,
    vignetteWeight: 0,
    saturation: 0,
    bloomThreshold: 0.95,
  });
  for (const key of ['ssrMode', 'toneMappingType', 'ditheringEnabled', 'sharpenAmount', 'vignetteWeight', 'saturation', 'bloomThreshold']) {
    assert.equal(Object.hasOwn(cleanedAppearance, key), false);
  }

  // 越界值安全夹断
  const clampedAppearance = normalizeSceneAppearanceConfig({
    ssrMode: 'high',
    toneMappingType: 'pbr-neutral',
    ditheringEnabled: true,
    sharpenAmount: 9,
    vignetteWeight: 12,
    saturation: 250,
    bloomThreshold: 5,
  });
  assert.equal(clampedAppearance.ssrMode, 'high');
  assert.equal(clampedAppearance.toneMappingType, 'pbr-neutral');
  assert.equal(clampedAppearance.ditheringEnabled, true);
  assert.equal(clampedAppearance.sharpenAmount, 1);
  assert.equal(clampedAppearance.vignetteWeight, 5);
  assert.equal(clampedAppearance.saturation, 100);
  assert.equal(clampedAppearance.bloomThreshold, 2);

  const pcssLighting = normalizeSceneLightingConfig({ shadows: { softShadowMode: 'pcss' } });
  assert.equal(pcssLighting.shadows.softShadowMode, 'pcss');
  const pcfLighting = normalizeSceneLightingConfig({ shadows: { softShadowMode: 'pcf' } });
  assert.equal(Object.hasOwn(pcfLighting.shadows, 'softShadowMode'), false);
});

test('照片级写实预设不破坏既有四套仓储预设，且外观项不影响 GI 签名，切回 Babylon 默认彻底还原', () => {
  assert.equal(WAREHOUSE_LIGHTING_PRESETS.length, 4);
  assert.equal(REALISTIC_LIGHTING_PRESETS.length, 3);

  const policy = { version: 1 as const, defaults: { castShadows: true }, rules: [] };
  const baseLighting = normalizeSceneLightingConfig({ policy, disabledLightIds: ['lamp-x'], customTag: 'keep' });
  const baseAppearance = normalizeSceneAppearanceConfig({ customFlag: 1 });

  for (const preset of REALISTIC_LIGHTING_PRESETS) {
    const applied = applyRealisticLightingPreset(baseLighting, baseAppearance, preset.id);
    assert.equal(applied.lighting.bake.enabled, false);
    assert.equal(applied.lighting.shadows.enabled, true);
    assert.equal(applied.lighting.shadows.quality, 'quality');
    assert.equal(applied.lighting.shadows.softShadowMode, 'pcss');
    assert.equal(applied.appearance.toneMappingEnabled, true);
    assert.equal(applied.appearance.ditheringEnabled, true);
    assert.ok((applied.appearance.sharpenAmount ?? 0) > 0);
    assert.ok((applied.appearance.vignetteWeight ?? 0) > 0);
    assert.ok(applied.appearance.ssrMode === 'balanced' || applied.appearance.ssrMode === 'high');
    assert.deepEqual(applied.lighting.policy, policy);
    assert.deepEqual(applied.lighting.disabledLightIds, ['lamp-x']);
    assert.equal((applied.lighting as Record<string, unknown>).customTag, 'keep');
    assert.equal((applied.appearance as Record<string, unknown>).customFlag, 1);

    // 调整纯外观项（SSR、锐化、色调映射、暗角）绝不改变离线 GI 物理输入签名
    const docA = { sceneSettings: { lighting: applied.lighting, appearance: applied.appearance } };
    const docB = {
      sceneSettings: {
        lighting: applied.lighting,
        appearance: normalizeSceneAppearanceConfig({
          ...applied.appearance,
          ssrMode: 'off',
          sharpenAmount: 0,
          vignetteWeight: 0,
          toneMappingType: 'standard',
        }),
      },
    };
    assert.equal(getSceneLightingBakeSignature(docA), getSceneLightingBakeSignature(docB));
  }

  // 从写实预设一键还原 Babylon 默认应清理所有新增写实字段
  const showroom = applyRealisticLightingPreset(baseLighting, baseAppearance, 'photorealistic-showroom');
  const reset = applyWarehouseLightingPreset(showroom.lighting, showroom.appearance, 'babylon-default');
  assert.equal(Object.hasOwn(reset.lighting.shadows, 'softShadowMode'), false);
  for (const key of ['ssrMode', 'toneMappingType', 'ditheringEnabled', 'sharpenAmount', 'vignetteWeight', 'saturation', 'bloomThreshold']) {
    assert.equal(Object.hasOwn(reset.appearance, key), false, `还原默认后应清除 ${key}`);
  }

  // 从写实预设切换至传统仓储预设或仓储流畅档，必须清除残留写实字段避免污染
  const brightFromShowroom = applyWarehouseLightingPreset(showroom.lighting, showroom.appearance, 'warehouse-bright');
  assert.equal(Object.hasOwn(brightFromShowroom.lighting.shadows, 'softShadowMode'), false);
  for (const key of ['ssrMode', 'toneMappingType', 'ditheringEnabled', 'sharpenAmount', 'vignetteWeight', 'saturation', 'bloomThreshold']) {
    assert.equal(Object.hasOwn(brightFromShowroom.appearance, key), false, `切回仓储预设后应清除 ${key}`);
  }
  assert.equal((brightFromShowroom.appearance as Record<string, unknown>).customFlag, 1);

  const perfFromShowroom = applyWarehouseQualityTier(showroom.lighting, showroom.appearance, 'performance');
  assert.equal(Object.hasOwn(perfFromShowroom.lighting.shadows, 'softShadowMode'), false);
  assert.equal(Object.hasOwn(perfFromShowroom.appearance, 'ssrMode'), false);
  assert.equal(Object.hasOwn(perfFromShowroom.appearance, 'sharpenAmount'), false);
  assert.equal(detectWarehouseQualityTier(perfFromShowroom.lighting, perfFromShowroom.appearance), 'performance');
  assert.equal(
    detectWarehouseQualityTier(perfFromShowroom.lighting, { ...perfFromShowroom.appearance, ssrMode: 'high' }),
    'custom',
  );

  // 从照片级金属展厅切换至仓储标准档，必须清理 PCSS 与重型 SSR，且识别边界严格校验 softShadowMode / ssrMode
  const stdFromShowroom = applyWarehouseQualityTier(showroom.lighting, showroom.appearance, 'standard');
  assert.equal(Object.hasOwn(stdFromShowroom.lighting.shadows, 'softShadowMode'), false);
  assert.equal(Object.hasOwn(stdFromShowroom.appearance, 'ssrMode'), false);
  assert.equal(stdFromShowroom.appearance.ssaoMode, 'balanced');
  assert.equal(detectWarehouseQualityTier(stdFromShowroom.lighting, stdFromShowroom.appearance), 'standard');
  assert.equal(
    detectWarehouseQualityTier(
      { ...stdFromShowroom.lighting, shadows: { ...stdFromShowroom.lighting.shadows, softShadowMode: 'pcss' } },
      stdFromShowroom.appearance,
    ),
    'custom',
    '标准档手动开启 PCSS 后必须识别为 custom',
  );
  assert.equal(
    detectWarehouseQualityTier(
      stdFromShowroom.lighting,
      { ...stdFromShowroom.appearance, ssrMode: 'balanced' },
    ),
    'custom',
    '标准档手动开启 SSR 后必须识别为 custom',
  );
});

test('Viewer 模板能力清单按需校验 SSR、PCSS 与写实后期，旧场景零阻断', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'viewer-cap-realistic-'));
  try {
    const assetsDir = path.join(dir, 'assets');
    await mkdir(assetsDir, { recursive: true });
    const entryFiles = [
      { path: 'index.html', content: '<!doctype html><html></html>' },
      { path: 'assets/main.js', content: 'console.log(1);' },
    ];
    const openingAssets = Array.from({ length: 10 }, (_, idx) => ({
      id: `asset-${idx + 1}`,
      path: `assets/opening-${idx + 1}.webp`,
      content: Uint8Array.from([idx + 1, 2, 3, 4]),
    }));
    const fullCaps = createViewerTemplateCapabilities(entryFiles, openingAssets);
    assert.ok(fullCaps.shadowModes?.includes('pcss-v1'));
    assert.ok(fullCaps.appearanceFeatures?.includes('ssr-v1'));
    assert.ok(fullCaps.appearanceFeatures?.includes('realistic-post-v1'));

    for (const file of [...entryFiles, ...openingAssets]) {
      await writeFile(path.join(dir, file.path), file.content);
    }
    const capsPath = path.join(dir, VIEWER_TEMPLATE_CAPABILITIES_PATH);
    await writeFile(capsPath, JSON.stringify(fullCaps));

    const templateFiles = [...entryFiles, ...openingAssets, { path: VIEWER_TEMPLATE_CAPABILITIES_PATH, content: JSON.stringify(fullCaps) }].map((file) => ({
      sourcePath: path.join(dir, file.path),
      destinationRelativePath: file.path,
      size: typeof file.content === 'string' ? Buffer.byteLength(file.content) : file.content.byteLength,
      expectedSha256: createHash('sha256').update(file.content).digest('hex'),
    }));

    const realistic = applyRealisticLightingPreset(undefined, undefined, 'photorealistic-daylight');
    const sceneJson = JSON.stringify({
      version: 6,
      scene: { sceneSettings: { lighting: realistic.lighting, appearance: realistic.appearance } },
    });
    await assertViewerTemplateSupportsScene(sceneJson, templateFiles, new AbortController().signal);

    // 缺少 ssr-v1 的旧模板应明确拒绝开启 SSR 的场景
    const legacyCaps = {
      ...fullCaps,
      appearanceFeatures: ['ssao2-v1', 'realistic-post-v1'],
    };
    await writeFile(capsPath, JSON.stringify(legacyCaps));
    const legacyFiles = templateFiles.map((item) => item.destinationRelativePath === VIEWER_TEMPLATE_CAPABILITIES_PATH
      ? { ...item, size: Buffer.byteLength(JSON.stringify(legacyCaps)) }
      : item);
    await assert.rejects(
      () => assertViewerTemplateSupportsScene(sceneJson, legacyFiles, new AbortController().signal),
      /屏幕空间反射（SSR）/,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('materialRealismEnhancer 为 PBR 工作副本开启 Specular AA 与各向异性，严格隔离只读源与特殊贴图', (t) => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  t.after(() => {
    scene.dispose();
    engine.dispose();
  });

  const sharedSourceMat = new PBRMaterial('shared-source', scene);
  const sharedTex = new RawTexture(new Uint8Array([255, 255, 255, 255]), 1, 1, 5, scene, false, false, Texture.TRILINEAR_SAMPLINGMODE);
  sharedTex.anisotropicFilteringLevel = 2;
  sharedSourceMat.albedoTexture = sharedTex;

  const workingPbr = new PBRMaterial('working-pbr', scene);
  const albedo = new RawTexture(new Uint8Array([200, 200, 200, 255]), 1, 1, 5, scene, false, false, Texture.TRILINEAR_SAMPLINGMODE);
  albedo.anisotropicFilteringLevel = 2;
  const lightmap = new RawTexture(new Uint8Array([128, 128, 128, 255]), 1, 1, 5, scene, false, false, Texture.TRILINEAR_SAMPLINGMODE);
  lightmap.anisotropicFilteringLevel = 1;
  const nearest = new RawTexture(new Uint8Array([128, 128, 128, 255]), 1, 1, 5, scene, false, false, Texture.NEAREST_SAMPLINGMODE);
  nearest.anisotropicFilteringLevel = 1;
  workingPbr.albedoTexture = albedo;
  workingPbr.lightmapTexture = lightmap;
  workingPbr.bumpTexture = nearest;
  workingPbr.freeze();

  const multi = new MultiMaterial('multi', scene);
  const childStd = new StandardMaterial('child-std', scene);
  const diff = new RawTexture(new Uint8Array([255, 255, 255, 255]), 1, 1, 5, scene, false, false, Texture.BILINEAR_SAMPLINGMODE);
  diff.anisotropicFilteringLevel = 1;
  childStd.diffuseTexture = diff;
  multi.subMaterials.push(childStd);

  const result = applyMaterialRealismEnhancements([sharedSourceMat, workingPbr, multi], 16, {
    desiredAnisotropy: 16,
    excludeMaterials: new Set([sharedSourceMat]),
  });

  assert.equal(sharedSourceMat.enableSpecularAntiAliasing, false, '受保护共享源材质绝不能被修改');
  assert.equal(sharedTex.anisotropicFilteringLevel, 2, '受保护共享源贴图各向异性绝不能被修改');
  assert.equal(workingPbr.enableSpecularAntiAliasing, true, '冻结工作副本 PBR 材质应开启 Specular AA');
  assert.equal(workingPbr.isFrozen, true, '处理后应保持原有冻结状态');
  assert.equal(albedo.anisotropicFilteringLevel, 16);
  assert.equal(lightmap.anisotropicFilteringLevel, 1, 'lightmapTexture 必须跳过');
  assert.equal(nearest.anisotropicFilteringLevel, 1, 'NEAREST 贴图必须跳过');
  assert.equal(diff.anisotropicFilteringLevel, 16);
  assert.equal(result.specularAaEnabledCount, 1);

  // 切到流畅档时可安全向下收敛各向异性上限
  engine.getCaps().maxAnisotropy = 16;
  applySceneAnisotropyBudget(scene, 4, new Set([sharedSourceMat]));
  assert.equal(albedo.anisotropicFilteringLevel, 4);
  assert.equal(diff.anisotropicFilteringLevel, 4);
  assert.equal(sharedTex.anisotropicFilteringLevel, 2);
  assert.equal(resolveMaterialAnisotropicFilteringLevel(0, 16), null);
});

test('SceneSsrRuntime 核显/性能档预算自动降级暂停与恢复，NullEngine 安全降级且零观察者泄漏', (t) => {
  const highFidelity = resolveEffectiveSsrProfile('high');
  assert.equal(highFidelity.suspended, false);
  assert.equal(highFidelity.ssrDownsample, 0);
  assert.equal(highFidelity.enableSmoothReflections, true);

  const balancedTier = resolveEffectiveSsrProfile('high', { performanceTier: 'balanced' });
  assert.equal(balancedTier.suspended, false);
  assert.equal(balancedTier.ssrDownsample, 1);
  assert.equal(balancedTier.step, 2);
  assert.equal(balancedTier.maxSteps, 64);
  assert.equal(balancedTier.enableSmoothReflections, false);
  assert.equal(balancedTier.maxSamples, 1, '平衡档不得反向拉高 SSR MSAA 采样数');

  const perfTier = resolveEffectiveSsrProfile('balanced', { performanceTier: 'performance' });
  assert.equal(perfTier.suspended, true);

  const lowPower = resolveEffectiveSsrProfile('high', { lowPowerGpu: true });
  assert.equal(lowPower.suspended, true);

  const engine = new NullEngine();
  const scene = new Scene(engine);
  const camera = new FreeCamera('cam', new Vector3(0, 5, -10), scene);
  scene.activeCamera = camera;
  t.after(() => {
    scene.dispose();
    engine.dispose();
  });

  // 缺失 texelFetch 时即使具备 drawBuffersExtension 也必须判定不支持，匹配 Babylon SSRRenderingPipeline.isSupported
  engine.getCaps().drawBuffersExtension = true;
  (engine.getCaps() as unknown as { texelFetch?: boolean }).texelFetch = false;
  assert.equal(isSsrHardwareSupported(scene), false);

  const beforeObservers = scene.onBeforeRenderObservable.observers.length;
  const ssr = new SceneSsrRuntime(scene);
  ssr.sync('balanced');
  assert.equal(ssr.getState().active, false);
  assert.equal(ssr.getState().reason, 'unsupported-hardware');
  setSceneSsrQualityBudget(scene, { performanceTier: 'performance' });
  assert.deepEqual(getSceneSsrQualityBudget(scene), { performanceTier: 'performance' });
  ssr.dispose();
  assert.equal(scene.onBeforeRenderObservable.observers.length, beforeObservers);
});

test('SceneAppearanceRuntime 支持 PBR Neutral 色调映射、Dithering、Vignette、ColorCurves 饱和度与完整 dispose 还原', (t) => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const camera = new FreeCamera('cam', new Vector3(0, 5, -10), scene);
  scene.activeCamera = camera;
  t.after(() => {
    scene.dispose();
    engine.dispose();
  });

  assert.equal(resolveBabylonToneMappingType('pbr-neutral'), ImageProcessingConfiguration.TONEMAPPING_KHR_PBR_NEUTRAL);
  assert.equal(resolveBabylonToneMappingType('standard'), ImageProcessingConfiguration.TONEMAPPING_STANDARD);
  assert.equal(resolveBabylonToneMappingType(undefined), ImageProcessingConfiguration.TONEMAPPING_ACES);
  assert.equal(resolveBloomScaleForTier('fidelity'), 0.5);
  assert.equal(resolveBloomScaleForTier('balanced'), 0.35);
  assert.equal(resolveBloomScaleForTier('performance'), 0.25);

  const image = scene.imageProcessingConfiguration;
  const originalCurves = { globalSaturation: 18 };
  image.colorCurves = originalCurves as unknown as typeof image.colorCurves;
  image.colorCurvesEnabled = true;

  const runtime = new SceneAppearanceRuntime(scene);
  const ssr = new SceneSsrRuntime(scene, () => runtime.handleUpstreamPipelineRecreated());
  runtime.attachSsrRuntime(ssr);

  runtime.sync(normalizeSceneAppearanceConfig({
    toneMappingEnabled: true,
    toneMappingType: 'pbr-neutral',
    ditheringEnabled: true,
    vignetteWeight: 1.5,
    saturation: 12,
    bloomEnabled: false,
    ssrMode: 'balanced',
  }));

  assert.equal(image.toneMappingEnabled, true);
  assert.equal(image.toneMappingType, ImageProcessingConfiguration.TONEMAPPING_KHR_PBR_NEUTRAL);
  assert.equal(image.ditheringEnabled, true);
  assert.equal(image.vignetteEnabled, true);
  assert.equal(image.vignetteWeight, 1.5);
  assert.equal(image.colorCurvesEnabled, true);
  assert.equal(image.colorCurves?.globalSaturation, 12);
  assert.equal(runtime.getSsrState().requested, true);

  runtime.setPerformanceTier('performance');
  assert.equal(runtime.getPerformanceTier(), 'performance');

  runtime.dispose();
  assert.equal(image.toneMappingEnabled, false);
  assert.equal(image.ditheringEnabled, false);
  assert.equal(image.vignetteEnabled, false);
  assert.equal(image.colorCurvesEnabled, true);
  assert.equal(image.colorCurves?.globalSaturation, 18, 'dispose 应精确还原既有 ColorCurves 的原始饱和度');
});

test('SceneShadowRuntime 稳态帧零灯光签名字符串 join 分配，支持 PCSS 软影配置与单图 frustumEdgeFalloff', (t) => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const camera = new FreeCamera('cam', new Vector3(0, 8, -12), scene);
  scene.activeCamera = camera;
  const sun = new DirectionalLight('sun', new Vector3(-0.4, -1, -0.3), scene);
  const box = MeshBuilder.CreateBox('box', { size: 2 }, scene);
  box.material = new PBRMaterial('box-mat', scene);
  t.after(() => {
    scene.dispose();
    engine.dispose();
  });

  const shadowRuntime = new SceneShadowRuntime(scene);
  t.after(() => shadowRuntime.dispose());
  shadowRuntime.setManagedLight(sun);
  shadowRuntime.applySettings({
    enabled: true,
    mode: 'hybrid',
    quality: 'balanced',
    darkness: 0,
    catcherEnabled: false,
    sunAzimuthDegrees: 45,
    sunElevationDegrees: 50,
    sunIntensity: 2.5,
    distanceMeters: 0,
    bias: 0.0006,
    normalBias: 0.018,
    fillIntensity: 0.2,
    iblIntensityMax: 0.5,
  });

  // 预热一帧使快照稳定
  scene.render();

  const generator = sun.getShadowGenerator();
  assert.ok(generator);
  assert.equal(generator.frustumEdgeFalloff, 0, '旧场景默认 PCF 单图阴影不应改变边界衰减');

  // 稳态帧监控 Array.prototype.join，验证 updateHybridMaterialLights 不再每帧拼装灯光签名字符串
  let joinCalls = 0;
  const originalJoin = Array.prototype.join;
  Array.prototype.join = function (...args: Parameters<typeof originalJoin>) {
    joinCalls += 1;
    return originalJoin.apply(this, args);
  };
  try {
    for (let i = 0; i < 10; i += 1) {
      (shadowRuntime as unknown as { updateHybridMaterialLights(): void }).updateHybridMaterialLights();
      (shadowRuntime as unknown as { syncSecondaryDirectionals(): void }).syncSecondaryDirectionals();
    }
  } finally {
    Array.prototype.join = originalJoin;
  }
  assert.equal(joinCalls, 0, '稳态渲染帧中阴影灯光热路径不得每帧调用 Array.prototype.join 构造字符串');

  // 模拟 WebGL2 阴影采样器能力并切换 PCSS 接触硬化软影
  (engine as unknown as { _features: { supportShadowSamplers?: boolean } })._features.supportShadowSamplers = true;
  shadowRuntime.applySettings({
    enabled: true,
    mode: 'hybrid',
    quality: 'balanced',
    softShadowMode: 'pcss',
    darkness: 0,
    catcherEnabled: false,
    sunAzimuthDegrees: 45,
    sunElevationDegrees: 50,
    sunIntensity: 2.5,
    distanceMeters: 0,
    bias: 0.0006,
    normalBias: 0.018,
    fillIntensity: 0.2,
    iblIntensityMax: 0.5,
  });
  const pcssGenerator = sun.getShadowGenerator();
  assert.ok(pcssGenerator);
  assert.equal(pcssGenerator.useContactHardeningShadow, true);
  assert.equal(pcssGenerator.frustumEdgeFalloff, 0.15);
  assert.equal(pcssGenerator instanceof CascadedShadowGenerator, false);
});

test('FrameRateGovernor 闭环 FPS 调速支持尖峰过滤、滞回降档、阴影分频联动、充裕回升与外改让权', () => {
  let currentLevel = 0.5;
  const levelWrites: number[] = [];
  const shadowIntervals: number[] = [];
  const mockEngine = {
    getHardwareScalingLevel: () => currentLevel,
    setHardwareScalingLevel: (level: number) => {
      currentLevel = level;
      levelWrites.push(level);
    },
  };

  const governor = new FrameRateGovernor(mockEngine, {
    targetFps: 50, // targetFrameMs = 20ms, downgrade > 23ms, upgrade < 15.6ms
    maxScaleMultiplier: 1.6,
    scaleStep: 0.2,
    smoothingAlpha: 0.35,
    downgradeHoldMs: 500,
    upgradeHoldMs: 800,
    cooldownMs: 400,
    baseShadowRefreshInterval: 1,
    maxShadowRefreshInterval: 3,
    onShadowRefreshIntervalChange: (interval) => shadowIntervals.push(interval),
  });

  // 1. 离群切页尖峰 (>250ms) 不得误触发降档
  governor.update({ enabled: true, frameDeltaMs: 900, cameraMoving: false, now: 100 });
  governor.update({ enabled: true, frameDeltaMs: 600, cameraMoving: false, now: 700 });
  assert.equal(levelWrites.length, 0);

  // 2. 持续超预算帧耗时 (36ms ≈ 28 FPS) 触发平滑降档，并在中后期联动提升阴影刷新分频
  for (let t = 1000; t <= 4200; t += 100) {
    governor.update({ enabled: true, frameDeltaMs: 36, cameraMoving: false, now: t });
  }
  const degraded = governor.getSnapshot();
  assert.equal(degraded.status, 'degraded');
  assert.ok(degraded.scaleMultiplier > 1, '超载后应平滑提升 hardwareScalingLevel');
  assert.ok(degraded.currentLevel <= degraded.maxLevel + 0.001);
  assert.ok(shadowIntervals.some((v) => v >= 2), '持续重载应联动提升动态阴影刷新分频');

  // 3. 相机移动期间不贸然升档，静止且帧率充裕 (10ms = 100 FPS) 后逐步恢复
  const levelBeforeMove = currentLevel;
  for (let t = 4300; t <= 6000; t += 100) {
    governor.update({ enabled: true, frameDeltaMs: 10, cameraMoving: true, now: t });
  }
  assert.equal(currentLevel, levelBeforeMove, '相机移动期间不得升档引起跳变');

  for (let t = 6100; t <= 14000; t += 100) {
    governor.update({ enabled: true, frameDeltaMs: 10, cameraMoving: false, now: t });
  }
  const recovered = governor.getSnapshot();
  assert.equal(recovered.scaleMultiplier, 1);
  assert.equal(recovered.shadowRefreshInterval, 1);
  assert.equal(currentLevel, 0.5);

  // 4. 相机运动瞬时降分辨率与闭环稳态保帧统一协同：首帧瞬降、静止 500ms 后平缓回落
  const motionGovernor = new FrameRateGovernor(mockEngine, {
    targetFps: 50,
    maxScaleMultiplier: 1.6,
    motionScale: 1.5,
    motionIdleRestoreMs: 500,
    scaleStep: 0.2,
    downgradeHoldMs: 500,
    upgradeHoldMs: 800,
    cooldownMs: 400,
  });
  currentLevel = 0.5;
  const onMove = motionGovernor.update({ enabled: true, frameDeltaMs: 16, cameraMoving: true, now: 100 });
  assert.equal(onMove.motionReduced, true);
  assert.equal(onMove.scaleMultiplier, 1.5, '相机移动首帧应立即启用运动降分辨率');
  assert.equal(currentLevel, 0.75);
  const stillWaiting = motionGovernor.update({ enabled: true, frameDeltaMs: 16, cameraMoving: false, now: 400 });
  assert.equal(stillWaiting.motionReduced, true, '未满 idleRestoreMs 前保持运动降分辨率防抖');
  const afterIdle = motionGovernor.update({ enabled: true, frameDeltaMs: 16, cameraMoving: false, now: 650 });
  assert.equal(afterIdle.motionReduced, false);
  assert.equal(currentLevel, 0.5, '静止满 idleRestoreMs 后平滑回落至稳态倍率');
  motionGovernor.dispose();

  // 5. 外部抢改 hardwareScalingLevel 时优雅让权
  currentLevel = 1.25;
  const yieldedSnap = governor.update({ enabled: true, frameDeltaMs: 40, cameraMoving: false, now: 14500 });
  assert.equal(yieldedSnap.status, 'yielded');

  // 6. 关闭与 dispose 安全清理
  governor.dispose();
  assert.equal(governor.getSnapshot().status, 'disposed');
});

test('SceneRuntime.applyLargeScenePerformanceProfile 一站式打通全部大场景优化子系统并支持无损还原 fidelity', (t) => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const camera = new FreeCamera('cam', new Vector3(0, 6, -12), scene);
  scene.activeCamera = camera;
  t.after(() => {
    scene.dispose();
    engine.dispose();
  });

  const runtime = new SceneRuntime(scene);
  t.after(() => runtime.dispose());

  // 默认高保真档位零变更
  const fidelityPreset = resolveLargeScenePerformancePreset('fidelity');
  assert.equal(fidelityPreset.dynamicShadowRefreshInterval, 1);
  assert.equal(fidelityPreset.fpsGovernorTargetFps, null);
  assert.equal(LARGE_SCENE_PERFORMANCE_PRESETS.balanced.dynamicShadowRefreshInterval, 2);
  assert.equal(LARGE_SCENE_PERFORMANCE_PRESETS.performance.dynamicShadowRefreshInterval, 3);

  runtime.applyLargeScenePerformanceProfile('balanced');
  let metrics = runtime.getLargeSceneOptimizationMetrics();
  assert.equal(metrics.performanceProfile, 'balanced');
  assert.equal(metrics.dynamicShadowRefreshInterval, 2);
  assert.equal(metrics.materialAnisotropyLevel, 8);
  assert.equal(metrics.viewportPriorityLoadingEnabled, true);
  assert.equal(metrics.meshBvhPicking.enabled, true);
  assert.equal(metrics.ssaoQualityBudget.performanceTier, 'balanced');
  assert.equal(metrics.ssrQualityBudget.performanceTier, 'balanced');

  runtime.applyLargeScenePerformanceProfile('performance');
  metrics = runtime.getLargeSceneOptimizationMetrics();
  assert.equal(metrics.performanceProfile, 'performance');
  assert.equal(metrics.dynamicShadowRefreshInterval, 3);
  assert.equal(metrics.materialAnisotropyLevel, 4);
  assert.equal(metrics.hybridGpuPicking.enabled, true);
  assert.equal(metrics.ssaoQualityBudget.performanceTier, 'performance');
  assert.equal(metrics.ssrQualityBudget.performanceTier, 'performance');

  // 切回高保真档位完整恢复所有默认参数
  runtime.applyLargeScenePerformanceProfile('fidelity', { lowPowerGpu: false });
  metrics = runtime.getLargeSceneOptimizationMetrics();
  assert.equal(metrics.performanceProfile, 'fidelity');
  assert.equal(metrics.dynamicShadowRefreshInterval, 1);
  assert.equal(metrics.materialAnisotropyLevel, 16);
  assert.equal(metrics.viewportPriorityLoadingEnabled, false);
  assert.equal(metrics.meshBvhPicking.enabled, false);
  assert.equal(metrics.hybridGpuPicking.enabled, false);
  assert.deepEqual(metrics.ssaoQualityBudget, {});
  assert.deepEqual(metrics.ssrQualityBudget, {});
});

test('SSAO2 单独重建、预算降档、上下文恢复及切相机后，始终严格维持 SSAO2 -> SSR -> Bloom/Sharpen -> FXAA 顺序且无递归', async () => {
  const ssaoSource = readFileSync(new URL('../../src/runtime/babylon/SceneSsaoRuntime.ts', import.meta.url), 'utf8');
  const ssrSource = readFileSync(new URL('../../src/runtime/babylon/SceneSsrRuntime.ts', import.meta.url), 'utf8');
  const appearanceSource = readFileSync(new URL('../../src/runtime/babylon/SceneAppearanceRuntime.ts', import.meta.url), 'utf8');

  const transpileBody = (source: string, filename: string): string => {
    const ast = ts.createSourceFile(filename, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    assert.equal(ast.parseDiagnostics.length, 0);
    const body = ast.statements
      .filter((node) => !ts.isImportDeclaration(node))
      .map((node) => node.getText(ast).replace(/^export /, ''))
      .join('\n')
      // 在隔离 VM 中仅将动态 import(...) 重定向至轻量测试加载器，不改写任何业务控制流。
      .replace(/\bimport\(/g, '__mockDynamicImport(');
    return ts.transpileModule(body, {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
    }).outputText;
  };

  const combinedCode = [
    transpileBody(ssaoSource, 'SceneSsaoRuntime.ts'),
    transpileBody(ssrSource, 'SceneSsrRuntime.ts'),
    transpileBody(appearanceSource, 'SceneAppearanceRuntime.ts'),
    '({ SceneSsaoRuntime, SceneSsrRuntime, SceneAppearanceRuntime, setSceneSsaoQualityBudget, setSceneSsrQualityBudget });',
  ].join('\n');

  type MockObserver<T> = { callback: (value: T) => void; _willBeUnregistered: boolean; remove: () => void };
  const createObservable = <T,>() => {
    const observers: MockObserver<T>[] = [];
    return {
      observers,
      activeCount() {
        return observers.filter((obs) => !obs._willBeUnregistered).length;
      },
      add(callback: (value: T) => void) {
        const token: MockObserver<T> = {
          callback,
          _willBeUnregistered: false,
          remove() {
            token._willBeUnregistered = true;
          },
        };
        observers.push(token);
        return token;
      },
      remove(token: MockObserver<T> | null | undefined) {
        if (!token || token._willBeUnregistered) return false;
        token._willBeUnregistered = true;
        return true;
      },
      notify(value: T) {
        // 严格复刻 Babylon Observable.notifyObservers：标记删除延迟清理，for-of 动态遍历新 push 项。
        let steps = 0;
        for (const obs of observers) {
          steps += 1;
          assert.ok(steps <= 64, 'Observable 通知期间不得出现观察者自增死循环');
          if (obs._willBeUnregistered) continue;
          obs.callback(value);
        }
        for (let i = observers.length - 1; i >= 0; i -= 1) {
          if (observers[i]?._willBeUnregistered) observers.splice(i, 1);
        }
      },
    };
  };

  type MockCamera = { name: string; mode: number; postProcessOrder: string[] };
  const cam1: MockCamera = { name: 'cam1', mode: 0, postProcessOrder: [] };
  const cam2: MockCamera = { name: 'cam2', mode: 0, postProcessOrder: [] };
  const beforeRender = createObservable<unknown>();
  const contextRestored = createObservable<unknown>();
  const prePassRenderer = {
    samples: 1,
    markAsDirty() {},
  };
  const attachTag = (camera: MockCamera | null, tag: string) => {
    if (!camera) return;
    camera.postProcessOrder.push(tag);
  };
  const detachTag = (camera: MockCamera | null, tag: string) => {
    if (!camera) return;
    camera.postProcessOrder = camera.postProcessOrder.filter((item) => item !== tag);
  };

  const engine = {
    webGLVersion: 2,
    _features: { supportSSAO2: true, supportMSAA: true },
    getCaps() {
      return { drawBuffersExtension: true, texelFetch: true, maxMSAASamples: 4 };
    },
    createMultipleRenderTarget() {},
    createRawTexture() {},
    setTextureFromPostProcessOutput() {},
    onContextRestoredObservable: contextRestored,
  };
  const clearColor = {
    r: 0, g: 0, b: 0, a: 1,
    clone() { return { ...this }; },
    set(r: number, g: number, b: number, a: number) { this.r = r; this.g = g; this.b = b; this.a = a; },
    copyFrom(other: { r: number; g: number; b: number; a: number }) { this.set(other.r, other.g, other.b, other.a); },
  };
  const image = {
    applyByPostProcess: false,
    exposure: 1,
    contrast: 1,
    toneMappingEnabled: false,
    toneMappingType: 1,
    ditheringEnabled: false,
    vignetteEnabled: false,
    vignetteWeight: 0,
    colorCurvesEnabled: false,
    colorCurves: null as { globalSaturation: number } | null,
  };
  const scene = {
    clearColor,
    imageProcessingConfiguration: image,
    activeCamera: cam1 as MockCamera | null,
    environmentTexture: null,
    onBeforeRenderObservable: beforeRender,
    prePassRenderer,
    postProcessRenderPipelineManager: {
      attachCamerasToRenderPipeline(name: string, cameras: MockCamera | MockCamera[]) {
        for (const cam of Array.isArray(cameras) ? cameras : [cameras]) attachTag(cam, name);
      },
      detachCamerasFromRenderPipeline(name: string, cameras: MockCamera | MockCamera[]) {
        for (const cam of Array.isArray(cameras) ? cameras : [cameras]) detachTag(cam, name);
      },
    },
    getEngine: () => engine,
  };

  class MockSSAO2RenderingPipeline {
    static IsSupported = true;
    name: string;
    samples = 16;
    textureSamples = 1;
    constructor(name: string, _scene: unknown, _ratio: unknown, cameras: MockCamera[]) {
      this.name = name;
      if (cameras.length > 0) scene.postProcessRenderPipelineManager.attachCamerasToRenderPipeline(name, cameras);
    }
    dispose() {
      for (const cam of [cam1, cam2]) detachTag(cam, this.name);
    }
  }

  let lastSsrPipeline: MockSSRRenderingPipeline | null = null;
  class MockSSRRenderingPipeline {
    name: string;
    isEnabled = true;
    samples = 1;
    ssrDownsample = 1;
    blurDownsample = 1;
    useFresnel = false;
    reflectivityThreshold = 0.08;
    blurDispersionStrength = 0.03;
    orthoDefineActive = false;
    defineRefreshCount = 0;
    private _environmentTexture: unknown = null;
    cameras: MockCamera[];
    constructor(name: string, _scene: unknown, cameras: MockCamera[]) {
      this.name = name;
      this.cameras = [...cameras];
      for (const cam of cameras) attachTag(cam, name);
      lastSsrPipeline = this;
    }
    get environmentTexture() {
      return this._environmentTexture;
    }
    set environmentTexture(value: unknown) {
      this._environmentTexture = value;
      // 模拟 Babylon.js ThinSSRPostProcess.environmentTexture setter 触发 _updateEffectDefines()
      this.defineRefreshCount += 1;
      this.orthoDefineActive = Boolean(this.cameras[0] && this.cameras[0].mode === 1);
    }
    addCamera(cam: MockCamera) {
      this.cameras.push(cam);
      attachTag(cam, this.name);
    }
    removeCamera(cam: MockCamera) {
      this.cameras = this.cameras.filter((c) => c !== cam);
      detachTag(cam, this.name);
    }
    dispose() {
      for (const cam of this.cameras) detachTag(cam, this.name);
      this.cameras = [];
    }
  }

  class MockDefaultRenderingPipeline {
    name: string;
    samples = 1;
    fxaaEnabled = false;
    bloomEnabled = false;
    bloomThreshold = 0.95;
    bloomKernel = 32;
    bloomWeight = 0.15;
    bloomScale = 0.5;
    sharpenEnabled = false;
    sharpen = { edgeAmount: 0, colorAmount: 1 };
    cameras: MockCamera[] = [];
    constructor(name: string) {
      this.name = name;
      image.applyByPostProcess = true;
    }
    addCamera(cam: MockCamera) {
      this.cameras.push(cam);
      attachTag(cam, this.name);
    }
    removeCamera(cam: MockCamera) {
      this.cameras = this.cameras.filter((c) => c !== cam);
      detachTag(cam, this.name);
    }
    dispose() {
      for (const cam of this.cameras) detachTag(cam, this.name);
      this.cameras = [];
    }
  }

  class MockFxaaPostProcess {
    name: string;
    camera: MockCamera | null;
    constructor(name: string, _options: unknown, camera: MockCamera | null) {
      this.name = name;
      this.camera = camera;
      attachTag(camera, name);
    }
    dispose(camera?: MockCamera) {
      detachTag(camera ?? this.camera, this.name);
    }
  }

  const pendingSsrImports: Array<(mod: { SSRRenderingPipeline: typeof MockSSRRenderingPipeline }) => void> = [];
  const vmApi = runInNewContext(combinedCode, {
    SSAO2RenderingPipeline: MockSSAO2RenderingPipeline,
    DefaultRenderingPipeline: MockDefaultRenderingPipeline,
    FxaaPostProcess: MockFxaaPostProcess,
    Effect: { prototype: { setTextureFromPostProcessOutput() {} } },
    ColorCurves: class { globalSaturation = 0; },
    ImageProcessingConfiguration: {
      TONEMAPPING_STANDARD: 0,
      TONEMAPPING_ACES: 1,
      TONEMAPPING_KHR_PBR_NEUTRAL: 2,
    },
    Color3: {
      FromHexString: () => ({ r: 0.1, g: 0.2, b: 0.3 }),
    },
    refreshSceneLightingMaterialDrawCaches() {},
    __mockDynamicImport: () => new Promise((resolve) => {
      pendingSsrImports.push(resolve);
    }),
  }) as {
    SceneSsrRuntime: new (scene: unknown, onRecreated?: () => void) => {
      sync: (mode: 'off' | 'balanced' | 'high') => boolean;
      reattachAfterUpstream: () => boolean;
      getState: () => { active: boolean; requested: boolean; mode: string; reason: string };
      dispose: () => void;
    };
    SceneAppearanceRuntime: new (scene: unknown) => {
      attachSsrRuntime: (ssr: unknown) => void;
      sync: (appearance: ReturnType<typeof normalizeSceneAppearanceConfig>) => void;
      handleUpstreamPipelineRecreated: () => void;
      dispose: () => void;
    };
    setSceneSsaoQualityBudget: (scene: unknown, budget: { performanceTier?: 'fidelity' | 'balanced' | 'performance' } | null) => boolean;
    setSceneSsrQualityBudget: (scene: unknown, budget: { performanceTier?: 'fidelity' | 'balanced' | 'performance' } | null) => boolean;
  };

  let ssrCallbackCount = 0;
  const appearance = new vmApi.SceneAppearanceRuntime(scene);
  const ssr = new vmApi.SceneSsrRuntime(scene, () => {
    ssrCallbackCount += 1;
    appearance.handleUpstreamPipelineRecreated();
  });
  appearance.attachSsrRuntime(ssr);

  // 1. 首次 SSR 懒加载竞态：SSR 处于 loading 期间切换 activeCamera(cam1 -> cam2)，
  //    结算后与下一帧渲染均不得让 SSAO2 倒置到 SSR/Bloom 之后
  appearance.sync(normalizeSceneAppearanceConfig({
    ssaoMode: 'high',
    ssrMode: 'balanced',
    bloomEnabled: true,
  }));
  assert.equal(ssr.getState().reason, 'loading');
  scene.activeCamera = cam2;
  assert.ok(pendingSsrImports.length >= 2);
  for (const resolve of pendingSsrImports.splice(0)) {
    resolve({ SSRRenderingPipeline: MockSSRRenderingPipeline });
  }
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(cam1.postProcessOrder, []);
  assert.deepEqual(cam2.postProcessOrder, ['sceneAppearanceSsao2', 'sceneAppearanceSsr', 'sceneAppearanceBloom']);
  beforeRender.notify(scene);
  assert.deepEqual(cam1.postProcessOrder, []);
  assert.deepEqual(cam2.postProcessOrder, ['sceneAppearanceSsao2', 'sceneAppearanceSsr', 'sceneAppearanceBloom']);

  // 切回 cam1 继续主场景断言
  scene.activeCamera = cam1;
  beforeRender.notify(scene);
  assert.deepEqual(cam2.postProcessOrder, []);
  assert.deepEqual(cam1.postProcessOrder, ['sceneAppearanceSsao2', 'sceneAppearanceSsr', 'sceneAppearanceBloom']);

  // 2. 保持 ssrMode='balanced' 不变，仅把 ssaoMode 从 high -> balanced（触发 SSAO2 单独重建）
  const callbacksBeforeSsaoChange = ssrCallbackCount;
  appearance.sync(normalizeSceneAppearanceConfig({
    ssaoMode: 'balanced',
    ssrMode: 'balanced',
    bloomEnabled: true,
  }));
  assert.equal(ssrCallbackCount, callbacksBeforeSsaoChange, 'reattachAfterUpstream 不得回呼 onPipelineRecreated 触发递归');
  assert.deepEqual(cam1.postProcessOrder, ['sceneAppearanceSsao2', 'sceneAppearanceSsr', 'sceneAppearanceBloom']);

  // 3. 随后切换相机 cam1 -> cam2，验证 cameraObserver 顺序正确且管线顺序仍为 SSAO2 -> SSR -> Bloom
  scene.activeCamera = cam2;
  beforeRender.notify(scene);
  assert.deepEqual(cam1.postProcessOrder, []);
  assert.deepEqual(cam2.postProcessOrder, ['sceneAppearanceSsao2', 'sceneAppearanceSsr', 'sceneAppearanceBloom']);

  // 4. 关闭 Bloom 改用独立 FXAA，再仅变更 SSAO2 high -> balanced 后切相机 cam2 -> cam1
  appearance.sync(normalizeSceneAppearanceConfig({
    ssaoMode: 'high',
    ssrMode: 'balanced',
    bloomEnabled: false,
  }));
  assert.deepEqual(cam2.postProcessOrder, ['sceneAppearanceSsao2', 'sceneAppearanceSsr', 'sceneAppearanceSsaoFxaa']);
  appearance.sync(normalizeSceneAppearanceConfig({
    ssaoMode: 'balanced',
    ssrMode: 'balanced',
    bloomEnabled: false,
  }));
  assert.deepEqual(cam2.postProcessOrder, ['sceneAppearanceSsao2', 'sceneAppearanceSsr', 'sceneAppearanceSsaoFxaa']);
  scene.activeCamera = cam1;
  beforeRender.notify(scene);
  assert.deepEqual(cam2.postProcessOrder, []);
  assert.deepEqual(cam1.postProcessOrder, ['sceneAppearanceSsao2', 'sceneAppearanceSsr', 'sceneAppearanceSsaoFxaa']);

  // 5. SSAO2 单独因性能预算变化（high 0.75 -> balanced 0.5）重建时，仍严格保序且切相机不乱序
  appearance.sync(normalizeSceneAppearanceConfig({
    ssaoMode: 'high',
    ssrMode: 'balanced',
    bloomEnabled: true,
  }));
  assert.deepEqual(cam1.postProcessOrder, ['sceneAppearanceSsao2', 'sceneAppearanceSsr', 'sceneAppearanceBloom']);
  const budgetRecreated = vmApi.setSceneSsaoQualityBudget(scene, { performanceTier: 'balanced' });
  assert.equal(budgetRecreated, true);
  assert.deepEqual(cam1.postProcessOrder, ['sceneAppearanceSsao2', 'sceneAppearanceSsr', 'sceneAppearanceBloom']);
  scene.activeCamera = cam2;
  beforeRender.notify(scene);
  assert.deepEqual(cam1.postProcessOrder, []);
  assert.deepEqual(cam2.postProcessOrder, ['sceneAppearanceSsao2', 'sceneAppearanceSsr', 'sceneAppearanceBloom']);

  // 6. WebGL 上下文恢复触发双方重建（含 SSR 先于 SSAO2 恢复的逆序场景）后仍严格保序，切相机不乱序
  contextRestored.notify(engine);
  assert.deepEqual(cam2.postProcessOrder, ['sceneAppearanceSsao2', 'sceneAppearanceSsr', 'sceneAppearanceBloom']);
  scene.activeCamera = cam1;
  beforeRender.notify(scene);
  assert.deepEqual(cam2.postProcessOrder, []);
  assert.deepEqual(cam1.postProcessOrder, ['sceneAppearanceSsao2', 'sceneAppearanceSsr', 'sceneAppearanceBloom']);

  // 7. SSAO2 重建与 activeCamera 变更发生在同一次 sync 中（SSR 复用但 cameraChanged=true），再次切相机仍保序
  vmApi.setSceneSsaoQualityBudget(scene, null);
  scene.activeCamera = cam2;
  appearance.sync(normalizeSceneAppearanceConfig({
    ssaoMode: 'balanced',
    ssrMode: 'balanced',
    bloomEnabled: true,
  }));
  assert.deepEqual(cam2.postProcessOrder, ['sceneAppearanceSsao2', 'sceneAppearanceSsr', 'sceneAppearanceBloom']);
  scene.activeCamera = cam1;
  beforeRender.notify(scene);
  assert.deepEqual(cam2.postProcessOrder, []);
  assert.deepEqual(cam1.postProcessOrder, ['sceneAppearanceSsao2', 'sceneAppearanceSsr', 'sceneAppearanceBloom']);

  // 8. 切相机尚未渲染时单独调用 setSceneSsrQualityBudget，渲染前后均严格保序（SSAO2 不掉队）
  scene.activeCamera = cam2;
  vmApi.setSceneSsrQualityBudget(scene, { performanceTier: 'balanced' });
  assert.deepEqual(cam1.postProcessOrder, []);
  assert.deepEqual(cam2.postProcessOrder, ['sceneAppearanceSsao2', 'sceneAppearanceSsr', 'sceneAppearanceBloom']);
  beforeRender.notify(scene);
  assert.deepEqual(cam1.postProcessOrder, []);
  assert.deepEqual(cam2.postProcessOrder, ['sceneAppearanceSsao2', 'sceneAppearanceSsr', 'sceneAppearanceBloom']);
  vmApi.setSceneSsrQualityBudget(scene, null);

  // 9. 同相机与跨相机 透视 <-> 正交 切换均刷新 SSR ORTHOGRAPHIC_CAMERA define 且不破坏顺序
  cam2.mode = 1;
  beforeRender.notify(scene);
  assert.equal(lastSsrPipeline?.orthoDefineActive, true, '同相机切正交必须刷新 ORTHOGRAPHIC_CAMERA define');
  assert.deepEqual(cam2.postProcessOrder, ['sceneAppearanceSsao2', 'sceneAppearanceSsr', 'sceneAppearanceBloom']);
  scene.activeCamera = cam1; // cam1 为透视 mode=0
  beforeRender.notify(scene);
  assert.equal(lastSsrPipeline?.orthoDefineActive, false, '跨相机从正交切回透视必须移除 ORTHOGRAPHIC_CAMERA define');
  assert.deepEqual(cam1.postProcessOrder, ['sceneAppearanceSsao2', 'sceneAppearanceSsr', 'sceneAppearanceBloom']);
  scene.activeCamera = cam2; // 切回正交 cam2
  beforeRender.notify(scene);
  assert.equal(lastSsrPipeline?.orthoDefineActive, true, '跨相机从透视切到正交必须启用 ORTHOGRAPHIC_CAMERA define');
  assert.deepEqual(cam2.postProcessOrder, ['sceneAppearanceSsao2', 'sceneAppearanceSsr', 'sceneAppearanceBloom']);

  appearance.dispose();
  assert.equal(beforeRender.activeCount(), 0);
  assert.equal(contextRestored.activeCount(), 0);
});
