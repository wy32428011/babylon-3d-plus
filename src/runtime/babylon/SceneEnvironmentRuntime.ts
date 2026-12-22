import { registerLightingMaterialExportBaseline } from './lightingGeometry';
import { AssetContainer } from '@babylonjs/core/assetContainer.js';
import { VertexBuffer } from '@babylonjs/core/Buffers/buffer.js';
import { Material } from '@babylonjs/core/Materials/material.js';
import { MultiMaterial } from '@babylonjs/core/Materials/multiMaterial.js';
import { PBRMaterial } from '@babylonjs/core/Materials/PBR/pbrMaterial.js';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial.js';
import type { BaseTexture } from '@babylonjs/core/Materials/Textures/baseTexture.js';
import { Texture } from '@babylonjs/core/Materials/Textures/texture.js';
import { Color3 } from '@babylonjs/core/Maths/math.color.js';
import { Matrix, Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { AbstractMesh } from '@babylonjs/core/Meshes/abstractMesh.js';
import { InstancedMesh } from '@babylonjs/core/Meshes/instancedMesh.js';
import { LinesMesh } from '@babylonjs/core/Meshes/linesMesh.js';
import { Mesh } from '@babylonjs/core/Meshes/mesh.js';
import { MeshBuilder } from '@babylonjs/core/Meshes/meshBuilder.js';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode.js';
import { Scene } from '@babylonjs/core/scene.js';

import {
  sanitizeSceneEnvironment,
  type SceneEnvironmentSettings,
  type SceneEnvironmentTransform,
} from '../../editor/model/SceneDocument';
import type {
  EnvironmentApplyResult,
  EnvironmentModelStatistics,
  EnvironmentRuntimeSnapshot,
  EnvironmentWorldBounds,
} from '../../editor/model/environmentRuntime';
import { resolveRuntimeAssetUrl } from '../assets/editorAssetUrl';
import { ControlledEnvironmentTransforms } from './ControlledEnvironmentTransforms';
import {
  EnvironmentSelectionOctreeController,
  type EnvironmentSelectionOctreeMetrics,
} from './EnvironmentSelectionOctreeController';
import {
  EnvironmentOcclusionCullingController,
  type EnvironmentOcclusionCullingMetrics,
} from './EnvironmentOcclusionCullingController';
import { withNewMaterialDirtyGuard } from './withNewMaterialDirtyGuard';
import { countModelMeshTriangles } from './modelTriangleStatistics';
import {
  calculateEnvironmentOriginLeftOffset,
  calculateEnvironmentSceneBaseOffset,
  ENVIRONMENT_FALLBACK_LEFT_OFFSET_METERS,
} from './environmentPlacement';
import {
  getMeshWorldBounds,
  mergeWorldBounds,
  transformWorldBounds,
  type RuntimeWorldBounds,
} from './runtimeNodeGeometry';
import type { OpeningEnvironmentSnapshot } from '../../shared/opening/OpeningEnvironmentSnapshot';

/** 已提交环境的真实几何表面，供统一光照分类和GI捕获读取。 */
export type LightingEnvironmentSurface = { key: string; mesh: AbstractMesh; material: Material | null; useVertexColors?: boolean; sourceAlpha?: number };

export type SceneEnvironmentApplyOptions = {
  requestId: string | null;
  autoAlign: boolean;
};

export type SceneEnvironmentRuntimeOptions = {
  loadAssetContainer: (
    rootUrl: string,
    fileName: string,
    signal?: AbortSignal,
  ) => Promise<AssetContainer>;
  resolveAssetUrl?: (sourceUrl: string) => string;
  waitForRenderReady?: (signal?: AbortSignal) => Promise<void>;
  onAssetContainerSettled?: (container: AssetContainer) => void;
  onSnapshot?: (snapshot: EnvironmentRuntimeSnapshot) => void;
  pushLog?: (message: string) => void;
  /** 修改环境真实材质或切换根节点前，暂时释放模型特效覆盖。 */
  withBuildingEffectMutation?: (mutate: () => void) => void;
};

type EnvironmentMaterialBaseline = {
  material: Material;
  alpha: number;
  transparencyMode: number | null;
  disableDepthWrite: boolean;
  forceDepthWrite: boolean;
  needDepthPrePass: boolean;
  lighting: {
    disableLighting: boolean;
    emissiveColor: Color3;
    useEmissiveAsIllumination: boolean;
    linkEmissiveWithDiffuse: boolean;
  } | null;
};

type EnvironmentRuntimeEntry = {
  sourceUrl: string;
  unitScaleToMeters: number;
  settings: SceneEnvironmentSettings;
  root: TransformNode;
  contentRoot: TransformNode;
  container: AssetContainer;
  renderMeshes: AbstractMesh[];
  controlledTransforms: ControlledEnvironmentTransforms;
  materialBaselines: EnvironmentMaterialBaseline[];
  legacyOffset: { x: number; y: number; z: number };
  statistics: EnvironmentModelStatistics;
  bounds: EnvironmentWorldBounds | null;
  shadowSurfaces: Array<LightingEnvironmentSurface & { useVertexColors: boolean }>;
  shadowPresentationKey: string;
  disposed: boolean;
};

type PendingEnvironmentLoad = {
  key: string;
  sequence: number;
  abortController: AbortController;
  promise: Promise<EnvironmentApplyResult>;
};

const ENVIRONMENT_ADJUSTMENT_BOUNDS_COLOR = '#37C9FF';
export const ENVIRONMENT_TARGET_ANISOTROPIC_FILTERING_LEVEL = 16;

const ANISOTROPIC_ELIGIBLE_SAMPLING_MODES = new Set<number>([
  Texture.BILINEAR_SAMPLINGMODE,
  Texture.TRILINEAR_SAMPLINGMODE,
  Texture.LINEAR_LINEAR_MIPNEAREST,
]);

/** 按硬件 maxAnisotropy 计算环境常规贴图的目标各向异性等级；不支持扩展时返回 null 保留原值。 */
export function resolveEnvironmentAnisotropicFilteringLevel(
  maxAnisotropy: number,
  desired = ENVIRONMENT_TARGET_ANISOTROPIC_FILTERING_LEVEL,
): number | null {
  if (!Number.isFinite(maxAnisotropy) || maxAnisotropy < 1) return null;
  if (!Number.isFinite(desired) || desired < 1) return 1;
  return Math.max(1, Math.min(Math.floor(desired), Math.floor(maxAnisotropy)));
}

/** 仅允许常规 2D 且采用双线性/三线性过滤的贴图提升各向异性，排除立方体、3D、RTT 与 NEAREST 采样。 */
export function isEnvironmentAnisotropicTextureEligible(texture: BaseTexture): boolean {
  if (texture.isCube || texture.is3D || texture.isRenderTarget) return false;
  const samplingMode = (texture as BaseTexture & { samplingMode?: unknown }).samplingMode;
  if (typeof samplingMode === 'number' && !ANISOTROPIC_ELIGIBLE_SAMPLING_MODES.has(samplingMode)) {
    return false;
  }
  return true;
}

function collectEnvironmentMaterials(materials: readonly Material[]): Material[] {
  const collected = new Set<Material>();
  for (const material of materials) {
    collected.add(material);
    if (material instanceof MultiMaterial) {
      for (const subMaterial of material.subMaterials) {
        if (subMaterial) collected.add(subMaterial);
      }
    }
  }
  return [...collected];
}

/** 收集材质自身非表面/全局共享的特殊纹理引用，避免误改 lightmap、IBL 反射或默认 BRDF LUT。 */
function collectExcludedAnisotropicTextures(material: Material): Set<BaseTexture> {
  const excluded = new Set<BaseTexture>();
  const record = material as unknown as Record<string, unknown>;
  for (const key of ['lightmapTexture', 'reflectionTexture', 'refractionTexture', 'environmentBRDFTexture']) {
    const candidate = record[key];
    if (candidate && typeof candidate === 'object') excluded.add(candidate as BaseTexture);
  }
  return excluded;
}

/**
 * 仅对环境工作副本材质启用 PBR 镜面高光抗锯齿（Specular AA）与最高 16x 各向异性过滤。
 * 工作副本材质与纹理包装对象均由 EnvironmentAssetContainerCache 独立克隆，不会污染只读源缓存。
 * 必须在 material.freeze() 前执行（若已冻结先解冻再重冻），保证 SPECULARAA define 正确编译。
 */
export function applyEnvironmentMaterialAntiAliasing(
  materials: readonly Material[],
  maxAnisotropy: number,
): void {
  const targetAnisotropy = resolveEnvironmentAnisotropicFilteringLevel(maxAnisotropy);
  const visitedTextures = new Set<BaseTexture>();
  const collected = collectEnvironmentMaterials(materials);
  const scene = collected[0]?.getScene?.() ?? null;
  const dirtyFrozenMaterials: Material[] = [];

  const applyAll = (): void => {
    for (const material of collected) {
      const wasFrozen = material.isFrozen;
      let shaderDefinesChanged = false;

      if (material instanceof PBRMaterial && material.enableSpecularAntiAliasing !== true) {
        if (wasFrozen) material.unfreeze();
        // Babylon SPECULARAA 仅在片元阶段按几何法线导数提升有效粗糙度，不改动 alphaTest/depthWrite 语义。
        material.enableSpecularAntiAliasing = true;
        shaderDefinesChanged = true;
      }

      if (targetAnisotropy !== null) {
        const excluded = collectExcludedAnisotropicTextures(material);
        for (const texture of material.getActiveTextures()) {
          if (visitedTextures.has(texture) || excluded.has(texture)) continue;
          visitedTextures.add(texture);
          if (!isEnvironmentAnisotropicTextureEligible(texture)) continue;
          if (texture.anisotropicFilteringLevel < targetAnisotropy) {
            texture.anisotropicFilteringLevel = targetAnisotropy;
          }
        }
      }

      if (shaderDefinesChanged && wasFrozen) {
        material.freeze();
        dirtyFrozenMaterials.push(material);
      }
    }
  };

  if (scene && typeof scene._forceBlockMaterialDirtyMechanism === 'function') {
    withNewMaterialDirtyGuard(scene, applyAll);
  } else {
    applyAll();
  }
  // markDirty 必须在退出 dirty guard 后执行，否则被屏蔽而不会刷新冻结材质。
  for (const material of dirtyFrozenMaterials) {
    material.markDirty(true);
  }
}

function vectorData(vector: Vector3) {
  return { x: vector.x, y: vector.y, z: vector.z };
}

function createAbortError(): Error {
  const error = new Error('环境模型加载请求已被后续操作取消。');
  error.name = 'AbortError';
  return error;
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError';
}

function splitAssetUrl(sourceUrl: string): { rootUrl: string; fileName: string } {
  const lastSlashIndex = sourceUrl.lastIndexOf('/');
  if (lastSlashIndex < 0) return { rootUrl: '', fileName: sourceUrl };
  return {
    rootUrl: sourceUrl.slice(0, lastSlashIndex + 1),
    fileName: sourceUrl.slice(lastSlashIndex + 1),
  };
}

function createLoadKey(environment: SceneEnvironmentSettings, autoAlign: boolean): string {
  return JSON.stringify({ environment, autoAlign });
}

function cloneTransform(transform: SceneEnvironmentTransform): SceneEnvironmentTransform {
  return {
    position: { ...transform.position },
    rotation: { ...transform.rotation },
    scale: transform.scale,
  };
}

function areEnvironmentTransformsEqual(
  left: SceneEnvironmentTransform,
  right: SceneEnvironmentTransform,
): boolean {
  return left.position.x === right.position.x
    && left.position.y === right.position.y
    && left.position.z === right.position.z
    && left.rotation.x === right.rotation.x
    && left.rotation.y === right.rotation.y
    && left.rotation.z === right.rotation.z
    && left.scale === right.scale;
}

/** 独立管理场景级环境模型，封装加载事务、摆放、显示样式和资源释放。 */
export class SceneEnvironmentRuntime {
  private current: EnvironmentRuntimeEntry | null = null;
  private pending: PendingEnvironmentLoad | null = null;
  private loadSequence = 0;
  private adjustmentActive = false;
  private adjustmentBounds: LinesMesh | null = null;
  private shadowsEnabled = true;
  private shadowSequence = 0;
  private shadowKey = 'original';
  private selectionOctreeEnabled = false;
  private readonly selectionOctree: EnvironmentSelectionOctreeController;
  private occlusionCullingEnabled = false;
  private readonly occlusionCulling: EnvironmentOcclusionCullingController;
  private snapshot: EnvironmentRuntimeSnapshot = {
    phase: 'idle',
    requestId: null,
    sourceUrl: null,
    message: null,
    bounds: null,
    statistics: null,
  };

  constructor(
    private readonly scene: Scene,
    private readonly options: SceneEnvironmentRuntimeOptions,
  ) {
    this.selectionOctree = new EnvironmentSelectionOctreeController(scene);
    this.occlusionCulling = new EnvironmentOcclusionCullingController(scene);
  }

  /** 控制静态环境 Selection Octree 是否启用（默认关闭，不写入场景文件）。 */
  setSelectionOctreeEnabled(enabled: boolean): void {
    const nextEnabled = Boolean(enabled);
    if (this.selectionOctreeEnabled === nextEnabled) return;
    this.selectionOctreeEnabled = nextEnabled;
    if (!nextEnabled) {
      this.selectionOctree.disable();
      return;
    }
    if (this.current && !this.current.disposed && !this.adjustmentActive) {
      void this.selectionOctree.activate(this.current.renderMeshes);
    }
  }

  getSelectionOctreeMetrics(): Readonly<EnvironmentSelectionOctreeMetrics> {
    return this.selectionOctree.getMetrics();
  }

  /** 控制静态环境硬件遮挡剔除是否启用（默认关闭，不写入场景文件）。 */
  setOcclusionCullingEnabled(enabled: boolean): void {
    const nextEnabled = Boolean(enabled);
    if (this.occlusionCullingEnabled === nextEnabled) return;
    this.occlusionCullingEnabled = nextEnabled;
    if (!nextEnabled) {
      this.occlusionCulling.disable();
      return;
    }
    if (this.current && !this.current.disposed && !this.adjustmentActive) {
      this.occlusionCulling.activate(this.current.renderMeshes);
    }
  }

  getOcclusionCullingMetrics(): Readonly<EnvironmentOcclusionCullingMetrics> {
    return this.occlusionCulling.getMetrics();
  }

  getLightingSurfaces(): LightingEnvironmentSurface[] { return this.current?.shadowSurfaces ?? []; }

  /** 规则绑定已提交几何；候选加载/失败快照中的 URL 不能冒充当前环境来源。 */
  getLightingSourceReference(): { sourceUrl: string; sourcePath: string; assetRevision: string | null } | null {
    const entry = this.current;
    if (!entry || entry.disposed) return null;
    const variant = entry.settings.variants.find(item => item.sourceUrl === entry.sourceUrl);
    return { sourceUrl: entry.sourceUrl, sourcePath: variant?.sourcePath ?? entry.sourceUrl,
      assetRevision: entry.settings.dataPlatformRevision ?? null };
  }

  /** 环境绑定独立于 Hierarchy 实体；隐藏仍返回根节点，保留特效动画进度。 */
  getBuildingEffectTarget(): TransformNode | null { return this.current?.contentRoot ?? null; }

  /** 抓取已提交环境的实际几何，不重新加载资源，也不改变源材质、显隐或相机。 */
  getOpeningEnvironmentSnapshot(): OpeningEnvironmentSnapshot {
    const entry = this.current;
    if (this.snapshot.phase !== 'ready' || !entry || entry.disposed || !entry.root.isEnabled()) {
      throw new Error('请先加载并显示场景环境模型，再播放棱镜开场。');
    }
    // 独立画布需要重新上传几何；超限明确失败，不截断仓库。
    const maxGeometryBytes = 64 * 1024 * 1024, maxParts = 8192, maxExpandedVertices = 12_000_000;
    const parts: OpeningEnvironmentSnapshot['parts'] = [];
    const geometries = new Map<Mesh, { positions: Float32Array; indices: Uint32Array | null }>();
    let geometryBytes = 0, expandedVertices = 0;
    let bounds: RuntimeWorldBounds | null = null;
    for (const mesh of entry.renderMeshes) {
      if (mesh.isDisposed() || !mesh.isEnabled() || !mesh.isVisible || mesh.visibility <= 0 || mesh.metadata?.digitalTwinEffectProxy) continue;
      const source = mesh instanceof InstancedMesh ? mesh.sourceMesh : mesh instanceof Mesh ? mesh : null;
      if (!source || source.isDisposed() || source.getTotalVertices() === 0) continue;
      let geometry = geometries.get(source);
      if (!geometry) {
        const positions = source.getVerticesData(VertexBuffer.PositionKind);
        if (!positions?.length || positions.length % 3 !== 0 || !positions.every(Number.isFinite)) {
          throw new Error('环境网格“' + mesh.name + '”缺少有效顶点，无法渲染棱镜开场。');
        }
        const indices = source.getIndices();
        if (indices && (indices.length % 3 !== 0 || !indices.every(index => Number.isInteger(index) && index >= 0 && index < positions.length / 3))) {
          throw new Error('环境网格“' + mesh.name + '”的三角面索引无效，无法渲染棱镜开场。');
        }
        geometryBytes += (positions.length + (indices?.length ?? 0)) * 4;
        if (geometryBytes > maxGeometryBytes) throw new Error('环境模型几何超过开场的 64 MiB 上限，请使用更轻量的环境模型。');
        geometry = { positions: Float32Array.from(positions), indices: indices?.length ? Uint32Array.from(indices) : null };
        geometries.set(source, geometry);
      }
      mesh.computeWorldMatrix(true);
      const meshWorld = mesh.getWorldMatrix();
      const thinCount = mesh instanceof Mesh ? mesh.thinInstanceCount : 0;
      const matrixData = mesh instanceof Mesh ? mesh._thinInstanceDataStorage?.matrixData : null;
      if (thinCount && (!matrixData || matrixData.length < thinCount * 16)) throw new Error('环境薄实例矩阵尚未就绪，无法渲染棱镜开场。');
      const count = Math.max(1, thinCount);
      expandedVertices += count * geometry.positions.length / 3;
      if (parts.length + count > maxParts || expandedVertices > maxExpandedVertices) {
        throw new Error('环境模型超过开场的 8192 个网格或 1200 万实例顶点上限，请使用更轻量的环境模型。');
      }
      const localBounds = source.geometry?.extend ?? source.getBoundingInfo().boundingBox;
      for (let index = 0; index < count; index++) {
        const matrix = thinCount ? Matrix.FromArray(matrixData!, index * 16).multiply(meshWorld) : meshWorld;
        const worldMatrix = Array.from(matrix.asArray());
        const partBounds = worldMatrix.every(Number.isFinite) ? transformWorldBounds(localBounds, matrix) : null;
        if (!partBounds) throw new Error('环境网格“' + mesh.name + '”的世界变换无效，无法渲染棱镜开场。');
        bounds = bounds ? mergeWorldBounds(bounds, partBounds) : partBounds;
        parts.push({ sourceMeshId: String(source.uniqueId), name: thinCount ? mesh.name + '_' + index : mesh.name, ...geometry, worldMatrix });
      }
    }
    if (!bounds || !parts.length || bounds.maximum.subtract(bounds.minimum).lengthSquared() <= 1e-12) {
      throw new Error('场景环境模型没有可见的有效几何，无法渲染棱镜开场。');
    }
    return { parts, bounds: { minimum: vectorData(bounds.minimum), maximum: vectorData(bounds.maximum) } };
  }

  private withBuildingEffectMutation(mutate: () => void): void {
    if (this.options.withBuildingEffectMutation) this.options.withBuildingEffectMutation(mutate);
    else mutate();
  }

  private getShadowPresentationKey(): string { return 'scene'; }

  /** 环境统一接受物理照明；源材质只作为可恢复的资源基线。 */
  private applyMaterialLighting(material: Material, baseline: EnvironmentMaterialBaseline | undefined): void {
    const lighting = baseline?.lighting;
    if (!lighting) return;
    material.unfreeze();
    if (material instanceof PBRMaterial) { material.unlit = false; material.disableLighting = false; }
    else if (material instanceof StandardMaterial) {
      material.disableLighting = false;
      material.emissiveColor.copyFrom(lighting.emissiveColor);
      material.useEmissiveAsIllumination = lighting.useEmissiveAsIllumination;
      material.linkEmissiveWithDiffuse = lighting.linkEmissiveWithDiffuse;
    }
  }

  /** 只同步原生投影开关；旧太阳阴影 PNG 不进入正式材质路径。 */
  async syncLighting(settings: { enabled: boolean }): Promise<void> {
    this.shadowsEnabled = settings.enabled;
    const key = this.getShadowPresentationKey();
    if (key === this.shadowKey) return;
    this.shadowKey = key;
    const sequence = ++this.shadowSequence;
    try { if (this.current) await this.applyShadowPresentation(this.current, sequence); }
    catch (error) { if (sequence === this.shadowSequence) this.shadowKey = ''; throw error; }
  }

  private async applyShadowPresentation(entry: EnvironmentRuntimeEntry, sequence: number): Promise<void> {
    const key = this.getShadowPresentationKey();
    if (entry.disposed || sequence !== this.shadowSequence || entry.shadowPresentationKey === key) return;
    const commit = () => {
      // 容器本身已是场景工作副本；保持材质身份，让特效和入场动画继续恢复同一原材质。
      for (const baseline of entry.materialBaselines) this.applyMaterialLighting(baseline.material, baseline);
      for (const surface of entry.shadowSurfaces) {
        surface.mesh.material = surface.material;
        surface.mesh.useVertexColors = surface.useVertexColors;
        surface.mesh.receiveShadows = this.shadowsEnabled;
      }
      entry.shadowPresentationKey = key;
      this.applyEntryMaterialOpacity(entry, entry.settings.opacity);
    };
    if (entry === this.current) this.withBuildingEffectMutation(commit); else commit();
  }

  private async applyLatestShadowPresentation(entry: EnvironmentRuntimeEntry, signal: AbortSignal): Promise<void> {
    let sequence: number;
    do {
      if (signal.aborted) throw createAbortError();
      sequence = this.shadowSequence;
      await this.applyShadowPresentation(entry, sequence);
    } while (sequence !== this.shadowSequence);
    if (signal.aborted) throw createAbortError();
  }

  /** 返回当前已提交环境根节点；旧版摆放不开放 Gizmo。 */
  getGizmoTarget(): TransformNode | null {
    if (!this.current || this.current.settings.placementMode !== 'scene-base') return null;
    return this.current.root;
  }

  getSnapshot(): EnvironmentRuntimeSnapshot {
    return this.snapshot;
  }

  getWorldBounds(): EnvironmentWorldBounds | null {
    return this.current?.bounds ?? null;
  }

  /** 设置编辑态调整提示；调整期间保持世界矩阵可更新，结束后重新冻结静态节点。 */
  setAdjustmentActive(active: boolean): void {
    const nextActive = Boolean(
      active
      && this.getGizmoTarget()
      && this.current?.settings.visible
      && this.current.settings.opacity > 0,
    );
    if (this.adjustmentActive === nextActive) return;
    this.adjustmentActive = nextActive;
    if (nextActive) {
      this.selectionOctree.disable(false);
      this.occlusionCulling.disable(false);
      this.unfreezeEntry(this.current);
    } else {
      this.freezeEntry(this.current);
      if (this.selectionOctreeEnabled && this.current && !this.current.disposed) {
        void this.selectionOctree.activate(this.current.renderMeshes);
      }
      if (this.occlusionCullingEnabled && this.current && !this.current.disposed) {
        this.occlusionCulling.activate(this.current.renderMeshes);
      }
    }
    this.refreshAdjustmentBounds();
  }

  /** 同步持久化场景配置；资源变化走事务加载，纯 Transform/显示变化原地更新。 */
  sync(environment: SceneEnvironmentSettings | null): void {
    if (!environment) {
      this.clear();
      return;
    }

    // 显式场景重同步也会让父链/动态声明失效；相同配置的 apply 快路径本身只负责请求去重。
    const normalized = sanitizeSceneEnvironment(environment);
    if (this.current && normalized && !this.adjustmentActive
      && createLoadKey(this.current.settings, false) === createLoadKey(normalized, false)) {
      this.freezeEntry(this.current);
      this.current.bounds = this.collectEntryBounds(this.current);
    }
    void this.apply(environment, { requestId: null, autoAlign: false }).catch((error) => {
      if (isAbortError(error)) return;
      const message = error instanceof Error ? error.message : String(error);
      this.options.pushLog?.(`环境模型加载失败：${message}`);
    });
  }

  /**
   * 预加载候选环境并在成功后原子替换当前环境。
   * 同源配置只更新 Transform、显隐和透明度，不重复解析 GLB。
   */
  apply(
    environment: SceneEnvironmentSettings,
    applyOptions: SceneEnvironmentApplyOptions,
  ): Promise<EnvironmentApplyResult> {
    const normalized = sanitizeSceneEnvironment(environment);
    if (!normalized) return Promise.reject(new Error('环境模型配置无效。'));

    if (
      this.current
      && !applyOptions.autoAlign
      && this.current.sourceUrl === normalized.activeVariantUrl
      && this.current.unitScaleToMeters === normalized.unitScaleToMeters
    ) {
      // 持久化场景重新成为权威状态时，必须取消尚未提交的候选环境。
      this.cancelPendingLoad();
      if (createLoadKey(this.current.settings, false) === createLoadKey(normalized, false)) {
        const snapshot = this.createReadySnapshot(this.current, applyOptions.requestId);
        this.emitSnapshot(snapshot);
        return Promise.resolve({ environment: normalized, snapshot });
      }
      const result = this.applyCurrentSettings(normalized, applyOptions.requestId);
      return Promise.resolve(result);
    }

    const key = createLoadKey(normalized, applyOptions.autoAlign);
    if (this.pending?.key === key) {
      return this.pending.promise.then((result) => ({
        environment: result.environment,
        snapshot: { ...result.snapshot, requestId: applyOptions.requestId },
      }));
    }

    this.cancelPendingLoad();
    const sequence = ++this.loadSequence;
    const abortController = new AbortController();
    this.emitSnapshot({
      ...this.snapshot,
      phase: 'loading',
      requestId: applyOptions.requestId,
      sourceUrl: normalized.activeVariantUrl,
      message: '环境模型正在加载...',
    });

    const promise = this.loadAndSwap(normalized, applyOptions, sequence, abortController.signal)
      .catch((error) => {
        if (sequence !== this.loadSequence || isAbortError(error)) throw createAbortError();
        const message = error instanceof Error ? error.message : String(error);
        this.emitSnapshot({
          phase: 'error',
          requestId: applyOptions.requestId,
          sourceUrl: normalized.activeVariantUrl,
          message,
          bounds: this.current?.bounds ?? null,
          statistics: this.current?.statistics ?? null,
        });
        throw error;
      })
      .finally(() => {
        if (this.pending?.sequence === sequence) this.pending = null;
      });

    this.pending = { key, sequence, abortController, promise };
    return promise;
  }

  clear(): void {
    this.cancelPendingLoad();
    this.selectionOctree.disable(false);
    this.occlusionCulling.disable(false);
    this.withBuildingEffectMutation(() => {
      this.disposeEntry(this.current);
      this.current = null;
    });
    this.adjustmentActive = false;
    this.disposeAdjustmentBounds();
    this.emitSnapshot({
      phase: 'idle',
      requestId: null,
      sourceUrl: null,
      message: null,
      bounds: null,
      statistics: null,
    });
  }

  dispose(): void {
    this.selectionOctree.dispose();
    this.occlusionCulling.dispose();
    this.clear();
  }

  private async loadAndSwap(
    environment: SceneEnvironmentSettings,
    applyOptions: SceneEnvironmentApplyOptions,
    sequence: number,
    signal: AbortSignal,
  ): Promise<EnvironmentApplyResult> {
    const runtimeUrl = (this.options.resolveAssetUrl ?? resolveRuntimeAssetUrl)(environment.activeVariantUrl);
    const { rootUrl, fileName } = splitAssetUrl(runtimeUrl);
    const container = await this.options.loadAssetContainer(rootUrl, fileName, signal);
    let candidate: EnvironmentRuntimeEntry | null = null;

    try {
      if (sequence !== this.loadSequence) throw createAbortError();
      candidate = this.createCandidateEntry(container, environment, sequence);
      const resolvedEnvironment = this.resolveCandidatePlacement(candidate, environment, applyOptions.autoAlign);
      candidate.settings = resolvedEnvironment;
      this.applyEntryPresentation(candidate, resolvedEnvironment);
      candidate.bounds = this.collectEntryBounds(candidate);
      candidate.statistics = this.collectStatistics(candidate, resolvedEnvironment.fileSizeBytes ?? null);

      await this.applyLatestShadowPresentation(candidate, signal);

      if (sequence !== this.loadSequence) throw createAbortError();
      await this.options.waitForRenderReady?.(signal);
      if (sequence !== this.loadSequence) throw createAbortError();
      await this.applyLatestShadowPresentation(candidate, signal);
      if (sequence !== this.loadSequence) throw createAbortError();
      this.freezeEntry(candidate);
      const previous = this.current;
      const next = candidate;
      this.selectionOctree?.disable(false);
      this.occlusionCulling?.disable(false);
      this.withBuildingEffectMutation(() => {
        this.current = next;
        candidate = null;
        this.disposeEntry(previous);
        this.applyEntryEnabledState(next);
      });
      if (this.selectionOctreeEnabled && !this.adjustmentActive) {
        void this.selectionOctree?.activate(next.renderMeshes);
      }
      if (this.occlusionCullingEnabled && !this.adjustmentActive) {
        this.occlusionCulling?.activate(next.renderMeshes);
      }
      this.refreshAdjustmentBounds();

      const snapshot = this.createReadySnapshot(next, applyOptions.requestId);
      this.emitSnapshot(snapshot);
      return {
        environment: resolvedEnvironment,
        snapshot,
      };
    } catch (error) {
      if (candidate) this.disposeEntry(candidate);
      else container.dispose();
      throw error;
    } finally {
      this.options.onAssetContainerSettled?.(container);
    }
  }

  private createCandidateEntry(
    container: AssetContainer,
    environment: SceneEnvironmentSettings,
    sequence: number,
  ): EnvironmentRuntimeEntry {
    const root = new TransformNode(`EnvironmentRoot_${sequence}`, this.scene);
    const contentRoot = new TransformNode(`EnvironmentContentRoot_${sequence}`, this.scene);

    try {
      root.setEnabled(false);
      contentRoot.parent = root;
      contentRoot.scaling.copyFromFloats(
        environment.unitScaleToMeters,
        environment.unitScaleToMeters,
        environment.unitScaleToMeters,
      );

      const excludedAssets = new Set<object>([
        ...container.cameras,
        ...container.lights,
        ...container.animationGroups,
      ]);
      container.addToScene((asset) => !excludedAssets.has(asset));
      for (const animationGroup of container.animationGroups) animationGroup.stop();

      const allImportedNodes = new Set<TransformNode>([
        ...container.meshes,
        ...container.transformNodes,
      ]);
      for (const node of allImportedNodes) {
        if (!node.parent || !allImportedNodes.has(node.parent as TransformNode)) node.parent = contentRoot;
        // 加载源可能带有导出的冻结标记；重挂父级后必须从当前父链重新求值。
        if (node.isWorldMatrixFrozen) node.unfreezeWorldMatrix();
      }

      const renderMeshes = container.meshes.filter((mesh) => mesh.getTotalVertices() > 0);
      for (const mesh of container.meshes) {
        mesh.isPickable = false;
        const metadata = (mesh.metadata && typeof mesh.metadata === 'object')
          ? mesh.metadata as Record<string, unknown>
          : {};
        mesh.metadata = { ...metadata, editorEnvironmentMesh: true };
      }
      // 记录资源材质基线，使统一受光副本保留原始自发光与透明度。
      const materialBaselines = container.materials.map((material) => ({
        material,
        alpha: material.alpha,
        transparencyMode: material.transparencyMode,
        disableDepthWrite: material.disableDepthWrite,
        forceDepthWrite: material.forceDepthWrite,
        needDepthPrePass: material.needDepthPrePass,
        lighting: material instanceof PBRMaterial || material instanceof StandardMaterial ? {
          disableLighting: material.disableLighting,
          emissiveColor: material.emissiveColor.clone(),
          useEmissiveAsIllumination: material instanceof StandardMaterial && material.useEmissiveAsIllumination,
          linkEmissiveWithDiffuse: material instanceof StandardMaterial && material.linkEmissiveWithDiffuse,
        } : null,
      }));
      for (const baseline of materialBaselines) registerLightingMaterialExportBaseline(baseline.material, baseline);
      // 在工作副本冻结前开启环境 PBR 高光抗锯齿并提升常规贴图各向异性过滤，不触碰源容器模板。
      applyEnvironmentMaterialAntiAliasing(
        container.materials,
        this.scene.getEngine().getCaps().maxAnisotropy,
      );

      return {
        sourceUrl: environment.activeVariantUrl,
        unitScaleToMeters: environment.unitScaleToMeters,
        settings: environment,
        root,
        contentRoot,
        container,
        renderMeshes,
        controlledTransforms: new ControlledEnvironmentTransforms(container),
        materialBaselines,
        legacyOffset: { x: 0, y: 0, z: 0 },
        statistics: this.collectStatisticsFromAssets(container, renderMeshes, environment.fileSizeBytes ?? null),
        bounds: null,
        shadowSurfaces: renderMeshes.map((mesh, index) => ({ key: `${index}:${mesh.name}`, mesh, material: mesh.material,
          useVertexColors: mesh.useVertexColors, sourceAlpha: mesh.material?.alpha ?? 1 })),
        shadowPresentationKey: '', disposed: false,
      };
    } catch (error) {
      if (!root.isDisposed()) root.dispose(false, false);
      throw error;
    }
  }

  private resolveCandidatePlacement(
    entry: EnvironmentRuntimeEntry,
    environment: SceneEnvironmentSettings,
    autoAlign: boolean,
  ): SceneEnvironmentSettings {
    this.applyRootTransform(entry.root, {
      position: { x: 0, y: 0, z: 0 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: 1,
    });
    const neutralBounds = this.collectRuntimeBounds(entry.renderMeshes);
    const legacyOffset = neutralBounds
      ? calculateEnvironmentOriginLeftOffset(neutralBounds.minimum, neutralBounds.maximum)
      : null;
    const fallback = legacyOffset ?? { x: -ENVIRONMENT_FALLBACK_LEFT_OFFSET_METERS, y: 0, z: 0 };
    entry.legacyOffset = { ...fallback };

    if (environment.placementMode === 'legacy-left') {
      const transform: SceneEnvironmentTransform = {
        position: {
          x: fallback.x + environment.transform.position.x,
          y: fallback.y + environment.transform.position.y,
          z: fallback.z + environment.transform.position.z,
        },
        rotation: { ...environment.transform.rotation },
        scale: environment.transform.scale,
      };
      this.applyRootTransform(entry.root, transform);
      return environment;
    }

    if (!autoAlign) {
      this.applyRootTransform(entry.root, environment.transform);
      return environment;
    }

    const offset = neutralBounds
      ? calculateEnvironmentSceneBaseOffset(neutralBounds.minimum, neutralBounds.maximum)
      : null;
    const transform: SceneEnvironmentTransform = {
      position: offset ?? { x: 0, y: 0, z: 0 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: 1,
    };
    this.applyRootTransform(entry.root, transform);
    return sanitizeSceneEnvironment({
      ...environment,
      placementMode: 'scene-base',
      transform,
    }) ?? { ...environment, placementMode: 'scene-base', transform: cloneTransform(transform) };
  }

  private applyCurrentSettings(
    environment: SceneEnvironmentSettings,
    requestId: string | null,
  ): EnvironmentApplyResult {
    const current = this.current;
    if (!current) throw new Error('当前环境模型尚未加载。');
    const transformChanged = current.settings.placementMode !== environment.placementMode
      || !areEnvironmentTransformsEqual(current.settings.transform, environment.transform);

    if (transformChanged) {
      this.selectionOctree.disable(false);
      this.occlusionCulling.disable(false);
      this.unfreezeEntry(current);
      const runtimeTransform = environment.placementMode === 'legacy-left'
        ? {
            ...environment.transform,
            position: {
              x: current.legacyOffset.x + environment.transform.position.x,
              y: current.legacyOffset.y + environment.transform.position.y,
              z: current.legacyOffset.z + environment.transform.position.z,
            },
          }
        : environment.transform;
      this.applyRootTransform(current.root, runtimeTransform);
    }

    this.applyEntryPresentation(current, environment);
    if (transformChanged) current.bounds = this.collectEntryBounds(current);
    const fileSizeBytes = environment.fileSizeBytes ?? null;
    if (current.statistics.fileSizeBytes !== fileSizeBytes) {
      current.statistics = { ...current.statistics, fileSizeBytes };
    }
    if (transformChanged && !this.adjustmentActive) {
      this.freezeEntry(current);
      if (this.selectionOctreeEnabled && !current.disposed) {
        void this.selectionOctree.activate(current.renderMeshes);
      }
      if (this.occlusionCullingEnabled && !current.disposed) {
        this.occlusionCulling.activate(current.renderMeshes);
      }
    }
    this.refreshAdjustmentBounds();
    const snapshot = this.createReadySnapshot(current, requestId);
    this.emitSnapshot(snapshot);
    return { environment, snapshot };
  }

  private applyRootTransform(root: TransformNode, transform: SceneEnvironmentTransform): void {
    root.unfreezeWorldMatrix();
    root.position.copyFromFloats(transform.position.x, transform.position.y, transform.position.z);
    root.rotationQuaternion = null;
    root.rotation.copyFromFloats(transform.rotation.x, transform.rotation.y, transform.rotation.z);
    root.scaling.copyFromFloats(transform.scale, transform.scale, transform.scale);
    root.computeWorldMatrix(true);
  }

  private applyEntryPresentation(entry: EnvironmentRuntimeEntry, environment: SceneEnvironmentSettings): void {
    const applyOpacity = () => this.applyEntryMaterialOpacity(entry, environment.opacity);
    if (entry !== this.current) applyOpacity();
    else if (entry.settings.opacity !== environment.opacity) this.withBuildingEffectMutation(applyOpacity);
    entry.settings = environment;
    this.applyEntryEnabledState(entry);
  }

  private applyEntryMaterialOpacity(entry: EnvironmentRuntimeEntry, opacity: number): void {
    const ghostMode = opacity < 1;
    const mutateOpacity = (): void => {
      for (const baseline of entry.materialBaselines) {
        baseline.material.unfreeze();
        baseline.material.alpha = baseline.alpha * opacity;
        baseline.material.transparencyMode = ghostMode
          ? Material.MATERIAL_ALPHABLEND
          : baseline.transparencyMode;
        baseline.material.disableDepthWrite = ghostMode ? true : baseline.disableDepthWrite;
        baseline.material.forceDepthWrite = ghostMode ? false : baseline.forceDepthWrite;
        baseline.material.needDepthPrePass = ghostMode ? false : baseline.needDepthPrePass;
        baseline.material.freeze();
      }
    };
    if (entry.materialBaselines.length > 0 && typeof this.scene._forceBlockMaterialDirtyMechanism === 'function') {
      withNewMaterialDirtyGuard(this.scene, mutateOpacity);
    } else {
      mutateOpacity();
    }
    // 退出 dirty guard 后统一标记脏状态，避免冻结材质 UBO 继续使用上一次透明度。
    for (const baseline of entry.materialBaselines) {
      baseline.material.markDirty(true);
    }
  }

  private applyEntryEnabledState(entry: EnvironmentRuntimeEntry): void {
    entry.root.setEnabled(entry.settings.visible && entry.settings.opacity > 0);
  }

  private collectEntryBounds(entry: EnvironmentRuntimeEntry): EnvironmentWorldBounds | null {
    const bounds = this.collectRuntimeBounds(entry.renderMeshes);
    if (!bounds) return null;
    const center = bounds.minimum.add(bounds.maximum).scale(0.5);
    const size = bounds.maximum.subtract(bounds.minimum);
    return {
      minimum: vectorData(bounds.minimum),
      maximum: vectorData(bounds.maximum),
      center: vectorData(center),
      sizeMeters: vectorData(size),
      radiusMeters: size.length() / 2,
    };
  }

  private collectRuntimeBounds(meshes: AbstractMesh[]): RuntimeWorldBounds | null {
    let mergedBounds: RuntimeWorldBounds | null = null;
    for (const mesh of meshes) {
      const bounds = getMeshWorldBounds(mesh);
      if (!bounds) continue;
      mergedBounds = mergedBounds ? mergeWorldBounds(mergedBounds, bounds) : bounds;
    }
    return mergedBounds;
  }

  private collectStatistics(
    entry: EnvironmentRuntimeEntry,
    fileSizeBytes: number | null,
  ): EnvironmentModelStatistics {
    return this.collectStatisticsFromAssets(entry.container, entry.renderMeshes, fileSizeBytes);
  }

  private collectStatisticsFromAssets(
    container: AssetContainer,
    meshes: AbstractMesh[],
    fileSizeBytes: number | null,
  ): EnvironmentModelStatistics {
    let primitiveCount = 0;
    let vertexCount = 0;
    let triangleCount = 0;
    for (const mesh of meshes) {
      const instanceMultiplier = mesh instanceof Mesh && mesh.thinInstanceCount > 0
        ? mesh.thinInstanceCount
        : 1;
      primitiveCount += Math.max(1, mesh.subMeshes?.length ?? 0) * instanceMultiplier;
      vertexCount += mesh.getTotalVertices() * instanceMultiplier;
      triangleCount += countModelMeshTriangles(mesh);
    }

    return {
      meshCount: meshes.length,
      primitiveCount,
      vertexCount,
      triangleCount,
      materialCount: container.materials.length + container.multiMaterials.length,
      textureCount: container.textures.length,
      fileSizeBytes,
    };
  }

  private createReadySnapshot(
    entry: EnvironmentRuntimeEntry,
    requestId: string | null,
  ): EnvironmentRuntimeSnapshot {
    return {
      phase: 'ready',
      requestId,
      sourceUrl: entry.sourceUrl,
      message: null,
      bounds: entry.bounds,
      statistics: entry.statistics,
    };
  }

  private emitSnapshot(snapshot: EnvironmentRuntimeSnapshot): void {
    this.snapshot = snapshot;
    this.options.onSnapshot?.(snapshot);
  }

  private freezeEntry(entry: EnvironmentRuntimeEntry | null): void {
    if (!entry || this.adjustmentActive) return;
    entry.controlledTransforms.freeze();
  }

  private unfreezeEntry(entry: EnvironmentRuntimeEntry | null): void {
    if (!entry) return;
    entry.controlledTransforms.unfreeze();
  }

  private refreshAdjustmentBounds(): void {
    this.disposeAdjustmentBounds();
    const bounds = this.current?.bounds;
    if (!this.adjustmentActive || !bounds || !this.current?.root.isEnabled()) return;

    const min = bounds.minimum;
    const max = bounds.maximum;
    const inverseRootMatrix = Matrix.Invert(this.current.root.getWorldMatrix());
    const corners = [
      new Vector3(min.x, min.y, min.z),
      new Vector3(max.x, min.y, min.z),
      new Vector3(max.x, max.y, min.z),
      new Vector3(min.x, max.y, min.z),
      new Vector3(min.x, min.y, max.z),
      new Vector3(max.x, min.y, max.z),
      new Vector3(max.x, max.y, max.z),
      new Vector3(min.x, max.y, max.z),
    ].map((corner) => Vector3.TransformCoordinates(corner, inverseRootMatrix));
    const edgePairs = [
      [0, 1], [1, 2], [2, 3], [3, 0],
      [4, 5], [5, 6], [6, 7], [7, 4],
      [0, 4], [1, 5], [2, 6], [3, 7],
    ];
    const lines = edgePairs.map(([from, to]) => [corners[from], corners[to]]);
    const lineMesh = MeshBuilder.CreateLineSystem('__environmentAdjustmentBounds', { lines }, this.scene);
    lineMesh.color = Color3.FromHexString(ENVIRONMENT_ADJUSTMENT_BOUNDS_COLOR);
    lineMesh.alpha = 0.9;
    lineMesh.isPickable = false;
    lineMesh.alwaysSelectAsActiveMesh = true;
    lineMesh.renderingGroupId = 2;
    lineMesh.parent = this.current.root;
    this.adjustmentBounds = lineMesh;
  }

  private disposeAdjustmentBounds(): void {
    this.adjustmentBounds?.dispose();
    this.adjustmentBounds = null;
  }

  private cancelPendingLoad(): void {
    if (!this.pending) return;
    this.loadSequence += 1;
    this.pending.abortController.abort();
    this.pending = null;
  }

  private disposeEntry(entry: EnvironmentRuntimeEntry | null): void {
    if (!entry) return;
    entry.disposed = true;
    entry.controlledTransforms.unfreeze();
    entry.container.dispose();
    if (!entry.root.isDisposed()) entry.root.dispose(false, false);
  }
}
