import { Constants } from '@babylonjs/core/Engines/constants.js';
import { DirectionalLight } from '@babylonjs/core/Lights/directionalLight.js';
import { PointLight } from '@babylonjs/core/Lights/pointLight.js';
import { CascadedShadowGenerator } from '@babylonjs/core/Lights/Shadows/cascadedShadowGenerator.js';
import { ShadowGenerator } from '@babylonjs/core/Lights/Shadows/shadowGenerator.js';
import { SpotLight } from '@babylonjs/core/Lights/spotLight.js';
import { Material } from '@babylonjs/core/Materials/material.js';
import { MultiMaterial } from '@babylonjs/core/Materials/multiMaterial.js';
import { PBRMaterial } from '@babylonjs/core/Materials/PBR/pbrMaterial.js';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial.js';
import { RenderTargetTexture } from '@babylonjs/core/Materials/Textures/renderTargetTexture.js';
import { Color3 } from '@babylonjs/core/Maths/math.color.js';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { LIGHTING_UV_ATTRIBUTE } from './BakedLightingMaterialPlugin.ts';
import { InstancedMesh } from '@babylonjs/core/Meshes/instancedMesh.js';
import { LinesMesh } from '@babylonjs/core/Meshes/linesMesh.js';
import { Mesh } from '@babylonjs/core/Meshes/mesh.js';
import { MeshBuilder } from '@babylonjs/core/Meshes/meshBuilder.js';
import type { AbstractMesh, Light, Nullable, Observer, Scene, TransformNode } from '@babylonjs/core';
import type { SceneShadowQuality, SceneShadowSettings } from '../../editor/model/SceneDocument';
import {
  HybridShadowCache, HybridShadowMeshState,
  type HybridShadowMeshRole, type HybridShadowOptions,
} from './HybridShadowCache.ts';
import type { LightingSamplerDiagnostic, LightingShadowLightCost, LightingShadowMetrics } from './lightingShadowCosts.ts';
import type { HybridShadowFallbackReason, HybridShadowInvalidationMode } from './hybridShadowInvalidation.ts';
import { refreshDetachedSourceMeshes } from './refreshDetachedInstanceSourceMaterials.ts';
import {
  ensureShadowAppearanceMaterialPlugin,
  setShadowAppearanceMaterialPluginEnabled,
  type ShadowAppearanceUniformState,
} from './ShadowAppearanceMaterialPlugin.ts';
import {
  getPaintingLineStaticSuppressionVersion,
  isPaintingLineCarrierSourceMeshSuppressed,
  subscribePaintingLineSuppressionChange,
} from './effects/painting-line/paintingLineBatchSuppression.ts';

export const SCENE_SHADOW_SUN_NAME = '__SceneShadowSun';
export const SCENE_SHADOW_CATCHER_NAME = '__SceneShadowCatcher';
export const EDITOR_FILL_LIGHT_NAME = 'EditorLight';
export const EDITOR_FILL_LIGHT_INTENSITY = 0.8;
export const EDITOR_FILL_LIGHT_SHADOW_INTENSITY = 0.2;

/** 与 SceneDocument.DEFAULT_SCENE_SHADOW_SETTINGS 保持同值，避免运行时单测加载场景文档模块。 */
const DEFAULT_SHADOW_SETTINGS: SceneShadowSettings = {
  enabled: true,
  mode: 'baked',
  quality: 'balanced',
  darkness: 0.32,
  catcherEnabled: true,
  sunAzimuthDegrees: 56,
  sunElevationDegrees: 63,
  sunIntensity: 1.05,
  distanceMeters: 0,
  bias: 0.002,
  normalBias: 0.03,
  fillIntensity: 0.2,
  iblIntensityMax: 0.45,
};
const CATCHER_MIN_SIZE_METERS = 60;
const CATCHER_MAX_SIZE_METERS = 600;
const CATCHER_PADDING_METERS = 12;
const CATCHER_Y_OFFSET_METERS = -0.03;
const SHADOW_QUALITY_CONFIG: Record<SceneShadowQuality, {
  mapSize: number;
  cascadeCount: number;
  filteringQuality: number;
  cached: boolean;
}> = {
  performance: {
    mapSize: 512,
    cascadeCount: 1,
    filteringQuality: ShadowGenerator.QUALITY_LOW,
    cached: true,
  },
  balanced: {
    mapSize: 1024,
    cascadeCount: 1,
    filteringQuality: ShadowGenerator.QUALITY_LOW,
    cached: true,
  },
  quality: {
    mapSize: 2048,
    cascadeCount: 3,
    filteringQuality: ShadowGenerator.QUALITY_HIGH,
    cached: false,
  },
};
const NON_SHADOW_PARENT_SUFFIXES = [
  '_locatorRoot',
  '_modelGeneratorMarkerRoot',
  '_lightMarkerRoot',
  '_poiEffectRoot',
  '_paintingLineDevices',
];

/** 根据稳定运行时根节点识别只用于编辑提示、不应参与物理光照的辅助 Mesh。 */
function hasNonShadowAncestor(mesh: AbstractMesh): boolean {
  let parent = mesh.parent;
  while (parent) {
    const parentName = parent.name;
    if (NON_SHADOW_PARENT_SUFFIXES.some((suffix) => parentName.endsWith(suffix))) return true;
    parent = parent.parent;
  }
  return false;
}

/** 编辑器辅助网格、天空盒和阴影接收地面不应写入阴影贴图。 */
export function isShadowCaster(mesh: AbstractMesh): boolean {
  if (mesh.name === SCENE_SHADOW_CATCHER_NAME) return false;
  const metadata = mesh.metadata as Record<string, unknown> | null | undefined;
  if (metadata?.manualRoamAvatar === true) return false;
  return isShadowSurface(mesh);
}

/** 环境底座 Mesh 由 SceneEnvironmentRuntime 标记，缓存档只让这些表面采样阴影。 */
function isEnvironmentShadowReceiver(mesh: AbstractMesh): boolean {
  const metadata = mesh.metadata as Record<string, unknown> | null | undefined;
  if (metadata?.editorEnvironmentMesh === true || metadata?.editorShadowReceiver === true) return true;

  let parent = mesh.parent;
  while (parent) {
    const parentName = parent.name;
    if (parentName.startsWith('EnvironmentRoot_') || parentName.startsWith('EnvironmentContentRoot_')) return true;
    parent = parent.parent;
  }
  return false;
}

/**
 * 缓存档只让环境底座和专用地面接收阴影，避免全场 PBR 逐像素采样把 FPS 砍半。
 * 高质量实时档才让模型互相接收阴影。
 */
function isShadowReceiver(mesh: AbstractMesh, realtime: boolean): boolean {
  if (mesh.name === SCENE_SHADOW_CATCHER_NAME) return true;
  if (mesh.metadata?.editorChartMarker === true) return false;
  if (realtime) return isShadowSurface(mesh);
  return isEnvironmentShadowReceiver(mesh);
}

/** 收集 Mesh 自身及 MultiMaterial 子材质，供冻结材质短暂解冻后重编阴影采样。 */
function collectMeshMaterials(mesh: AbstractMesh): Material[] {
  const material = mesh.material;
  if (!material) return [];
  if (!(material instanceof MultiMaterial)) return [material];
  const materials: Material[] = [material];
  for (const subMaterial of material.subMaterials) {
    if (subMaterial) materials.push(subMaterial);
  }
  return materials;
}

/** 写入 receiveShadows；环境等冻结材质必须先解冻，否则不会重编阴影采样。 */
function applyReceiveShadows(mesh: AbstractMesh, enabled: boolean): void {
  // Babylon 实例只读继承 sourceMesh；规则冲突的可见实例由独立影子代理绘制。
  if (mesh instanceof InstancedMesh) return;
  if (mesh.receiveShadows === enabled) return;
  const frozenMaterials = collectMeshMaterials(mesh).filter((material) => material.isFrozen);
  for (const material of frozenMaterials) material.unfreeze();
  mesh.receiveShadows = enabled;
  for (const material of frozenMaterials) material.freeze();
}

function isNonSurfaceFillMode(mesh: AbstractMesh): boolean {
  const fillModeSource = mesh instanceof InstancedMesh ? mesh.sourceMesh : mesh instanceof Mesh ? mesh : null;
  const fillMode = fillModeSource?.overrideRenderingFillMode ?? mesh.material?.fillMode;
  return fillMode === Constants.MATERIAL_LineListDrawMode
    || fillMode === Constants.MATERIAL_LineLoopDrawMode
    || fillMode === Constants.MATERIAL_LineStripDrawMode
    || fillMode === Constants.MATERIAL_PointFillMode
    || fillMode === Constants.MATERIAL_PointListDrawMode;
}

/** 编辑器辅助网格和天空盒不应写入阴影贴图，否则会遮蔽整个数字孪生场景。 */
function isShadowSurface(mesh: AbstractMesh): boolean {
  if (mesh instanceof LinesMesh || isNonSurfaceFillMode(mesh) || mesh.name === 'EditorGroundGrid' || hasNonShadowAncestor(mesh)) return false;
  if (mesh.name === SCENE_SHADOW_CATCHER_NAME) return false;
  if (mesh.name === 'LegacySceneSkyboxSphere' || mesh.name.endsWith('_skyboxSphere')) return false;

  if (isPaintingLineCarrierSourceMeshSuppressed(mesh)) return false;
  const metadata = mesh.metadata as Record<string, unknown> | null | undefined;
  return metadata?.editorSkyboxSphere !== true
    && metadata?.runtimeSkybox !== true
    && metadata?.editorOverlay !== true
    && metadata?.conveyorSurfaceArrow !== true
    && metadata?.rgvMotionArrow !== true
    && metadata?.stackerMotionArrow !== true
    && metadata?.liftMotionArrow !== true
    && metadata?.paintingLineMotionArrow !== true
    && metadata?.paintingLineStopperBatch !== true
    && typeof metadata?.paintingLineDeviceId !== 'string'
    && typeof metadata?.paintingLineSegmentId !== 'string'
    && metadata?.editorChartMarker !== true
    && metadata?.editorAutoPatrolMarker !== true
    && metadata?.editorShadowCatcher !== true
    && metadata?.manualRoamCollider !== true
    && metadata?.manualRoamCollisionProxy !== true
    && metadata?.manualRoamLocalTriangleCollider !== true
    && metadata?.manualRoamFallbackGround !== true
    && metadata?.manualRoamAvatarShadow !== true;
}

function engineSupportsCascadedShadows(scene: Scene): boolean {
  const engine = scene.getEngine() as { _features?: { supportCSM?: boolean } };
  return engine._features?.supportCSM === true;
}

function engineSupportsContactHardeningShadows(scene: Scene): boolean {
  const engine = scene.getEngine() as { _features?: { supportShadowSamplers?: boolean } };
  return engine._features?.supportShadowSamplers === true;
}

/** 集中管理 Babylon 原生阴影、整图刷新调度、接收地面和补光压制。 */
export class SceneShadowRuntime {
  private readonly scene: Scene;
  private readonly entityDirectionals = new Map<string, DirectionalLight>();
  private readonly localLights = new Map<string, PointLight | SpotLight>();
  private readonly localGenerators = new Map<string, ShadowGenerator>();
  private readonly secondaryDirectionalGenerators = new Map<DirectionalLight, ShadowGenerator>();
  private readonly hybridCaches = new Map<ShadowGenerator, HybridShadowCache>();
  private readonly hybridMeshState = new HybridShadowMeshState();
  private hybridMeshRoles = new Map<AbstractMesh, HybridShadowMeshRole>();
  private hybridOptions: Required<HybridShadowOptions> = { cacheStaticShadows: true, dynamicShadows: true };
  private cacheInvalidationMode: HybridShadowInvalidationMode = 'global';
  private readonly hybridMaterialLightLimits = new Map<PBRMaterial | StandardMaterial, number>();
  private hybridValidationErrors: string[] = [];
  private hybridValidationSignature = '';
  private hybridSnapshotValid = false;
  private hybridSnapshotHybridMode = false;
  private hybridSnapshotActiveCount = 0;
  private readonly hybridSnapshotLights: Light[] = [];
  private readonly hybridSnapshotShadowMapIds: number[] = [];
  private readonly hybridSnapshotGlowLengths: number[] = [];
  private readonly hybridSnapshotGlowHashes: number[] = [];
  private hybridMaterialsDirty = true;
  private readonly hybridMaterialObservers = new Map<AbstractMesh, Observer<AbstractMesh>>();
  private readonly retiredHybridMetrics = {
    staticRenders: 0, dynamicRenders: 0, nativeMapRenders: 0, cacheInvalidations: 0, cacheHits: 0,
    localInvalidations: 0, localCacheHits: 0, globalFallbacks: 0,
    globalFallbackReasons: {} as Partial<Record<HybridShadowFallbackReason, number>>,
  };
  private receiverLightBindings = new Map<Light, ShadowGenerator | null>();
  private readonly shadowAppearanceState: ShadowAppearanceUniformState = {
    enabled: false,
    strength: 0,
    colorSrgb: Color3.Black(),
    colorLinear: Color3.Black(),
  };
  private readonly shadowAppearanceMaterials = new Set<Material>();
  private readonly knownMeshes = new Set<AbstractMesh>();
  private readonly detachedInstanceSources = new Set<Mesh>();
  private renderSuppressedMeshes = new Set<AbstractMesh>();
  private readonly meshTransformObservers = new Map<AbstractMesh, Observer<TransformNode>>();
  private readonly meshAddedObserver: Nullable<Observer<AbstractMesh>>;
  private readonly meshRemovedObserver: Nullable<Observer<AbstractMesh>>;
  private readonly hasMeshLifecycleObservers: boolean;
  private readonly pendingAddedMeshes = new Set<AbstractMesh>();
  private readonly pendingRemovedMeshes = new Set<AbstractMesh>();
  private readonly pendingCarrierSuppressionMeshes = new Set<AbstractMesh>();
  private readonly unsubscribeCarrierSuppression: () => void;
  private sceneMeshesDirty = true;
  private forceFullMeshSync = true;
  private lastSceneMeshCount = -1;
  private lastSceneFirstMeshId = -1;
  private lastSceneLastMeshId = -1;
  private lastStaticSuppressionVersion = getPaintingLineStaticSuppressionVersion();
  private readonly meshSyncObserver: Nullable<Observer<Scene>>;
  private readonly shadowPreparationObserver: Nullable<Observer<Scene>>;
  private shadowMembershipRevision = -1;
  private readonly catcher: Mesh;
  private managedLight: DirectionalLight | null = null;
  private primaryLight: DirectionalLight | null = null;
  private primaryGenerator: ShadowGenerator | null = null;
  private cascadeCameraMinZ = NaN;
  private cascadeCameraMaxZ = NaN;
  private readonly cascadeFrozenMin = new Vector3();
  private readonly cascadeFrozenMax = new Vector3();
  private cascadeHasFrozenBounds = false;
  private cascadeBoundsDirty = true;
  private cascadeFrozenStaticRevision = -1;
  private cascadeFrozenMembershipRevision = -1;
  private cascadeFrozenRenderListLength = -1;
  private settings: SceneShadowSettings = { ...DEFAULT_SHADOW_SETTINGS };
  private disposed = false;

  constructor(scene: Scene) {
    this.scene = scene;
    this.catcher = this.createCatcher();
    this.meshAddedObserver = scene.onNewMeshAddedObservable?.add((mesh) => {
      if (this.disposed) return;
      this.pendingRemovedMeshes.delete(mesh);
      this.pendingAddedMeshes.add(mesh);
      this.sceneMeshesDirty = true;
    }) ?? null;
    this.meshRemovedObserver = scene.onMeshRemovedObservable?.add((mesh) => {
      if (this.disposed) return;
      this.pendingAddedMeshes.delete(mesh);
      this.pendingRemovedMeshes.add(mesh);
      this.sceneMeshesDirty = true;
    }) ?? null;
    this.hasMeshLifecycleObservers = Boolean(this.meshAddedObserver && this.meshRemovedObserver);
    this.unsubscribeCarrierSuppression = subscribePaintingLineSuppressionChange((mesh, suppressed, scope) => {
      if (this.disposed || scope !== 'carrier') return;
      const candidate = mesh as AbstractMesh;
      if (suppressed && !this.knownMeshes.has(candidate)) return;
      this.pendingCarrierSuppressionMeshes.add(candidate);
      this.sceneMeshesDirty = true;
    });
    this.refreshPrimary();
    this.syncSceneMeshes(true);
    // 在各灯的原生刷新判定之前更新分类和完整 renderList；动态关闭表示移除投射物，而非冻结旧图。
    this.shadowPreparationObserver = scene.onBeforeRenderTargetsRenderObservable.add(() => {
      if (this.disposed || !this.usesRealtimeShadows() || !this.isHybrid() || this.hybridCaches.size === 0) return;
      this.hybridMeshState.refreshForFrame(this.scene.getRenderId());
      if (this.shadowMembershipRevision !== this.hybridMeshState.membershipRevision) {
        this.shadowMembershipRevision = this.hybridMeshState.membershipRevision;
        this.cascadeBoundsDirty = true;
        const generators = this.collectActiveGenerators();
        const renderListSets = this.buildGeneratorRenderListSets(generators);
        for (const mesh of this.knownMeshes) this.registerMesh(mesh, generators, renderListSets);
      }
      if (this.primaryGenerator instanceof CascadedShadowGenerator) {
        this.syncCascadeCasterBoundingInfo(this.primaryGenerator);
      }
    }, -1, true);
    this.meshSyncObserver = scene.onBeforeRenderObservable.add(() => {
      if (!this.usesRealtimeShadows()) {
        this.updateHybridMaterialLights();
        return;
      }
      this.syncSceneMeshes();
      if (this.isHybrid()) this.syncSecondaryDirectionals();
      this.updateHybridMaterialLights();
      if (!this.isCachedProfile() || this.isHybrid()) this.updateShadowDistance();
      if (this.primaryGenerator instanceof CascadedShadowGenerator) {
        this.syncCascadeCasterBoundingInfo(this.primaryGenerator);
      }
    });
  }

  /** 供生成货物复用池白名单校验本运行时的物理网格新增监听，不对外暴露可写引用。 */
  getMeshAddedObserver(): Nullable<Observer<AbstractMesh>> {
    return this.meshAddedObserver;
  }

  /** 保留旧 global/local 请求兼容；实际始终采用原生整图失效，不写回场景配置。 */
  setCacheInvalidationMode(mode: HybridShadowInvalidationMode): void {
    if (this.disposed || this.cacheInvalidationMode === mode) return;
    this.cacheInvalidationMode = mode;
    for (const cache of this.hybridCaches.values()) cache.setInvalidationMode(mode);
  }

  /** 注入完整业务角色集合；未标注网格按动态处理，避免把未来运动姿态冻结。 */
  setHybridMeshRoles(
    roles: ReadonlyMap<AbstractMesh, HybridShadowMeshRole>,
    options: HybridShadowOptions = {},
  ): void {
    const nextOptions = { cacheStaticShadows: options.cacheStaticShadows ?? true, dynamicShadows: options.dynamicShadows ?? true };
    const changed = roles.size !== this.hybridMeshRoles.size || [...roles].some(([mesh, role]) => {
      const prior = this.hybridMeshRoles.get(mesh);
      return !prior || role.mobility !== prior.mobility || role.castShadows !== prior.castShadows
        || role.receiveShadows !== prior.receiveShadows;
    }) || nextOptions.cacheStaticShadows !== this.hybridOptions.cacheStaticShadows
      || nextOptions.dynamicShadows !== this.hybridOptions.dynamicShadows
      || getPaintingLineStaticSuppressionVersion() !== this.lastStaticSuppressionVersion;
    if (!changed) {
      this.hybridMaterialsDirty = true;
      return;
    }
    this.hybridMeshRoles = new Map([...roles].map(([mesh, role]) => [mesh, { ...role }]));
    this.hybridOptions = nextOptions;
    this.forceFullMeshSync = true;
    this.sceneMeshesDirty = true;
    this.cascadeBoundsDirty = true;
    for (const cache of this.hybridCaches.values()) cache.setEnabled(this.isHybrid() && nextOptions.cacheStaticShadows);
    if (this.isHybrid() && this.settings.enabled) this.syncSceneMeshes(true);
  }

  /** 原件留在场景供业务脚本查询，但阴影仅绘制接管它的批次；不改原件受光标志。 */
  setRenderSuppressedMeshes(meshes: Iterable<AbstractMesh>): void {
    const next = new Set(meshes);
    if (next.size === this.renderSuppressedMeshes.size && [...next].every(mesh => this.renderSuppressedMeshes.has(mesh))) return;
    this.renderSuppressedMeshes = next;
    this.cascadeBoundsDirty = true;
    this.syncSceneMeshes(true);
    this.invalidateCachedShadow();
  }

  /** 只有本控制器拥有并维护 caster 列表的阴影目标可与渲染候选过滤共存。 */
  getManagedRenderTargets(): ReadonlySet<RenderTargetTexture> {
    const targets = new Set<RenderTargetTexture>();
    const generators = [...this.localGenerators.values(), ...this.secondaryDirectionalGenerators.values()];
    if (this.primaryGenerator) generators.push(this.primaryGenerator);
    for (const generator of generators) {
      const map = generator.getShadowMap(), rendered = generator.getShadowMapForRendering();
      if (map) targets.add(map);
      if (rendered) targets.add(rendered);
    }
    return targets;
  }

  /** 轻量读取已有验证结果；常驻错误轮询无需构建成本报表。 */
  getValidationErrors(): readonly string[] { return this.hybridValidationErrors; }

  /** 原生提交/整图刷新计数；阴影图单独估算，调度器不分配额外 GPU 缓存。 */
  getHybridMetrics(): LightingShadowMetrics {
    const metrics: LightingShadowMetrics = {
      ...this.retiredHybridMetrics, staticCasterCount: 0, dynamicCasterCount: 0, textureBytes: 0,
      cachedFaces: 0, unsupportedCacheReason: null, validationErrors: [...this.hybridValidationErrors],
      shadowMapBytes: 0, cacheBytes: 0, lights: [], samplerDiagnostics: this.getSamplerDiagnostics(),
      backend: 'babylon-native', cacheScope: 'whole-map', requestedInvalidationMode: this.cacheInvalidationMode, localInvalidationApplied: false,
      invalidationMode: 'global', globalFallbackReasons: { ...this.retiredHybridMetrics.globalFallbackReasons },
    };
    const generators = new Set([...this.localGenerators.values(), ...this.secondaryDirectionalGenerators.values()]);
    if (this.primaryGenerator) generators.add(this.primaryGenerator);
    for (const generator of generators) {
      const cache = this.hybridCaches.get(generator), cost = this.getLightCost(generator);
      metrics.lights.push(cost);
      metrics.shadowMapBytes += cost.shadowMapBytes; metrics.cacheBytes += cost.cacheBytes;
      if (!cache) continue;
      for (const key of ['staticRenders', 'dynamicRenders', 'nativeMapRenders', 'cacheInvalidations', 'cacheHits', 'localInvalidations', 'localCacheHits', 'globalFallbacks'] as const) {
        metrics[key] = (metrics[key] ?? 0) + cache.metrics[key];
      }
      for (const reason of Object.keys(cache.metrics.globalFallbackReasons) as HybridShadowFallbackReason[]) {
        metrics.globalFallbackReasons![reason] = (metrics.globalFallbackReasons![reason] ?? 0) + cache.metrics.globalFallbackReasons[reason]!;
      }
      metrics.cachedFaces += cache.cachedFaces;
      metrics.unsupportedCacheReason ??= cache.metrics.unsupportedCacheReason;
    }
    // textureBytes 保留额外缓存开销语义，原生阴影图只计入 shadowMapBytes，不能重复累计。
    metrics.textureBytes = 0;
    metrics.lights.sort((a, b) => b.shadowMapBytes + b.cacheBytes - a.shadowMapBytes - a.cacheBytes);
    if (this.isHybrid() && this.settings.enabled) {
      metrics.staticCasterCount = this.hybridMeshState.staticMeshes.size;
      metrics.dynamicCasterCount = this.hybridOptions.dynamicShadows ? this.hybridMeshState.dynamicMeshes.size : 0;
    }
    return metrics;
  }

  private getLightCost(generator: ShadowGenerator): LightingShadowLightCost {
    const light = generator.getLight(), map = generator.getShadowMap(), cache = this.hybridCaches.get(generator);
    const cascades = generator instanceof CascadedShadowGenerator ? generator.numCascades : light instanceof DirectionalLight ? 1 : 0;
    const cubeFaces = light.needCube() ? 6 : 0, faces = cascades || cubeFaces || 1;
    let shadowMapBytes = 0;
    const countedTextures = new Set<NonNullable<ReturnType<RenderTargetTexture['getInternalTexture']>>>();
    for (const target of new Set([map, generator.getShadowMapForRendering()])) {
      const texture = target?.getInternalTexture(); if (!target || !texture || countedTextures.has(texture)) continue;
      countedTextures.add(texture);
      const components = texture.format === 6 ? 1 : 4;
      const componentBytes = texture.type === 1 ? 4 : texture.type === 2 ? 2 : 1;
      const size = target.getSize();
      shadowMapBytes += size.width * size.height * faces * (components * componentBytes + 4);
    }
    const entityId = [...this.localLights, ...this.entityDirectionals].find(([, value]) => value === light)?.[0];
    const size = map?.getSize();
    return {
      lightId: String(light.uniqueId), ...(entityId ? { entityId } : {}), name: light.name,
      type: light instanceof DirectionalLight ? 'directional' : light instanceof PointLight ? 'point' : 'spot',
      mapWidth: size?.width ?? 0, mapHeight: size?.height ?? 0, faces, cascades, cubeFaces,
      shadowMapBytes, cacheBytes: cache?.textureBytes ?? 0, cachedFaces: cache?.cachedFaces ?? 0,
      staticRenders: cache?.metrics.staticRenders ?? 0, dynamicRenders: cache?.metrics.dynamicRenders ?? 0, cacheHits: cache?.metrics.cacheHits ?? 0,
      backend: 'babylon-native', cacheScope: 'whole-map', requestedInvalidationMode: cache?.getInvalidationMode() ?? this.cacheInvalidationMode,
      localInvalidationApplied: false, invalidationMode: 'global', nativeMapRenders: cache?.metrics.nativeMapRenders ?? 0,
      refreshPolicy: cache?.metrics.refreshPolicy ?? 'every-frame', refreshReason: cache?.metrics.unsupportedCacheReason ?? null,
      localInvalidations: cache?.metrics.localInvalidations ?? 0, localCacheHits: cache?.metrics.localCacheHits ?? 0,
      globalFallbacks: cache?.metrics.globalFallbacks ?? 0, globalFallbackReasons: { ...cache?.metrics.globalFallbackReasons },
    };
  }

  private getRequiredSamplerCount(mesh: AbstractMesh, material: PBRMaterial | StandardMaterial, shadowSamplers: number): number {
    const textureSamplers = material.getActiveTextures().length
      + (material instanceof PBRMaterial && this.scene.environmentTexture && !material.reflectionTexture ? 1 : 0);
    const giSampler = material.pluginManager?.getPlugin('BakedIndirectLighting') && mesh.isVerticesDataPresent(LIGHTING_UV_ATTRIBUTE) ? 1 : 0;
    // 已完成编译的effect还包含原生BRDF和其他材质插件的采样器，避免只统计业务贴图而漏报。
    let compiledSamplers = 0;
    for (const subMesh of mesh.subMeshes ?? []) if (subMesh.getMaterial() === material && subMesh.effect?.isReady()) {
      compiledSamplers = Math.max(compiledSamplers, subMesh.effect.getSamplers().length);
    }
    return Math.max(shadowSamplers + textureSamplers + giSampler, compiledSamplers);
  }

  private getSamplerDiagnostics(): LightingSamplerDiagnostic[] {
    const limit = this.scene.getEngine().getCaps().maxTexturesImageUnits;
    if (limit <= 0 || this.disposed) return [];
    const diagnostics = new Map<Material, LightingSamplerDiagnostic>();
    for (const mesh of this.scene.meshes) {
      if (mesh.isDisposed() || !mesh.isEnabled() || !mesh.isVisible || mesh.visibility <= 0) continue;
      const shadowSamplers = mesh.receiveShadows ? mesh.lightSources.filter(light => light.isEnabled() && light.intensity > 0
        && (light.getShadowGenerator(this.scene.activeCamera) ?? light.getShadowGenerator())).length : 0;
      for (const material of collectMeshMaterials(mesh)) {
        if (!(material instanceof PBRMaterial || material instanceof StandardMaterial)) continue;
        const requiredSamplers = this.getRequiredSamplerCount(mesh, material, shadowSamplers);
        if (requiredSamplers < limit - 2) continue;
        const prior = diagnostics.get(material);
        const diag: LightingSamplerDiagnostic = prior ?? { materialId: String(material.uniqueId), materialName: material.name,
          requiredSamplers, limit, severity: requiredSamplers > limit ? 'over-limit' : 'near-limit', meshNames: [] };
        diag.requiredSamplers = Math.max(diag.requiredSamplers, requiredSamplers);
        diag.severity = diag.requiredSamplers > limit ? 'over-limit' : 'near-limit';
        if (!diag.meshNames.includes(mesh.name)) diag.meshNames.push(mesh.name);
        diagnostics.set(material, diag);
      }
    }
    return [...diagnostics.values()];
  }

  /** 主光由独立光照管理器持有；阴影开关只影响投影资源。 */
  setManagedLight(light: DirectionalLight | null): void {
    this.managedLight = light;
    this.refreshPrimary();
    this.syncSecondaryDirectionals();
    this.refreshReceiverLightDefines();
  }

  /** 主方向光沿用缓存/级联策略；点光和聚光灯在实时模式单独产生局部阴影。 */
  syncLight(entityId: string, light: Light): void {
    if (this.disposed) return;

    if (light instanceof DirectionalLight && light.isEnabled() && light.intensity > 0) {
      this.entityDirectionals.set(entityId, light);
    } else {
      this.entityDirectionals.delete(entityId);
    }

    if (light instanceof PointLight || light instanceof SpotLight) this.localLights.set(entityId, light);
    else this.localLights.delete(entityId);

    this.refreshPrimary();
    if (this.syncLocalGenerators()) this.syncSceneMeshes(true);
    this.syncSecondaryDirectionals();
    this.refreshReceiverLightDefines();
    this.invalidateCachedShadow();
  }

  /** 应用场景级阴影设置；只有质量档或软影算法变化需要重建 GPU 阴影贴图。 */
  applySettings(settings: SceneShadowSettings): void {
    if (this.disposed) return;
    const qualityChanged = settings.quality !== this.settings.quality;
    const softShadowModeChanged = (settings.softShadowMode ?? 'pcf') !== (this.settings.softShadowMode ?? 'pcf');
    const generatorRebuildRequired = qualityChanged || softShadowModeChanged;
    const enabledChanged = settings.enabled !== this.settings.enabled;
    const modeChanged = settings.mode !== this.settings.mode;
    const nextSettings = { ...DEFAULT_SHADOW_SETTINGS, ...settings };
    const settingsUnchanged = (Object.keys(nextSettings) as (keyof SceneShadowSettings)[])
      .every(key => nextSettings[key] === this.settings[key]);
    this.settings = nextSettings;
    if (modeChanged) {
      this.disposePrimaryGenerator();
      this.disposeLocalGenerators();
      this.disposeSecondaryDirectionals();
      if (!this.isHybrid()) this.restoreHybridMaterialLights();
    }
    if (!this.usesRealtimeShadows()) {
      this.catcher.setEnabled(false);
      this.disposePrimaryGenerator();
      this.disposeLocalGenerators();
      this.disposeSecondaryDirectionals();
      if (this.isHybrid()) this.restoreHybridMaterialLights();
      this.refreshReceiverLightDefines();
      for (const [mesh, observer] of this.meshTransformObservers) mesh.onAfterWorldMatrixUpdateObservable.remove(observer);
      this.meshTransformObservers.clear();
      const changedDetached = new Set<Mesh>();
      for (const mesh of this.knownMeshes) {
        if (mesh instanceof InstancedMesh) {
          const source = mesh.sourceMesh;
          if (!source.isDisposed() && !this.knownMeshes.has(source)) this.detachedInstanceSources.add(source);
          continue;
        }
        applyReceiveShadows(mesh, false);
      }
      for (const source of this.detachedInstanceSources) {
        if (source.isDisposed()) continue;
        if (source.receiveShadows) {
          applyReceiveShadows(source, false);
          changedDetached.add(source);
        }
      }
      this.detachedInstanceSources.clear();
      if (changedDetached.size > 0) refreshDetachedSourceMeshes(this.scene, changedDetached);
      this.knownMeshes.clear();
      this.clearHybridMaterialObservers();
      this.updateShadowAppearanceState();
      this.syncShadowAppearancePlugins();
      this.hybridMaterialsDirty = true;
      this.pendingAddedMeshes.clear();
      this.pendingRemovedMeshes.clear();
      this.lastSceneMeshCount = -1;
      this.lastSceneFirstMeshId = -1;
      this.lastSceneLastMeshId = -1;
      this.forceFullMeshSync = true;
      this.sceneMeshesDirty = true;
      this.updateHybridMaterialLights();
      return;
    }

    if (enabledChanged) {
      this.refreshPrimary();
    } else if (generatorRebuildRequired && this.primaryLight) {
      const light = this.primaryLight;
      this.disposePrimaryGenerator();
      this.bindPrimaryLight(light);
    } else if (!this.primaryGenerator) {
      this.refreshPrimary();
    }

    if (generatorRebuildRequired) this.disposeLocalGenerators();
    if (generatorRebuildRequired) this.disposeSecondaryDirectionals();
    this.syncLocalGenerators();
    this.syncSecondaryDirectionals();
    this.applyGeneratorTuning();

    this.updateShadowDistance();
    // 设置未变且接收面未启用（无需按网格重算包围盒）时，网格集合变化由每帧的数量/末尾 uniqueId 检测登记，
    // 这里只标记缓存过期；否则强制同步网格（其末尾已执行 invalidateCachedShadow）。
    if (settingsUnchanged && !(this.settings.enabled && this.settings.catcherEnabled)) {
      this.syncSceneMeshes();
      this.invalidateCachedShadow();
    } else {
      this.syncSceneMeshes(true);
    }
    this.updateShadowAppearanceState();
    this.syncShadowAppearancePlugins();
    this.refreshReceiverLightDefines();
  }

  /** 方向光实体删除后选择剩余有效方向光，不创建替代光源。 */
  removeLight(entityId: string): void {
    if (this.disposed) return;
    this.entityDirectionals.delete(entityId);
    this.localLights.delete(entityId);
    const hadLocalGenerator = this.localGenerators.has(entityId);
    const localGenerator = this.localGenerators.get(entityId);
    if (localGenerator) this.disposeGenerator(localGenerator);
    this.localGenerators.delete(entityId);

    this.refreshPrimary();
    this.syncSecondaryDirectionals();
    if (hadLocalGenerator) this.syncSceneMeshes(true);
    this.refreshReceiverLightDefines();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.unsubscribeCarrierSuppression();
    this.pendingCarrierSuppressionMeshes.clear();
    if (this.meshAddedObserver) {
      this.scene.onNewMeshAddedObservable?.remove(this.meshAddedObserver);
    }
    if (this.meshRemovedObserver) {
      this.scene.onMeshRemovedObservable?.remove(this.meshRemovedObserver);
    }
    this.pendingAddedMeshes.clear();
    this.pendingRemovedMeshes.clear();
    if (this.meshSyncObserver) {
      this.scene.onBeforeRenderObservable.remove(this.meshSyncObserver);
    }
    if (this.shadowPreparationObserver) this.scene.onBeforeRenderTargetsRenderObservable.remove(this.shadowPreparationObserver);
    this.disposePrimaryGenerator();
    this.disposeLocalGenerators();
    this.disposeSecondaryDirectionals();
    this.shadowAppearanceState.enabled = false;
    this.shadowAppearanceState.strength = 0;
    this.syncShadowAppearancePlugins();
    this.restoreHybridMaterialLights();
    this.hybridMeshState.dispose();
    this.refreshReceiverLightDefines();
    this.catcher.material?.dispose();
    this.catcher.dispose();
    this.entityDirectionals.clear();
    this.localLights.clear();
    for (const [mesh, observer] of this.meshTransformObservers) {
      mesh.onAfterWorldMatrixUpdateObservable.remove(observer);
    }
    this.meshTransformObservers.clear();
    this.knownMeshes.clear();
    this.detachedInstanceSources.clear();
    this.renderSuppressedMeshes.clear();
    this.clearHybridMaterialObservers();
    this.hybridSnapshotValid = false;
    this.hybridSnapshotActiveCount = 0;
    this.hybridSnapshotLights.length = 0;
    this.hybridSnapshotShadowMapIds.length = 0;
    this.hybridSnapshotGlowLengths.length = 0;
    this.hybridSnapshotGlowHashes.length = 0;
  }

  /** 通知原生调度器内容可能变化；是否复用整图由静态集合和公共状态签名决定。 */
  invalidateCachedShadow(): void {
    if (this.isHybrid()) {
      // 各灯在原生 RTT 刷新判定之前检测签名；这里只标记 CPU 状态过期，避免重复全量扫描。
      this.hybridMeshState.markStale();
      return;
    }
    if (!this.isCachedProfile()) return;
    this.primaryGenerator?.getShadowMap()?.resetRefreshCounter();
    for (const generator of this.localGenerators.values()) generator.getShadowMap()?.resetRefreshCounter();
  }

  private collectActiveGenerators(): ShadowGenerator[] {
    const generators = [...this.localGenerators.values(), ...this.secondaryDirectionalGenerators.values()];
    if (this.primaryGenerator) generators.push(this.primaryGenerator);
    return generators;
  }

  private buildGeneratorRenderListSets(
    generators: readonly ShadowGenerator[],
  ): Map<ShadowGenerator, Set<AbstractMesh>> {
    const sets = new Map<ShadowGenerator, Set<AbstractMesh>>();
    for (const generator of generators) {
      const renderList = generator.getShadowMap()?.renderList;
      sets.set(generator, renderList ? new Set(renderList) : new Set());
    }
    return sets;
  }

  private unregisterMesh(
    mesh: AbstractMesh,
    generators: readonly ShadowGenerator[],
    renderListSets?: Map<ShadowGenerator, Set<AbstractMesh>>,
  ): void {
    for (const generator of generators) {
      generator.removeShadowCaster(mesh, false);
      renderListSets?.get(generator)?.delete(mesh);
    }
    const observer = this.meshTransformObservers.get(mesh);
    if (observer) mesh.onAfterWorldMatrixUpdateObservable.remove(observer);
    this.meshTransformObservers.delete(mesh);
    const materialObserver = this.hybridMaterialObservers.get(mesh);
    if (materialObserver) mesh.onMaterialChangedObservable.remove(materialObserver);
    this.hybridMaterialObservers.delete(mesh);
    this.knownMeshes.delete(mesh);
  }

  private canApplyIncrementalMeshSync(meshes: readonly AbstractMesh[]): boolean {
    if (
      this.pendingAddedMeshes.size === 0
      && this.pendingRemovedMeshes.size === 0
      && this.pendingCarrierSuppressionMeshes.size === 0
    ) {
      return false;
    }
    let effectiveAdded = 0;
    for (const mesh of this.pendingAddedMeshes) {
      if (mesh.isDisposed()) return false;
      if (!this.knownMeshes.has(mesh)) effectiveAdded += 1;
    }
    let effectiveRemoved = 0;
    for (const mesh of this.pendingRemovedMeshes) {
      if (this.knownMeshes.has(mesh)) effectiveRemoved += 1;
    }
    return this.knownMeshes.size + effectiveAdded - effectiveRemoved === meshes.length;
  }

  private syncDetachedInstanceSources(meshes: readonly AbstractMesh[], currentMeshes?: ReadonlySet<AbstractMesh>): void {
    const sceneMeshSet = currentMeshes ?? new Set(meshes);
    const detachedReceiveDesired = new Map<Mesh, boolean>();
    const allowAllReceivers = !this.isCachedProfile() || this.localGenerators.size > 0;
    for (const mesh of meshes) {
      if (!(mesh instanceof InstancedMesh) || this.renderSuppressedMeshes.has(mesh)) continue;
      const source = mesh.sourceMesh;
      if (source.isDisposed() || sceneMeshSet.has(source)) continue;
      const role = this.hybridMeshRoles.get(mesh);
      const wantsReceive = this.isHybrid()
        ? isShadowReceiver(mesh, true) && role?.receiveShadows !== false
        : isShadowReceiver(mesh, allowAllReceivers);
      detachedReceiveDesired.set(source, (detachedReceiveDesired.get(source) ?? false) || wantsReceive);
    }
    const changedDetached = new Set<Mesh>();
    for (const [source, desired] of detachedReceiveDesired) {
      this.detachedInstanceSources.add(source);
      if (source.receiveShadows !== desired) {
        applyReceiveShadows(source, desired);
        changedDetached.add(source);
      }
    }
    for (const source of [...this.detachedInstanceSources]) {
      if (source.isDisposed() || sceneMeshSet.has(source) || !detachedReceiveDesired.has(source)) {
        this.detachedInstanceSources.delete(source);
      }
    }
    if (changedDetached.size > 0) refreshDetachedSourceMeshes(this.scene, changedDetached);
  }

  /**
   * 结合事件观察者与零分配 O(1) 轻量哨兵（数量 + 首尾 uniqueId）同步阴影网格：
   * - 静态稳态帧直接 3 次整数比较短路返回，零集合遍历、零字符串/数组分配；
   * - 常规增删走增量 O(Δ) 路径；绕过观察者的容器/mock 修改自动回落全量校准。
   */
  private syncSceneMeshes(force = false): void {
    if (this.disposed) return;
    if (!this.usesRealtimeShadows()) return;
    const meshes = this.scene.meshes;
    const meshCount = meshes.length;
    const firstMeshId = meshCount > 0 ? meshes[0].uniqueId : 0;
    const lastMeshId = meshCount > 0 ? meshes[meshCount - 1].uniqueId : 0;
    const sentinelChanged = meshCount !== this.lastSceneMeshCount
      || firstMeshId !== this.lastSceneFirstMeshId
      || lastMeshId !== this.lastSceneLastMeshId;
    const staticSuppressionVersion = getPaintingLineStaticSuppressionVersion();
    const staticSuppressionChanged = staticSuppressionVersion !== this.lastStaticSuppressionVersion;
    const hasPendingCarrierSuppression = this.pendingCarrierSuppressionMeshes.size > 0;
    if (!force && !this.sceneMeshesDirty && !sentinelChanged && !staticSuppressionChanged && !hasPendingCarrierSuppression) return;

    const reRegisterExisting = force || this.forceFullMeshSync || staticSuppressionChanged;
    const useIncrementalQueue = !reRegisterExisting
      && this.hasMeshLifecycleObservers
      && this.canApplyIncrementalMeshSync(meshes);

    this.lastSceneMeshCount = meshCount;
    this.lastSceneFirstMeshId = firstMeshId;
    this.lastSceneLastMeshId = lastMeshId;
    this.lastStaticSuppressionVersion = staticSuppressionVersion;
    this.sceneMeshesDirty = false;
    this.forceFullMeshSync = false;

    const generators = this.collectActiveGenerators();
    const renderListSets = this.buildGeneratorRenderListSets(generators);

    if (useIncrementalQueue) {
      let mutated = false;
      let touchedInstanced = false;
      let suppressedOnlyMutated = false;
      for (const removedMesh of this.pendingRemovedMeshes) {
        this.pendingCarrierSuppressionMeshes.delete(removedMesh);
        if (!this.knownMeshes.has(removedMesh)) continue;
        mutated = true;
        if (removedMesh instanceof InstancedMesh || this.detachedInstanceSources.has(removedMesh as Mesh)) {
          touchedInstanced = true;
        }
        this.unregisterMesh(removedMesh, generators, renderListSets);
      }
      if (this.pendingCarrierSuppressionMeshes.size > 0) {
        for (const target of this.pendingCarrierSuppressionMeshes) {
          if (target.isDisposed()) continue;
          if (isPaintingLineCarrierSourceMeshSuppressed(target)) {
            if (!this.knownMeshes.has(target)) continue;
            for (const generator of generators) {
              generator.removeShadowCaster(target, false);
              renderListSets.get(generator)?.delete(target);
            }
            suppressedOnlyMutated = true;
          } else if (this.knownMeshes.has(target)) {
            this.registerMesh(target, generators, renderListSets);
            suppressedOnlyMutated = true;
          }
        }
        this.pendingCarrierSuppressionMeshes.clear();
      }
      const addedList = [...this.pendingAddedMeshes];
      this.pendingRemovedMeshes.clear();
      this.pendingAddedMeshes.clear();

      if (this.isHybrid() && this.hybridCaches.size > 0 && (mutated || addedList.length > 0)) {
        this.hybridMeshState.setMeshes(
          meshes.filter(mesh => !this.renderSuppressedMeshes.has(mesh) && isShadowCaster(mesh)),
          this.hybridMeshRoles,
        );
      }
      for (const addedMesh of addedList) {
        if (addedMesh.isDisposed() || this.knownMeshes.has(addedMesh)) continue;
        mutated = true;
        if (addedMesh instanceof InstancedMesh || this.detachedInstanceSources.has(addedMesh as Mesh)) {
          touchedInstanced = true;
        }
        this.knownMeshes.add(addedMesh);
        this.registerMesh(addedMesh, generators, renderListSets);
      }
      if (!mutated && !suppressedOnlyMutated) return;
      if (touchedInstanced || this.detachedInstanceSources.size > 0) {
        this.syncDetachedInstanceSources(meshes);
      }
      if (!mutated && suppressedOnlyMutated) {
        if (this.isHybrid() && this.hybridCaches.size > 0) {
          this.hybridMeshState.setMeshes(
            meshes.filter(mesh => !this.renderSuppressedMeshes.has(mesh) && isShadowCaster(mesh)),
            this.hybridMeshRoles,
          );
        } else if (!this.isHybrid() && this.isCachedProfile()) {
          this.invalidateCachedShadow();
        }
        return;
      }
    } else {
      const suppressedTargets = [...this.pendingCarrierSuppressionMeshes];
      this.pendingAddedMeshes.clear();
      this.pendingRemovedMeshes.clear();
      this.pendingCarrierSuppressionMeshes.clear();
      const currentMeshes = new Set(meshes);
      let mutated = reRegisterExisting || suppressedTargets.length > 0;
      let touchedInstanced = reRegisterExisting || this.detachedInstanceSources.size > 0;
      for (const knownMesh of [...this.knownMeshes]) {
        if (currentMeshes.has(knownMesh)) continue;
        mutated = true;
        if (knownMesh instanceof InstancedMesh || this.detachedInstanceSources.has(knownMesh as Mesh)) {
          touchedInstanced = true;
        }
        this.unregisterMesh(knownMesh, generators, renderListSets);
      }
      const newlyAdded: AbstractMesh[] = [];
      for (const mesh of meshes) {
        if (!this.knownMeshes.has(mesh)) {
          newlyAdded.push(mesh);
          mutated = true;
          if (mesh instanceof InstancedMesh) touchedInstanced = true;
        }
      }
      if (!mutated) return;
      // 接收材质和接收面仍需同步；只有存在实际生成器时才维护 caster 分类。
      if (this.isHybrid() && this.hybridCaches.size > 0) {
        this.hybridMeshState.setMeshes(
          meshes.filter(mesh => !this.renderSuppressedMeshes.has(mesh) && isShadowCaster(mesh)),
          this.hybridMeshRoles,
        );
      }
      if (reRegisterExisting) {
        for (const mesh of meshes) {
          this.knownMeshes.add(mesh);
          this.registerMesh(mesh, generators, renderListSets);
          if (!touchedInstanced && mesh instanceof InstancedMesh) touchedInstanced = true;
        }
      } else {
        for (const mesh of newlyAdded) {
          this.knownMeshes.add(mesh);
          this.registerMesh(mesh, generators, renderListSets);
        }
        for (const target of suppressedTargets) {
          if (target.isDisposed() || !this.knownMeshes.has(target)) continue;
          this.registerMesh(target, generators, renderListSets);
        }
      }
      if (touchedInstanced) this.syncDetachedInstanceSources(meshes, currentMeshes);
    }

    this.updateCatcherBounds();
    this.cascadeBoundsDirty = true;
    this.invalidateCachedShadow();
    if (this.isHybrid()) { this.hybridMaterialsDirty = true; this.updateHybridMaterialLights(); }
    if (this.shadowAppearanceState.enabled) this.syncShadowAppearancePlugins();
  }

  /** 缓存主光只让环境/地面接收；存在局部投影时受光模型也必须采样局部阴影。 */
  private registerMesh(
    mesh: AbstractMesh,
    activeGenerators?: readonly ShadowGenerator[],
    renderListSets?: Map<ShadowGenerator, Set<AbstractMesh>>,
  ): void {
    const generators = activeGenerators ?? this.collectActiveGenerators();
    if (this.renderSuppressedMeshes.has(mesh) || isPaintingLineCarrierSourceMeshSuppressed(mesh)) {
      for (const generator of generators) {
        generator.removeShadowCaster(mesh, false);
        renderListSets?.get(generator)?.delete(mesh);
      }
      return;
    }
    if (this.isHybrid() && !this.hybridMaterialObservers.has(mesh)) {
      this.hybridMaterialObservers.set(mesh, mesh.onMaterialChangedObservable.add(() => { this.hybridMaterialsDirty = true; }));
    }
    const role = this.hybridMeshRoles.get(mesh);
    applyReceiveShadows(mesh, this.isHybrid()
      ? isShadowReceiver(mesh, true) && role?.receiveShadows !== false
      : isShadowReceiver(mesh, !this.isCachedProfile() || this.localGenerators.size > 0));
    if (!this.isCachedProfile() || this.isHybrid()) {
      const leftover = this.meshTransformObservers.get(mesh);
      if (leftover) {
        mesh.onAfterWorldMatrixUpdateObservable.remove(leftover);
        this.meshTransformObservers.delete(mesh);
      }
    } else if (
      !this.meshTransformObservers.has(mesh)
      && isShadowCaster(mesh)
      && (!isEnvironmentShadowReceiver(mesh) || this.localGenerators.size > 0)
    ) {
      const observer = mesh.onAfterWorldMatrixUpdateObservable.add(() => this.invalidateCachedShadow());
      this.meshTransformObservers.set(mesh, observer);
    }
    const casterBase = isShadowCaster(mesh);
    for (const generator of generators) {
      const cast = casterBase && (!this.isHybrid()
        || (role?.castShadows !== false && (this.hybridOptions.dynamicShadows || this.hybridMeshState.isStatic(mesh))));
      const renderListSet = renderListSets?.get(generator);
      if (cast) {
        const alreadyPresent = renderListSet
          ? renderListSet.has(mesh)
          : Boolean(generator.getShadowMap()?.renderList?.includes(mesh));
        if (!alreadyPresent) {
          generator.addShadowCaster(mesh, false);
          renderListSet?.add(mesh);
        }
      } else {
        generator.removeShadowCaster(mesh, false);
        renderListSet?.delete(mesh);
      }
    }
  }

  /** 冻结材质会跳过灯光定义检查；只在灯光拓扑或生成器变更时重新开放一次编译。 */
  private refreshReceiverLightDefines(): void {
    const bindings = new Map<Light, ShadowGenerator | null>();
    if (!this.disposed && this.usesRealtimeShadows()) {
      if (this.primaryLight) bindings.set(this.primaryLight, this.primaryGenerator);
      for (const light of this.entityDirectionals.values()) {
        if (!light.isDisposed() && light.isEnabled() && light.intensity > 0) {
          bindings.set(light, light === this.primaryLight ? this.primaryGenerator : this.secondaryDirectionalGenerators.get(light) ?? null);
        }
      }
      for (const [id, light] of this.localLights) {
        if (!light.isDisposed() && light.isEnabled() && light.intensity > 0) {
          bindings.set(light, this.localGenerators.get(id) ?? null);
        }
      }
    }
    if (bindings.size === this.receiverLightBindings.size
      && [...bindings].every(([light, generator]) => this.receiverLightBindings.has(light)
        && this.receiverLightBindings.get(light) === generator)) return;
    const previousCascades = [...this.receiverLightBindings.values()].find(generator => generator instanceof CascadedShadowGenerator);
    const nextCascades = this.primaryGenerator instanceof CascadedShadowGenerator ? this.primaryGenerator : undefined;
    const changedReceivers = previousCascades !== nextCascades ? new Set<AbstractMesh>() : null;
    this.receiverLightBindings = bindings;

    const materials = new Set<Material>();
    const detachedReceivers = new Set<Mesh>();
    const registeredMeshes = new Set(this.scene.meshes);
    for (const mesh of this.scene.meshes) {
      if (mesh.isDisposed()) continue;
      if (mesh instanceof InstancedMesh) {
        const source = mesh.sourceMesh;
        if (source.isDisposed() || !source.receiveShadows) continue;
        changedReceivers?.add(source);
        for (const material of collectMeshMaterials(source)) materials.add(material);
        if (!registeredMeshes.has(source)) detachedReceivers.add(source);
        continue;
      }
      if (!mesh.receiveShadows) continue;
      changedReceivers?.add(mesh);
      for (const material of collectMeshMaterials(mesh)) materials.add(material);
    }
    // 单图使用矩阵，级联使用矩阵数组。实例共用源网格的 effect，切换时需要一起失效。
    if (changedReceivers) for (const source of changedReceivers) source.resetDrawCache();
    for (const material of materials) {
      const wasFrozen = material.isFrozen;
      if (wasFrozen) material.unfreeze();
      material.markAsDirty(Material.LightDirtyFlag);
      if (wasFrozen) material.freeze();
    }
    if (detachedReceivers.size > 0) refreshDetachedSourceMeshes(this.scene, detachedReceivers);
  }

  private syncLocalGenerators(): boolean {
    const enabled = this.usesRealtimeShadows();
    let changed = false;
    for (const [id, generator] of this.localGenerators) {
      const light = this.localLights.get(id);
      if (!enabled || !light || light.isDisposed() || !light.isEnabled() || light.intensity <= 0 || generator.getLight() !== light) {
        this.disposeGenerator(generator);
        this.localGenerators.delete(id);
        changed = true;
      }
    }
    if (!enabled) {

      return changed;
    }
    const quality = SHADOW_QUALITY_CONFIG[this.settings.quality];
    for (const [id, light] of this.localLights) {
      if (light.isDisposed() || !light.isEnabled() || light.intensity <= 0) continue;
      light.shadowMinZ = 0.05;
      light.shadowMaxZ = Math.max(0.1, Math.min(light.range, this.settings.distanceMeters > 0
        ? this.settings.distanceMeters : this.resolveShadowDistance()));
      if (this.localGenerators.has(id)) continue;
      const generator = new ShadowGenerator(quality.mapSize, light);
      generator.bias = this.resolveGeneratorBias(light);
      generator.normalBias = this.settings.normalBias;
      generator.darkness = this.settings.darkness;
      // 立方阴影不能使用二维 PCF/PCSS 比较采样，使用 Babylon 支持的 Poisson 过滤。
      if (light instanceof PointLight) generator.usePoissonSampling = true;
      else {
        this.applyShadowFilterMode(generator, quality.filteringQuality);
      }
      this.configureShadowMapRefresh(generator);
      this.attachHybridCache(generator);
      this.localGenerators.set(id, generator);
      changed = true;
    }

    return changed;
  }


  private disposeLocalGenerators(): void {

    for (const generator of this.localGenerators.values()) this.disposeGenerator(generator);
    this.localGenerators.clear();
  }

  private refreshPrimary(): void {
    if (this.disposed) return;
    if (!this.usesRealtimeShadows()) return;
    const entityLight = this.managedLight && !this.managedLight.isDisposed() && this.managedLight.isEnabled() && this.managedLight.intensity > 0
      ? this.managedLight : this.firstEnabledDirectional();
    if (entityLight) {
      this.bindPrimaryLight(entityLight);
      return;
    }
    this.disposePrimaryGenerator();
  }

  private firstEnabledDirectional(): DirectionalLight | null {
    for (const light of this.entityDirectionals.values()) {
      if (!light.isDisposed() && light.isEnabled() && light.intensity > 0) return light;
    }
    return null;
  }

  private bindPrimaryLight(light: DirectionalLight): void {
    if (this.primaryLight === light && this.primaryGenerator?.getLight() === light) return;

    const formerSecondary = this.secondaryDirectionalGenerators.get(light);
    if (formerSecondary) {
      this.disposeGenerator(formerSecondary);
      this.secondaryDirectionalGenerators.delete(light);
    }
    this.disposePrimaryGenerator();
    this.primaryLight = light;
    this.primaryGenerator = this.createPrimaryGenerator(light);

    this.syncSceneMeshes(true);
  }

  /** WebGL 引擎优先使用级联阴影；性能缓存档和 NullEngine 回退到单张阴影贴图。 */
  private createPrimaryGenerator(light: DirectionalLight): ShadowGenerator {
    if (!this.isCachedProfile() && engineSupportsCascadedShadows(this.scene)) {
      return this.createCascadeGenerator(light);
    }
    return this.createBasicGenerator(light);
  }

  private createCascadeGenerator(light: DirectionalLight): CascadedShadowGenerator {
    const quality = SHADOW_QUALITY_CONFIG[this.settings.quality];
    const generator = new CascadedShadowGenerator(
      quality.mapSize,
      light,
      true,
      this.scene.activeCamera,
    );
    generator.numCascades = quality.cascadeCount;
    generator.lambda = 0.72;
    generator.cascadeBlendPercentage = 0.12;
    generator.stabilizeCascades = true;
    // 屏幕深度归约的半精度上界会把最远平面接收面裁到级联之外。
    // 保留有界 shadowMaxZ 和稳定级联范围，避免俯视场景只剩模型自阴影。
    generator.autoCalcDepthBounds = false;
    generator.depthClamp = true;
    generator.bias = this.settings.bias;
    generator.normalBias = this.settings.normalBias;
    generator.darkness = this.settings.darkness;
    this.applyShadowFilterMode(generator, quality.filteringQuality);
    this.updateCascadeShadowDistance(generator);
    this.configureShadowMapRefresh(generator);
    this.attachHybridCache(generator);
    this.resetCascadeBoundsTracking();
    return generator;
  }

  private resetCascadeBoundsTracking(): void {
    this.cascadeHasFrozenBounds = false;
    this.cascadeBoundsDirty = true;
    this.cascadeFrozenStaticRevision = -1;
    this.cascadeFrozenMembershipRevision = -1;
    this.cascadeFrozenRenderListLength = -1;
  }

  /**
   * 仅使用 Babylon 原生 CascadedShadowGenerator.freezeShadowCastersBoundingInfo 管理 CSM 外框：
   * - 在 hybrid 模式且已有投射集合时冻结，避免每帧全量遍历全部静态投射体；
   * - 若投射列表变化、静态版本递增或任一动态投射体世界包围盒超出已冻结外框，立即重算刷新，确保零阴影裁切；
   * - 非 hybrid 模式缺少动静分类时保持原生未冻结状态。
   */
  private syncCascadeCasterBoundingInfo(generator: CascadedShadowGenerator): void {
    const renderList = generator.getShadowMap()?.renderList;
    if (!this.isHybrid() || !renderList || renderList.length === 0) {
      if (generator.freezeShadowCastersBoundingInfo) {
        generator.freezeShadowCastersBoundingInfo = false;
      }
      this.resetCascadeBoundsTracking();
      return;
    }

    this.hybridMeshState.refreshForFrame(this.scene.getRenderId());

    let needsRecompute = !generator.freezeShadowCastersBoundingInfo
      || !this.cascadeHasFrozenBounds
      || this.cascadeBoundsDirty
      || this.cascadeFrozenStaticRevision !== this.hybridMeshState.revision
      || this.cascadeFrozenMembershipRevision !== this.hybridMeshState.membershipRevision
      || this.cascadeFrozenRenderListLength !== renderList.length;

    if (!needsRecompute && this.hybridOptions.dynamicShadows && this.hybridMeshState.dynamicMeshes.size > 0) {
      const fMin = this.cascadeFrozenMin;
      const fMax = this.cascadeFrozenMax;
      for (const mesh of this.hybridMeshState.dynamicMeshes) {
        if (mesh.isDisposed() || !mesh.isEnabled() || !mesh.isVisible) continue;
        if (!mesh.isSynchronized() || (mesh as unknown as { _isDirty?: boolean })._isDirty) {
          mesh.computeWorldMatrix(true);
        }
        const boundingBox = mesh.getBoundingInfo().boundingBox;
        const min = boundingBox.minimumWorld;
        const max = boundingBox.maximumWorld;
        if (
          min.x < fMin.x - 1e-4 || min.y < fMin.y - 1e-4 || min.z < fMin.z - 1e-4
          || max.x > fMax.x + 1e-4 || max.y > fMax.y + 1e-4 || max.z > fMax.z + 1e-4
        ) {
          needsRecompute = true;
          break;
        }
      }
    }

    if (!needsRecompute) return;

    for (let i = 0; i < renderList.length; i += 1) {
      const mesh = renderList[i];
      if (!mesh || mesh.isDisposed()) continue;
      if (!mesh.isSynchronized() || (mesh as unknown as { _isDirty?: boolean })._isDirty) {
        mesh.computeWorldMatrix(true);
      }
    }
    // 赋值给原生属性会立即执行一次 _computeShadowCastersBoundingInfo 并停用每帧全表扫描 observer。
    generator.freezeShadowCastersBoundingInfo = true;
    const frozenBounds = generator.shadowCastersBoundingInfo;
    const min = frozenBounds.minimum;
    const max = frozenBounds.maximum;
    if (
      Number.isFinite(min.x) && Number.isFinite(min.y) && Number.isFinite(min.z)
      && Number.isFinite(max.x) && Number.isFinite(max.y) && Number.isFinite(max.z)
      && min.x <= max.x && min.y <= max.y && min.z <= max.z
    ) {
      this.cascadeFrozenMin.copyFrom(min);
      this.cascadeFrozenMax.copyFrom(max);
      this.cascadeHasFrozenBounds = true;
    } else {
      this.cascadeHasFrozenBounds = false;
    }
    this.cascadeBoundsDirty = false;
    this.cascadeFrozenStaticRevision = this.hybridMeshState.revision;
    this.cascadeFrozenMembershipRevision = this.hybridMeshState.membershipRevision;
    this.cascadeFrozenRenderListLength = renderList.length;
  }

  /** 在不支持 CSM 时仍使用方向光阴影，并限制 shadowMaxZ 以避免厂房尺度下贴图分辨率不足。 */
  private createBasicGenerator(light: DirectionalLight): ShadowGenerator {
    const quality = SHADOW_QUALITY_CONFIG[this.settings.quality];
    light.autoUpdateExtends = true;
    this.updateBasicShadowDistance(light);
    const generator = new ShadowGenerator(quality.mapSize, light);
    generator.bias = this.settings.bias;
    generator.normalBias = this.settings.normalBias;
    generator.darkness = this.settings.darkness;
    if (this.settings.softShadowMode === 'pcss') {
      generator.frustumEdgeFalloff = 0.15;
    }
    this.applyShadowFilterMode(generator, quality.filteringQuality);
    this.configureShadowMapRefresh(generator);
    this.attachHybridCache(generator);
    return generator;
  }

  private configureShadowMapRefresh(generator: ShadowGenerator): void {
    const shadowMap = generator.getShadowMap();
    if (!shadowMap) return;
    // 画质档不能证明 caster 静止；只有原生调度器确认已知静态集合后才能切到 render-once。
    shadowMap.refreshRate = RenderTargetTexture.REFRESHRATE_RENDER_ONEVERYFRAME;
  }

  private isCachedProfile(): boolean {
    return SHADOW_QUALITY_CONFIG[this.settings.quality].cached;
  }

  private isHybrid(): boolean { return this.settings.mode === 'hybrid'; }

  private usesRealtimeShadows(): boolean {
    return this.settings.enabled && (this.settings.mode === 'realtime' || this.isHybrid());
  }

  private attachHybridCache(generator: ShadowGenerator): void {
    if (this.hybridCaches.has(generator)) return;
    const cache = new HybridShadowCache(generator, this.hybridMeshState);
    cache.setInvalidationMode(this.cacheInvalidationMode);
    cache.setEnabled(this.isHybrid() && this.hybridOptions.cacheStaticShadows);
    this.hybridCaches.set(generator, cache);
  }

  private disposeGenerator(generator: ShadowGenerator): void {
    const cache = this.hybridCaches.get(generator);
    if (cache) {
      for (const key of ['staticRenders', 'dynamicRenders', 'nativeMapRenders', 'cacheInvalidations', 'cacheHits', 'localInvalidations', 'localCacheHits', 'globalFallbacks'] as const) {
        this.retiredHybridMetrics[key] += cache.metrics[key];
      }
      for (const reason of Object.keys(cache.metrics.globalFallbackReasons) as HybridShadowFallbackReason[]) {
        this.retiredHybridMetrics.globalFallbackReasons[reason] = (this.retiredHybridMetrics.globalFallbackReasons[reason] ?? 0)
          + cache.metrics.globalFallbackReasons[reason]!;
      }
      cache.dispose();
      this.hybridCaches.delete(generator);
    }
    generator.dispose();
    if (this.hybridCaches.size === 0) {
      // 无消费者时释放候选、签名与几何监听；各生成器创建路径会强制同步最新场景和业务角色。
      this.hybridMeshState.dispose();
      this.shadowMembershipRevision = -1;
    }
  }

  /** 使用 Babylon 原生软影过滤：开启 PCSS 且支持 WebGL2 时启用接触硬化软影，否则回退 PCF。 */
  private applyShadowFilterMode(generator: ShadowGenerator, filteringQuality: number): void {
    if (this.settings.softShadowMode === 'pcss' && engineSupportsContactHardeningShadows(this.scene)) {
      generator.useContactHardeningShadow = true;
      generator.contactHardeningLightSizeUVRatio = 0.05;
      generator.filteringQuality = filteringQuality;
      return;
    }
    generator.usePercentageCloserFiltering = true;
    generator.filteringQuality = filteringQuality;
  }

  /** hybrid 对全部方向灯生成阴影；旧模式继续保留单一主方向灯策略。稳态帧零数组/集合堆分配。 */
  private syncSecondaryDirectionals(): void {
    if (this.entityDirectionals.size === 0 && this.secondaryDirectionalGenerators.size === 0) return;
    const allowSecondary = this.isHybrid() && this.settings.enabled;
    let changed = false;
    if (this.secondaryDirectionalGenerators.size > 0) {
      for (const [light, generator] of this.secondaryDirectionalGenerators) {
        const stillValid = allowSecondary
          && light !== this.primaryLight
          && !light.isDisposed()
          && light.isEnabled()
          && light.intensity > 0
          && this.isRegisteredEntityDirectional(light);
        if (!stillValid) {
          this.disposeGenerator(generator);
          this.secondaryDirectionalGenerators.delete(light);
          changed = true;
        }
      }
    }
    if (allowSecondary) {
      for (const light of this.entityDirectionals.values()) {
        if (
          light === this.primaryLight
          || light.isDisposed()
          || !light.isEnabled()
          || light.intensity <= 0
          || this.secondaryDirectionalGenerators.has(light)
        ) {
          continue;
        }
        this.secondaryDirectionalGenerators.set(light, this.createBasicGenerator(light));
        changed = true;
      }
    }
    if (changed) { this.syncSceneMeshes(true); this.refreshReceiverLightDefines(); }
  }

  private isRegisteredEntityDirectional(target: DirectionalLight): boolean {
    for (const light of this.entityDirectionals.values()) {
      if (light === target) return true;
    }
    return false;
  }

  private disposeSecondaryDirectionals(): void {
    for (const generator of this.secondaryDirectionalGenerators.values()) this.disposeGenerator(generator);
    this.secondaryDirectionalGenerators.clear();
  }

  /** 零分配逐灯结构化快照校验，彻底消除每帧 filter/map/join 引起的字符串与数组 GC 压力。 */
  private syncHybridLightSnapshot(hybrid: boolean, sceneLights: readonly Light[]): boolean {
    const activeCamera = this.scene.activeCamera;
    let changed = !this.hybridSnapshotValid || this.hybridSnapshotHybridMode !== hybrid;
    let activeIndex = 0;

    for (let i = 0; i < sceneLights.length; i += 1) {
      const light = sceneLights[i];
      if (light.isDisposed() || !light.isEnabled() || light.intensity <= 0) continue;
      const generator = light.getShadowGenerator(activeCamera) ?? light.getShadowGenerator();
      const shadowMapId = generator?.getShadowMap()?.uniqueId ?? -1;
      let glowLen = -1;
      let glowHash = 0;
      if (light.metadata?.glowStripLight === true) {
        const included = light.includedOnlyMeshes;
        glowLen = included?.length ?? 0;
        // 32 位整型混合指纹：零字符串分配，同时精确捕获列表顺序与元素 uniqueId 变化
        let hash = 2166136261;
        for (let k = 0; k < glowLen; k += 1) {
          const includedMesh = included[k];
          if (!includedMesh) continue;
          hash ^= includedMesh.uniqueId;
          hash = Math.imul(hash, 16777619);
        }
        glowHash = hash | 0;
      }

      if (
        !changed && (
          activeIndex >= this.hybridSnapshotActiveCount
          || this.hybridSnapshotLights[activeIndex] !== light
          || this.hybridSnapshotShadowMapIds[activeIndex] !== shadowMapId
          || this.hybridSnapshotGlowLengths[activeIndex] !== glowLen
          || this.hybridSnapshotGlowHashes[activeIndex] !== glowHash
        )
      ) {
        changed = true;
      }

      this.hybridSnapshotLights[activeIndex] = light;
      this.hybridSnapshotShadowMapIds[activeIndex] = shadowMapId;
      this.hybridSnapshotGlowLengths[activeIndex] = glowLen;
      this.hybridSnapshotGlowHashes[activeIndex] = glowHash;
      activeIndex += 1;
    }

    if (activeIndex !== this.hybridSnapshotActiveCount) changed = true;
    this.hybridSnapshotActiveCount = activeIndex;
    this.hybridSnapshotLights.length = activeIndex;
    this.hybridSnapshotShadowMapIds.length = activeIndex;
    this.hybridSnapshotGlowLengths.length = activeIndex;
    this.hybridSnapshotGlowHashes.length = activeIndex;
    this.hybridSnapshotHybridMode = hybrid;
    this.hybridSnapshotValid = true;
    return changed;
  }

  private updateHybridMaterialLights(): void {
    const hybrid = this.isHybrid();
    const sceneLights = this.scene.lights;
    if (!hybrid) {
      let hasActiveGlowLight = false;
      for (let i = 0; i < sceneLights.length; i += 1) {
        const light = sceneLights[i];
        if (!light.isDisposed() && light.isEnabled() && light.intensity > 0 && light.metadata?.glowStripLight === true) {
          hasActiveGlowLight = true;
          break;
        }
      }
      if (!hasActiveGlowLight) {
        if (this.hybridMaterialLightLimits.size || this.hybridMaterialObservers.size) this.restoreHybridMaterialLights();
        this.hybridSnapshotValid = false;
        return;
      }
    }
    const snapshotChanged = this.syncHybridLightSnapshot(hybrid, sceneLights);
    if (!this.hybridMaterialsDirty && !snapshotChanged) return;
    this.hybridMaterialsDirty = false;
    let count = 0;
    if (hybrid) {
      for (let i = 0; i < this.hybridSnapshotActiveCount; i += 1) {
        if (this.hybridSnapshotLights[i].metadata?.glowStripLight !== true) count += 1;
      }
    }
    const samplerLimit = this.scene.getEngine().getCaps().maxTexturesImageUnits;
    const errors = new Set<string>();
    const materialTargets = new Map<PBRMaterial | StandardMaterial, number>();
    for (const mesh of this.scene.meshes) {
      if (!this.hybridMaterialObservers.has(mesh)) {
        this.hybridMaterialObservers.set(mesh, mesh.onMaterialChangedObservable.add(() => { this.hybridMaterialsDirty = true; }));
      }
      // 共享材质按实际受光网格的最大灯位计算，避免灯带总数扩大整个场景的灯光上限。
      const effectiveLights = mesh instanceof InstancedMesh ? mesh.sourceMesh.lightSources : mesh.lightSources;
      let requiredLightSlots = 0;
      effectiveLights.forEach((light, index) => {
        if (light.isEnabled() && light.intensity > 0) requiredLightSlots = index + 1;
      });
      const hasGlowLight = effectiveLights.some(light => light.metadata?.glowStripLight === true && light.isEnabled() && light.intensity > 0);
      if (!hybrid && !hasGlowLight) continue;
      for (const material of collectMeshMaterials(mesh)) {
        if (!(material instanceof PBRMaterial || material instanceof StandardMaterial)) continue;
        if (hybrid) {
          const shadowSamplers = mesh.receiveShadows ? effectiveLights.filter(light => light.isEnabled() && light.intensity > 0
            && (light.getShadowGenerator(this.scene.activeCamera) ?? light.getShadowGenerator())).length : 0;
          const requiredSamplers = this.getRequiredSamplerCount(mesh, material, shadowSamplers);
          if (samplerLimit > 0 && requiredSamplers > samplerLimit) {
            errors.add(`混合阴影材质“${material.name}”至少需要 ${requiredSamplers} 个片元采样器，`
              + `当前显卡仅支持 ${samplerLimit} 个。无法保证全部灯光及贴图，请调整场景后重试。`);
          }
        }
        if (!this.hybridMaterialLightLimits.has(material)) this.hybridMaterialLightLimits.set(material, material.maxSimultaneousLights);
        const original = this.hybridMaterialLightLimits.get(material)!;
        let target: number;
        if (hybrid) target = Math.max(count, hasGlowLight ? requiredLightSlots : 0, original);
        else {
          // 计算原上限内的普通灯排位；零强度灯也占 Babylon shader 的灯位。
          let ordinarySlots = 0, retainedSlots = 0, hasReachableGlow = false;
          effectiveLights.forEach((light, index) => {
            if (light.metadata?.glowStripLight === true) {
              if (light.isEnabled() && light.intensity > 0 && index < original + 2) {
                hasReachableGlow = true;
                retainedSlots = index + 1;
              }
            } else if (ordinarySlots++ < original) retainedSlots = index + 1;
          });
          // 无可用灯带灯位时不扩容，避免只激活原本不可见的普通灯。
          target = hasReachableGlow ? Math.min(original + 2, Math.max(original, retainedSlots)) : original;
        }
        materialTargets.set(material, Math.max(materialTargets.get(material) ?? 0, target));
      }
    }
    // 普通模式不再受灯带影响的材质立即恢复原来的灯光上限。
    if (!hybrid) for (const [material, original] of this.hybridMaterialLightLimits) {
      if (materialTargets.has(material)) continue;
      if (material.maxSimultaneousLights !== original) {
        const frozen = material.isFrozen;
        if (frozen) material.unfreeze();
        material.maxSimultaneousLights = original;
        material.markAsDirty(Material.LightDirtyFlag);
        if (frozen) { material.freeze(); material.markDirty(true); }
      }
      this.hybridMaterialLightLimits.delete(material);
    }
    for (const [material, target] of materialTargets) {
      if (material.maxSimultaneousLights === target) continue;
      const frozen = material.isFrozen;
      if (frozen) material.unfreeze();
      material.maxSimultaneousLights = target;
      material.markAsDirty(Material.LightDirtyFlag);
      if (frozen) { material.freeze(); material.markDirty(true); }
    }
    this.hybridValidationErrors = [...errors];
    const errorSignature = this.hybridValidationErrors.join('\n');
    if (errorSignature && errorSignature !== this.hybridValidationSignature) console.error(errorSignature);
    this.hybridValidationSignature = errorSignature;
    if (this.shadowAppearanceState.enabled) this.syncShadowAppearancePlugins();
  }

  private restoreHybridMaterialLights(): void {
    for (const [material, count] of this.hybridMaterialLightLimits) {
      const frozen = material.isFrozen;
      if (frozen) material.unfreeze();
      material.maxSimultaneousLights = count;
      material.markAsDirty(Material.LightDirtyFlag);
      if (frozen) { material.freeze(); material.markDirty(true); }
    }
    this.hybridMaterialLightLimits.clear();
    this.hybridValidationErrors = [];
    this.hybridValidationSignature = '';
    this.hybridSnapshotValid = false;
    this.hybridSnapshotActiveCount = 0;
    this.hybridSnapshotLights.length = 0;
    this.hybridSnapshotShadowMapIds.length = 0;
    this.hybridSnapshotGlowLengths.length = 0;
    this.hybridSnapshotGlowHashes.length = 0;
    this.hybridMaterialsDirty = true;
    this.clearHybridMaterialObservers();
  }

  private clearHybridMaterialObservers(): void {
    for (const [mesh, observer] of this.hybridMaterialObservers) mesh.onMaterialChangedObservable.remove(observer);
    this.hybridMaterialObservers.clear();
  }

  private createCatcher(): Mesh {
    const mesh = MeshBuilder.CreateGround(
      SCENE_SHADOW_CATCHER_NAME,
      { width: 1, height: 1, subdivisions: 1 },
      this.scene,
    );
    mesh.isPickable = false;
    mesh.checkCollisions = false;
    mesh.receiveShadows = true;
    mesh.metadata = { editorShadowCatcher: true };

    const material = new StandardMaterial(`${SCENE_SHADOW_CATCHER_NAME}Material`, this.scene);
    material.diffuseColor = new Color3(0.08, 0.08, 0.09);
    material.specularColor = Color3.Black();
    material.emissiveColor = Color3.Black();
    material.ambientColor = Color3.Black();
    mesh.material = material;
    mesh.position.y = CATCHER_Y_OFFSET_METERS;
    mesh.scaling.set(CATCHER_MIN_SIZE_METERS, 1, CATCHER_MIN_SIZE_METERS);
    mesh.setEnabled(false);
    return mesh;
  }

  private updateCatcherBounds(): void {
    // 接收面未启用时包围盒无人读取；启用只能经 applySettings 写入设置后强制同步网格，届时会重新计算。
    if (!this.settings.enabled || !this.settings.catcherEnabled) {
      this.catcher.setEnabled(false);
      return;
    }
    let minX = Infinity;
    let minY = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxZ = -Infinity;
    let found = false;

    for (const mesh of this.knownMeshes) {
      if (mesh === this.catcher || mesh.isDisposed() || !mesh.isEnabled()) continue;
      if (!isShadowCaster(mesh) && !isShadowReceiver(mesh, !this.isCachedProfile())) continue;
      mesh.computeWorldMatrix(true);
      const boundingBox = mesh.getBoundingInfo().boundingBox;
      const minimum = boundingBox.minimumWorld;
      const maximum = boundingBox.maximumWorld;
      minX = Math.min(minX, minimum.x);
      minY = Math.min(minY, minimum.y);
      minZ = Math.min(minZ, minimum.z);
      maxX = Math.max(maxX, maximum.x);
      maxZ = Math.max(maxZ, maximum.z);
      found = true;
    }

    // 没有物理模型时保留空场景；POI 显示内容不需要一块实心接收地面。
    this.catcher.setEnabled(found && this.settings.enabled && this.settings.catcherEnabled);
    if (!found) {
      this.catcher.position.set(0, CATCHER_Y_OFFSET_METERS, 0);
      this.catcher.scaling.set(CATCHER_MIN_SIZE_METERS, 1, CATCHER_MIN_SIZE_METERS);
      return;
    }

    const size = Math.min(
      CATCHER_MAX_SIZE_METERS,
      Math.max(CATCHER_MIN_SIZE_METERS, Math.max(maxX - minX, maxZ - minZ) + CATCHER_PADDING_METERS * 2),
    );
    this.catcher.position.set((minX + maxX) / 2, minY + CATCHER_Y_OFFSET_METERS, (minZ + maxZ) / 2);
    this.catcher.scaling.set(size, 1, size);
  }

  private resolveShadowDistance(camera = this.scene.activeCamera): number {
    if (this.settings.distanceMeters > 0) return this.settings.distanceMeters;

    let distance = 140;
    const radius = camera ? (camera as { radius?: number }).radius : undefined;
    if (typeof radius === 'number' && Number.isFinite(radius) && radius > 0) {
      distance = radius * 3.2;
    } else if (camera) {
      distance = Math.max(camera.globalPosition.length() * 2, 60);
    }
    return Math.min(400, Math.max(50, distance));
  }

  private updateShadowAppearanceState(): boolean {
    const activeShadows = !this.disposed && this.usesRealtimeShadows();
    const rawAmbient = typeof this.settings.ambientDarkening === 'number' && Number.isFinite(this.settings.ambientDarkening)
      ? Math.max(0, Math.min(1, this.settings.ambientDarkening))
      : 0;
    const rawColor = typeof this.settings.color === 'string' && /^#[a-f\d]{6}$/i.test(this.settings.color)
      ? this.settings.color.toLowerCase()
      : '#000000';
    const hasCustomColor = rawColor !== '#000000';
    const strength = activeShadows ? (rawAmbient > 0 ? rawAmbient : hasCustomColor ? 0.45 : 0) : 0;
    const enabled = activeShadows && strength > 0.001;
    const wasEnabled = this.shadowAppearanceState.enabled;
    this.shadowAppearanceState.enabled = enabled;
    this.shadowAppearanceState.strength = strength;
    const parsed = Color3.FromHexString(rawColor);
    this.shadowAppearanceState.colorSrgb.copyFrom(parsed);
    parsed.toLinearSpaceToRef(this.shadowAppearanceState.colorLinear);
    return wasEnabled !== enabled;
  }

  private syncShadowAppearancePlugins(): void {
    const detachedChanged = new Set<Mesh>();
    if (!this.shadowAppearanceState.enabled) {
      if (this.shadowAppearanceMaterials.size === 0) return;
      const disabledMaterials = new Set<Material>();
      for (const material of this.shadowAppearanceMaterials) {
        if (setShadowAppearanceMaterialPluginEnabled(material, false)) {
          disabledMaterials.add(material);
        }
      }
      this.shadowAppearanceMaterials.clear();
      if (disabledMaterials.size > 0) {
        for (const source of this.detachedInstanceSources) {
          if (source.isDisposed()) continue;
          if (collectMeshMaterials(source).some(material => disabledMaterials.has(material))) {
            detachedChanged.add(source);
          }
        }
        if (detachedChanged.size > 0) refreshDetachedSourceMeshes(this.scene, detachedChanged);
      }
      return;
    }

    const activeMaterials = new Set<Material>();
    const detachedMaterials = new Map<Material, Set<Mesh>>();
    const registeredMeshes = new Set(this.scene.meshes);
    const collectActive = (mesh: AbstractMesh, detachedSource?: Mesh) => {
      if (mesh.isDisposed() || !mesh.receiveShadows) return;
      if (mesh.name === SCENE_SHADOW_CATCHER_NAME) return;
      const metadata = mesh.metadata as Record<string, unknown> | null | undefined;
      if (metadata?.editorShadowCatcher === true || metadata?.lightingDerived === true) return;
      for (const material of collectMeshMaterials(mesh)) {
        if (!(material instanceof PBRMaterial || material instanceof StandardMaterial)) continue;
        activeMaterials.add(material);
        if (detachedSource) {
          let sources = detachedMaterials.get(material);
          if (!sources) {
            sources = new Set<Mesh>();
            detachedMaterials.set(material, sources);
          }
          sources.add(detachedSource);
        }
      }
    };

    for (const mesh of this.scene.meshes) {
      if (mesh.isDisposed()) continue;
      if (mesh instanceof InstancedMesh) {
        const source = mesh.sourceMesh;
        if (!source.isDisposed() && source.receiveShadows && !registeredMeshes.has(source)) {
          collectActive(source, source);
        }
        continue;
      }
      collectActive(mesh);
    }
    for (const source of this.detachedInstanceSources) {
      if (!source.isDisposed() && source.receiveShadows) collectActive(source, source);
    }

    for (const material of activeMaterials) {
      const changed = ensureShadowAppearanceMaterialPlugin(material, this.shadowAppearanceState);
      this.shadowAppearanceMaterials.add(material);
      if (changed) {
        const sources = detachedMaterials.get(material);
        if (sources) for (const source of sources) detachedChanged.add(source);
      }
    }
    for (const material of [...this.shadowAppearanceMaterials]) {
      if (activeMaterials.has(material)) continue;
      setShadowAppearanceMaterialPluginEnabled(material, false);
      this.shadowAppearanceMaterials.delete(material);
    }
    if (detachedChanged.size > 0) refreshDetachedSourceMeshes(this.scene, detachedChanged);
  }

  private markFrozenReceiverMaterialsDirty(): void {
    const dirtyMaterials = new Set<Material>();
    const detachedSources = new Set<Mesh>();
    const markMesh = (mesh: AbstractMesh, isDetached: boolean) => {
      if (mesh.isDisposed() || !mesh.receiveShadows) return;
      for (const material of collectMeshMaterials(mesh)) {
        if (!material.isFrozen || dirtyMaterials.has(material)) continue;
        dirtyMaterials.add(material);
        material.markDirty(true);
        if (isDetached && mesh instanceof Mesh) detachedSources.add(mesh);
      }
    };
    for (const mesh of this.knownMeshes) {
      if (mesh instanceof InstancedMesh) continue;
      markMesh(mesh, false);
    }
    for (const source of this.detachedInstanceSources) markMesh(source, true);
    if (detachedSources.size > 0) refreshDetachedSourceMeshes(this.scene, detachedSources);
  }

  private applyGeneratorTuning(): void {
    const generators = [...this.localGenerators.values(), ...this.secondaryDirectionalGenerators.values()];
    if (this.primaryGenerator) generators.push(this.primaryGenerator);
    let tuningChanged = false;
    for (const generator of generators) {
      const nextBias = this.resolveGeneratorBias(generator.getLight());
      if (
        generator.darkness !== this.settings.darkness
        || generator.bias !== nextBias
        || generator.normalBias !== this.settings.normalBias
      ) {
        tuningChanged = true;
      }
      generator.darkness = this.settings.darkness;
      generator.bias = nextBias;
      generator.normalBias = this.settings.normalBias;
    }
    if (tuningChanged) this.markFrozenReceiverMaterialsDirty();
  }

  /** 透视深度在远离 near plane 后高度非线性，直接沿用方向光偏移会吞掉近米级投影。 */
  private resolveGeneratorBias(light: Light): number {
    return this.isHybrid() && light instanceof SpotLight
      ? this.settings.bias * (light.shadowMinZ ?? 0.05)
      : this.settings.bias;
  }

  private updateBasicShadowDistance(light: DirectionalLight): void {
    const autoFit = this.settings.distanceMeters === 0
      && light.autoUpdateExtends && light.shadowFrustumSize === 0;
    if (light.autoCalcShadowZBounds !== autoFit) {
      light.autoCalcShadowZBounds = autoFit;
      light.forceProjectionMatrixCompute();
    }
    if (autoFit) return;

    // 单图沿方向光的 Z 轴裁剪，两侧都可能有投射物；相机的近远面不在这个坐标系里。
    const distance = this.resolveShadowDistance();
    if (light.shadowMinZ !== -distance) light.shadowMinZ = -distance;
    if (light.shadowMaxZ !== distance) light.shadowMaxZ = distance;
  }

  private updateCascadeShadowDistance(generator: CascadedShadowGenerator): void {
    const camera = generator.camera ?? this.scene.activeCamera;
    const distance = this.resolveShadowDistance(camera);
    if (!camera) {
      generator.shadowMaxZ = distance;
      return;
    }
    // CSM 的 setter 拒绝越界值。maxZ=0 表示无限远，仍为分级保留非零深度区间。
    const far = camera.maxZ === 0 ? Infinity : camera.maxZ;
    generator.shadowMaxZ = Math.min(far, Math.max(distance, camera.minZ + 0.001));
    if (
      !Number.isFinite(this.cascadeCameraMinZ)
      || Math.abs(this.cascadeCameraMinZ - camera.minZ) > 0.015
      || this.cascadeCameraMaxZ !== camera.maxZ
    ) {
      generator.splitFrustum();
      this.cascadeCameraMinZ = camera.minZ;
      this.cascadeCameraMaxZ = camera.maxZ;
    }
  }

  private updateShadowDistance(): void {
    if (this.primaryGenerator instanceof CascadedShadowGenerator) {
      this.updateCascadeShadowDistance(this.primaryGenerator);
    } else if (this.primaryLight) {
      this.updateBasicShadowDistance(this.primaryLight);
    }
    for (const light of this.secondaryDirectionalGenerators.keys()) this.updateBasicShadowDistance(light);
  }

  private disposePrimaryGenerator(): void {
    this.resetCascadeBoundsTracking();
    if (!this.primaryGenerator) {
      this.primaryLight = null;
      return;
    }
    this.disposeGenerator(this.primaryGenerator);
    this.primaryGenerator = null;
    this.primaryLight = null;
  }

}
