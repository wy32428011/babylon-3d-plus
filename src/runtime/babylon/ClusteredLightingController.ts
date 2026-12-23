import { PointLight } from '@babylonjs/core/Lights/pointLight.js';
import { SpotLight } from '@babylonjs/core/Lights/spotLight.js';
import type { Light } from '@babylonjs/core/Lights/light.js';
import type { Observer } from '@babylonjs/core/Misc/observable.js';
import type { Scene } from '@babylonjs/core/scene.js';

export type ClusteredLightContainerLike = {
  readonly isSupported: boolean;
  horizontalTiles: number;
  verticalTiles: number;
  depthSlices: number;
  maxRange?: number;
  addLight: (light: Light) => void;
  removeLight: (light: Light) => number;
  dispose: () => void;
};

export type ClusteredLightingOptions = {
  minClusteredLights?: number;
  horizontalTiles?: number;
  verticalTiles?: number;
  depthSlices?: number;
  /** 当局部点/聚光缺失合法 range 或超过 maxAllowedLightRange 时的默认收敛半径（米，默认 64m）。 */
  fallbackMaxLightRange?: number;
  /** 允许保留原样的局部灯最大半径阈值（米，默认 1000m）；超过或等于 Number.MAX_VALUE 将自动收敛。 */
  maxAllowedLightRange?: number;
  /** 仅供测试环境注入受控容器桩，生产环境始终按需动态加载 Babylon ClusteredLightContainer。 */
  createContainerOverride?: (scene: Scene) => Promise<ClusteredLightContainerLike>;
  isLightSupportedOverride?: (light: Light) => boolean;
};

export type ClusteredLightingMetrics = {
  readonly enabled: boolean;
  readonly active: boolean;
  readonly supported: boolean | null;
  readonly clusteredLightCount: number;
  readonly candidateLightCount: number;
  readonly minLightThreshold: number;
  readonly disabledExcludedLightCount?: number;
  readonly clampedLightRangesCount?: number;
  readonly fallbackMaxLightRange?: number;
  readonly maxAllowedLightRange?: number;
  readonly clampedLightNames?: readonly string[];
};

const DEFAULT_FALLBACK_MAX_LIGHT_RANGE_METERS = 64;
const DEFAULT_MAX_ALLOWED_LIGHT_RANGE_METERS = 1000;

type ClusteredLightModule = typeof import('@babylonjs/core/Lights/Clustered/clusteredLightContainer.js');

let clusteredLightModulePromise: Promise<ClusteredLightModule> | null = null;

/** 按需动态加载 Babylon ClusteredLightContainer，确保零污染 Editor/Viewer 首屏体积。 */
function loadClusteredLightContainerModule(): Promise<ClusteredLightModule> {
  return (clusteredLightModulePromise ??= import('@babylonjs/core/Lights/Clustered/clusteredLightContainer.js'));
}

/**
 * 多光源聚类渲染控制器（默认关闭，不写入场景文件）。
 * - 仅接管满足条件且无阴影的 PointLight / SpotLight；
 * - 规避 Babylon 9.12.0 #19217 禁用灯占槽缺陷：严格剔除 isEnabled()===false 的受管灯并记住以便重新启用时自动恢复；
 * - 强制收敛 Number.MAX_VALUE / 非有限 / 超大 range 的局部灯至安全半径，并在退出托管时 100% 还原原值；
 * - 停用、候选不足或 dispose 时必定逐一 removeLight 归还给 scene.lights，确保零丢灯。
 */
export class ClusteredLightingController {
  private minClusteredLights: number;
  private readonly horizontalTiles: number;
  private readonly verticalTiles: number;
  private readonly depthSlices: number;
  private readonly fallbackMaxLightRange: number;
  private readonly maxAllowedLightRange: number;
  private readonly createContainerOverride?: (scene: Scene) => Promise<ClusteredLightContainerLike>;
  private readonly isLightSupportedOverride?: (light: Light) => boolean;

  private container: ClusteredLightContainerLike | null = null;
  private readonly managedLights = new Set<Light>();
  /** 记住因禁用（#19217 规避）暂时从集群容器移除的灯光，待重新启用后自动恢复入簇。 */
  private readonly disabledTrackedLights = new Set<Light>();
  /** 记录被收敛过 range 的灯光原始半径，退出托管或销毁时无损还原。 */
  private readonly clampedLightOriginalRanges = new Map<Light, number>();
  private beforeRenderObserver: Observer<Scene> | null = null;
  private enabled = false;
  private active = false;
  private supported: boolean | null = null;
  private candidateLightCount = 0;
  private generation = 0;
  private disposed = false;

  constructor(
    private readonly scene: Scene,
    options: ClusteredLightingOptions = {},
  ) {
    this.minClusteredLights = Math.max(1, Math.floor(options.minClusteredLights ?? 8));
    this.horizontalTiles = options.horizontalTiles ?? 16;
    this.verticalTiles = options.verticalTiles ?? 8;
    this.depthSlices = options.depthSlices ?? 16;
    const rawFallback = options.fallbackMaxLightRange ?? DEFAULT_FALLBACK_MAX_LIGHT_RANGE_METERS;
    const rawMaxAllowed = options.maxAllowedLightRange ?? DEFAULT_MAX_ALLOWED_LIGHT_RANGE_METERS;
    this.fallbackMaxLightRange = Number.isFinite(rawFallback) && rawFallback > 0
      ? rawFallback
      : DEFAULT_FALLBACK_MAX_LIGHT_RANGE_METERS;
    this.maxAllowedLightRange = Number.isFinite(rawMaxAllowed) && rawMaxAllowed >= this.fallbackMaxLightRange
      ? rawMaxAllowed
      : Math.max(DEFAULT_MAX_ALLOWED_LIGHT_RANGE_METERS, this.fallbackMaxLightRange);
    this.createContainerOverride = options.createContainerOverride;
    this.isLightSupportedOverride = options.isLightSupportedOverride;
  }

  /** 动态调整启用集群光照的最低有效灯数门槛（便于夜间多工位场景灵活启用）。 */
  setMinLightCountThreshold(threshold: number): number {
    if (Number.isFinite(threshold)) {
      this.minClusteredLights = Math.max(1, Math.floor(threshold));
    }
    return this.minClusteredLights;
  }

  /** 开启或关闭多光源聚类，并立即按当前场景灯光执行对齐。 */
  async setEnabled(enabled: boolean): Promise<boolean> {
    if (this.disposed) return false;
    this.enabled = Boolean(enabled);
    this.generation += 1;
    if (!this.enabled) {
      this.restoreAndDisposeContainer();
      this.candidateLightCount = 0;
      return false;
    }
    return this.sync();
  }

  /** 增量对齐场景中的合格点光与聚光灯；候选不足门槛时自动退回常规逐灯渲染。 */
  async sync(explicitLights?: readonly Light[]): Promise<boolean> {
    if (this.disposed || this.scene.isDisposed) return false;
    const token = ++this.generation;
    this.pruneDisposedTrackedLights();

    const pool = new Set<Light>([
      ...(explicitLights ?? this.scene.lights),
      ...this.managedLights,
      ...this.disabledTrackedLights,
    ]);

    // 先处理 Babylon 9.12.0 #19217：凡已禁用的受管灯必须立刻 removeLight 移出容器，防止占用 Cluster 槽位。
    for (const light of [...this.managedLights]) {
      if (light.isDisposed()) {
        this.managedLights.delete(light);
        this.clampedLightOriginalRanges.delete(light);
      } else if (!light.isEnabled()) {
        this.container?.removeLight(light);
        this.managedLights.delete(light);
        this.restoreClampedRange(light);
        if (this.isEligibleClusterLightType(light)) {
          this.disabledTrackedLights.add(light);
        }
      }
    }

    const candidates: Light[] = [];
    for (const light of pool) {
      if (light.isDisposed()) continue;
      if (!this.isEligibleClusterLightType(light)) {
        this.disabledTrackedLights.delete(light);
        continue;
      }
      if (!light.isEnabled()) {
        // 记忆符合类型的禁用灯，待其重新启用后可自动重新纳管
        if (this.disabledTrackedLights.has(light) || explicitLights?.includes(light)) {
          this.disabledTrackedLights.add(light);
        }
        continue;
      }
      candidates.push(light);
    }
    this.candidateLightCount = candidates.length;

    if (!this.enabled || candidates.length < this.minClusteredLights) {
      this.restoreAndDisposeContainer();
      return false;
    }

    let isSupportedBySdk: (light: Light) => boolean = this.isLightSupportedOverride ?? (() => true);
    let container = this.container;
    if (!container) {
      if (this.createContainerOverride) {
        container = await this.createContainerOverride(this.scene);
      } else {
        const mod = await loadClusteredLightContainerModule();
        if (this.disposed || this.scene.isDisposed || token !== this.generation || !this.enabled) {
          return false;
        }
        isSupportedBySdk = this.isLightSupportedOverride ?? ((light) => mod.ClusteredLightContainer.IsLightSupported(light));
        container = new mod.ClusteredLightContainer('__zendingClusteredLights', [], this.scene);
      }
      if (this.disposed || this.scene.isDisposed || token !== this.generation || !this.enabled) {
        container.dispose();
        return false;
      }
      if (!container.isSupported) {
        this.supported = false;
        container.dispose();
        this.active = false;
        return false;
      }
      this.supported = true;
      container.horizontalTiles = this.horizontalTiles;
      container.verticalTiles = this.verticalTiles;
      container.depthSlices = this.depthSlices;
      if (typeof container.maxRange === 'number') {
        container.maxRange = this.maxAllowedLightRange;
      }
      this.container = container;
    } else if (!this.isLightSupportedOverride && !this.createContainerOverride) {
      const mod = await loadClusteredLightContainerModule();
      if (this.disposed || this.scene.isDisposed || token !== this.generation || !this.enabled) {
        return false;
      }
      isSupportedBySdk = (light) => mod.ClusteredLightContainer.IsLightSupported(light);
    }

    const qualified = candidates.filter((light) => light.isEnabled() && !light.isDisposed() && isSupportedBySdk(light));
    this.candidateLightCount = qualified.length;
    if (qualified.length < this.minClusteredLights) {
      this.restoreAndDisposeContainer();
      return false;
    }

    const qualifiedSet = new Set(qualified);
    for (const light of [...this.managedLights]) {
      if (!qualifiedSet.has(light) || light.isDisposed() || !light.isEnabled()) {
        if (!light.isDisposed()) {
          container.removeLight(light);
          this.restoreClampedRange(light);
          if (!light.isEnabled() && this.isEligibleClusterLightType(light)) {
            this.disabledTrackedLights.add(light);
          }
        } else {
          this.clampedLightOriginalRanges.delete(light);
        }
        this.managedLights.delete(light);
      }
    }
    for (const light of qualified) {
      this.disabledTrackedLights.delete(light);
      this.enforceLightRangeGuard(light);
      if (!this.managedLights.has(light)) {
        container.addLight(light);
        this.managedLights.add(light);
      }
    }

    this.active = this.managedLights.size >= this.minClusteredLights;
    if (!this.active) {
      this.restoreAndDisposeContainer();
    } else {
      this.attachDisabledLightGuardObserver();
    }
    return this.active;
  }

  /** 停用并确保所有托管灯光归还给 scene.lights 并还原被收敛的 range。 */
  disable(): void {
    this.enabled = false;
    this.generation += 1;
    this.restoreAndDisposeContainer();
    this.disabledTrackedLights.clear();
    this.candidateLightCount = 0;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.disable();
  }

  getMetrics(): Readonly<ClusteredLightingMetrics> {
    this.pruneDisposedTrackedLights();
    const clampedNames: string[] = [];
    for (const light of this.clampedLightOriginalRanges.keys()) {
      if (!light.isDisposed()) {
        clampedNames.push(light.name || 'unnamed-light');
      }
    }
    return Object.freeze({
      enabled: this.enabled,
      active: this.active,
      supported: this.supported,
      clusteredLightCount: this.managedLights.size,
      candidateLightCount: this.candidateLightCount,
      minLightThreshold: this.minClusteredLights,
      disabledExcludedLightCount: this.disabledTrackedLights.size,
      clampedLightRangesCount: clampedNames.length,
      fallbackMaxLightRange: this.fallbackMaxLightRange,
      maxAllowedLightRange: this.maxAllowedLightRange,
      clampedLightNames: clampedNames,
    });
  }

  /** 检查是否属于集群照明允许纳管的局部无阴影点/聚光类型（不含 isEnabled 判定）。 */
  private isEligibleClusterLightType(light: Light): boolean {
    if (light.isDisposed()) return false;
    if (!(light instanceof PointLight) && !(light instanceof SpotLight)) return false;
    if (light.metadata?.sceneLightingOwned === true) return false;
    if (light.getShadowGenerator() || (light.getShadowGenerators()?.size ?? 0) > 0) return false;
    if (light instanceof SpotLight && (light.projectionTexture || light.iesProfileTexture)) {
      return false;
    }
    return true;
  }

  /** 强制收敛无界（Number.MAX_VALUE / 非有限 / <=0 / 超安全阈值）局部灯的 range，防打爆 Cluster 切片。 */
  private enforceLightRangeGuard(light: Light): void {
    const rawRange = light.range;
    const needsClamp =
      typeof rawRange !== 'number'
      || !Number.isFinite(rawRange)
      || rawRange <= 0
      || rawRange === Number.MAX_VALUE
      || rawRange > this.maxAllowedLightRange;
    if (!needsClamp) return;
    if (!this.clampedLightOriginalRanges.has(light)) {
      this.clampedLightOriginalRanges.set(light, rawRange);
    }
    light.range = this.fallbackMaxLightRange;
  }

  private restoreClampedRange(light: Light): void {
    const original = this.clampedLightOriginalRanges.get(light);
    if (original === undefined) return;
    this.clampedLightOriginalRanges.delete(light);
    // 仅当外部未主动改写为其他新值时恢复原 range
    if (!light.isDisposed() && light.range === this.fallbackMaxLightRange) {
      light.range = original;
    }
  }

  private pruneDisposedTrackedLights(): void {
    for (const light of [...this.disabledTrackedLights]) {
      if (light.isDisposed()) {
        this.disabledTrackedLights.delete(light);
      }
    }
    for (const light of [...this.clampedLightOriginalRanges.keys()]) {
      if (light.isDisposed()) {
        this.clampedLightOriginalRanges.delete(light);
      }
    }
  }

  /**
   * 每帧极轻量守卫（仅扫描已纳管/暂离集合）：
   * 立刻将中途 setEnabled(false) 的灯移出容器（防 9.12.0 #19217 占槽），并在重新启用时加回容器。
   */
  private attachDisabledLightGuardObserver(): void {
    if (this.beforeRenderObserver) return;
    this.beforeRenderObserver = this.scene.onBeforeRenderObservable.add(() => {
      const container = this.container;
      if (!this.active || !container) return;
      for (const light of [...this.managedLights]) {
        if (light.isDisposed()) {
          this.managedLights.delete(light);
          this.clampedLightOriginalRanges.delete(light);
        } else if (!light.isEnabled()) {
          container.removeLight(light);
          this.managedLights.delete(light);
          this.restoreClampedRange(light);
          if (this.isEligibleClusterLightType(light)) {
            this.disabledTrackedLights.add(light);
          }
        }
      }
      for (const light of [...this.disabledTrackedLights]) {
        if (light.isDisposed() || !this.isEligibleClusterLightType(light)) {
          this.disabledTrackedLights.delete(light);
          continue;
        }
        if (light.isEnabled()) {
          this.disabledTrackedLights.delete(light);
          this.enforceLightRangeGuard(light);
          container.addLight(light);
          this.managedLights.add(light);
        }
      }
    });
  }

  private detachDisabledLightGuardObserver(): void {
    if (this.beforeRenderObserver) {
      this.scene.onBeforeRenderObservable.remove(this.beforeRenderObserver);
      this.beforeRenderObserver = null;
    }
  }

  private restoreAndDisposeContainer(): void {
    this.detachDisabledLightGuardObserver();
    const container = this.container;
    this.container = null;
    if (container) {
      for (const light of [...this.managedLights]) {
        if (!light.isDisposed()) {
          container.removeLight(light);
          this.restoreClampedRange(light);
        }
      }
      this.managedLights.clear();
      container.dispose();
    } else {
      for (const light of [...this.clampedLightOriginalRanges.keys()]) {
        this.restoreClampedRange(light);
      }
      this.managedLights.clear();
    }
    for (const light of [...this.clampedLightOriginalRanges.keys()]) {
      this.restoreClampedRange(light);
    }
    this.clampedLightOriginalRanges.clear();
    this.active = false;
  }
}
