import {
  DEFAULT_SCENE_APPEARANCE_CONFIG,
  DEFAULT_SCENE_LIGHTING_CONFIG,
  normalizeSceneAppearanceConfig,
  normalizeSceneLightingConfig,
  type SceneAppearanceConfig,
  type SceneLightingConfig,
} from './sceneLightingConfig.ts';
import { GLB_STANDARD_ENVIRONMENT_ROTATION_DEGREES } from './glbStandardPreview.ts';

export type WarehouseLightingPresetId =
  | 'warehouse-bright'
  | 'warehouse-dark-screen'
  | 'warehouse-outdoor'
  | 'babylon-default';
export type WarehouseQualityTier = 'performance' | 'standard' | 'high';

export type WarehouseLightingPresetDefinition = {
  readonly id: WarehouseLightingPresetId;
  readonly name: string;
  readonly subtitle: string;
};

export type WarehouseQualityTierDefinition = {
  readonly id: WarehouseQualityTier;
  readonly name: string;
  readonly subtitle: string;
};

export const WAREHOUSE_LIGHTING_PRESETS: readonly WarehouseLightingPresetDefinition[] = Object.freeze([
  Object.freeze({ id: 'warehouse-bright', name: '明亮洁净仓', subtitle: '中性白光 · 清晰地坪 · 默认推荐' }),
  Object.freeze({ id: 'warehouse-dark-screen', name: '科技暗黑大屏', subtitle: '深蓝底色 · 突出告警与轨迹' }),
  Object.freeze({ id: 'warehouse-outdoor', name: '室外物流园区', subtitle: '日光主投 · 远距级联阴影' }),
  Object.freeze({ id: 'babylon-default', name: 'Babylon 默认', subtitle: '官方默认环境光 · 还原初始光照与阴影' }),
]);

export const WAREHOUSE_QUALITY_TIERS: readonly WarehouseQualityTierDefinition[] = Object.freeze([
  Object.freeze({ id: 'performance', name: '流畅', subtitle: '仅地面阴影 + 底盘软影，适合超大库/核显' }),
  Object.freeze({ id: 'standard', name: '标准', subtitle: '过滤小货物 + 半分辨率 SSAO2，均衡推荐' }),
  Object.freeze({ id: 'high', name: '高清', subtitle: '2048 级联阴影 + 高精度 SSAO2，适合独显大屏' }),
]);

export const SHADOW_DEPTH_MAX_AMBIENT_DARKENING = 0.95;

/**
 * 将场景阴影的「原生方向光 darkness + 环境压暗 ambientDarkening」统一映射为 0–100% 直观深浅百分比：
 * - 0%～50%：仅调节原生方向光阴影 darkness（0.85 → 0），兼容旧场景与柔和浅影；
 * - 50%～100%：方向光阴影置最深（darkness = 0），并线性加强阴影内环境光/补光/反射压暗（0 → 0.95）。
 */
export function getShadowDepthPercent(shadows: Pick<SceneLightingConfig['shadows'], 'darkness' | 'ambientDarkening'>): number {
  const ambient = typeof shadows.ambientDarkening === 'number' && Number.isFinite(shadows.ambientDarkening)
    ? Math.max(0, Math.min(1, shadows.ambientDarkening))
    : 0;
  if (ambient > 0) {
    return Math.min(100, Math.round(50 + (Math.min(SHADOW_DEPTH_MAX_AMBIENT_DARKENING, ambient) / SHADOW_DEPTH_MAX_AMBIENT_DARKENING) * 50));
  }
  const darkness = typeof shadows.darkness === 'number' && Number.isFinite(shadows.darkness)
    ? Math.max(0, Math.min(0.85, shadows.darkness))
    : 0.32;
  return Math.max(0, Math.min(50, Math.round((1 - darkness / 0.85) * 50)));
}

/** 按 0–100% 统一深浅值更新阴影配置，保留既有阴影颜色、质量档及仓储过滤选项。 */
export function applyShadowDepthPercent(
  shadows: SceneLightingConfig['shadows'],
  percent: number,
): SceneLightingConfig['shadows'] {
  const safePercent = Number.isFinite(percent) ? Math.max(0, Math.min(100, percent)) : getShadowDepthPercent(shadows);
  const next: SceneLightingConfig['shadows'] = { ...shadows };
  if (safePercent <= 50) {
    next.darkness = Math.round(0.85 * (1 - safePercent / 50) * 10000) / 10000;
    delete next.ambientDarkening;
  } else {
    next.darkness = 0;
    next.ambientDarkening = Math.round(((safePercent - 50) / 50) * SHADOW_DEPTH_MAX_AMBIENT_DARKENING * 10000) / 10000;
  }
  return next;
}

/** 应用智慧仓储实时预设或还原 Babylon 默认光照，保留既有规则、已保存烘焙结果和禁用灯清单。 */
export function applyWarehouseLightingPreset(
  currentLighting: SceneLightingConfig | undefined,
  currentAppearance: SceneAppearanceConfig | undefined,
  presetId: WarehouseLightingPresetId,
): { lighting: SceneLightingConfig; appearance: SceneAppearanceConfig } {
  const lighting = normalizeSceneLightingConfig(currentLighting);
  const appearance = normalizeSceneAppearanceConfig(currentAppearance);

  if (presetId === 'babylon-default') {
    const nextEnvironment: NonNullable<SceneLightingConfig['environment']> = {
      ...lighting.environment,
      source: 'sandbox',
      rotationDegrees: GLB_STANDARD_ENVIRONMENT_ROTATION_DEGREES,
    };
    delete nextEnvironment.preset;

    const nextShadows: SceneLightingConfig['shadows'] = {
      ...lighting.shadows,
      ...DEFAULT_SCENE_LIGHTING_CONFIG.shadows,
      darkness: 0,
      ambientDarkening: 0.55,
      bias: 0.0006,
      normalBias: 0.018,
    };
    delete nextShadows.managementMode;
    delete nextShadows.receiverScope;
    delete nextShadows.skipSmallCastersMeters;
    delete nextShadows.skipGeneratedCargoCasters;
    delete nextShadows.respectEntityShadowOverrides;
    delete nextShadows.excludeEnvironmentShellCasters;
    delete nextShadows.mobileBlobShadows;
    delete nextShadows.color;

    const nextAppearance: SceneAppearanceConfig = {
      ...appearance,
      ...DEFAULT_SCENE_APPEARANCE_CONFIG,
    };
    delete nextAppearance.ssaoMode;

    return {
      lighting: normalizeSceneLightingConfig({
        ...lighting,
        main: { ...lighting.main, ...DEFAULT_SCENE_LIGHTING_CONFIG.main, intensity: 2.2 },
        fill: { ...lighting.fill, ...DEFAULT_SCENE_LIGHTING_CONFIG.fill, intensity: 0.14 },
        environmentIntensity: 0.35,
        environment: nextEnvironment,
        allowDayNightCycle: DEFAULT_SCENE_LIGHTING_CONFIG.allowDayNightCycle,
        shadows: nextShadows,
        bake: { ...lighting.bake, enabled: false },
      }),
      appearance: normalizeSceneAppearanceConfig(nextAppearance),
    };
  }

  const commonShadows: SceneLightingConfig['shadows'] = {
    ...lighting.shadows,
    enabled: true,
    managementMode: 'automatic',
    respectEntityShadowOverrides: true,
    skipGeneratedCargoCasters: true,
    skipSmallCastersMeters: 0.8,
  };
  delete commonShadows.receiverScope;
  delete commonShadows.mobileBlobShadows;
  delete commonShadows.excludeEnvironmentShellCasters;
  delete commonShadows.color;

  if (presetId === 'warehouse-bright') {
    return {
      lighting: normalizeSceneLightingConfig({
        ...lighting,
        main: { ...lighting.main, source: 'managed', enabled: true, color: '#fffdf8', azimuthDegrees: 325, elevationDegrees: 52, intensity: 3.0 },
        fill: { ...lighting.fill, intensity: 0.14, color: '#e2ecf8', groundColor: '#46505d' },
        environmentIntensity: 0.28,
        environment: { ...lighting.environment, source: 'sandbox', preset: 'warehouse-bright', rotationDegrees: 0 },
        shadows: { ...commonShadows, quality: 'balanced', darkness: 0, ambientDarkening: 0.52, distanceMeters: 0, bias: 0.0006, normalBias: 0.018, excludeEnvironmentShellCasters: true },
        bake: { ...lighting.bake, enabled: false },
      }),
      appearance: normalizeSceneAppearanceConfig({
        ...appearance,
        backgroundColor: '#e3eaf1',
        skyboxVisible: false,
        exposure: 1.08,
        contrast: 1.1,
        toneMappingEnabled: true,
        glowIntensity: 0.4,
        bloomEnabled: false,
        ssaoMode: 'balanced',
        fogEnabled: false,
      }),
    };
  }

  if (presetId === 'warehouse-dark-screen') {
    return {
      lighting: normalizeSceneLightingConfig({
        ...lighting,
        main: { ...lighting.main, source: 'managed', enabled: true, color: '#c8e0ff', azimuthDegrees: 315, elevationDegrees: 50, intensity: 2.6 },
        fill: { ...lighting.fill, intensity: 0.1, color: '#527099', groundColor: '#111b2b' },
        environmentIntensity: 0.25,
        environment: { ...lighting.environment, source: 'sandbox', preset: 'warehouse-dark', rotationDegrees: 0 },
        shadows: { ...commonShadows, quality: 'balanced', darkness: 0, ambientDarkening: 0.5, color: '#060d1a', distanceMeters: 0, bias: 0.0006, normalBias: 0.018, excludeEnvironmentShellCasters: true },
        bake: { ...lighting.bake, enabled: false },
      }),
      appearance: normalizeSceneAppearanceConfig({
        ...appearance,
        backgroundColor: '#0c1624',
        skyboxVisible: false,
        exposure: 1.1,
        contrast: 1.14,
        toneMappingEnabled: true,
        glowIntensity: 0.65,
        bloomEnabled: false,
        ssaoMode: 'balanced',
        fogEnabled: true,
        fogColor: '#102136',
        fogStart: 180,
        fogEnd: 750,
      }),
    };
  }

  return {
    lighting: normalizeSceneLightingConfig({
      ...lighting,
      main: { ...lighting.main, source: 'managed', enabled: true, color: '#fff4e0', azimuthDegrees: 52, elevationDegrees: 46, intensity: 3.6 },
      fill: { ...lighting.fill, intensity: 0.14, color: '#bfd8ff', groundColor: '#434952' },
      environmentIntensity: 0.28,
      environment: { ...lighting.environment, source: 'sandbox', preset: 'warehouse-bright', rotationDegrees: 25 },
      shadows: { ...commonShadows, quality: 'quality', darkness: 0, ambientDarkening: 0.55, distanceMeters: 160, bias: 0.001, normalBias: 0.02 },
      bake: { ...lighting.bake, enabled: false },
    }),
    appearance: normalizeSceneAppearanceConfig({
      ...appearance,
      backgroundColor: '#d9e6f2',
      skyboxVisible: true,
      exposure: 1.06,
      contrast: 1.1,
      toneMappingEnabled: true,
      glowIntensity: 0.35,
      bloomEnabled: false,
      ssaoMode: 'balanced',
      fogEnabled: false,
    }),
  };
}

/** 应用仓储性能/画质三档配置（流畅 / 标准 / 高清），保持光源风格与方向不变。 */
export function applyWarehouseQualityTier(
  currentLighting: SceneLightingConfig | undefined,
  currentAppearance: SceneAppearanceConfig | undefined,
  tier: WarehouseQualityTier,
): { lighting: SceneLightingConfig; appearance: SceneAppearanceConfig } {
  const lighting = normalizeSceneLightingConfig(currentLighting);
  const appearance = normalizeSceneAppearanceConfig(currentAppearance);
  const nextShadows: SceneLightingConfig['shadows'] = {
    ...lighting.shadows,
    enabled: true,
    managementMode: 'automatic',
    respectEntityShadowOverrides: true,
    skipGeneratedCargoCasters: true,
  };
  const nextAppearance: SceneAppearanceConfig = { ...appearance };

  if (tier === 'performance') {
    nextShadows.quality = 'performance';
    nextShadows.receiverScope = 'ground-only';
    nextShadows.distanceMeters = 0;
    nextShadows.skipSmallCastersMeters = 0.8;
    nextShadows.mobileBlobShadows = true;
    delete nextAppearance.ssaoMode;
    nextAppearance.bloomEnabled = false;
  } else if (tier === 'standard') {
    nextShadows.quality = 'balanced';
    delete nextShadows.receiverScope;
    nextShadows.distanceMeters = 0;
    nextShadows.skipSmallCastersMeters = 0.8;
    delete nextShadows.mobileBlobShadows;
    nextAppearance.ssaoMode = 'balanced';
  } else {
    nextShadows.quality = 'quality';
    delete nextShadows.receiverScope;
    nextShadows.distanceMeters = 120;
    nextShadows.skipSmallCastersMeters = 0.5;
    delete nextShadows.mobileBlobShadows;
    nextAppearance.ssaoMode = 'high';
  }

  return {
    lighting: normalizeSceneLightingConfig({ ...lighting, shadows: nextShadows }),
    appearance: normalizeSceneAppearanceConfig(nextAppearance),
  };
}

/** 判断当前配置是否匹配任一仓储画质档，否则返回 custom。 */
export function detectWarehouseQualityTier(
  lighting: SceneLightingConfig,
  appearance: SceneAppearanceConfig,
): WarehouseQualityTier | 'custom' {
  const { shadows } = lighting;
  if (!shadows.enabled || shadows.managementMode !== 'automatic' || !shadows.respectEntityShadowOverrides || !shadows.skipGeneratedCargoCasters) {
    return 'custom';
  }
  if (
    shadows.quality === 'performance'
    && shadows.receiverScope === 'ground-only'
    && shadows.distanceMeters === 0
    && shadows.skipSmallCastersMeters === 0.8
    && shadows.mobileBlobShadows === true
    && !appearance.ssaoMode
    && !appearance.bloomEnabled
  ) {
    return 'performance';
  }
  if (
    shadows.quality === 'balanced'
    && !shadows.receiverScope
    && shadows.distanceMeters === 0
    && shadows.skipSmallCastersMeters === 0.8
    && !shadows.mobileBlobShadows
    && appearance.ssaoMode === 'balanced'
  ) {
    return 'standard';
  }
  if (
    shadows.quality === 'quality'
    && !shadows.receiverScope
    && shadows.distanceMeters === 120
    && shadows.skipSmallCastersMeters === 0.5
    && !shadows.mobileBlobShadows
    && appearance.ssaoMode === 'high'
  ) {
    return 'high';
  }
  return 'custom';
}
