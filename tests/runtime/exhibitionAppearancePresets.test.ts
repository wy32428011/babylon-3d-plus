import assert from 'node:assert/strict';
import test from 'node:test';
import {
  applyExhibitionLightingPreset,
  applyWarehouseLightingPreset,
  EXHIBITION_LIGHTING_PRESETS,
} from '../../electron/shared/warehouseLightingPresets.ts';
import {
  normalizeSceneAppearanceConfig,
  normalizeSceneLightingConfig,
} from '../../electron/shared/sceneLightingConfig.ts';
import { getSceneLightingBakeSignature } from '../../electron/shared/sceneLightingBakeContract.ts';
import { resolveTieredPipelineMsaaSamples } from '../../src/runtime/babylon/SceneAppearanceRuntime.ts';

test('3 套工业展厅精修预设正确配置色调映射/SSAO/SSR/锐化/抗闪烁，保留策略字段且不影响离线 GI 签名', () => {
  assert.equal(EXHIBITION_LIGHTING_PRESETS.length, 3);

  const policy = { version: 1 as const, defaults: { castShadows: true }, rules: [] };
  const baseLighting = normalizeSceneLightingConfig({ policy, disabledLightIds: ['custom-light'], extTag: 'preserve-me' });
  const baseAppearance = normalizeSceneAppearanceConfig({ customMeta: 42 });

  // 1. 精密工业展厅（亮景）：PBR Neutral + 4K 封顶 SSAO2 + 轻量 SSR + 锐化 0.22 + 抖动 + 0.35 阴影压暗
  const bright = applyExhibitionLightingPreset(baseLighting, baseAppearance, 'exhibition-precision-bright');
  assert.equal(bright.appearance.toneMappingEnabled, true);
  assert.equal(bright.appearance.toneMappingType, 'pbr-neutral');
  assert.equal(bright.appearance.ssaoMode, 'balanced');
  assert.equal(bright.appearance.ssrMode, 'balanced');
  assert.equal(bright.appearance.sharpenAmount, 0.22);
  assert.equal(bright.appearance.ditheringEnabled, true);
  assert.equal(bright.appearance.bloomMsaaEnabled, true);
  assert.equal(bright.lighting.shadows.ambientDarkening, 0.35);
  assert.deepEqual(bright.lighting.policy, policy);
  assert.deepEqual(bright.lighting.disabledLightIds, ['custom-light']);
  assert.equal((bright.lighting as Record<string, unknown>).extTag, 'preserve-me');
  assert.equal((bright.appearance as Record<string, unknown>).customMeta, 42);

  // 2. 科技蓝调指挥中心（暗景）：ACES + 0.92 精选 Bloom + SSR + 暗角 1.2 + 距离雾
  const dark = applyExhibitionLightingPreset(baseLighting, baseAppearance, 'exhibition-command-dark');
  assert.equal(dark.appearance.toneMappingEnabled, true);
  assert.equal(dark.appearance.toneMappingType, undefined, '默认 ACES 省略 toneMappingType');
  assert.equal(dark.appearance.bloomEnabled, true);
  assert.equal(dark.appearance.bloomThreshold, 0.92);
  assert.equal(dark.appearance.ssrMode, 'balanced');
  assert.equal(dark.appearance.vignetteWeight, 1.2);
  assert.equal(dark.appearance.fogEnabled, true);

  // 3. 真实自然日光园区（室外/GIS）：CSM 160m + 室外大气雾 + 关闭室内 SSR
  const outdoor = applyExhibitionLightingPreset(baseLighting, baseAppearance, 'exhibition-daylight-gis');
  assert.equal(outdoor.lighting.shadows.distanceMeters, 160);
  assert.equal(outdoor.lighting.shadows.quality, 'quality');
  assert.equal(outdoor.appearance.skyboxVisible, true);
  assert.equal(outdoor.appearance.fogEnabled, true);
  assert.equal(Object.hasOwn(outdoor.appearance, 'ssrMode'), false);

  // 纯外观改动不污染离线 GI 物理签名
  const sigA = getSceneLightingBakeSignature({ sceneSettings: { lighting: bright.lighting, appearance: bright.appearance } });
  const sigB = getSceneLightingBakeSignature({ sceneSettings: { lighting: bright.lighting, appearance: baseAppearance } });
  assert.equal(sigA, sigB);

  // 连续切换 3 套展厅预设时，前一套的 toneMappingType / bloomThreshold / excludeEnvironmentShellCasters 不得泄漏到下一套
  const brightToDark = applyExhibitionLightingPreset(bright.lighting, bright.appearance, 'exhibition-command-dark');
  assert.equal(brightToDark.appearance.toneMappingType, undefined, '亮景切暗景必须清除 pbr-neutral 以恢复 ACES');
  const darkToOutdoor = applyExhibitionLightingPreset(brightToDark.lighting, brightToDark.appearance, 'exhibition-daylight-gis');
  assert.equal(darkToOutdoor.appearance.toneMappingType, undefined, '暗景切日光园区必须保持默认 ACES');
  assert.equal(Object.hasOwn(darkToOutdoor.appearance, 'bloomThreshold'), false, '切日光园区不得残留暗景 bloomThreshold');
  assert.equal(Object.hasOwn(darkToOutdoor.lighting.shadows, 'excludeEnvironmentShellCasters'), false, '室外日光园区不应残留室内排除建筑投影');
  const darkToBright = applyExhibitionLightingPreset(brightToDark.lighting, brightToDark.appearance, 'exhibition-precision-bright');
  assert.equal(darkToBright.appearance.toneMappingType, 'pbr-neutral');
  assert.equal(Object.hasOwn(darkToBright.appearance, 'bloomThreshold'), false);

  // 一键还原 Babylon 默认彻底清除展厅外观附加字段
  const restored = applyWarehouseLightingPreset(dark.lighting, dark.appearance, 'babylon-default');
  assert.equal(Object.hasOwn(restored.appearance, 'bloomMsaaEnabled'), false);
  assert.equal(Object.hasOwn(restored.appearance, 'ssrMode'), false);
  assert.equal(Object.hasOwn(restored.appearance, 'sharpenAmount'), false);
  assert.equal(Object.hasOwn(restored.appearance, 'ditheringEnabled'), false);
});

test('resolveTieredPipelineMsaaSamples 在独显启用 4x/2x MSAA 防 4K 细线闪烁，核显/流畅档自动退回 1x + FXAA 保帧', () => {
  assert.equal(resolveTieredPipelineMsaaSamples(true, true, 8, 'fidelity', false), 4);
  assert.equal(resolveTieredPipelineMsaaSamples(true, true, 8, 'balanced', false), 2);
  assert.equal(resolveTieredPipelineMsaaSamples(true, true, 8, 'performance', false), 1);
  assert.equal(resolveTieredPipelineMsaaSamples(true, true, 8, 'fidelity', true), 1, 'T0 核显应收敛至 1x 保帧');
  assert.equal(resolveTieredPipelineMsaaSamples(true, true, 8, 'balanced', true), 1);
  assert.equal(resolveTieredPipelineMsaaSamples(false, true, 8, 'fidelity', false), 1);
  assert.equal(resolveTieredPipelineMsaaSamples(true, false, 8, 'fidelity', false), 1);
});
