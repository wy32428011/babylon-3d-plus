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
export type RealisticLightingPresetId =
  | 'photorealistic-daylight'
  | 'photorealistic-showroom'
  | 'photorealistic-night';
export type ExhibitionLightingPresetId =
  | 'exhibition-precision-bright'
  | 'exhibition-command-dark'
  | 'exhibition-daylight-gis';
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

export type RealisticLightingPresetDefinition = {
  readonly id: RealisticLightingPresetId;
  readonly name: string;
  readonly subtitle: string;
};

/** 独立于旧仓储四套预设的照片级写实工业预设：结合 PBR Neutral / ACES、IBL 层次、PCSS 软影、SSAO2 与 SSR 反射。 */
export const REALISTIC_LIGHTING_PRESETS: readonly RealisticLightingPresetDefinition[] = Object.freeze([
  Object.freeze({ id: 'photorealistic-daylight', name: '写实日光厂房', subtitle: 'PBR Neutral 真色彩 · PCSS 软影 · 高清 SSAO · 地坪 SSR 反射' }),
  Object.freeze({ id: 'photorealistic-showroom', name: '照片级金属展厅', subtitle: '高动态棚拍 IBL · 高清 SSR 反射 · 锐化微暗角' }),
  Object.freeze({ id: 'photorealistic-night', name: '写实工业夜景', subtitle: '电影级冷暖光比 · 柔和泛光 · 深度大气雾 · 倒影质感' }),
]);

export type ExhibitionLightingPresetDefinition = {
  readonly id: ExhibitionLightingPresetId;
  readonly name: string;
  readonly subtitle: string;
};

/** 3 套面向 4K 展厅与指挥中心精修视觉预设（单步应用、可撤销，不污染旧场景，4K 下自动触发 SSAO/SSR 像素封顶与分级 MSAA）。 */
export const EXHIBITION_LIGHTING_PRESETS: readonly ExhibitionLightingPresetDefinition[] = Object.freeze([
  Object.freeze({
    id: 'exhibition-precision-bright',
    name: '精密工业展厅（亮景）',
    subtitle: 'PBR Neutral 保真色彩 · 4K 封顶 SSAO2 + 轻量地坪 SSR · 边缘锐化与 8-bit 抖动去条纹',
  }),
  Object.freeze({
    id: 'exhibition-command-dark',
    name: '科技蓝调指挥中心（暗景）',
    subtitle: 'ACES 电影色调 · 0.92 精选发光 Bloom · 环氧地坪倒影 · 光学暗角与层次距离雾',
  }),
  Object.freeze({
    id: 'exhibition-daylight-gis',
    name: '真实自然日光园区（室外/GIS）',
    subtitle: '自然太阳角 + 160m 级联阴影 CSM · ACES 色调 · 柔和室外大气雾与反光平衡',
  }),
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
    delete nextShadows.softShadowMode;

    const nextAppearance: SceneAppearanceConfig = {
      ...appearance,
      ...DEFAULT_SCENE_APPEARANCE_CONFIG,
    };
    delete nextAppearance.ssaoMode;
    delete nextAppearance.ssrMode;
    delete nextAppearance.toneMappingType;
    delete nextAppearance.ditheringEnabled;
    delete nextAppearance.sharpenAmount;
    delete nextAppearance.vignetteWeight;
    delete nextAppearance.saturation;
    delete nextAppearance.bloomThreshold;
    delete nextAppearance.bloomMsaaEnabled;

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
  delete commonShadows.softShadowMode;

  const cleanWarehouseAppearance: SceneAppearanceConfig = { ...appearance };
  delete cleanWarehouseAppearance.ssrMode;
  delete cleanWarehouseAppearance.toneMappingType;
  delete cleanWarehouseAppearance.ditheringEnabled;
  delete cleanWarehouseAppearance.sharpenAmount;
  delete cleanWarehouseAppearance.vignetteWeight;
  delete cleanWarehouseAppearance.saturation;
  delete cleanWarehouseAppearance.bloomThreshold;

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
        ...cleanWarehouseAppearance,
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
        ...cleanWarehouseAppearance,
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
      ...cleanWarehouseAppearance,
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

/** 应用照片级写实工业氛围预设，保留既有分类规则、已保存烘焙资产和自定义扩展字段。 */
export function applyRealisticLightingPreset(
  currentLighting: SceneLightingConfig | undefined,
  currentAppearance: SceneAppearanceConfig | undefined,
  presetId: RealisticLightingPresetId,
): { lighting: SceneLightingConfig; appearance: SceneAppearanceConfig } {
  const lighting = normalizeSceneLightingConfig(currentLighting);
  const appearance = normalizeSceneAppearanceConfig(currentAppearance);

  const baseShadows: SceneLightingConfig['shadows'] = {
    ...lighting.shadows,
    enabled: true,
    managementMode: 'automatic',
    respectEntityShadowOverrides: true,
    skipGeneratedCargoCasters: true,
    skipSmallCastersMeters: 0.5,
    quality: 'quality',
    softShadowMode: 'pcss',
    darkness: 0,
    bias: 0.0005,
    normalBias: 0.015,
  };
  delete baseShadows.receiverScope;
  delete baseShadows.mobileBlobShadows;
  delete baseShadows.color;

  if (presetId === 'photorealistic-daylight') {
    return {
      lighting: normalizeSceneLightingConfig({
        ...lighting,
        main: { ...lighting.main, source: 'managed', enabled: true, color: '#fff6ea', azimuthDegrees: 318, elevationDegrees: 44, intensity: 3.2 },
        fill: { ...lighting.fill, intensity: 0.24, color: '#d4e4f7', groundColor: '#3d3a36' },
        environmentIntensity: 0.72,
        environment: { ...lighting.environment, source: 'sandbox', preset: 'warehouse-bright', rotationDegrees: 22 },
        shadows: { ...baseShadows, ambientDarkening: 0.48, distanceMeters: 160, excludeEnvironmentShellCasters: true },
        bake: { ...lighting.bake, enabled: false },
      }),
      appearance: normalizeSceneAppearanceConfig({
        ...appearance,
        backgroundColor: '#d8e3ee',
        skyboxVisible: true,
        exposure: 1.06,
        contrast: 1.08,
        toneMappingEnabled: true,
        toneMappingType: 'pbr-neutral',
        ditheringEnabled: true,
        sharpenAmount: 0.22,
        vignetteWeight: 1.2,
        saturation: 8,
        glowIntensity: 0.45,
        bloomEnabled: true,
        bloomWeight: 0.12,
        bloomThreshold: 1.05,
        ssaoMode: 'high',
        ssrMode: 'balanced',
        fogEnabled: false,
      }),
    };
  }

  if (presetId === 'photorealistic-showroom') {
    const showroomEnv: NonNullable<SceneLightingConfig['environment']> = {
      ...lighting.environment,
      source: 'sandbox',
      rotationDegrees: GLB_STANDARD_ENVIRONMENT_ROTATION_DEGREES,
    };
    delete showroomEnv.preset;
    return {
      lighting: normalizeSceneLightingConfig({
        ...lighting,
        main: { ...lighting.main, source: 'managed', enabled: true, color: '#fff3e2', azimuthDegrees: 42, elevationDegrees: 48, intensity: 3.0 },
        fill: { ...lighting.fill, intensity: 0.2, color: '#dce8f8', groundColor: '#2a2d33' },
        environmentIntensity: 0.92,
        environment: showroomEnv,
        shadows: { ...baseShadows, ambientDarkening: 0.52, color: '#141c28', distanceMeters: 140, excludeEnvironmentShellCasters: true },
        bake: { ...lighting.bake, enabled: false },
      }),
      appearance: normalizeSceneAppearanceConfig({
        ...appearance,
        backgroundColor: '#1b2029',
        skyboxVisible: true,
        exposure: 1.04,
        contrast: 1.12,
        toneMappingEnabled: true,
        ditheringEnabled: true,
        sharpenAmount: 0.28,
        vignetteWeight: 1.6,
        saturation: 6,
        glowIntensity: 0.55,
        bloomEnabled: true,
        bloomWeight: 0.16,
        bloomThreshold: 0.95,
        ssaoMode: 'high',
        ssrMode: 'high',
        fogEnabled: false,
      }),
    };
  }

  return {
    lighting: normalizeSceneLightingConfig({
      ...lighting,
      main: { ...lighting.main, source: 'managed', enabled: true, color: '#c4dcff', azimuthDegrees: 312, elevationDegrees: 46, intensity: 2.8 },
      fill: { ...lighting.fill, intensity: 0.16, color: '#4d6f9e', groundColor: '#101826' },
      environmentIntensity: 0.55,
      environment: { ...lighting.environment, source: 'sandbox', preset: 'warehouse-dark', rotationDegrees: 15 },
      shadows: { ...baseShadows, ambientDarkening: 0.54, color: '#070e1c', distanceMeters: 150, excludeEnvironmentShellCasters: true },
      bake: { ...lighting.bake, enabled: false },
    }),
    appearance: normalizeSceneAppearanceConfig({
      ...appearance,
      backgroundColor: '#0a1220',
      skyboxVisible: false,
      exposure: 1.1,
      contrast: 1.15,
      toneMappingEnabled: true,
      ditheringEnabled: true,
      sharpenAmount: 0.2,
      vignetteWeight: 1.8,
      saturation: 10,
      glowIntensity: 0.72,
      bloomEnabled: true,
      bloomWeight: 0.2,
      bloomThreshold: 0.88,
      ssaoMode: 'balanced',
      ssrMode: 'balanced',
      fogEnabled: true,
      fogColor: '#0e1d33',
      fogStart: 160,
      fogEnd: 680,
    }),
  };
}

/**
 * 应用 3 套工业展厅精修视觉预设（亮景 / 暗景指挥中心 / 室外 GIS 日光园区）：
 * - 保留既有分类规则、已保存烘焙结果、禁用灯清单与自定义扩展字段；
 * - 默认配合 4K 后处理高度封顶与分级 MSAA（独显 4x/2x 防细线闪烁，核显/流畅档自动退回 1x + FXAA 保帧）。
 */
export function applyExhibitionLightingPreset(
  currentLighting: SceneLightingConfig | undefined,
  currentAppearance: SceneAppearanceConfig | undefined,
  presetId: ExhibitionLightingPresetId,
): { lighting: SceneLightingConfig; appearance: SceneAppearanceConfig } {
  const lighting = normalizeSceneLightingConfig(currentLighting);
  const appearance = normalizeSceneAppearanceConfig(currentAppearance);

  const commonShadows: SceneLightingConfig['shadows'] = {
    ...lighting.shadows,
    enabled: true,
    managementMode: 'automatic',
    respectEntityShadowOverrides: true,
    skipGeneratedCargoCasters: true,
    skipSmallCastersMeters: 0.6,
    quality: 'balanced',
    darkness: 0,
    bias: 0.0006,
    normalBias: 0.018,
  };
  delete commonShadows.receiverScope;
  delete commonShadows.mobileBlobShadows;
  delete commonShadows.color;
  delete commonShadows.softShadowMode;
  delete commonShadows.excludeEnvironmentShellCasters;

  if (presetId === 'exhibition-precision-bright') {
    const brightAppearance: SceneAppearanceConfig = {
      ...appearance,
      backgroundColor: '#dde5ee',
      skyboxVisible: false,
      exposure: 1.05,
      contrast: 1.07,
      toneMappingEnabled: true,
      toneMappingType: 'pbr-neutral',
      ditheringEnabled: true,
      sharpenAmount: 0.22,
      vignetteWeight: 0,
      saturation: 4,
      glowIntensity: 0.45,
      bloomEnabled: false,
      bloomMsaaEnabled: true,
      ssaoMode: 'balanced',
      ssrMode: 'balanced',
      fogEnabled: false,
    };
    delete brightAppearance.bloomThreshold;

    return {
      lighting: normalizeSceneLightingConfig({
        ...lighting,
        main: { ...lighting.main, source: 'managed', enabled: true, color: '#fffbf4', azimuthDegrees: 322, elevationDegrees: 50, intensity: 2.95 },
        fill: { ...lighting.fill, intensity: 0.2, color: '#dce8f6', groundColor: '#48515c' },
        environmentIntensity: 0.62,
        environment: { ...lighting.environment, source: 'sandbox', preset: 'warehouse-bright', rotationDegrees: 18 },
        shadows: {
          ...commonShadows,
          ambientDarkening: 0.35,
          distanceMeters: 140,
          excludeEnvironmentShellCasters: true,
        },
        bake: { ...lighting.bake, enabled: false },
      }),
      appearance: normalizeSceneAppearanceConfig(brightAppearance),
    };
  }

  if (presetId === 'exhibition-command-dark') {
    const darkAppearance: SceneAppearanceConfig = {
      ...appearance,
      backgroundColor: '#0a1322',
      skyboxVisible: false,
      exposure: 1.08,
      contrast: 1.13,
      toneMappingEnabled: true,
      ditheringEnabled: true,
      sharpenAmount: 0.18,
      vignetteWeight: 1.2,
      saturation: 6,
      glowIntensity: 0.72,
      bloomEnabled: true,
      bloomWeight: 0.16,
      bloomThreshold: 0.92,
      bloomMsaaEnabled: true,
      ssaoMode: 'balanced',
      ssrMode: 'balanced',
      fogEnabled: true,
      fogColor: '#0f1f36',
      fogStart: 160,
      fogEnd: 680,
    };
    delete darkAppearance.toneMappingType;

    return {
      lighting: normalizeSceneLightingConfig({
        ...lighting,
        main: { ...lighting.main, source: 'managed', enabled: true, color: '#c4dcff', azimuthDegrees: 314, elevationDegrees: 48, intensity: 2.65 },
        fill: { ...lighting.fill, intensity: 0.14, color: '#4d6f9e', groundColor: '#0e1726' },
        environmentIntensity: 0.48,
        environment: { ...lighting.environment, source: 'sandbox', preset: 'warehouse-dark', rotationDegrees: 12 },
        shadows: {
          ...commonShadows,
          ambientDarkening: 0.48,
          color: '#060d1a',
          distanceMeters: 140,
          excludeEnvironmentShellCasters: true,
        },
        bake: { ...lighting.bake, enabled: false },
      }),
      appearance: normalizeSceneAppearanceConfig(darkAppearance),
    };
  }

  const outdoorAppearance: SceneAppearanceConfig = {
    ...appearance,
    backgroundColor: '#cfe0f0',
    skyboxVisible: true,
    exposure: 1.04,
    contrast: 1.08,
    toneMappingEnabled: true,
    ditheringEnabled: true,
    sharpenAmount: 0.16,
    vignetteWeight: 0,
    saturation: 5,
    glowIntensity: 0.35,
    bloomEnabled: false,
    bloomMsaaEnabled: true,
    ssaoMode: 'balanced',
    fogEnabled: true,
    fogColor: '#d4e2ef',
    fogStart: 320,
    fogEnd: 2400,
  };
  delete outdoorAppearance.toneMappingType;
  delete outdoorAppearance.bloomThreshold;
  delete outdoorAppearance.ssrMode;

  return {
    lighting: normalizeSceneLightingConfig({
      ...lighting,
      main: { ...lighting.main, source: 'managed', enabled: true, color: '#fff3de', azimuthDegrees: 48, elevationDegrees: 42, intensity: 3.45 },
      fill: { ...lighting.fill, intensity: 0.22, color: '#c2dafc', groundColor: '#3d4550' },
      environmentIntensity: 0.56,
      environment: { ...lighting.environment, source: 'sandbox', preset: 'warehouse-bright', rotationDegrees: 28 },
      shadows: {
        ...commonShadows,
        quality: 'quality',
        ambientDarkening: 0.42,
        distanceMeters: 160,
        bias: 0.0008,
        normalBias: 0.02,
      },
      bake: { ...lighting.bake, enabled: false },
    }),
    appearance: normalizeSceneAppearanceConfig(outdoorAppearance),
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
    delete nextShadows.softShadowMode;
    delete nextAppearance.ssaoMode;
    delete nextAppearance.ssrMode;
    delete nextAppearance.sharpenAmount;
    nextAppearance.bloomEnabled = false;
  } else if (tier === 'standard') {
    nextShadows.quality = 'balanced';
    delete nextShadows.receiverScope;
    nextShadows.distanceMeters = 0;
    nextShadows.skipSmallCastersMeters = 0.8;
    delete nextShadows.mobileBlobShadows;
    delete nextShadows.softShadowMode;
    nextAppearance.ssaoMode = 'balanced';
    delete nextAppearance.ssrMode;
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
    && !shadows.softShadowMode
    && !appearance.ssaoMode
    && !appearance.ssrMode
    && !(appearance.sharpenAmount && appearance.sharpenAmount > 0)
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
    && !shadows.softShadowMode
    && appearance.ssaoMode === 'balanced'
    && !appearance.ssrMode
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
