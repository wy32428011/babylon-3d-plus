import type { Nullable } from '@babylonjs/core';
import { VertexBuffer } from '@babylonjs/core/Buffers/buffer.js';
import { Constants } from '@babylonjs/core/Engines/constants.js';
import { ShaderStore } from '@babylonjs/core/Engines/shaderStore.js';
import { SelectionOutlineLayer } from '@babylonjs/core/Layers/selectionOutlineLayer.js';
import { Effect } from '@babylonjs/core/Materials/effect.js';
import { ShaderLanguage } from '@babylonjs/core/Materials/shaderLanguage.js';
import type { RenderTargetTexture } from '@babylonjs/core/Materials/Textures/renderTargetTexture.js';
import { Color3 } from '@babylonjs/core/Maths/math.color.js';
import { Matrix } from '@babylonjs/core/Maths/math.vector.js';
import { AbstractMesh } from '@babylonjs/core/Meshes/abstractMesh.js';
import type { Mesh } from '@babylonjs/core/Meshes/mesh.js';
import { Scene } from '@babylonjs/core/scene.js';

export const SCENE_SELECTION_GLOW_COLOR_HEX = '#8B0000';
export const SCENE_SELECTION_GLOW_BLUR_PIXELS = 5;
const SCENE_SELECTION_GLOW_INTENSITY = 0.82;
const SCENE_SELECTION_FALLBACK_OUTLINE_THICKNESS_PIXELS = 1;
const SCENE_SELECTION_OCCLUSION_THRESHOLD = 0.000001;
const SCENE_SELECTION_HIGHLIGHT_LAYER_NAME = 'EditorModelSelectionHighlightLayer';
const SCENE_SELECTION_HIGHLIGHT_SHADER_NAME = 'sceneSelectionHighlight';

const SCENE_SELECTION_HIGHLIGHT_GLSL = `uniform sampler2D maskSampler;
uniform sampler2D depthSampler;
varying vec2 vUV;
uniform vec2 screenSize;
uniform vec3 glowColor;
uniform float glowRadius;
uniform float glowIntensity;
uniform float occlusionStrength;
uniform float occlusionThreshold;
uniform float reverseDepth;
#define CUSTOM_FRAGMENT_DEFINITIONS
vec2 readSelection(vec2 uv) {
  return texture2D(maskSampler, clamp(uv, vec2(0.0), vec2(1.0))).rg;
}
float selectionVisibility(vec2 selection, float sceneDepth) {
  float selected = step(0.0001, selection.x);
  float normalDepthVisible = step(selection.y - occlusionThreshold, sceneDepth);
  float reverseDepthVisible = step(sceneDepth - occlusionThreshold, selection.y);
  float depthVisible = mix(normalDepthVisible, reverseDepthVisible, reverseDepth);
  return selected * (1.0 - occlusionStrength * (1.0 - depthVisible));
}
float sampleGlowRing(float radius, float sceneDepth) {
  vec2 offset = vec2(radius) / screenSize;
  float glowAlpha = 0.0;
  glowAlpha = max(glowAlpha, selectionVisibility(readSelection(vUV + vec2(offset.x, 0.0)), sceneDepth));
  glowAlpha = max(glowAlpha, selectionVisibility(readSelection(vUV + vec2(-offset.x, 0.0)), sceneDepth));
  glowAlpha = max(glowAlpha, selectionVisibility(readSelection(vUV + vec2(0.0, offset.y)), sceneDepth));
  glowAlpha = max(glowAlpha, selectionVisibility(readSelection(vUV + vec2(0.0, -offset.y)), sceneDepth));
  glowAlpha = max(glowAlpha, selectionVisibility(readSelection(vUV + offset), sceneDepth));
  glowAlpha = max(glowAlpha, selectionVisibility(readSelection(vUV + vec2(-offset.x, offset.y)), sceneDepth));
  glowAlpha = max(glowAlpha, selectionVisibility(readSelection(vUV + vec2(offset.x, -offset.y)), sceneDepth));
  glowAlpha = max(glowAlpha, selectionVisibility(readSelection(vUV - offset), sceneDepth));
  return glowAlpha;
}
void main(void) {
#define CUSTOM_FRAGMENT_MAIN_BEGIN
  float sceneDepth = texture2D(depthSampler, vUV).r;
  vec2 centerSelection = readSelection(vUV);
  float outsideSelection = 1.0 - step(0.0001, centerSelection.x);
  float innerGlow = sampleGlowRing(max(1.0, glowRadius * 0.25), sceneDepth);
  float middleGlow = sampleGlowRing(max(1.0, glowRadius * 0.625), sceneDepth);
  float outerGlow = sampleGlowRing(glowRadius, sceneDepth);
  float glowAlpha = max(innerGlow * 0.58, max(middleGlow * 0.3, outerGlow * 0.12));
  gl_FragColor = vec4(glowColor, outsideSelection * glowAlpha * glowIntensity);
#define CUSTOM_FRAGMENT_MAIN_END
}`;

const SCENE_SELECTION_HIGHLIGHT_WGSL = `var maskSamplerSampler: sampler;
var maskSampler: texture_2d<f32>;
var depthSamplerSampler: sampler;
var depthSampler: texture_2d<f32>;
varying vUV: vec2f;
uniform screenSize: vec2f;
uniform glowColor: vec3f;
uniform glowRadius: f32;
uniform glowIntensity: f32;
uniform occlusionStrength: f32;
uniform occlusionThreshold: f32;
uniform reverseDepth: f32;
#define CUSTOM_FRAGMENT_DEFINITIONS
fn readSelection(uv: vec2f) -> vec2f {
  return textureSampleLevel(
    maskSampler,
    maskSamplerSampler,
    clamp(uv, vec2f(0.0), vec2f(1.0)),
    0.0
  ).rg;
}
fn selectionVisibility(selection: vec2f, sceneDepth: f32) -> f32 {
  let selected: f32 = step(0.0001, selection.x);
  let normalDepthVisible: f32 = step(selection.y - uniforms.occlusionThreshold, sceneDepth);
  let reverseDepthVisible: f32 = step(sceneDepth - uniforms.occlusionThreshold, selection.y);
  let depthVisible: f32 = mix(normalDepthVisible, reverseDepthVisible, uniforms.reverseDepth);
  return selected * (1.0 - uniforms.occlusionStrength * (1.0 - depthVisible));
}
fn sampleGlowRing(radius: f32, sceneDepth: f32, uv: vec2f) -> f32 {
  let offset: vec2f = vec2f(radius) / uniforms.screenSize;
  var glowAlpha: f32 = 0.0;
  glowAlpha = max(glowAlpha, selectionVisibility(readSelection(uv + vec2f(offset.x, 0.0)), sceneDepth));
  glowAlpha = max(glowAlpha, selectionVisibility(readSelection(uv + vec2f(-offset.x, 0.0)), sceneDepth));
  glowAlpha = max(glowAlpha, selectionVisibility(readSelection(uv + vec2f(0.0, offset.y)), sceneDepth));
  glowAlpha = max(glowAlpha, selectionVisibility(readSelection(uv + vec2f(0.0, -offset.y)), sceneDepth));
  glowAlpha = max(glowAlpha, selectionVisibility(readSelection(uv + offset), sceneDepth));
  glowAlpha = max(glowAlpha, selectionVisibility(readSelection(uv + vec2f(-offset.x, offset.y)), sceneDepth));
  glowAlpha = max(glowAlpha, selectionVisibility(readSelection(uv + vec2f(offset.x, -offset.y)), sceneDepth));
  glowAlpha = max(glowAlpha, selectionVisibility(readSelection(uv - offset), sceneDepth));
  return glowAlpha;
}
@fragment
fn main(input: FragmentInputs) -> FragmentOutputs {
#define CUSTOM_FRAGMENT_MAIN_BEGIN
  let sceneDepth: f32 = textureSampleLevel(
    depthSampler,
    depthSamplerSampler,
    fragmentInputs.vUV,
    0.0
  ).r;
  let centerSelection: vec2f = readSelection(fragmentInputs.vUV);
  let outsideSelection: f32 = 1.0 - step(0.0001, centerSelection.x);
  let innerGlow: f32 = sampleGlowRing(
    max(1.0, uniforms.glowRadius * 0.25),
    sceneDepth,
    fragmentInputs.vUV
  );
  let middleGlow: f32 = sampleGlowRing(
    max(1.0, uniforms.glowRadius * 0.625),
    sceneDepth,
    fragmentInputs.vUV
  );
  let outerGlow: f32 = sampleGlowRing(uniforms.glowRadius, sceneDepth, fragmentInputs.vUV);
  let glowAlpha: f32 = max(innerGlow * 0.58, max(middleGlow * 0.3, outerGlow * 0.12));
  fragmentOutputs.color = vec4f(
    uniforms.glowColor,
    outsideSelection * glowAlpha * uniforms.glowIntensity
  );
#define CUSTOM_FRAGMENT_MAIN_END
}`;

let shadersRegistered = false;

function registerSceneSelectionHighlightShaders(): void {
  if (shadersRegistered) return;
  ShaderStore.ShadersStore[`${SCENE_SELECTION_HIGHLIGHT_SHADER_NAME}PixelShader`] = SCENE_SELECTION_HIGHLIGHT_GLSL;
  ShaderStore.ShadersStoreWGSL[`${SCENE_SELECTION_HIGHLIGHT_SHADER_NAME}PixelShader`] = SCENE_SELECTION_HIGHLIGHT_WGSL;
  shadersRegistered = true;
}

const NEAR_CLIP_W_EPSILON = 1e-4;
const MAX_TIGHT_RECT_NDC_AREA_RATIO = 0.85;
const SELECTION_DEPTH_BASE_PIXEL_MARGIN = 16;
const TMP_VIEW_PROJ = new Matrix();

type CustomRenderListCallback = RenderTargetTexture['getCustomRenderList'];
type SceneWithDepthRenderers = Scene & {
  _depthRenderer?: Record<string, { getDepthMap?: () => RenderTargetTexture } | undefined>;
};

export type SelectionDepthCullingMetrics = {
  bound: boolean;
  lastActiveCount: number;
  lastRenderedCount: number;
  lastCulledCount: number;
  lastTightRectApplied: boolean;
};

type SelectionDepthRenderListState = {
  readonly scene: Scene;
  readonly culledMeshes: AbstractMesh[];
  readonly selectedMeshSet: Set<AbstractMesh>;
  handler: NonNullable<CustomRenderListCallback>;
  boundDepthMap: RenderTargetTexture | null;
  savedCustomRenderList: CustomRenderListCallback;
  lastActiveCount: number;
  lastRenderedCount: number;
  lastCulledCount: number;
  lastTightRectApplied: boolean;
};

const selectionDepthStates = new WeakMap<Scene, SelectionDepthRenderListState>();

function getOrCreateSelectionDepthState(scene: Scene): SelectionDepthRenderListState {
  let state = selectionDepthStates.get(scene);
  if (!state) {
    const created: SelectionDepthRenderListState = {
      scene,
      culledMeshes: [],
      selectedMeshSet: new Set<AbstractMesh>(),
      handler: () => null,
      boundDepthMap: null,
      savedCustomRenderList: null,
      lastActiveCount: 0,
      lastRenderedCount: 0,
      lastCulledCount: 0,
      lastTightRectApplied: false,
    };
    created.handler = () => resolveSelectionDepthRenderList(created);
    selectionDepthStates.set(scene, created);
    state = created;
  }
  return state;
}

function unbindSelectionDepthRenderList(state: SelectionDepthRenderListState): void {
  const target = state.boundDepthMap;
  if (!target) return;
  if (target.getCustomRenderList === state.handler) {
    target.getCustomRenderList = state.savedCustomRenderList;
  }
  state.boundDepthMap = null;
  state.savedCustomRenderList = null;
  state.lastActiveCount = 0;
  state.lastRenderedCount = 0;
  state.lastCulledCount = 0;
  state.lastTightRectApplied = false;
}

function bindSelectionDepthRenderList(scene: Scene): void {
  const camera = scene.activeCamera;
  if (!camera) return;
  const depthMap = (scene as SceneWithDepthRenderers)
    ._depthRenderer?.[String(camera.uniqueId)]?.getDepthMap?.() ?? null;
  if (!depthMap) return;
  const state = getOrCreateSelectionDepthState(scene);
  if (state.boundDepthMap === depthMap) return;
  unbindSelectionDepthRenderList(state);
  state.boundDepthMap = depthMap;
  state.savedCustomRenderList = depthMap.getCustomRenderList;
  depthMap.getCustomRenderList = state.handler;
}

/**
 * 保守判定网格世界 AABB 投影是否与选区外扩 NDC 矩形重叠；
 * 任一角点位于相机近平面后方（w <= eps）时保守返回 true，避免漏裁近景遮挡物。
 */
function doesMeshOverlapNdcRect(
  mesh: AbstractMesh,
  vp: ArrayLike<number>,
  rectMinX: number,
  rectMaxX: number,
  rectMinY: number,
  rectMaxY: number,
): boolean {
  const box = mesh.getBoundingInfo().boundingBox;
  const bMin = box.minimumWorld;
  const bMax = box.maximumWorld;
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (let corner = 0; corner < 8; corner += 1) {
    const x = corner & 1 ? bMax.x : bMin.x;
    const y = corner & 2 ? bMax.y : bMin.y;
    const z = corner & 4 ? bMax.z : bMin.z;
    const w = x * vp[3] + y * vp[7] + z * vp[11] + vp[15];
    if (w <= NEAR_CLIP_W_EPSILON) return true;
    const invW = 1 / w;
    const ndcX = (x * vp[0] + y * vp[4] + z * vp[8] + vp[12]) * invW;
    const ndcY = (x * vp[1] + y * vp[5] + z * vp[9] + vp[13]) * invW;
    if (ndcX < minX) minX = ndcX;
    if (ndcX > maxX) maxX = ndcX;
    if (ndcY < minY) minY = ndcY;
    if (ndcY > maxY) maxY = ndcY;
  }
  return !(maxX < rectMinX || minX > rectMaxX || maxY < rectMinY || minY > rectMaxY);
}

function resetDepthMetrics(
  state: SelectionDepthRenderListState,
  activeCount: number,
): null {
  state.lastActiveCount = activeCount;
  state.lastRenderedCount = activeCount;
  state.lastCulledCount = 0;
  state.lastTightRectApplied = false;
  return null;
}

function resolveSelectionDepthRenderList(
  state: SelectionDepthRenderListState,
): Nullable<AbstractMesh[]> {
  const { scene, boundDepthMap } = state;
  if (!boundDepthMap) return resetDepthMetrics(state, 0);
  const camera = scene.activeCamera;
  if (!camera) return resetDepthMetrics(state, 0);
  // 尊重外部显式相机或 renderList，避免干扰其他 DepthRenderer 消费者。
  if (boundDepthMap.activeCamera && boundDepthMap.activeCamera !== camera) {
    return resetDepthMetrics(state, 0);
  }
  if (boundDepthMap.renderList !== null) {
    return resetDepthMetrics(state, boundDepthMap.renderList.length);
  }

  const selectedMeshSet = state.selectedMeshSet;
  selectedMeshSet.clear();
  let activeLayerCount = 0;
  let maxPixelScale = 1;
  for (const effectLayer of scene.effectLayers) {
    if (
      !(effectLayer instanceof SelectionOutlineLayer)
      || !effectLayer.shouldRender()
      || !effectLayer.useDepthOcclusion
      || effectLayer.occlusionStrength <= 0
    ) {
      continue;
    }
    if (!(effectLayer instanceof SceneSelectionHighlightLayer)) {
      return resetDepthMetrics(state, scene.getActiveMeshes().length);
    }
    activeLayerCount += 1;
    const scale = effectLayer.getRenderPixelScale();
    if (scale > maxPixelScale) maxPixelScale = scale;
    for (const mesh of effectLayer.getTrackedSelectionMeshes()) {
      selectedMeshSet.add(mesh);
    }
  }
  if (activeLayerCount === 0 || selectedMeshSet.size === 0) {
    return resetDepthMetrics(state, scene.getActiveMeshes().length);
  }

  const activeMeshes = scene.getActiveMeshes();
  const activeLength = activeMeshes.length;
  if (activeLength === 0) {
    return resetDepthMetrics(state, 0);
  }

  camera.getViewMatrix().multiplyToRef(camera.getProjectionMatrix(), TMP_VIEW_PROJ);
  const vp = TMP_VIEW_PROJ.m;
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  let hasProjectedMesh = false;

  for (const mesh of selectedMeshSet) {
    if (!mesh || mesh.isDisposed() || !mesh.isEnabled() || !mesh.isVisible || mesh.visibility <= 0) {
      continue;
    }
    if (mesh.alwaysSelectAsActiveMesh || mesh.infiniteDistance) {
      return resetDepthMetrics(state, activeLength);
    }
    const box = mesh.getBoundingInfo().boundingBox;
    const bMin = box.minimumWorld;
    const bMax = box.maximumWorld;
    for (let corner = 0; corner < 8; corner += 1) {
      const x = corner & 1 ? bMax.x : bMin.x;
      const y = corner & 2 ? bMax.y : bMin.y;
      const z = corner & 4 ? bMax.z : bMin.z;
      const w = x * vp[3] + y * vp[7] + z * vp[11] + vp[15];
      if (w <= NEAR_CLIP_W_EPSILON) {
        return resetDepthMetrics(state, activeLength);
      }
      const invW = 1 / w;
      const ndcX = (x * vp[0] + y * vp[4] + z * vp[8] + vp[12]) * invW;
      const ndcY = (x * vp[1] + y * vp[5] + z * vp[9] + vp[13]) * invW;
      if (ndcX < minX) minX = ndcX;
      if (ndcX > maxX) maxX = ndcX;
      if (ndcY < minY) minY = ndcY;
      if (ndcY > maxY) maxY = ndcY;
    }
    hasProjectedMesh = true;
  }

  if (!hasProjectedMesh || minX > maxX || minY > maxY) {
    return resetDepthMetrics(state, activeLength);
  }

  const engine = scene.getEngine();
  const renderWidth = Math.max(1, engine.getRenderWidth());
  const renderHeight = Math.max(1, engine.getRenderHeight());
  const pixelMargin =
    Math.ceil(SCENE_SELECTION_GLOW_BLUR_PIXELS * maxPixelScale * 2)
    + SELECTION_DEPTH_BASE_PIXEL_MARGIN;
  const marginX = (pixelMargin * 2) / renderWidth;
  const marginY = (pixelMargin * 2) / renderHeight;
  const rectMinX = Math.max(-1, minX - marginX);
  const rectMaxX = Math.min(1, maxX + marginX);
  const rectMinY = Math.max(-1, minY - marginY);
  const rectMaxY = Math.min(1, maxY + marginY);
  const areaRatio = ((rectMaxX - rectMinX) * (rectMaxY - rectMinY)) / 4;
  if (!(areaRatio > 0) || areaRatio >= MAX_TIGHT_RECT_NDC_AREA_RATIO) {
    return resetDepthMetrics(state, activeLength);
  }

  const output = state.culledMeshes;
  output.length = 0;
  let culledCount = 0;
  const data = activeMeshes.data;
  for (let index = 0; index < activeLength; index += 1) {
    const mesh = data[index];
    if (!mesh || mesh.isDisposed() || !mesh.isEnabled() || !mesh.isVisible || mesh.visibility <= 0) {
      continue;
    }
    if (
      selectedMeshSet.has(mesh)
      || mesh.alwaysSelectAsActiveMesh
      || mesh.infiniteDistance
      || doesMeshOverlapNdcRect(mesh, vp, rectMinX, rectMaxX, rectMinY, rectMaxY)
    ) {
      output.push(mesh);
    } else {
      culledCount += 1;
    }
  }
  state.lastActiveCount = activeLength;
  state.lastRenderedCount = output.length;
  state.lastCulledCount = culledCount;
  state.lastTightRectApplied = true;
  return output;
}

/** 读取当前场景选中深度遮挡裁剪诊断指标。 */
export function getSelectionDepthCullingMetrics(scene: Scene): SelectionDepthCullingMetrics {
  const state = selectionDepthStates.get(scene);
  if (!state) {
    return {
      bound: false,
      lastActiveCount: 0,
      lastRenderedCount: 0,
      lastCulledCount: 0,
      lastTightRectApplied: false,
    };
  }
  return {
    bound: state.boundDepthMap !== null,
    lastActiveCount: state.lastActiveCount,
    lastRenderedCount: state.lastRenderedCount,
    lastCulledCount: state.lastCulledCount,
    lastTightRectApplied: state.lastTightRectApplied,
  };
}

function releaseSceneSelectionDepthRendererIfUnused(scene: Scene): void {
  const hasActiveDepthOccludedSelection = scene.effectLayers.some((effectLayer) => (
    effectLayer instanceof SelectionOutlineLayer
    && effectLayer.shouldRender()
    && effectLayer.useDepthOcclusion
    && effectLayer.occlusionStrength > 0
  ));
  if (!hasActiveDepthOccludedSelection) {
    const state = selectionDepthStates.get(scene);
    if (state) unbindSelectionDepthRenderList(state);
    scene.disableDepthRenderer();
  }
}

/** Babylon 9.12 将实际合成委托给独立 ThinSelectionOutlineLayer；升级依赖时需同步复核此最小内部协议。 */
type SelectionHighlightThinLayer = {
  _createMergeEffect: () => Effect;
  _internalCompose: (effect: Effect, renderIndex: number) => void;
  _numInternalDraws: () => number;
  _disposeMergeEffects: () => void;
  bindTexturesForCompose: (effect: Effect) => void;
  textureWidth: number;
  textureHeight: number;
};

/** 使用单份选择遮罩合成深度正确的静态深红外光晕，不修改模型表面。 */
export class SceneSelectionHighlightLayer extends SelectionOutlineLayer {
  readonly color = Color3.FromHexString(SCENE_SELECTION_GLOW_COLOR_HEX);
  readonly blurPixels = SCENE_SELECTION_GLOW_BLUR_PIXELS;
  readonly isAnimated = false;
  readonly affectsSurface = false;
  private fallbackToBuiltInOutline = false;
  private fallbackMergeResetPending = false;
  private fallbackReported = false;
  private disposed = false;
  private readonly onFallback: (message: string) => void;
  private readonly thinSelectionLayer: SelectionHighlightThinLayer;
  private readonly createBuiltInMergeEffect: () => Effect;
  private readonly composeBuiltInMergeEffect: (effect: Effect, renderIndex: number) => void;
  private readonly trackedSelectionMeshes = new Set<AbstractMesh>();

  constructor(
    name: string,
    scene: Scene,
    onFallback: (message: string) => void = () => undefined,
  ) {
    registerSceneSelectionHighlightShaders();
    super(name, scene, {
      useDepthOcclusion: true,
      outlineMethod: Constants.OUTLINELAYER_SAMPLING_OCTADIRECTIONAL,
    });
    this.onFallback = onFallback;
    this.outlineColor = this.color;
    this.outlineThickness = SCENE_SELECTION_FALLBACK_OUTLINE_THICKNESS_PIXELS;
    this.useDepthOcclusion = true;
    this.occlusionStrength = 1;
    this.occlusionThreshold = SCENE_SELECTION_OCCLUSION_THRESHOLD;

    this.thinSelectionLayer = this._thinEffectLayer as unknown as SelectionHighlightThinLayer;
    this.createBuiltInMergeEffect = this.thinSelectionLayer._createMergeEffect.bind(this.thinSelectionLayer);
    this.composeBuiltInMergeEffect = this.thinSelectionLayer._internalCompose.bind(this.thinSelectionLayer);
    this.thinSelectionLayer._createMergeEffect = () => (
      this.fallbackToBuiltInOutline
        ? this.createBuiltInMergeEffect()
        : this.createSelectionMergeEffect()
    );
    this.thinSelectionLayer._numInternalDraws = () => this.getInternalDrawCount();
    this.thinSelectionLayer._internalCompose = (effect, renderIndex) => {
      if (this.fallbackToBuiltInOutline) {
        const baseOutlineThickness = this.outlineThickness;
        const scaledOutlineThickness = baseOutlineThickness * this.getRenderPixelScale();
        if (scaledOutlineThickness !== baseOutlineThickness) {
          this.outlineThickness = scaledOutlineThickness;
          try {
            this.composeBuiltInMergeEffect(effect, renderIndex);
          } finally {
            this.outlineThickness = baseOutlineThickness;
          }
          return;
        }
        this.composeBuiltInMergeEffect(effect, renderIndex);
        return;
      }
      this.composeSelectionGlow(effect);
    };
  }

  getTrackedSelectionMeshes(): ReadonlySet<AbstractMesh> {
    return this.trackedSelectionMeshes;
  }

  override clearSelection(): void {
    this.trackedSelectionMeshes.clear();
    super.clearSelection();
  }

  override addSelection(meshOrGroup: AbstractMesh | AbstractMesh[]): void {
    const group = Array.isArray(meshOrGroup) ? meshOrGroup : [meshOrGroup];
    for (const mesh of group) {
      if (mesh) this.trackedSelectionMeshes.add(mesh);
    }
    super.addSelection(meshOrGroup);
  }

  override _disposeMesh(mesh: Mesh): void {
    this.trackedSelectionMeshes.delete(mesh);
    super._disposeMesh(mesh);
  }

  setSelectionGroups(groups: readonly (readonly AbstractMesh[])[]): void {
    this.clearSelection();
    for (const meshes of groups) {
      if (meshes.length > 0) this.addSelection([...meshes]);
    }
    if (this.shouldRender() && this.useDepthOcclusion && this.occlusionStrength > 0) {
      bindSelectionDepthRenderList(this._scene);
    }
  }

  override isLayerReady(): boolean {
    this.resetFallbackMergeEffects();
    const ready = super.isLayerReady();
    if (this.shouldRender() && this.useDepthOcclusion && this.occlusionStrength > 0) {
      bindSelectionDepthRenderList(this._scene);
    }
    return ready;
  }

  override render(): void {
    this.resetFallbackMergeEffects();
    if (this.shouldRender() && this.useDepthOcclusion && this.occlusionStrength > 0) {
      bindSelectionDepthRenderList(this._scene);
    }
    super.render();
  }

  private getInternalDrawCount(): number {
    return 1;
  }

  private resetFallbackMergeEffects(): void {
    if (!this.fallbackMergeResetPending) return;
    this.fallbackMergeResetPending = false;
    this.thinSelectionLayer._disposeMergeEffects();
  }

  getRenderPixelScale(): number {
    const rawLevel = typeof this._engine.getHardwareScalingLevel === 'function'
      ? this._engine.getHardwareScalingLevel()
      : 1;
    if (!Number.isFinite(rawLevel) || rawLevel <= 0) return 1;
    return 1 / rawLevel;
  }

  private composeSelectionGlow(effect: Effect): void {
    this.thinSelectionLayer.bindTexturesForCompose(effect);
    if (this.useDepthOcclusion && this.occlusionStrength > 0) {
      bindSelectionDepthRenderList(this._scene);
    }
    effect.setFloat2(
      'screenSize',
      this.thinSelectionLayer.textureWidth,
      this.thinSelectionLayer.textureHeight,
    );
    effect.setColor3('glowColor', this.color);
    effect.setFloat('glowRadius', this.blurPixels * this.getRenderPixelScale());
    effect.setFloat('glowIntensity', SCENE_SELECTION_GLOW_INTENSITY);
    effect.setFloat('occlusionStrength', this.occlusionStrength);
    effect.setFloat('occlusionThreshold', this.occlusionThreshold);
    effect.setFloat('reverseDepth', this._engine.useReverseDepthBuffer ? 1 : 0);
    const previousStencilBuffer = this._engine.getStencilBuffer();
    this._engine.setStencilBuffer(false);
    this._engine.drawElementsType(Constants.MATERIAL_TriangleFillMode, 0, 6);
    this._engine.setStencilBuffer(previousStencilBuffer);
  }

  private createSelectionMergeEffect(): Effect {
    return this._engine.createEffect(
      { vertex: 'glowMapMerge', fragment: SCENE_SELECTION_HIGHLIGHT_SHADER_NAME },
      [VertexBuffer.PositionKind],
      [
        'screenSize',
        'glowColor',
        'glowRadius',
        'glowIntensity',
        'occlusionStrength',
        'occlusionThreshold',
        'reverseDepth',
      ],
      ['maskSampler', 'depthSampler'],
      '',
      undefined,
      undefined,
      (failedEffect, errors) => {
        this.activateBuiltInOutlineFallback(
          `深红光晕着色器初始化失败，已降级为深红色细描边：${errors || failedEffect.getCompilationError() || '未知着色器错误。'}`,
        );
      },
      undefined,
      this._shaderLanguage,
      async () => {
        if (this._shaderLanguage === ShaderLanguage.WGSL) {
          await import('@babylonjs/core/ShadersWGSL/glowMapMerge.vertex.js');
        } else {
          await import('@babylonjs/core/Shaders/glowMapMerge.vertex.js');
        }
      },
    );
  }

  private activateBuiltInOutlineFallback(message: string): void {
    if (this.disposed || this.fallbackToBuiltInOutline) return;
    this.fallbackToBuiltInOutline = true;
    this.fallbackMergeResetPending = true;
    this.reportFallback(message);
  }

  override dispose(): void {
    this.disposed = true;
    this.trackedSelectionMeshes.clear();
    super.dispose();
    releaseSceneSelectionDepthRendererIfUnused(this._scene);
  }

  private reportFallback(message: string): void {
    if (this.fallbackReported) return;
    this.fallbackReported = true;
    this.onFallback(message);
  }
}

export function createSceneSelectionHighlightLayer(
  scene: Scene,
  name = SCENE_SELECTION_HIGHLIGHT_LAYER_NAME,
  onFallback: (message: string) => void = () => undefined,
): SceneSelectionHighlightLayer {
  return new SceneSelectionHighlightLayer(name, scene, onFallback);
}

export function setSceneSelectionHighlightGroups(
  layer: Pick<SceneSelectionHighlightLayer, 'setSelectionGroups'>,
  groups: readonly (readonly AbstractMesh[])[],
): void {
  layer.setSelectionGroups(groups);
}

export function clearSceneSelectionHighlight(
  layer: Pick<SceneSelectionHighlightLayer, 'clearSelection'>,
  scene: Scene,
): void {
  layer.clearSelection();
  releaseSceneSelectionDepthRendererIfUnused(scene);
}
