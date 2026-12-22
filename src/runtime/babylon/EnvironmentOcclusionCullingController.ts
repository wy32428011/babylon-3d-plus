import { AbstractMesh } from '@babylonjs/core/Meshes/abstractMesh.js';
import type { Scene } from '@babylonjs/core/scene.js';

export type EnvironmentOcclusionCullingOptions = {
  minOccluderVolumeMeters3?: number;
  minOccludeeTriangles?: number;
  occlusionRetryCount?: number;
  /** 仅测试环境显式覆盖硬件遮挡查询能力探测。 */
  assumeSupported?: boolean;
};

export type EnvironmentOcclusionCullingMetrics = {
  readonly enabled: boolean;
  readonly active: boolean;
  readonly occluderCount: number;
  readonly occludeeCount: number;
};

type MeshOcclusionBackup = {
  occlusionType: number;
  occlusionQueryAlgorithmType: number;
  occlusionRetryCount: number;
};

function isHardwareOcclusionQuerySupported(scene: Scene): boolean {
  const engine = scene.getEngine() as unknown as {
    webGLVersion?: number;
    beginOcclusionQuery?: unknown;
    getCaps?: () => { supportOcclusionQuery?: boolean };
  };
  if (typeof engine.getCaps === 'function') {
    const caps = engine.getCaps();
    if (typeof caps?.supportOcclusionQuery === 'boolean') return caps.supportOcclusionQuery;
  }
  return (engine.webGLVersion ?? 0) >= 2 && typeof engine.beginOcclusionQuery === 'function';
}

function computeBoundingBoxVolume(mesh: AbstractMesh): number {
  const box = mesh.getBoundingInfo()?.boundingBox;
  if (!box) return 0;
  const minW = box.minimumWorld;
  const maxW = box.maximumWorld;
  if (
    !Number.isFinite(minW.x) || !Number.isFinite(minW.y) || !Number.isFinite(minW.z)
    || !Number.isFinite(maxW.x) || !Number.isFinite(maxW.y) || !Number.isFinite(maxW.z)
  ) {
    return 0;
  }
  const dx = Math.max(0, maxW.x - minW.x);
  const dy = Math.max(0, maxW.y - minW.y);
  const dz = Math.max(0, maxW.z - minW.z);
  return dx * dy * dz;
}

function computeTriangleCount(mesh: AbstractMesh): number {
  const indices = mesh.getTotalIndices();
  if (indices > 0) return Math.floor(indices / 3);
  return Math.floor(mesh.getTotalVertices() / 3);
}

function isOpaqueCandidate(mesh: AbstractMesh): boolean {
  if (mesh.visibility < 1) return false;
  const material = mesh.material;
  if (!material) return true;
  if (material.alpha < 1) return false;
  try {
    return !material.needAlphaBlendingForMesh(mesh);
  } catch {
    return false;
  }
}

/**
 * 室内大场景硬件遮挡剔除控制器（默认关闭，不写入场景文件）。
 * 仅统计体积达标的不透明遮挡者，并对三角面数达标的不透明网格备份原属性后开启乐观保守遮挡查询；
 * restore()/dispose() 会 100% 还原全部被改写网格的原始遮挡属性。
 */
export class EnvironmentOcclusionCullingController {
  private readonly minOccluderVolumeMeters3: number;
  private readonly minOccludeeTriangles: number;
  private readonly occlusionRetryCount: number;
  private readonly assumeSupported?: boolean;
  private readonly backups = new Map<AbstractMesh, MeshOcclusionBackup>();
  private enabled = false;
  private active = false;
  private occluderCount = 0;
  private occludeeCount = 0;
  private disposed = false;

  constructor(
    private readonly scene: Scene,
    options: EnvironmentOcclusionCullingOptions = {},
  ) {
    this.minOccluderVolumeMeters3 = options.minOccluderVolumeMeters3 ?? 8;
    this.minOccludeeTriangles = options.minOccludeeTriangles ?? 500;
    this.occlusionRetryCount = options.occlusionRetryCount ?? 2;
    this.assumeSupported = options.assumeSupported;
  }

  /** 对指定环境网格集合按门槛启用硬件遮挡查询；引擎不支持时安全降级为 inactive。 */
  activate(meshes: readonly AbstractMesh[]): boolean {
    if (this.disposed || this.scene.isDisposed) return false;
    this.enabled = true;
    this.restore();

    const supported = this.assumeSupported ?? isHardwareOcclusionQuerySupported(this.scene);
    if (!supported) {
      return false;
    }

    let occluderCount = 0;
    let occludeeCount = 0;

    for (const mesh of meshes) {
      if (mesh.isDisposed() || mesh.getTotalVertices() <= 0 || !isOpaqueCandidate(mesh)) continue;
      const volume = computeBoundingBoxVolume(mesh);
      const triangles = computeTriangleCount(mesh);
      if (volume >= this.minOccluderVolumeMeters3) {
        occluderCount += 1;
      }
      if (triangles >= this.minOccludeeTriangles) {
        this.backups.set(mesh, {
          occlusionType: mesh.occlusionType,
          occlusionQueryAlgorithmType: mesh.occlusionQueryAlgorithmType,
          occlusionRetryCount: mesh.occlusionRetryCount,
        });
        mesh.occlusionType = AbstractMesh.OCCLUSION_TYPE_OPTIMISTIC;
        mesh.occlusionQueryAlgorithmType = AbstractMesh.OCCLUSION_ALGORITHM_TYPE_CONSERVATIVE;
        mesh.occlusionRetryCount = this.occlusionRetryCount;
        occludeeCount += 1;
      }
    }

    this.occluderCount = occluderCount;
    this.occludeeCount = occludeeCount;
    this.active = occludeeCount > 0;
    return this.active;
  }

  /** 停用并完整还原所有已改写网格的原始遮挡查询属性。 */
  disable(clearEnabled = true): void {
    if (clearEnabled) this.enabled = false;
    this.restore();
  }

  /** 还原全部网格备份属性并重置统计指标。 */
  restore(): void {
    for (const [mesh, backup] of this.backups) {
      if (!mesh.isDisposed()) {
        mesh.occlusionType = backup.occlusionType;
        mesh.occlusionQueryAlgorithmType = backup.occlusionQueryAlgorithmType;
        mesh.occlusionRetryCount = backup.occlusionRetryCount;
      }
    }
    this.backups.clear();
    this.active = false;
    this.occluderCount = 0;
    this.occludeeCount = 0;
  }

  getMetrics(): Readonly<EnvironmentOcclusionCullingMetrics> {
    return Object.freeze({
      enabled: this.enabled,
      active: this.active,
      occluderCount: this.occluderCount,
      occludeeCount: this.occludeeCount,
    });
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.disable(true);
  }
}
