import { PointLight } from '@babylonjs/core/Lights/pointLight.js';
import { SpotLight } from '@babylonjs/core/Lights/spotLight.js';
import type { Light } from '@babylonjs/core/Lights/light.js';
import type { Scene } from '@babylonjs/core/scene.js';

export type ClusteredLightContainerLike = {
  readonly isSupported: boolean;
  horizontalTiles: number;
  verticalTiles: number;
  depthSlices: number;
  addLight: (light: Light) => void;
  removeLight: (light: Light) => number;
  dispose: () => void;
};

export type ClusteredLightingOptions = {
  minClusteredLights?: number;
  horizontalTiles?: number;
  verticalTiles?: number;
  depthSlices?: number;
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
};

type ClusteredLightModule = typeof import('@babylonjs/core/Lights/Clustered/clusteredLightContainer.js');

let clusteredLightModulePromise: Promise<ClusteredLightModule> | null = null;

/** 按需动态加载 Babylon ClusteredLightContainer，确保零污染 Editor/Viewer 首屏体积。 */
function loadClusteredLightContainerModule(): Promise<ClusteredLightModule> {
  return (clusteredLightModulePromise ??= import('@babylonjs/core/Lights/Clustered/clusteredLightContainer.js'));
}

/**
 * 多光源聚类渲染控制器（默认关闭，不写入场景文件）。
 * 仅接管满足条件且无阴影的 PointLight / SpotLight；
 * 停用、候选不足或 dispose 时必定逐一 removeLight 归还给 scene.lights，确保零丢灯。
 */
export class ClusteredLightingController {
  private readonly minClusteredLights: number;
  private readonly horizontalTiles: number;
  private readonly verticalTiles: number;
  private readonly depthSlices: number;
  private readonly createContainerOverride?: (scene: Scene) => Promise<ClusteredLightContainerLike>;
  private readonly isLightSupportedOverride?: (light: Light) => boolean;

  private container: ClusteredLightContainerLike | null = null;
  private readonly managedLights = new Set<Light>();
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
    this.minClusteredLights = options.minClusteredLights ?? 8;
    this.horizontalTiles = options.horizontalTiles ?? 16;
    this.verticalTiles = options.verticalTiles ?? 8;
    this.depthSlices = options.depthSlices ?? 16;
    this.createContainerOverride = options.createContainerOverride;
    this.isLightSupportedOverride = options.isLightSupportedOverride;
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
    const pool = new Set<Light>([
      ...(explicitLights ?? this.scene.lights),
      ...this.managedLights,
    ]);
    const candidates = [...pool].filter((light) => this.isBasicClusterCandidate(light));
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
      this.container = container;
    } else if (!this.isLightSupportedOverride && !this.createContainerOverride) {
      const mod = await loadClusteredLightContainerModule();
      if (this.disposed || this.scene.isDisposed || token !== this.generation || !this.enabled) {
        return false;
      }
      isSupportedBySdk = (light) => mod.ClusteredLightContainer.IsLightSupported(light);
    }

    const qualified = candidates.filter((light) => isSupportedBySdk(light));
    this.candidateLightCount = qualified.length;
    if (qualified.length < this.minClusteredLights) {
      this.restoreAndDisposeContainer();
      return false;
    }

    const qualifiedSet = new Set(qualified);
    for (const light of [...this.managedLights]) {
      if (!qualifiedSet.has(light) || light.isDisposed()) {
        if (!light.isDisposed()) {
          container.removeLight(light);
        }
        this.managedLights.delete(light);
      }
    }
    for (const light of qualified) {
      if (!this.managedLights.has(light)) {
        container.addLight(light);
        this.managedLights.add(light);
      }
    }

    this.active = this.managedLights.size >= this.minClusteredLights;
    if (!this.active) {
      this.restoreAndDisposeContainer();
    }
    return this.active;
  }

  /** 停用并确保所有托管灯光归还给 scene.lights。 */
  disable(): void {
    this.enabled = false;
    this.generation += 1;
    this.restoreAndDisposeContainer();
    this.candidateLightCount = 0;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.disable();
  }

  getMetrics(): Readonly<ClusteredLightingMetrics> {
    return Object.freeze({
      enabled: this.enabled,
      active: this.active,
      supported: this.supported,
      clusteredLightCount: this.managedLights.size,
      candidateLightCount: this.candidateLightCount,
      minLightThreshold: this.minClusteredLights,
    });
  }

  private isBasicClusterCandidate(light: Light): boolean {
    if (light.isDisposed() || !light.isEnabled()) return false;
    if (!(light instanceof PointLight) && !(light instanceof SpotLight)) return false;
    if (light.metadata?.sceneLightingOwned === true) return false;
    if (light.getShadowGenerator() || (light.getShadowGenerators()?.size ?? 0) > 0) return false;
    if (light instanceof SpotLight && (light.projectionTexture || light.iesProfileTexture)) {
      return false;
    }
    return true;
  }

  private restoreAndDisposeContainer(): void {
    const container = this.container;
    this.container = null;
    if (container) {
      for (const light of [...this.managedLights]) {
        if (!light.isDisposed()) {
          container.removeLight(light);
        }
      }
      this.managedLights.clear();
      container.dispose();
    } else {
      this.managedLights.clear();
    }
    this.active = false;
  }
}
