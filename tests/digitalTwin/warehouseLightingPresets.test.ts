import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  DEFAULT_SCENE_APPEARANCE_CONFIG,
  DEFAULT_SCENE_LIGHTING_CONFIG,
  normalizeSceneAppearanceConfig,
  normalizeSceneLightingConfig,
} from '../../electron/shared/sceneLightingConfig.ts';
import {
  createDefaultEditorLightingConfig,
  GLB_STANDARD_ENVIRONMENT_ROTATION_DEGREES,
} from '../../electron/shared/glbStandardPreview.ts';
import { getSceneLightingBakeSignature } from '../../electron/shared/sceneLightingBakeContract.ts';
import {
  applyShadowDepthPercent,
  applyWarehouseLightingPreset,
  applyWarehouseQualityTier,
  detectWarehouseQualityTier,
  getShadowDepthPercent,
  WAREHOUSE_LIGHTING_PRESETS,
  WAREHOUSE_QUALITY_TIERS,
} from '../../electron/shared/warehouseLightingPresets.ts';
import {
  assertViewerTemplateSupportsScene,
  createViewerTemplateCapabilities,
  VIEWER_TEMPLATE_CAPABILITIES_PATH,
} from '../../electron/ipc/viewerTemplateCapabilities.ts';

test('旧默认配置与新增可选字段的缺省省略行为保持零漂移', () => {
  const lighting = normalizeSceneLightingConfig(undefined);
  const appearance = normalizeSceneAppearanceConfig(undefined);
  const editorDefault = createDefaultEditorLightingConfig();

  assert.deepEqual(lighting, DEFAULT_SCENE_LIGHTING_CONFIG);
  assert.deepEqual(appearance, DEFAULT_SCENE_APPEARANCE_CONFIG);
  assert.equal(Object.hasOwn(appearance, 'ssaoMode'), false);
  assert.equal(Object.hasOwn(lighting.shadows, 'receiverScope'), false);
  assert.equal(Object.hasOwn(lighting.shadows, 'skipSmallCastersMeters'), false);
  assert.equal(Object.hasOwn(lighting.shadows, 'skipGeneratedCargoCasters'), false);
  assert.equal(Object.hasOwn(lighting.shadows, 'respectEntityShadowOverrides'), false);
  assert.equal(Object.hasOwn(lighting.shadows, 'excludeEnvironmentShellCasters'), false);
  assert.equal(Object.hasOwn(lighting.shadows, 'mobileBlobShadows'), false);
  assert.equal(Object.hasOwn(lighting.shadows, 'ambientDarkening'), false);
  assert.equal(Object.hasOwn(lighting.shadows, 'color'), false);
  assert.equal(Object.hasOwn(editorDefault.environment ?? {}, 'preset'), false);

  const normalizedFalse = normalizeSceneLightingConfig({
    environment: { source: 'sandbox', rotationDegrees: 10, preset: 'warehouse-bright' },
    shadows: {
      receiverScope: 'invalid',
      skipSmallCastersMeters: 0,
      skipGeneratedCargoCasters: false,
      respectEntityShadowOverrides: false,
      excludeEnvironmentShellCasters: false,
      mobileBlobShadows: false,
      ambientDarkening: 0,
      color: '#000000',
    },
  });
  assert.equal(normalizedFalse.environment?.preset, 'warehouse-bright');
  assert.equal(Object.hasOwn(normalizedFalse.shadows, 'receiverScope'), false);
  assert.equal(Object.hasOwn(normalizedFalse.shadows, 'skipSmallCastersMeters'), false);
  assert.equal(Object.hasOwn(normalizedFalse.shadows, 'skipGeneratedCargoCasters'), false);
  assert.equal(Object.hasOwn(normalizedFalse.shadows, 'respectEntityShadowOverrides'), false);
  assert.equal(Object.hasOwn(normalizedFalse.shadows, 'excludeEnvironmentShellCasters'), false);
  assert.equal(Object.hasOwn(normalizedFalse.shadows, 'mobileBlobShadows'), false);
  assert.equal(Object.hasOwn(normalizedFalse.shadows, 'ambientDarkening'), false);
  assert.equal(Object.hasOwn(normalizedFalse.shadows, 'color'), false);

  const clamped = normalizeSceneLightingConfig({
    environment: { source: 'scene', preset: 'warehouse-bright' },
    shadows: {
      receiverScope: 'ground-only',
      skipSmallCastersMeters: 99,
      skipGeneratedCargoCasters: true,
      respectEntityShadowOverrides: true,
      excludeEnvironmentShellCasters: true,
      mobileBlobShadows: true,
      ambientDarkening: 2.5,
      color: '#1A2B4C',
    },
  });
  assert.equal(Object.hasOwn(clamped.environment ?? {}, 'preset'), false);
  assert.equal(clamped.shadows.receiverScope, 'ground-only');
  assert.equal(clamped.shadows.skipSmallCastersMeters, 10);
  assert.equal(clamped.shadows.skipGeneratedCargoCasters, true);
  assert.equal(clamped.shadows.respectEntityShadowOverrides, true);
  assert.equal(clamped.shadows.excludeEnvironmentShellCasters, true);
  assert.equal(clamped.shadows.mobileBlobShadows, true);
  assert.equal(clamped.shadows.ambientDarkening, 1);
  assert.equal(clamped.shadows.color, '#1a2b4c');

  const ssaoOff = normalizeSceneAppearanceConfig({ ssaoMode: 'off' });
  assert.equal(Object.hasOwn(ssaoOff, 'ssaoMode'), false);
  assert.equal(normalizeSceneAppearanceConfig({ ssaoMode: 'balanced' }).ssaoMode, 'balanced');
  assert.equal(normalizeSceneAppearanceConfig({ ssaoMode: 'high' }).ssaoMode, 'high');
});

test('智慧仓储预设与Babylon默认预设关闭离线烘焙、按预期应用阴影与外观，并保留规则和扩展字段', () => {
  assert.equal(WAREHOUSE_LIGHTING_PRESETS.length, 4);
  assert.equal(WAREHOUSE_QUALITY_TIERS.length, 3);

  const policy = { version: 1 as const, defaults: { castShadows: false }, rules: [] };
  const baseLighting = normalizeSceneLightingConfig({
    policy,
    disabledLightIds: ['lamp-1'],
    customField: 'keep',
  });
  const baseAppearance = normalizeSceneAppearanceConfig({ customAppearance: 42 });

  for (const preset of WAREHOUSE_LIGHTING_PRESETS) {
    const applied = applyWarehouseLightingPreset(baseLighting, baseAppearance, preset.id);
    assert.equal(applied.lighting.bake.enabled, false);
    assert.equal(applied.lighting.shadows.enabled, true);
    assert.equal(applied.lighting.shadows.darkness, 0, `${preset.id} 方向光阴影应全遮挡以确保地面阴影清晰`);
    assert.ok((applied.lighting.shadows.ambientDarkening ?? 0) >= 0.45, `${preset.id} 应启用环境压暗防止 IBL/补光冲淡阴影`);
    assert.ok(applied.lighting.main.intensity >= 2.2, `${preset.id} 主方向光强度应足够以压过 PBR 补光与环境光`);
    assert.ok(applied.lighting.fill.intensity <= 0.15, `${preset.id} 补光强度应适度克制避免冲淡阴影`);
    assert.ok(applied.lighting.environmentIntensity <= 0.35, `${preset.id} 环境光强度应与主光保持阴影对比`);
    assert.ok(applied.lighting.shadows.bias <= 0.001, `${preset.id} 阴影偏移应克制防止地面悬空断影`);
    assert.deepEqual(applied.lighting.policy, policy);
    assert.deepEqual(applied.lighting.disabledLightIds, ['lamp-1']);
    assert.equal((applied.lighting as Record<string, unknown>).customField, 'keep');
    assert.equal((applied.appearance as Record<string, unknown>).customAppearance, 42);
    if (preset.id !== 'babylon-default') {
      assert.equal(applied.lighting.shadows.managementMode, 'automatic');
      assert.equal(applied.lighting.shadows.respectEntityShadowOverrides, true);
      assert.equal(applied.lighting.shadows.skipGeneratedCargoCasters, true);
      assert.equal(applied.appearance.toneMappingEnabled, true);
      assert.equal(applied.appearance.ssaoMode, 'balanced');
    }
  }
  const bright = applyWarehouseLightingPreset(baseLighting, baseAppearance, 'warehouse-bright');
  const dark = applyWarehouseLightingPreset(baseLighting, baseAppearance, 'warehouse-dark-screen');
  const outdoor = applyWarehouseLightingPreset(baseLighting, baseAppearance, 'warehouse-outdoor');
  assert.equal(bright.lighting.shadows.distanceMeters, 0, '单图 balanced 预设使用自动深度拟合，避免裁剪原点后方阴影');
  assert.equal(dark.lighting.shadows.distanceMeters, 0, '暗黑大屏单图 balanced 预设使用自动深度拟合');
  assert.equal(outdoor.lighting.shadows.distanceMeters, 160, '室外 CSM 级联阴影保留 160m 相机空间距离');
  assert.equal(bright.lighting.shadows.excludeEnvironmentShellCasters, true, '室内明亮仓默认开启防屋顶/楼板挡光');
  assert.equal(dark.lighting.shadows.excludeEnvironmentShellCasters, true, '室内暗黑仓默认开启防屋顶/楼板挡光');
  assert.equal(Object.hasOwn(outdoor.lighting.shadows, 'excludeEnvironmentShellCasters'), false, '室外物流园区默认保留建筑外墙投影');
  assert.ok(bright.lighting.shadows.bias <= 0.001 && dark.lighting.shadows.bias <= 0.001);
  assert.ok(bright.lighting.main.intensity >= 1.8 && bright.lighting.shadows.darkness <= 0.25);
  assert.ok(dark.lighting.main.intensity >= 1.5 && dark.lighting.shadows.darkness <= 0.25);
  assert.ok(outdoor.lighting.main.intensity >= 2.0 && outdoor.lighting.shadows.darkness <= 0.2);

  // 从暗黑大屏 + 流畅档切回 Babylon 默认，应还原官方默认环境光、原始外观并保持清晰的地面阴影对比
  const darkPerf = applyWarehouseQualityTier(dark.lighting, dark.appearance, 'performance');
  const restoredDefault = applyWarehouseLightingPreset(
    darkPerf.lighting,
    darkPerf.appearance,
    'babylon-default',
  );
  assert.equal(restoredDefault.lighting.environment?.source, 'sandbox');
  assert.equal(
    restoredDefault.lighting.environment?.rotationDegrees,
    GLB_STANDARD_ENVIRONMENT_ROTATION_DEGREES,
  );
  assert.equal(Object.hasOwn(restoredDefault.lighting.environment ?? {}, 'preset'), false);
  assert.equal(restoredDefault.lighting.main.source, DEFAULT_SCENE_LIGHTING_CONFIG.main.source);
  assert.equal(restoredDefault.lighting.main.enabled, DEFAULT_SCENE_LIGHTING_CONFIG.main.enabled);
  assert.equal(restoredDefault.lighting.main.color, DEFAULT_SCENE_LIGHTING_CONFIG.main.color);
  assert.equal(restoredDefault.lighting.main.azimuthDegrees, DEFAULT_SCENE_LIGHTING_CONFIG.main.azimuthDegrees);
  assert.equal(restoredDefault.lighting.main.elevationDegrees, DEFAULT_SCENE_LIGHTING_CONFIG.main.elevationDegrees);
  assert.equal(restoredDefault.lighting.main.intensity, 2.2);
  assert.equal(restoredDefault.lighting.fill.color, DEFAULT_SCENE_LIGHTING_CONFIG.fill.color);
  assert.equal(restoredDefault.lighting.fill.groundColor, DEFAULT_SCENE_LIGHTING_CONFIG.fill.groundColor);
  assert.equal(restoredDefault.lighting.fill.intensity, 0.14);
  assert.equal(restoredDefault.lighting.environmentIntensity, 0.35);
  assert.equal(
    restoredDefault.lighting.allowDayNightCycle,
    DEFAULT_SCENE_LIGHTING_CONFIG.allowDayNightCycle,
  );
  assert.equal(restoredDefault.lighting.shadows.enabled, true);
  assert.equal(restoredDefault.lighting.shadows.quality, DEFAULT_SCENE_LIGHTING_CONFIG.shadows.quality);
  assert.equal(restoredDefault.lighting.shadows.distanceMeters, DEFAULT_SCENE_LIGHTING_CONFIG.shadows.distanceMeters);
  assert.equal(restoredDefault.lighting.shadows.darkness, 0);
  assert.equal(restoredDefault.lighting.shadows.ambientDarkening, 0.55);
  assert.equal(Object.hasOwn(restoredDefault.lighting.shadows, 'color'), false);
  assert.equal(restoredDefault.lighting.shadows.bias, 0.0006);
  assert.equal(restoredDefault.lighting.shadows.normalBias, 0.018);
  assert.equal(Object.hasOwn(restoredDefault.lighting.shadows, 'managementMode'), false);
  assert.equal(Object.hasOwn(restoredDefault.lighting.shadows, 'receiverScope'), false);
  assert.equal(Object.hasOwn(restoredDefault.lighting.shadows, 'skipSmallCastersMeters'), false);
  assert.equal(Object.hasOwn(restoredDefault.lighting.shadows, 'skipGeneratedCargoCasters'), false);
  assert.equal(Object.hasOwn(restoredDefault.lighting.shadows, 'respectEntityShadowOverrides'), false);
  assert.equal(Object.hasOwn(restoredDefault.lighting.shadows, 'excludeEnvironmentShellCasters'), false);
  assert.equal(Object.hasOwn(restoredDefault.lighting.shadows, 'mobileBlobShadows'), false);
  assert.equal(Object.hasOwn(restoredDefault.appearance, 'ssaoMode'), false);
  assert.equal(restoredDefault.appearance.toneMappingEnabled, false);
  assert.equal(restoredDefault.appearance.fogEnabled, false);
  assert.equal(restoredDefault.appearance.backgroundColor, DEFAULT_SCENE_APPEARANCE_CONFIG.backgroundColor);
  assert.equal(restoredDefault.appearance.skyboxVisible, DEFAULT_SCENE_APPEARANCE_CONFIG.skyboxVisible);
  assert.equal(restoredDefault.appearance.exposure, DEFAULT_SCENE_APPEARANCE_CONFIG.exposure);
  assert.equal(restoredDefault.appearance.contrast, DEFAULT_SCENE_APPEARANCE_CONFIG.contrast);
  assert.deepEqual(restoredDefault.lighting.policy, policy);
  assert.deepEqual(restoredDefault.lighting.disabledLightIds, ['lamp-1']);
  assert.equal((restoredDefault.lighting as Record<string, unknown>).customField, 'keep');
  assert.equal((restoredDefault.appearance as Record<string, unknown>).customAppearance, 42);
});

test('统一阴影深浅百分比与 darkness / ambientDarkening 双向换算一致，且保留阴影颜色', () => {
  const base = normalizeSceneLightingConfig({ shadows: { color: '#14284a' } }).shadows;
  assert.equal(getShadowDepthPercent({ darkness: 0.85 }), 0);
  assert.equal(getShadowDepthPercent({ darkness: 0.32 }), 31);
  assert.equal(getShadowDepthPercent({ darkness: 0 }), 50);
  assert.equal(getShadowDepthPercent({ darkness: 0, ambientDarkening: 0.95 }), 100);

  for (const pct of [0, 25, 50, 75, 90, 100]) {
    const next = applyShadowDepthPercent(base, pct);
    assert.equal(getShadowDepthPercent(next), pct);
    assert.equal(next.color, '#14284a');
    if (pct <= 50) {
      assert.equal(Object.hasOwn(next, 'ambientDarkening'), false);
    } else {
      assert.equal(next.darkness, 0);
      assert.ok((next.ambientDarkening ?? 0) > 0);
    }
  }
});

test('仓储三档画质切换与反向识别一致，且保持原有光源风格', () => {
  const { lighting, appearance } = applyWarehouseLightingPreset(undefined, undefined, 'warehouse-bright');

  for (const tier of ['performance', 'standard', 'high'] as const) {
    const switched = applyWarehouseQualityTier(lighting, appearance, tier);
    assert.equal(detectWarehouseQualityTier(switched.lighting, switched.appearance), tier);
    assert.deepEqual(switched.lighting.main, lighting.main);
    assert.deepEqual(switched.lighting.environment, lighting.environment);
  }

  const perf = applyWarehouseQualityTier(lighting, appearance, 'performance');
  assert.equal(perf.lighting.shadows.receiverScope, 'ground-only');
  assert.equal(perf.lighting.shadows.distanceMeters, 0);
  assert.equal(perf.lighting.shadows.mobileBlobShadows, true);
  assert.equal(perf.appearance.ssaoMode, undefined);

  const std = applyWarehouseQualityTier(lighting, appearance, 'standard');
  assert.equal(std.lighting.shadows.distanceMeters, 0);
  const high = applyWarehouseQualityTier(lighting, appearance, 'high');
  assert.equal(high.lighting.shadows.distanceMeters, 120);

  const custom = { ...perf, lighting: { ...perf.lighting, shadows: { ...perf.lighting.shadows, darkness: 0.25 } } };
  assert.equal(detectWarehouseQualityTier(custom.lighting, custom.appearance), 'performance');

  const modifiedTier = {
    ...perf,
    appearance: normalizeSceneAppearanceConfig({ ...perf.appearance, ssaoMode: 'balanced' }),
  };
  assert.equal(detectWarehouseQualityTier(modifiedTier.lighting, modifiedTier.appearance), 'custom');
});

test('SSAO与仓储阴影过滤不影响GI签名，而不同内置仓储环境贴图区分GI输入', () => {
  const base = {
    entities: {},
    sceneSettings: {
      lighting: createDefaultEditorLightingConfig(),
      appearance: normalizeSceneAppearanceConfig(undefined),
    },
  };
  const sandboxSig = getSceneLightingBakeSignature(base);

  const withRuntimeOptimizations = {
    ...base,
    sceneSettings: {
      lighting: normalizeSceneLightingConfig({
        ...base.sceneSettings.lighting,
        shadows: {
          ...base.sceneSettings.lighting.shadows,
          managementMode: 'automatic',
          receiverScope: 'ground-only',
          skipSmallCastersMeters: 0.8,
          skipGeneratedCargoCasters: true,
          respectEntityShadowOverrides: true,
          excludeEnvironmentShellCasters: true,
          mobileBlobShadows: true,
          ambientDarkening: 0.8,
          color: '#102440',
        },
      }),
      appearance: normalizeSceneAppearanceConfig({
        ...base.sceneSettings.appearance,
        ssaoMode: 'high',
      }),
    },
  };
  assert.equal(getSceneLightingBakeSignature(withRuntimeOptimizations), sandboxSig);

  const brightEnv = {
    ...base,
    sceneSettings: {
      ...base.sceneSettings,
      lighting: normalizeSceneLightingConfig({
        ...base.sceneSettings.lighting,
        environment: { source: 'sandbox', rotationDegrees: 0, preset: 'warehouse-bright' },
      }),
    },
  };
  const darkEnv = {
    ...base,
    sceneSettings: {
      ...base.sceneSettings,
      lighting: normalizeSceneLightingConfig({
        ...base.sceneSettings.lighting,
        environment: { source: 'sandbox', rotationDegrees: 0, preset: 'warehouse-dark' },
      }),
    },
  };
  const brightSig = getSceneLightingBakeSignature(brightEnv);
  const darkSig = getSceneLightingBakeSignature(darkEnv);
  assert.notEqual(brightSig, sandboxSig);
  assert.notEqual(darkSig, sandboxSig);
  assert.notEqual(brightSig, darkSig);
});

test('Viewer能力清单按需校验SSAO2、仓储阴影过滤与内置仓储环境贴图', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'viewer-warehouse-cap-'));
  t.after(async () => {
    if (path.dirname(root) === path.resolve(os.tmpdir()) && path.basename(root).startsWith('viewer-warehouse-cap-')) {
      await rm(root, { recursive: true, force: true });
    }
  });

  const files: { sourcePath: string; destinationRelativePath: string; size: number }[] = [];
  const entries = [
    { path: 'index.html', content: '<script src="./assets/index.js"></script>' },
    { path: 'assets/index.js', content: 'viewer entry' },
  ];
  const images = Array.from({ length: 10 }, (_, index) => ({
    id: `asset-${index + 1}`,
    path: `assets/asset-${index + 1}.webp`,
    content: `img-${index + 1}`,
  }));
  const add = async (relativePath: string, content: string) => {
    const sourcePath = path.join(root, relativePath);
    await mkdir(path.dirname(sourcePath), { recursive: true });
    await writeFile(sourcePath, content);
    const existing = files.findIndex(item => item.destinationRelativePath === relativePath);
    const record = { sourcePath, destinationRelativePath: relativePath, size: Buffer.byteLength(content) };
    if (existing < 0) files.push(record);
    else files[existing] = record;
  };
  for (const item of [...entries, ...images]) await add(item.path, item.content);

  const manifest = createViewerTemplateCapabilities(entries, images);
  await add(VIEWER_TEMPLATE_CAPABILITIES_PATH, JSON.stringify(manifest));

  const applied = applyWarehouseLightingPreset(undefined, undefined, 'warehouse-bright');
  const warehouseScene = JSON.stringify({
    version: 7,
    scene: { sceneSettings: { lighting: applied.lighting, appearance: applied.appearance } },
  });
  await assertViewerTemplateSupportsScene(warehouseScene, files, new AbortController().signal);

  const legacyManifest = structuredClone(manifest);
  delete legacyManifest.appearanceFeatures;
  await add(VIEWER_TEMPLATE_CAPABILITIES_PATH, JSON.stringify(legacyManifest));
  await assert.rejects(
    assertViewerTemplateSupportsScene(warehouseScene, files, new AbortController().signal),
    /SSAO2/,
  );

  const noEnvManifest = structuredClone(manifest);
  noEnvManifest.builtinEnvironments = ['sandbox-default-v1'];
  await add(VIEWER_TEMPLATE_CAPABILITIES_PATH, JSON.stringify(noEnvManifest));
  await assert.rejects(
    assertViewerTemplateSupportsScene(warehouseScene, files, new AbortController().signal),
    /warehouse-bright-v1/,
  );

  const noFilterManifest = structuredClone(manifest);
  noFilterManifest.shadowModes = ['automatic-v1'];
  await add(VIEWER_TEMPLATE_CAPABILITIES_PATH, JSON.stringify(noFilterManifest));
  await assert.rejects(
    assertViewerTemplateSupportsScene(warehouseScene, files, new AbortController().signal),
    /仓储分层阴影/,
  );

  assert.equal(
    manifest.appearanceFeatures?.includes('ssao2-v1'),
    true,
  );

  // Babylon 默认预设不依赖仓储专属环境、SSAO2 或仓储阴影过滤能力，但依赖 shadow-appearance-v1
  const babylonDefault = applyWarehouseLightingPreset(applied.lighting, applied.appearance, 'babylon-default');
  const babylonDefaultScene = JSON.stringify({
    version: 7,
    scene: { sceneSettings: { lighting: babylonDefault.lighting, appearance: babylonDefault.appearance } },
  });
  const missingAppearanceManifest = structuredClone(manifest);
  delete missingAppearanceManifest.appearanceFeatures;
  missingAppearanceManifest.builtinEnvironments = ['sandbox-default-v1'];
  missingAppearanceManifest.shadowModes = ['automatic-v1'];
  await add(VIEWER_TEMPLATE_CAPABILITIES_PATH, JSON.stringify(missingAppearanceManifest));
  await assert.rejects(
    assertViewerTemplateSupportsScene(babylonDefaultScene, files, new AbortController().signal),
    /阴影颜色与环境压暗/,
  );

  const minimalManifest = structuredClone(missingAppearanceManifest);
  minimalManifest.shadowModes = ['automatic-v1', 'shadow-appearance-v1'];
  await add(VIEWER_TEMPLATE_CAPABILITIES_PATH, JSON.stringify(minimalManifest));
  await assertViewerTemplateSupportsScene(babylonDefaultScene, files, new AbortController().signal);

  assert.ok(createHash('sha256').update(entries[0].content).digest('hex'));
});
