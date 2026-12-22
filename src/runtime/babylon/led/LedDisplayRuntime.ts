import { Color3 } from '@babylonjs/core/Maths/math.color.js';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial.js';
import type { Material } from '@babylonjs/core/Materials/material.js';
import type { BaseTexture } from '@babylonjs/core/Materials/Textures/baseTexture.js';
import type { DynamicTexture } from '@babylonjs/core/Materials/Textures/dynamicTexture.js';
import type { AbstractMesh } from '@babylonjs/core/Meshes/abstractMesh.js';
import type { Node } from '@babylonjs/core/node.js';
import type { TransformNode } from '@babylonjs/core/Meshes/transformNode.js';
import type { Observer } from '@babylonjs/core/Misc/observable.js';
import type { Scene } from '@babylonjs/core/scene.js';
import type { ModelAssetComponent } from '../../../editor/model/components';
import { cloneDetachedModelMaterial } from '../cloneDetachedModelMaterial.ts';
import {
  getLedAtlasSignature,
  getLedTextAtlasCache,
  type LedTextAtlasLease,
  type LedTextAtlasMetrics,
  type LedTextAtlasOptions,
} from './LedTextAtlasCache.ts';
import {
  computeLedUvTransform,
  LedGpuScrollPlugin,
  type LedUvBounds,
} from './LedGpuScrollPlugin.ts';

const MESH_CANVAS_LABEL_METADATA_KEY = 'meshCanvasLabelEmissiveOverlay';
const MESH_CANVAS_LABEL_METADATA_KEY_LEGACY = 'meshCanvasLabel';
const MESH_CANVAS_LABEL_DRAW_METRICS_KEY = 'meshCanvasLabelDrawMetrics';
const LED_DISPLAY_DIAGNOSTICS_KEY = 'parametricLedDisplayDiagnostics';

const LED_CONTENT_ROOT_PATTERN = /^(?:LED2|node0)(?:\.|_|$)/i;
const LED_DISPLAY_SCROLL_SPEED_PX_PER_SEC = 125;
const LED_DISPLAY_PADDING_PX = 24;
const LED_DISPLAY_TEX_HEIGHT = 256;
const LED_DISPLAY_TEX_WIDTH_MIN = 512;
const LED_DISPLAY_TEX_WIDTH_MAX = 4096;
const LED_DISPLAY_TEX_PX_PER_METER = 1024;
const LED_DISPLAY_FONT_SIZE_PX = 80;
const LED_DISPLAY_BACKGROUND = 'transparent';
const LED_DISPLAY_TEXT_STROKE = 'rgba(0,0,0,0.65)';
const LED_DISPLAY_TEXT_NUDGE_PX = 48;
const LED_DISPLAY_FONT_FAMILY = 'Microsoft YaHei, PingFang SC, Arial, sans-serif';
const MIN_DIMENSION = 0.001;

type ValueMap = Record<string, unknown>;

type LedLabelStoredRecord = {
  texture: DynamicTexture;
  material: Material;
  previousMaterial: Material | null;
  options: LedTextAtlasOptions;
  atlasSignature: string;
  plugin: LedGpuScrollPlugin;
  metrics: LedTextAtlasMetrics;
  preserveBaseMaterial: boolean;
};

type LedScriptInstance = {
  node?: TransformNode;
  runtimeMode?: unknown;
  runtimeTelemetry?: { deviceType?: unknown; fields?: Record<string, unknown> } | null;
  lastTelemetryDisplayText?: string;
  telemetryDisplayCompleted?: boolean;
  scrollPhaseText?: string;
  scrollXPx?: number;
  readParamValues?: () => ValueMap;
  readDisplayText?: (values: ValueMap) => string;
  readRunningColorCss?: (values: ValueMap) => string;
  getModelNodes?: () => unknown[];
  getMeshesByNodeNamePattern?: (pattern: RegExp, includeHidden?: boolean) => AbstractMesh[];
  applyIfNeeded?: (force: boolean) => void;
  ensureLedScrollingText?: (values: ValueMap, resetScroll: boolean) => void;
  disposeLedScrollingText?: () => void;
  scrollPeriod?: (innerWidth: number, contentWidth: number) => number;
  getInnerTexWidth?: (screen: AbstractMesh) => number;
  updateTelemetryDisplayCompletion?: (period: number) => void;
  [key: string]: unknown;
};

function readUvBounds(
  mesh: AbstractMesh,
  preloadedUvs?: Float32Array | ArrayLike<number> | null,
): LedUvBounds | null {
  const uvs = preloadedUvs === undefined ? mesh.getVerticesData('uv') : preloadedUvs;
  if (!uvs || uvs.length < 4) {
    return null;
  }
  let uMin = Number.POSITIVE_INFINITY;
  let uMax = Number.NEGATIVE_INFINITY;
  let vMin = Number.POSITIVE_INFINITY;
  let vMax = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < uvs.length; i += 2) {
    const u = uvs[i];
    const v = uvs[i + 1];
    if (Number.isFinite(u)) {
      if (u < uMin) uMin = u;
      if (u > uMax) uMax = u;
    }
    if (Number.isFinite(v)) {
      if (v < vMin) vMin = v;
      if (v > vMax) vMax = v;
    }
  }
  return Number.isFinite(uMin) &&
    Number.isFinite(uMax) &&
    Number.isFinite(vMin) &&
    Number.isFinite(vMax) &&
    uMax - uMin >= 1e-8 &&
    vMax - vMin >= 1e-8
    ? { uMin, uMax, vMin, vMax }
    : null;
}

function nowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

function unwrapCleanBaseMaterial(material: Material | null | undefined, mesh: AbstractMesh): Material | null {
  if (!material) return null;
  const meta = mesh.metadata as Record<string, unknown> | undefined;
  const stored = meta?.[MESH_CANVAS_LABEL_METADATA_KEY] as { material?: Material; previousMaterial?: Material | null } | undefined;
  if (stored && stored.material === material) {
    return stored.previousMaterial ?? null;
  }
  const hasLedPlugin = Boolean(material.pluginManager?.getPlugin('LedGpuScroll'));
  if (hasLedPlugin && stored?.previousMaterial) {
    return stored.previousMaterial;
  }
  return hasLedPlugin ? null : material;
}

function attachLedTextEmissiveOverlay(mat: Material, texture: DynamicTexture): void {
  texture.hasAlpha = true;
  const m = mat as Material & {
    emissiveTexture?: BaseTexture | null;
    emissiveColor?: Color3;
    emissiveIntensity?: number;
  };
  m.emissiveTexture = texture;
  // PBR 的 emissiveColor 是乘数；Standard 是加数，不能改白而照亮整个屏底。
  if (!(mat instanceof StandardMaterial)) {
    if (m.emissiveColor && typeof m.emissiveColor.copyFromFloats === 'function') {
      m.emissiveColor.copyFromFloats(1, 1, 1);
    } else {
      m.emissiveColor = Color3.White();
    }
  }
  if (typeof m.emissiveIntensity === 'number') {
    m.emissiveIntensity = Math.max(1, m.emissiveIntensity || 0);
  }
}

function createLedFallbackOverlayMaterial(
  texture: DynamicTexture,
  scene: Scene,
  name: string,
  unlit: boolean,
): StandardMaterial {
  const mat = new StandardMaterial(name, scene);
  texture.hasAlpha = false;
  mat.diffuseTexture = texture;
  mat.emissiveTexture = texture;
  mat.emissiveColor = Color3.White();
  mat.backFaceCulling = false;
  mat.twoSidedLighting = true;
  mat.specularColor = Color3.Black();
  mat.disableLighting = unlit;
  if (unlit) {
    mat.diffuseColor = Color3.Black();
  }
  return mat;
}

function cloneBaseMaterialWithoutLeak(
  previousMaterial: Material,
  name: string,
): { material: Material; clonedBaseTextures: BaseTexture[] } {
  const sourceTextures = new Set<BaseTexture>(previousMaterial.getActiveTextures());
  const cloneFn = previousMaterial.clone;
  const cloned =
    typeof cloneDetachedModelMaterial === 'function'
      ? cloneDetachedModelMaterial(previousMaterial, cloneFn, name)
      : previousMaterial.clone(name);
  if (
    !cloned ||
    (!(cloned instanceof StandardMaterial) && !/^PBR/.test(cloned.getClassName()))
  ) {
    cloned?.dispose(false, false);
    throw new Error('原屏幕材质不能克隆为支持的 PBR/Standard 材质，保留原材质');
  }
  // PBRMaterial/StandardMaterial.clone() 会为所有贴图槽创建新的 Texture 包装对象；
  // 释放时若只调用 material.dispose(false, false)，这些包装会永久泄漏在 scene.textures。
  const clonedBaseTextures: BaseTexture[] = [];
  for (const texture of cloned.getActiveTextures()) {
    if (!sourceTextures.has(texture)) {
      clonedBaseTextures.push(texture);
    }
  }
  return { material: cloned, clonedBaseTextures };
}

function disposeOwnedOverlayResources(
  material: Material,
  clonedBaseTextures: readonly BaseTexture[],
  reportCleanupError: (resource: string, error: unknown) => void,
): void {
  try {
    // 禁止 forceDisposeTextures=true，否则会顺带销毁共享图集或原材质贴图。
    material.dispose(false, false);
  } catch (error) {
    reportCleanupError('文字材质', error);
  }
  for (const texture of clonedBaseTextures) {
    try {
      texture.dispose();
    } catch (error) {
      reportCleanupError('克隆基底纹理包装', error);
    }
  }
}

/**
 * 场景级 LED 协调器。
 * 稳态下不注册任何 scene.onBeforeRenderObservable 回调；
 * 仅当存在“MQTT 断流且长文案尚未滚完一遍”的 LED 时按需挂载单个共享观察器。
 */
export class LedDisplayCoordinator {
  private readonly staleRetentionControllers = new Set<LedScreenController>();
  private observer: Observer<Scene> | null = null;
  private disposed = false;

  private readonly scene: Scene;

  constructor(scene: Scene) {
    this.scene = scene;
    scene.onDisposeObservable.addOnce(() => this.dispose());
  }

  getActiveObserverCount(): number {
    return this.observer ? 1 : 0;
  }

  getStaleRetentionCount(): number {
    return this.staleRetentionControllers.size;
  }

  syncStaleRetention(controller: LedScreenController, needsPolling: boolean): void {
    if (this.disposed) return;
    if (needsPolling) {
      this.staleRetentionControllers.add(controller);
      this.ensureObserver();
    } else {
      this.staleRetentionControllers.delete(controller);
      this.releaseObserverIfIdle();
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.staleRetentionControllers.clear();
    if (this.observer) {
      this.scene.onBeforeRenderObservable.remove(this.observer);
      this.observer = null;
    }
  }

  private ensureObserver(): void {
    if (this.observer || this.disposed) return;
    this.observer = this.scene.onBeforeRenderObservable.add(() => {
      if (this.staleRetentionControllers.size === 0) {
        this.releaseObserverIfIdle();
        return;
      }
      const now = nowMs();
      for (const controller of [...this.staleRetentionControllers]) {
        controller.checkStaleRetentionCompletion(now);
      }
      this.releaseObserverIfIdle();
    });
  }

  private releaseObserverIfIdle(): void {
    if (this.staleRetentionControllers.size === 0 && this.observer) {
      this.scene.onBeforeRenderObservable.remove(this.observer);
      this.observer = null;
    }
  }
}

const sceneCoordinators = new WeakMap<Scene, LedDisplayCoordinator>();

export function getLedDisplayCoordinator(scene: Scene): LedDisplayCoordinator {
  let coordinator = sceneCoordinators.get(scene);
  if (!coordinator) {
    coordinator = new LedDisplayCoordinator(scene);
    sceneCoordinators.set(scene, coordinator);
  }
  return coordinator;
}

/**
 * 接管单个标准 led.model.ts 实例的屏幕渲染生命周期：
 * - 共享 DynamicTexture 文字图集（LedTextAtlasCache）
 * - 运行态 MQTT 改字/改色原地换图，零材质克隆、零阴影签名失效、零纹理包装泄漏
 * - 滚动相位仅在 Mesh 实际被渲染时惰性求值，零 per-LED beforeRender 观察器
 * - 节点扫描限定在子树内
 */
export class LedScreenController {
  private readonly instance: LedScriptInstance;
  private readonly node: TransformNode;
  private readonly scene: Scene;
  private readonly coordinator: LedDisplayCoordinator;
  private readonly overlayProxy: boolean;
  private screenMesh: AbstractMesh | null = null;
  private contentRoot: TransformNode | null = null;
  private atlasLease: LedTextAtlasLease | null = null;
  private overlayMaterial: Material | null = null;
  private overlayPlugin: LedGpuScrollPlugin | null = null;
  private previousMaterial: Material | null = null;
  private clonedBaseTextures: BaseTexture[] = [];
  private preserveBaseMaterial = false;
  private storedRecord: LedLabelStoredRecord | null = null;
  private cachedScreenSize: { w: number; h: number } | null = null;
  private cachedGeometry: unknown = null;
  private cachedScreenMatrixFlag = -1;
  private cachedRootMatrixFlag = -1;
  private cachedUvBounds: LedUvBounds | null = null;
  private cachedUvGeometry: unknown = null;
  private cachedUvVertexBuffer: unknown = null;
  private cachedUvBackingData: unknown = null;
  private cachedUvBackingBuffer: unknown = null;
  private cachedUvByteOffset = -1;
  private cachedUvByteStride = -1;
  private cachedUvSize = -1;
  private cachedUvData: Float32Array | ArrayLike<number> | null = null;
  private cachedUvLength = -1;
  private cachedUvFirst = 0;
  private cachedUvLast = 0;
  private phaseOrigin = 0;
  private phaseEpochMs = 0;
  private scrollPhaseText = '';
  private lastDisplayText = '';
  private lastPaintFailureKey = '';
  private paintRetryAt = 0;
  private paintRetryDelayMs = 0;
  private suspended = false;
  private disposed = false;
  private lastValues: ValueMap = {};
  private disposeObserver: Observer<Node> | null = null;
  private readonly reportCleanupError = (resource: string, error: unknown): void => {
    const message = `清理${resource}失败：${error instanceof Error ? error.message : String(error)}`;
    console.error(`[LED] ${message}`, error);
    this.setDiagnostic('cleanup', message);
  };

  constructor(
    instance: LedScriptInstance,
    node: TransformNode,
    options: { overlayProxy?: boolean } = {},
  ) {
    this.instance = instance;
    this.node = node;
    this.scene = node.getScene();
    this.coordinator = getLedDisplayCoordinator(this.scene);
    this.overlayProxy = Boolean(options.overlayProxy);
    this.phaseEpochMs = nowMs();
    this.installScrollXPxAccessor();
    this.installOptimizedMethods();
    this.disposeObserver = this.node.onDisposeObservable.addOnce(() => this.dispose());
  }

  getOverlayMaterial(): Material | null {
    return this.overlayMaterial;
  }

  getPlugin(): LedGpuScrollPlugin | null {
    return this.overlayPlugin;
  }

  getAtlasTexture(): DynamicTexture | null {
    return this.atlasLease?.entry.texture ?? null;
  }

  isSuspended(): boolean {
    return this.suspended;
  }

  setSuspended(suspended: boolean): void {
    if (this.disposed || this.suspended === suspended) return;
    this.suspended = suspended;
    if (suspended) {
      this.releaseOverlay();
      this.coordinator.syncStaleRetention(this, false);
      return;
    }
    const values = this.readValues();
    this.ensureScrollingText(values, false);
  }

  checkStaleRetentionCompletion(currentMs: number): void {
    if (this.disposed || this.suspended) {
      this.coordinator.syncStaleRetention(this, false);
      return;
    }
    const telemetry = this.instance.runtimeTelemetry;
    const isRuntime = this.instance.runtimeMode === 'runtime';
    const lastTelemetryText = this.instance.lastTelemetryDisplayText ?? '';
    const completed = this.instance.telemetryDisplayCompleted !== false;
    if (!isRuntime || telemetry || !lastTelemetryText || completed) {
      this.coordinator.syncStaleRetention(this, false);
      return;
    }
    const completedByPhase = this.isRawPhasePastPeriod(currentMs);
    const phase = this.computePhase(currentMs);
    const mesh = this.screenMesh;
    const metrics = this.atlasLease?.entry.metrics;
    if (!mesh || !metrics) {
      this.coordinator.syncStaleRetention(this, false);
      return;
    }
    const period = this.computePeriod(mesh, metrics.contentWidth);
    if (this.scrollPhaseText === lastTelemetryText && (completedByPhase || phase >= period)) {
      this.instance.telemetryDisplayCompleted = true;
      this.phaseOrigin = phase % period;
      this.phaseEpochMs = currentMs;
      this.coordinator.syncStaleRetention(this, false);
      const values = this.readValues();
      this.paint(values, true);
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.coordinator.syncStaleRetention(this, false);
    if (this.disposeObserver) {
      this.node.onDisposeObservable.remove(this.disposeObserver);
      this.disposeObserver = null;
    }
    this.releaseOverlay();
    this.screenMesh = null;
    this.contentRoot = null;
    this.cachedScreenSize = null;
    this.cachedGeometry = null;
    this.cachedUvBounds = null;
    this.cachedUvGeometry = null;
    this.cachedUvVertexBuffer = null;
    this.cachedUvBackingData = null;
    this.cachedUvBackingBuffer = null;
    this.cachedUvByteOffset = -1;
    this.cachedUvByteStride = -1;
    this.cachedUvSize = -1;
    this.cachedUvData = null;
    this.cachedUvLength = -1;
    this.cachedUvFirst = 0;
    this.cachedUvLast = 0;
  }

  private installScrollXPxAccessor(): void {
    Object.defineProperty(this.instance, 'scrollXPx', {
      configurable: true,
      enumerable: true,
      get: () => this.computePhase(nowMs()),
      set: (value: number) => {
        const numeric = Number(value);
        this.phaseOrigin = Number.isFinite(numeric) ? numeric : 0;
        this.phaseEpochMs = nowMs();
        this.syncStaleRetentionFlag();
      },
    });
  }

  private installOptimizedMethods(): void {
    const originalApplyIfNeeded = this.instance.applyIfNeeded?.bind(this.instance);

    // 1. 子树节点查找：消除启动与参数更新时的全场景 transformNodes + meshes 线性扫描。
    this.instance.getModelNodes = () => {
      const descendants =
        typeof this.node.getDescendants === 'function' ? this.node.getDescendants(false) : [];
      return [...new Set([this.node, ...descendants])];
    };

    // 2. 阵列文字代理跳过无意义的 Box009 几何变形检查与 shared-geometry 告警退避。
    if (this.overlayProxy && originalApplyIfNeeded) {
      this.instance.applyIfNeeded = (force: boolean) => {
        if (this.disposed || this.suspended) return;
        const values = this.readValues();
        this.ensureScrollingText(values, force);
      };
    }

    // 3. 接管文字初始化、更新与销毁，不再注册每台 LED 的 onBeforeRenderObservable 回调。
    this.instance.ensureLedScrollingText = (values: ValueMap, resetScroll: boolean) => {
      this.lastValues = values;
      if (this.disposed || this.suspended) return;
      this.ensureScrollingText(values, resetScroll);
    };

    this.instance.disposeLedScrollingText = () => {
      this.releaseOverlay();
      this.coordinator.syncStaleRetention(this, false);
    };
  }

  private readValues(): ValueMap {
    if (typeof this.instance.readParamValues === 'function') {
      const values = this.instance.readParamValues();
      this.lastValues = values;
      return values;
    }
    return this.lastValues;
  }

  private readDisplayText(values: ValueMap): string {
    if (typeof this.instance.readDisplayText === 'function') {
      return this.instance.readDisplayText(values);
    }
    const configured = String(values.displayText ?? '欢迎光临，新年快乐！').trim();
    return configured || '欢迎光临，新年快乐！';
  }

  private readRunningColorCss(values: ValueMap): string {
    if (typeof this.instance.readRunningColorCss === 'function') {
      return this.instance.readRunningColorCss(values);
    }
    const raw = String(values.runningColor ?? '#2ecc71').trim();
    if (/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(raw) || /^rgb/i.test(raw)) {
      return raw;
    }
    return '#2ecc71';
  }

  private resolveContentRoot(): TransformNode {
    if (LED_CONTENT_ROOT_PATTERN.test(String(this.node.name ?? ''))) {
      return this.node;
    }
    const nodes = (this.instance.getModelNodes?.() ?? []) as TransformNode[];
    const match = nodes.find((candidate) =>
      LED_CONTENT_ROOT_PATTERN.test(String(candidate?.name ?? '')),
    );
    return match ?? this.node;
  }

  private findScreenMesh(): AbstractMesh | null {
    if (typeof this.instance.getMeshesByNodeNamePattern === 'function') {
      const found = this.instance.getMeshesByNodeNamePattern(/^Box010(?:\.|_|$)/i, true)[0];
      if (found) return found;
    }
    const descendants =
      typeof this.node.getDescendants === 'function' ? this.node.getDescendants(false) : [];
    for (const candidate of descendants) {
      if (
        candidate &&
        /^Box010(?:\.|_|$)/i.test(String(candidate.name ?? '')) &&
        'getTotalVertices' in candidate &&
        typeof (candidate as AbstractMesh).getTotalVertices === 'function' &&
        (candidate as AbstractMesh).getTotalVertices() > 0 &&
        !(candidate as AbstractMesh).isDisposed()
      ) {
        return candidate as AbstractMesh;
      }
    }
    return null;
  }

  private ensureScrollingText(values: ValueMap, resetScroll: boolean): void {
    const mesh = this.findScreenMesh();
    if (!mesh || mesh.isDisposed()) return;
    if (this.screenMesh !== mesh) {
      this.releaseOverlay();
      this.screenMesh = mesh;
      this.contentRoot = this.resolveContentRoot();
      this.cachedUvBounds = null;
      this.cachedUvGeometry = null;
      this.cachedUvVertexBuffer = null;
      this.cachedUvBackingData = null;
      this.cachedUvBackingBuffer = null;
      this.cachedUvByteOffset = -1;
      this.cachedUvByteStride = -1;
      this.cachedUvSize = -1;
      this.cachedUvData = null;
      this.cachedUvLength = -1;
      this.cachedUvFirst = 0;
      this.cachedUvLast = 0;
      this.cachedScreenSize = null;
      this.cachedGeometry = null;
      this.cachedScreenMatrixFlag = -1;
      this.cachedRootMatrixFlag = -1;
    }
    this.updateScreenSize(mesh, true);
    this.updateUvBounds(mesh);
    this.paint(values, resetScroll);
    this.syncStaleRetentionFlag();
  }

  private computePhase(currentMs: number): number {
    const elapsedSeconds = Math.max(0, (currentMs - this.phaseEpochMs) / 1000);
    const rawPhase = this.phaseOrigin + elapsedSeconds * LED_DISPLAY_SCROLL_SPEED_PX_PER_SEC;
    const mesh = this.screenMesh;
    const metrics = this.atlasLease?.entry.metrics;
    if (!mesh || !metrics) {
      return rawPhase;
    }
    const period = this.computePeriod(mesh, metrics.contentWidth);
    const lastTelemetryText = this.instance.lastTelemetryDisplayText ?? '';
    const isCompleted =
      Boolean(lastTelemetryText) &&
      this.scrollPhaseText === lastTelemetryText &&
      rawPhase >= period;
    if (isCompleted) {
      this.instance.telemetryDisplayCompleted = true;
    }
    return rawPhase % period;
  }

  private isRawPhasePastPeriod(currentMs: number): boolean {
    const mesh = this.screenMesh;
    const metrics = this.atlasLease?.entry.metrics;
    if (!mesh || !metrics) return false;
    const elapsedSeconds = Math.max(0, (currentMs - this.phaseEpochMs) / 1000);
    const rawPhase = this.phaseOrigin + elapsedSeconds * LED_DISPLAY_SCROLL_SPEED_PX_PER_SEC;
    return rawPhase >= this.computePeriod(mesh, metrics.contentWidth);
  }

  private evaluatePhaseForRender(): number {
    const currentMs = nowMs();
    if (this.suspended || this.disposed) {
      return this.phaseOrigin;
    }
    const mesh = this.screenMesh;
    if (mesh && !mesh.isDisposed()) {
      const sizeChanged = this.updateScreenSize(mesh, false);
      const uvChanged = this.updateUvBounds(mesh);
      if (sizeChanged && this.overlayPlugin && this.cachedScreenSize) {
        this.overlayPlugin.setScreenSize(this.cachedScreenSize.w, this.cachedScreenSize.h);
      }
      if (uvChanged && this.overlayPlugin && this.cachedUvBounds) {
        this.overlayPlugin.setUvTransform(
          computeLedUvTransform(this.cachedUvBounds, {
            textureUploadInvertY: false,
            flipU: false,
            flipV: (this.cachedUvBounds.vMin + this.cachedUvBounds.vMax) / 2 > 0.45,
          }),
        );
      }
    }
    const phase = this.computePhase(currentMs);
    this.phaseOrigin = phase;
    this.phaseEpochMs = currentMs;
    const lastTelemetryText = this.instance.lastTelemetryDisplayText ?? '';
    if (
      this.instance.runtimeMode === 'runtime' &&
      !this.instance.runtimeTelemetry &&
      lastTelemetryText &&
      this.instance.telemetryDisplayCompleted === true
    ) {
      const values = this.readValues();
      const nextText = this.readDisplayText(values);
      if (nextText !== this.lastDisplayText) {
        this.paint(values, false);
      }
    }
    this.syncStaleRetentionFlag();
    return phase;
  }

  private syncStaleRetentionFlag(): void {
    const needsPolling =
      !this.disposed &&
      !this.suspended &&
      this.instance.runtimeMode === 'runtime' &&
      !this.instance.runtimeTelemetry &&
      Boolean(this.instance.lastTelemetryDisplayText) &&
      this.instance.telemetryDisplayCompleted === false;
    this.coordinator.syncStaleRetention(this, needsPolling);
  }

  private computePeriod(mesh: AbstractMesh, contentWidth: number): number {
    const innerWidth = Math.max(
      1,
      (this.cachedScreenSize?.w ?? this.computeScreenSize(mesh).w) - 2 * LED_DISPLAY_PADDING_PX,
    );
    if (typeof this.instance.scrollPeriod === 'function') {
      return this.instance.scrollPeriod(innerWidth, contentWidth);
    }
    return Math.max(1, Math.max(contentWidth, 1) + innerWidth);
  }

  private buildOptions(mesh: AbstractMesh, values: ValueMap, fallbackBackground: boolean): LedTextAtlasOptions {
    const size = this.cachedScreenSize ?? this.computeScreenSize(mesh);
    return {
      unlit: true,
      textureWidth: size.w,
      textureHeight: size.h,
      fontSizePx: LED_DISPLAY_FONT_SIZE_PX,
      fontBold: true,
      fontFamily: LED_DISPLAY_FONT_FAMILY,
      backgroundColor: LED_DISPLAY_BACKGROUND,
      textColor: this.readRunningColorCss(values),
      textStrokeColor: LED_DISPLAY_TEXT_STROKE,
      textStrokeWidthPx: 3,
      textureUploadInvertY: false,
      padding: LED_DISPLAY_PADDING_PX,
      textVerticalNudgePx: LED_DISPLAY_TEXT_NUDGE_PX,
      singleLineTextBaseline: 'middle',
      fallbackBackground,
    };
  }

  private paint(values: ValueMap, resetScroll: boolean): void {
    const mesh = this.screenMesh;
    if (!mesh || mesh.isDisposed()) return;
    const text = this.readDisplayText(values);
    const color = this.readRunningColorCss(values);
    const currentScreenSize = this.cachedScreenSize ?? this.computeScreenSize(mesh);
    const cleanBase =
      this.overlayMaterial && mesh.material === this.overlayMaterial
        ? this.previousMaterial
        : unwrapCleanBaseMaterial(mesh.material, mesh);
    const fallbackBackground = !cleanBase;
    const options = this.buildOptions(mesh, values, fallbackBackground);
    const atlasSignature = getLedAtlasSignature(text, options);
    const maxTextureSize = this.scene.getEngine().getCaps().maxTextureSize;
    const failureKey = JSON.stringify([
      text,
      color,
      currentScreenSize.w,
      currentScreenSize.h,
      maxTextureSize,
    ]);
    if (this.lastPaintFailureKey === failureKey && nowMs() < this.paintRetryAt) {
      return;
    }

    try {
      this.restoreLegacyLabelIfNeeded(mesh);
      const uvBounds = this.cachedUvBounds;
      if (!uvBounds) {
        throw new Error('屏体没有可用的 UV 范围，保留上次文字资源');
      }
      const uvTransform = computeLedUvTransform(uvBounds, {
        textureUploadInvertY: options.textureUploadInvertY,
        flipU: false,
        flipV: (uvBounds.vMin + uvBounds.vMax) / 2 > 0.45,
      });

      const isRuntime = this.instance.runtimeMode === 'runtime';
      const hasUsableOverlay =
        Boolean(this.overlayMaterial && this.overlayPlugin && !this.overlayPlugin.disposed) &&
        Boolean(this.atlasLease?.entry.texture.getInternalTexture()) &&
        this.preserveBaseMaterial === !fallbackBackground;

      if (hasUsableOverlay && this.storedRecord?.atlasSignature === atlasSignature) {
        // 内容与样式未变：仅同步尺寸/UV 映射与绑定状态，零绘制、零克隆。
        this.overlayPlugin!.setScreenSize(options.textureWidth, options.textureHeight);
        this.overlayPlugin!.setUvTransform(uvTransform);
        if (mesh.material !== this.overlayMaterial) {
          mesh.material = this.overlayMaterial;
        }
        this.storedRecord.options = options;
        this.finishPaintSuccess(mesh, text, color, resetScroll);
        return;
      }

      const atlasCache = getLedTextAtlasCache(this.scene);
      const nextLease = atlasCache.acquire(text, options);
      try {
        if (hasUsableOverlay && isRuntime) {
          // 运行态原地换图：复用现有材质与插件，零材质克隆、零阴影签名失效、零纹理泄漏。
          const oldLease = this.atlasLease;
          const mat = this.overlayMaterial as Material & {
            emissiveTexture?: BaseTexture | null;
            diffuseTexture?: BaseTexture | null;
          };
          mat.emissiveTexture = nextLease.entry.texture;
          if (!this.preserveBaseMaterial) {
            mat.diffuseTexture = nextLease.entry.texture;
          }
          this.overlayPlugin!.setScreenSize(options.textureWidth, options.textureHeight);
          this.overlayPlugin!.setUvTransform(uvTransform);
          this.overlayPlugin!.updateAtlas(nextLease.entry.layout);
          if (mesh.material !== this.overlayMaterial) {
            mesh.material = this.overlayMaterial;
          }
          this.atlasLease = nextLease;
          this.storedRecord = {
            texture: nextLease.entry.texture,
            material: this.overlayMaterial!,
            previousMaterial: this.previousMaterial,
            options,
            atlasSignature,
            plugin: this.overlayPlugin!,
            metrics: nextLease.entry.metrics,
            preserveBaseMaterial: this.preserveBaseMaterial,
          };
          this.writeMeshMetadata(mesh, this.storedRecord);
          oldLease?.release();
          this.finishPaintSuccess(mesh, text, color, resetScroll);
          return;
        }

        // 首次安装或编辑态换字（编辑态需更换材质实例以触发阵列批次材质身份刷新）。
        let nextMaterial: Material;
        let nextClonedBaseTextures: BaseTexture[] = [];
        let preserveBase = false;
        const materialName = `meshCanvasLabelMat_${mesh.name}_${Date.now()}`;
        if (cleanBase) {
          const cloned = cloneBaseMaterialWithoutLeak(cleanBase, materialName);
          nextMaterial = cloned.material;
          nextClonedBaseTextures = cloned.clonedBaseTextures;
          attachLedTextEmissiveOverlay(nextMaterial, nextLease.entry.texture);
          preserveBase = true;
        } else {
          nextMaterial = createLedFallbackOverlayMaterial(
            nextLease.entry.texture,
            this.scene,
            materialName,
            options.unlit,
          );
        }

        let nextPlugin: LedGpuScrollPlugin;
        try {
          nextPlugin = new LedGpuScrollPlugin(
            nextMaterial,
            nextLease.entry.layout,
            {
              textureWidth: options.textureWidth,
              textureHeight: options.textureHeight,
              padding: options.padding,
            },
            !preserveBase,
            uvTransform,
          );
        } catch (pluginError) {
          disposeOwnedOverlayResources(nextMaterial, nextClonedBaseTextures, this.reportCleanupError);
          throw pluginError;
        }
        nextPlugin.setPhaseProvider(() => this.evaluatePhaseForRender());

        const oldLease = this.atlasLease;
        const oldMaterial = this.overlayMaterial;
        const oldClonedBaseTextures = this.clonedBaseTextures;
        const oldPlugin = this.overlayPlugin;

        this.atlasLease = nextLease;
        this.overlayMaterial = nextMaterial;
        this.overlayPlugin = nextPlugin;
        this.previousMaterial = cleanBase;
        this.clonedBaseTextures = nextClonedBaseTextures;
        this.preserveBaseMaterial = preserveBase;
        mesh.material = nextMaterial;
        this.storedRecord = {
          texture: nextLease.entry.texture,
          material: nextMaterial,
          previousMaterial: cleanBase,
          options,
          atlasSignature,
          plugin: nextPlugin,
          metrics: nextLease.entry.metrics,
          preserveBaseMaterial: preserveBase,
        };
        this.writeMeshMetadata(mesh, this.storedRecord);

        if (oldPlugin) {
          oldPlugin.setPhaseProvider(null);
        }
        if (oldMaterial && oldMaterial !== nextMaterial) {
          disposeOwnedOverlayResources(oldMaterial, oldClonedBaseTextures, this.reportCleanupError);
        }
        oldLease?.release();
        this.finishPaintSuccess(mesh, text, color, resetScroll);
      } catch (error) {
        if (this.atlasLease !== nextLease) {
          nextLease.release();
        }
        throw error;
      }
    } catch (error) {
      const capacityError = error instanceof Error && error.name === 'LedTextureSizeError';
      const repeated = failureKey === this.lastPaintFailureKey;
      this.lastPaintFailureKey = failureKey;
      this.paintRetryDelayMs = repeated ? Math.min(this.paintRetryDelayMs * 2, 5000) : 250;
      this.paintRetryAt = capacityError
        ? Number.POSITIVE_INFINITY
        : nowMs() + this.paintRetryDelayMs;
      if (!repeated) {
        const message = `屏幕文字图集创建或绘制失败：${error instanceof Error ? error.message : String(error)}`;
        console.error(
          `[LED] ${message}；${capacityError ? '等待内容或设备容量变化' : '将按退避间隔重试'}。`,
          error,
        );
        this.setDiagnostic('paint', message);
      }
    }
  }

  private finishPaintSuccess(
    mesh: AbstractMesh,
    text: string,
    color: string,
    resetScroll: boolean,
  ): void {
    const currentMs = nowMs();
    if (resetScroll || text !== this.scrollPhaseText) {
      this.phaseOrigin = 0;
      this.phaseEpochMs = currentMs;
    }
    this.scrollPhaseText = text;
    this.instance.scrollPhaseText = text;
    this.lastDisplayText = text;
    this.instance.lastScrollDisplayText = text;
    this.instance.lastScrollColorCss = color;
    const metrics = this.atlasLease?.entry.metrics;
    const phase = this.computePhase(currentMs);
    if (metrics) {
      const period = this.computePeriod(mesh, metrics.contentWidth);
      this.phaseOrigin = phase % period;
      this.phaseEpochMs = currentMs;
      this.overlayPlugin?.setPhase(this.phaseOrigin);
    }
    if (this.lastPaintFailureKey) {
      this.setDiagnostic('paint', null);
    }
    this.lastPaintFailureKey = '';
    this.paintRetryAt = 0;
    this.paintRetryDelayMs = 0;
    this.syncStaleRetentionFlag();
  }

  private releaseOverlay(): void {
    const mesh = this.screenMesh;
    const meta = mesh?.metadata as Record<string, unknown> | undefined;
    if (this.overlayPlugin) {
      this.overlayPlugin.setPhaseProvider(null);
    }
    if (mesh && !mesh.isDisposed()) {
      this.restoreLegacyLabelIfNeeded(mesh);
      if (this.overlayMaterial && mesh.material === this.overlayMaterial) {
        mesh.material = this.previousMaterial;
      }
    }
    if (this.overlayMaterial) {
      disposeOwnedOverlayResources(
        this.overlayMaterial,
        this.clonedBaseTextures,
        this.reportCleanupError,
      );
    }
    this.atlasLease?.release();
    if (meta) {
      delete meta[MESH_CANVAS_LABEL_METADATA_KEY];
      delete meta[MESH_CANVAS_LABEL_DRAW_METRICS_KEY];
    }
    this.atlasLease = null;
    this.overlayMaterial = null;
    this.overlayPlugin = null;
    this.previousMaterial = null;
    this.clonedBaseTextures = [];
    this.preserveBaseMaterial = false;
    this.storedRecord = null;
    this.lastDisplayText = '';
    this.scrollPhaseText = '';
    this.lastPaintFailureKey = '';
    this.paintRetryAt = 0;
    this.paintRetryDelayMs = 0;
  }

  private restoreLegacyLabelIfNeeded(mesh: AbstractMesh): void {
    const meta = mesh.metadata as Record<string, unknown> | undefined;
    if (!meta) return;
    const legacy = meta[MESH_CANVAS_LABEL_METADATA_KEY_LEGACY] as
      | { texture?: DynamicTexture; material?: Material; previousMaterial?: Material | null }
      | undefined;
    if (!legacy) return;
    if (legacy.previousMaterial !== undefined) {
      mesh.material = legacy.previousMaterial;
    }
    try {
      legacy.texture?.dispose();
    } catch (error) {
      this.reportCleanupError('旧版文字贴图', error);
    }
    try {
      legacy.material?.dispose(false, false);
    } catch (error) {
      this.reportCleanupError('旧版文字材质', error);
    }
    delete meta[MESH_CANVAS_LABEL_METADATA_KEY_LEGACY];
    delete meta[MESH_CANVAS_LABEL_DRAW_METRICS_KEY];
  }

  private writeMeshMetadata(mesh: AbstractMesh, stored: LedLabelStoredRecord): void {
    if (!mesh.metadata || typeof mesh.metadata !== 'object') {
      mesh.metadata = {};
    }
    const meta = mesh.metadata as Record<string, unknown>;
    meta[MESH_CANVAS_LABEL_METADATA_KEY] = stored;
    meta[MESH_CANVAS_LABEL_DRAW_METRICS_KEY] = stored.metrics;
  }

  private setDiagnostic(kind: 'uv' | 'paint' | 'cleanup' | 'geometry', message: string | null): void {
    try {
      const metadata = this.node.metadata;
      if (metadata != null && (typeof metadata !== 'object' || Array.isArray(metadata))) {
        return;
      }
      const current = (metadata as Record<string, unknown> | undefined)?.[LED_DISPLAY_DIAGNOSTICS_KEY];
      if (current != null && (typeof current !== 'object' || Array.isArray(current))) {
        return;
      }
      const currentRecord = current as Record<string, unknown> | undefined;
      if (!message && (!currentRecord || !(kind in currentRecord))) {
        return;
      }
      const diagnostics: Record<string, unknown> = { ...currentRecord };
      if (message) diagnostics[kind] = message;
      else delete diagnostics[kind];
      const nextMetadata: Record<string, unknown> = { ...(metadata as Record<string, unknown> | undefined) };
      if (Object.keys(diagnostics).length > 0) {
        nextMetadata[LED_DISPLAY_DIAGNOSTICS_KEY] = diagnostics;
      } else {
        delete nextMetadata[LED_DISPLAY_DIAGNOSTICS_KEY];
      }
      this.node.metadata = nextMetadata;
    } catch {
      // 诊断写入失败不影响核心渲染
    }
  }

  private updateUvBounds(mesh: AbstractMesh): boolean {
    const vb =
      typeof mesh.getVertexBuffer === 'function' ? mesh.getVertexBuffer('uv') : null;
    let preloadedUvs: Float32Array | ArrayLike<number> | null | undefined;
    if (vb) {
      const geometry = 'geometry' in mesh ? (mesh as { geometry?: unknown }).geometry : null;
      const backingData = typeof vb.getData === 'function' ? vb.getData() ?? null : null;
      const backingBuffer = typeof vb.getBuffer === 'function' ? vb.getBuffer() ?? null : null;
      const byteOffset = typeof vb.byteOffset === 'number' ? vb.byteOffset : 0;
      const byteStride = typeof vb.byteStride === 'number' ? vb.byteStride : 0;
      const size = typeof vb.getSize === 'function' ? vb.getSize() : 0;
      const updatable = typeof vb.isUpdatable === 'function' ? vb.isUpdatable() : false;
      let length = -1;
      let first = 0;
      let last = 0;
      // 静态 glTF 交错缓冲直接按 VertexBuffer/底层视图身份命中，避免每帧 getVerticesData 分配新 Float32Array。
      if (updatable && backingData && ArrayBuffer.isView(backingData)) {
        const bytes = new Uint8Array(
          backingData.buffer,
          backingData.byteOffset,
          backingData.byteLength,
        );
        length = bytes.length;
        first = length > 0 ? bytes[0] : 0;
        last = length > 0 ? bytes[length - 1] : 0;
      } else if (updatable && backingData && 'length' in backingData) {
        const arr = backingData as ArrayLike<number>;
        length = arr.length;
        first = length > 0 ? Number(arr[0]) : 0;
        last = length > 0 ? Number(arr[length - 1]) : 0;
      }
      if (
        this.cachedUvBounds &&
        this.cachedUvGeometry === geometry &&
        this.cachedUvVertexBuffer === vb &&
        this.cachedUvBackingData === backingData &&
        this.cachedUvBackingBuffer === backingBuffer &&
        this.cachedUvByteOffset === byteOffset &&
        this.cachedUvByteStride === byteStride &&
        this.cachedUvSize === size &&
        (!updatable || (
          this.cachedUvLength === length &&
          this.cachedUvFirst === first &&
          this.cachedUvLast === last
        ))
      ) {
        return false;
      }
      this.cachedUvGeometry = geometry;
      this.cachedUvVertexBuffer = vb;
      this.cachedUvBackingData = backingData;
      this.cachedUvBackingBuffer = backingBuffer;
      this.cachedUvByteOffset = byteOffset;
      this.cachedUvByteStride = byteStride;
      this.cachedUvSize = size;
      this.cachedUvData = null;
      this.cachedUvLength = length;
      this.cachedUvFirst = first;
      this.cachedUvLast = last;
    } else {
      const uvs = mesh.getVerticesData('uv');
      const length = uvs?.length ?? 0;
      const first = length > 0 ? uvs![0] : 0;
      const last = length > 0 ? uvs![length - 1] : 0;
      if (
        this.cachedUvBounds &&
        this.cachedUvVertexBuffer === null &&
        this.cachedUvData === uvs &&
        this.cachedUvLength === length &&
        this.cachedUvFirst === first &&
        this.cachedUvLast === last
      ) {
        return false;
      }
      this.cachedUvGeometry = null;
      this.cachedUvVertexBuffer = null;
      this.cachedUvBackingData = null;
      this.cachedUvBackingBuffer = null;
      this.cachedUvByteOffset = -1;
      this.cachedUvByteStride = -1;
      this.cachedUvSize = -1;
      this.cachedUvData = uvs;
      this.cachedUvLength = length;
      this.cachedUvFirst = first;
      this.cachedUvLast = last;
      preloadedUvs = uvs;
    }
    const nextBounds = readUvBounds(mesh, preloadedUvs);
    const prev = this.cachedUvBounds;
    const changed =
      !prev ||
      !nextBounds ||
      prev.uMin !== nextBounds.uMin ||
      prev.uMax !== nextBounds.uMax ||
      prev.vMin !== nextBounds.vMin ||
      prev.vMax !== nextBounds.vMax;
    this.cachedUvBounds = nextBounds;
    if (nextBounds) {
      this.setDiagnostic('uv', null);
    } else {
      this.setDiagnostic('uv', '屏体没有可用的 UV 范围，无法按屏面适配文字贴图。');
    }
    return changed;
  }

  private updateScreenSize(mesh: AbstractMesh, force: boolean): boolean {
    const root = this.contentRoot?.parent ?? this.contentRoot ?? this.node;
    const screenMatrix = mesh.getWorldMatrix?.();
    const rootMatrix = root.getWorldMatrix?.();
    const screenFlag = screenMatrix?.updateFlag ?? -1;
    const rootFlag = rootMatrix?.updateFlag ?? -1;
    const geometry = 'geometry' in mesh ? (mesh as { geometry?: unknown }).geometry : null;
    if (
      !force &&
      this.cachedScreenSize &&
      this.cachedGeometry === geometry &&
      this.cachedScreenMatrixFlag === screenFlag &&
      this.cachedRootMatrixFlag === rootFlag
    ) {
      return false;
    }
    const previous = this.cachedScreenSize;
    const next = this.computeScreenSize(mesh);
    this.cachedScreenSize = next;
    this.cachedGeometry = geometry;
    this.cachedScreenMatrixFlag = screenFlag;
    this.cachedRootMatrixFlag = rootFlag;
    return !previous || previous.w !== next.w || previous.h !== next.h;
  }

  private computeScreenSize(mesh: AbstractMesh): { w: number; h: number } {
    const lengthMeters = this.measureScreenLengthMeters(mesh);
    const w = Math.round(lengthMeters * LED_DISPLAY_TEX_PX_PER_METER);
    return {
      w: Math.max(LED_DISPLAY_TEX_WIDTH_MIN, Math.min(LED_DISPLAY_TEX_WIDTH_MAX, w)),
      h: LED_DISPLAY_TEX_HEIGHT,
    };
  }

  private measureScreenLengthMeters(mesh: AbstractMesh): number {
    const contentRoot = this.contentRoot ?? this.node;
    const entityRoot = contentRoot.parent ?? contentRoot;
    const worldMatrix = mesh.computeWorldMatrix?.(true);
    const entityRootWorldMatrix =
      typeof (entityRoot as TransformNode).computeWorldMatrix === 'function'
        ? (entityRoot as TransformNode).computeWorldMatrix(true)
        : entityRoot.getWorldMatrix?.();
    const positions = mesh.getVerticesData?.('position');
    if (worldMatrix && entityRootWorldMatrix && positions && positions.length >= 3) {
      const inverseRoot = entityRootWorldMatrix.clone();
      inverseRoot.invert();
      let lo = Number.POSITIVE_INFINITY;
      let hi = Number.NEGATIVE_INFINITY;
      const tmp = new Vector3();
      for (let i = 0; i < positions.length; i += 3) {
        tmp.set(positions[i], positions[i + 1], positions[i + 2]);
        Vector3.TransformCoordinatesToRef(tmp, worldMatrix, tmp);
        Vector3.TransformCoordinatesToRef(tmp, inverseRoot, tmp);
        if (tmp.x < lo) lo = tmp.x;
        if (tmp.x > hi) hi = tmp.x;
      }
      if (Number.isFinite(lo) && Number.isFinite(hi) && hi - lo > MIN_DIMENSION) {
        return hi - lo;
      }
    }
    mesh.refreshBoundingInfo?.({ applySkeleton: false });
    const es = mesh.getBoundingInfo?.()?.boundingBox?.extendSize;
    if (!es) return 1.201;
    const sizes = [es.x * 2, es.y * 2, es.z * 2].sort((a, b) => b - a);
    return Math.max(MIN_DIMENSION, sizes[0] ?? 1);
  }
}

function isStandardLedRuntimeInstance(
  instance: unknown,
  modelAsset: ModelAssetComponent,
): instance is LedScriptInstance {
  if (!instance || typeof instance !== 'object') return false;
  const devType = (
    modelAsset.dataDrivenConfig?.device?.devType ??
    modelAsset.deviceType ??
    ''
  )
    .trim()
    .toLowerCase();
  if (devType !== 'led') return false;
  const candidate = instance as LedScriptInstance;
  return (
    typeof candidate.ensureLedScrollingText === 'function' &&
    typeof candidate.disposeLedScrollingText === 'function' &&
    typeof candidate.readDisplayText === 'function' &&
    typeof candidate.readRunningColorCss === 'function' &&
    typeof candidate.getModelNodes === 'function' &&
    typeof candidate.scrollPeriod === 'function' &&
    typeof candidate.getInnerTexWidth === 'function'
  );
}

/**
 * 若当前模型脚本是标准 led.model.ts 运行组件，则挂载引擎级优化控制器，
 * 替代逐帧全量轮询、重复 DynamicTexture 创建与材质克隆泄漏。
 */
export function attachOptimizedLedRuntime(
  instance: unknown,
  node: TransformNode,
  modelAsset: ModelAssetComponent,
  options: { overlayProxy?: boolean } = {},
): LedScreenController | null {
  if (!isStandardLedRuntimeInstance(instance, modelAsset)) {
    return null;
  }
  return new LedScreenController(instance, node, options);
}
