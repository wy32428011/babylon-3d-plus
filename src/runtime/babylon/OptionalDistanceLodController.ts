import type { Mesh } from '@babylonjs/core/Meshes/mesh.js';
import type { Scene } from '@babylonjs/core/scene.js';

/**
 * 显式 opt-in 远景原生 LOD 级别定义。
 * 必须由调用方提供经人工/产品审核的真实分级网格（或 null 远距隐藏级）；
 * 本控制器绝不内置自动减面，也绝不生成方块/包围盒代理（红线 R3）。
 */
export type OptionalDistanceLodLevelDefinition = {
  distanceMeters: number;
  lodMesh: Mesh | null;
};

export type OptionalDistanceLodRegistration = {
  baseMesh: Mesh;
  levels: readonly OptionalDistanceLodLevelDefinition[];
};

export type OptionalDistanceLodEnableOptions = {
  /**
   * 红线 R3 硬门禁：必须显式传入 `explicitProductOptIn: true`
   * （代表产品审批/用户主动勾选远景 LOD 模式）才允许启用。
   */
  explicitProductOptIn?: boolean;
};

export type OptionalDistanceLodMetrics = {
  enabled: boolean;
  explicitProductOptInGranted: boolean;
  registeredBaseMeshCount: number;
  activeLodBaseMeshCount: number;
  attachedLodLevelCount: number;
  rejectedWithoutOptInCount: number;
  lastRejectionReason: string | null;
  /** 红线 R3 防回归守卫：始终保持为 0，绝不使用方块/低模代理替换。 */
  modelArrayProxyEntityCount: 0;
  autoSimplifiedMeshCount: 0;
};

type ManagedLodRecord = {
  baseMesh: Mesh;
  levels: OptionalDistanceLodLevelDefinition[];
  attached: boolean;
};

const REJECT_WITHOUT_OPT_IN_REASON =
  '拒绝启用远景 LOD：根据 2026-07-25 全保真产品契约（红线 R3），必须显式传入 { explicitProductOptIn: true } 才允许挂载原生 addLODLevel。';

function isMeshAlive(mesh: Mesh | null | undefined): mesh is Mesh {
  return Boolean(mesh && typeof mesh.isDisposed === 'function' && !mesh.isDisposed());
}

/**
 * P2-6B：默认严格关闭、仅在显式产品 opt-in 时启用的远景原生 LOD 控制器。
 *
 * 设计红线（R3 / R5 / R6）：
 * 1. 默认关闭，且配置绝不写入 `.scene.json`；
 * 2. 启用时必须同时满足 `enabled === true` 与 `explicitProductOptIn === true`，
 *    否则明确拒绝并在 `getMetrics()` 中累计 `rejectedWithoutOptInCount`；
 * 3. 只调用 Babylon 原生 `baseMesh.addLODLevel` / `removeLODLevel`，
 *    绝不执行自动减面、绝不创建方块代理、绝不销毁调用方传入的网格资产；
 * 4. 停用或 `dispose()` 时 100% 无损移除所有已挂载 LOD 级别，恢复原模型渲染。
 */
export class OptionalDistanceLodController {
  private readonly scene?: Scene;
  private readonly managedByBaseMesh = new Map<Mesh, ManagedLodRecord>();
  private readonly ownerByLodMesh = new Map<Mesh, Mesh>();
  private enabled = false;
  private explicitProductOptInGranted = false;
  private rejectedWithoutOptInCount = 0;
  private lastRejectionReason: string | null = null;
  private disposed = false;

  constructor(scene?: Scene) {
    this.scene = scene;
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  /**
   * 开关远景原生 LOD 控制器。
   * 开启时必须显式提供 `{ explicitProductOptIn: true }`，否则拒绝开启并返回 `false`。
   */
  setEnabled(enabled: boolean, options?: OptionalDistanceLodEnableOptions): boolean {
    if (this.disposed) return false;

    if (!enabled) {
      this.detachAllLevels();
      this.enabled = false;
      this.explicitProductOptInGranted = false;
      return true;
    }

    if (options?.explicitProductOptIn !== true) {
      this.rejectedWithoutOptInCount += 1;
      this.lastRejectionReason = REJECT_WITHOUT_OPT_IN_REASON;
      return false;
    }

    this.explicitProductOptInGranted = true;
    this.lastRejectionReason = null;
    if (!this.enabled) {
      this.enabled = true;
      this.attachAllLevels();
    }
    return true;
  }

  /**
   * 注册一组调用方显式审核通过的原生 LOD 级别。
   * 控制器未启用时只登记不挂载；启用后立刻挂载。重复注册同一 `baseMesh` 会先无损清理旧配置。
   */
  registerMeshLod(registration: OptionalDistanceLodRegistration): boolean {
    if (this.disposed) return false;
    const { baseMesh, levels } = registration;
    if (
      !isMeshAlive(baseMesh)
      || typeof baseMesh.addLODLevel !== 'function'
      || typeof baseMesh.removeLODLevel !== 'function'
    ) {
      return false;
    }
    if (this.scene && baseMesh.getScene?.() && baseMesh.getScene() !== this.scene) {
      return false;
    }
    if (!Array.isArray(levels) || levels.length === 0) {
      return false;
    }

    const seenDistances = new Set<number>();
    const seenLodMeshes = new Set<Mesh>();
    let hasNullLevel = false;
    const normalizedLevels: OptionalDistanceLodLevelDefinition[] = [];

    for (const level of levels) {
      if (
        !level
        || typeof level.distanceMeters !== 'number'
        || !Number.isFinite(level.distanceMeters)
        || level.distanceMeters <= 0
      ) {
        return false;
      }
      if (seenDistances.has(level.distanceMeters)) {
        return false;
      }
      seenDistances.add(level.distanceMeters);

      const lodMesh = level.lodMesh ?? null;
      if (lodMesh === null) {
        if (hasNullLevel) return false;
        hasNullLevel = true;
      } else {
        if (
          lodMesh === baseMesh
          || !isMeshAlive(lodMesh)
          || seenLodMeshes.has(lodMesh)
        ) {
          return false;
        }
        const existingOwner = this.ownerByLodMesh.get(lodMesh);
        if (existingOwner && existingOwner !== baseMesh) {
          return false;
        }
        seenLodMeshes.add(lodMesh);
      }

      normalizedLevels.push({
        distanceMeters: level.distanceMeters,
        lodMesh,
      });
    }

    normalizedLevels.sort((left, right) => left.distanceMeters - right.distanceMeters);

    if (this.managedByBaseMesh.has(baseMesh)) {
      this.unregisterMeshLod(baseMesh);
    }

    const record: ManagedLodRecord = {
      baseMesh,
      levels: normalizedLevels,
      attached: false,
    };
    this.managedByBaseMesh.set(baseMesh, record);
    for (const level of normalizedLevels) {
      if (level.lodMesh) {
        this.ownerByLodMesh.set(level.lodMesh, baseMesh);
      }
    }

    if (this.enabled) {
      this.attachRecord(record);
    }
    return true;
  }

  /** 注销单个基础网格的 LOD 注册，若已挂载则 100% 无损恢复原网格渲染。 */
  unregisterMeshLod(baseMesh: Mesh): boolean {
    const record = this.managedByBaseMesh.get(baseMesh);
    if (!record) return false;
    this.detachRecord(record);
    for (const level of record.levels) {
      if (level.lodMesh && this.ownerByLodMesh.get(level.lodMesh) === baseMesh) {
        this.ownerByLodMesh.delete(level.lodMesh);
      }
    }
    this.managedByBaseMesh.delete(baseMesh);
    return true;
  }

  getMetrics(): OptionalDistanceLodMetrics {
    let activeLodBaseMeshCount = 0;
    let attachedLodLevelCount = 0;
    for (const record of this.managedByBaseMesh.values()) {
      if (record.attached && isMeshAlive(record.baseMesh)) {
        activeLodBaseMeshCount += 1;
        attachedLodLevelCount += record.levels.length;
      }
    }
    return {
      enabled: this.enabled,
      explicitProductOptInGranted: this.explicitProductOptInGranted,
      registeredBaseMeshCount: this.managedByBaseMesh.size,
      activeLodBaseMeshCount,
      attachedLodLevelCount,
      rejectedWithoutOptInCount: this.rejectedWithoutOptInCount,
      lastRejectionReason: this.lastRejectionReason,
      modelArrayProxyEntityCount: 0,
      autoSimplifiedMeshCount: 0,
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.detachAllLevels();
    this.managedByBaseMesh.clear();
    this.ownerByLodMesh.clear();
    this.enabled = false;
    this.explicitProductOptInGranted = false;
    this.disposed = true;
  }

  private attachAllLevels(): void {
    for (const record of this.managedByBaseMesh.values()) {
      this.attachRecord(record);
    }
  }

  private detachAllLevels(): void {
    for (const record of this.managedByBaseMesh.values()) {
      this.detachRecord(record);
    }
  }

  private attachRecord(record: ManagedLodRecord): void {
    if (record.attached || !isMeshAlive(record.baseMesh)) return;
    let attachedAny = false;
    for (const level of record.levels) {
      if (level.lodMesh !== null && !isMeshAlive(level.lodMesh)) continue;
      record.baseMesh.addLODLevel(level.distanceMeters, level.lodMesh);
      attachedAny = true;
    }
    record.attached = attachedAny;
  }

  private detachRecord(record: ManagedLodRecord): void {
    if (!record.attached) return;
    if (isMeshAlive(record.baseMesh)) {
      for (const level of record.levels) {
        record.baseMesh.removeLODLevel(level.lodMesh);
        // 防御 Babylon Mesh.removeLODLevel 在 splice 后可能遗漏连续同引用的边界情况。
        if (
          level.lodMesh === null
          && typeof record.baseMesh.getLODLevelAtDistance === 'function'
          && record.baseMesh.getLODLevelAtDistance(level.distanceMeters) === null
        ) {
          const remaining = record.baseMesh.getLODLevels?.() ?? [];
          if (remaining.some((item) => item.mesh === null && item.distanceOrScreenCoverage === level.distanceMeters)) {
            record.baseMesh.removeLODLevel(null);
          }
        }
      }
    }
    record.attached = false;
  }
}
