import { SmartArray } from '@babylonjs/core/Misc/smartArray.js';
import type { AbstractMesh } from '@babylonjs/core/Meshes/abstractMesh.js';
import type { Camera } from '@babylonjs/core/Cameras/camera.js';
import type { Plane } from '@babylonjs/core/Maths/math.plane.js';
import type { Observer } from '@babylonjs/core/Misc/observable.js';
import type { ISmartArrayLike } from '@babylonjs/core/Misc/smartArray.js';
import type { Scene } from '@babylonjs/core/scene.js';

export type SpatialVec3Tuple = readonly [number, number, number];

export interface SpatialZoneDefinition {
  readonly id: string;
  readonly boundsMin: SpatialVec3Tuple;
  readonly boundsMax: SpatialVec3Tuple;
  readonly alwaysVisibleZoneIds?: readonly string[];
}

export interface SpatialPortalDefinition {
  readonly id: string;
  readonly fromZoneId: string;
  readonly toZoneId: string;
  readonly boundsMin: SpatialVec3Tuple;
  readonly boundsMax: SpatialVec3Tuple;
  readonly open?: boolean;
  /** 默认为 true（双向门洞）；设为 false 时仅 fromZoneId -> toZoneId 单向连通。 */
  readonly bidirectional?: boolean;
}

export interface SpatialGrid2DAndPvsOptions {
  /** 2D 均匀空间网格单元边长（米），默认 24m。 */
  readonly cellSizeMeters?: number;
  /** 相机平移缓存阈值（米），小于等于该阈值且视角/区域未变时复用上帧候选集，默认 0.5m。 */
  readonly cameraMoveThresholdMeters?: number;
  /** 相机旋转缓存阈值（弧度），默认 0.02rad。 */
  readonly cameraAngleThresholdRad?: number;
  /** 门洞 PVS 有界 BFS 最大深度，默认 2。 */
  readonly maxPortalDepth?: number;
  /** 预分配候选 SmartArray 初始容量，默认 256。 */
  readonly initialCandidateCapacity?: number;
  /** 是否自动保守放行场景中未显式注册的全局网格（如天空盒、辅助线），默认 true。 */
  readonly trackUntrackedSceneMeshes?: boolean;
}

export interface SpatialGrid2DAndPvsMetrics {
  readonly enabled: boolean;
  readonly active: boolean;
  readonly cellSizeMeters: number;
  readonly totalCellCount: number;
  readonly staticMeshCount: number;
  readonly dynamicMeshCount: number;
  readonly untrackedMeshCount: number;
  readonly totalZoneCount: number;
  readonly visibleZoneCount: number;
  readonly currentZoneId: string | null;
  readonly culledZoneCount: number;
  readonly candidateMeshCount: number;
  readonly cacheHitCount: number;
  readonly evaluationCount: number;
  readonly lastQueryCulledStaticMeshCount: number;
}

interface StaticMeshEntry {
  readonly mesh: AbstractMesh;
  zoneId: string | null;
  zoneIndex: number;
  minX: number;
  minY: number;
  minZ: number;
  maxX: number;
  maxY: number;
  maxZ: number;
  hasValidBounds: boolean;
  alwaysVisibleInFrustumPass: boolean;
  stamp: number;
}

interface DynamicMeshEntry {
  readonly mesh: AbstractMesh;
  zoneId: string | null;
  zoneIndex: number;
}

interface GridCell {
  readonly cx: number;
  readonly cz: number;
  readonly minX: number;
  readonly maxX: number;
  readonly minZ: number;
  readonly maxZ: number;
  minY: number;
  maxY: number;
  /** 若格内全部静态网格同属某已注册区域，则为该区域索引，否则为 -1（混合或含全局）。 */
  uniformZoneIndex: number;
  readonly entries: StaticMeshEntry[];
}

interface CompiledZone {
  readonly id: string;
  readonly index: number;
  readonly minX: number;
  readonly minY: number;
  readonly minZ: number;
  readonly maxX: number;
  readonly maxY: number;
  readonly maxZ: number;
  alwaysVisibleIndices: Int32Array;
  outgoingPortalIndices: Int32Array;
}

interface CompiledPortal {
  readonly id: string;
  readonly fromZoneIndex: number;
  readonly toZoneIndex: number;
  readonly minX: number;
  readonly minY: number;
  readonly minZ: number;
  readonly maxX: number;
  readonly maxY: number;
  readonly maxZ: number;
  readonly bidirectional: boolean;
  open: boolean;
}

const DEFAULT_CELL_SIZE_METERS = 24;
const DEFAULT_CAMERA_MOVE_THRESHOLD_METERS = 0.5;
const DEFAULT_CAMERA_ANGLE_THRESHOLD_RAD = 0.02;
const DEFAULT_MAX_PORTAL_DEPTH = 2;
const DEFAULT_INITIAL_CANDIDATE_CAPACITY = 256;
/** 单网格超过该格子覆盖数时走全局大网格通道，避免巨型地面铺满数百格。 */
const MAX_CELLS_PER_STATIC_MESH = 64;
const STAMP_RESET_LIMIT = 2_000_000_000;
const PROJECTION_DIFF_EPSILON = 1e-5;
const ZERO_ANGLE_COS_EPSILON = 1 - 1e-12;

function isFiniteBounds(min: SpatialVec3Tuple, max: SpatialVec3Tuple): boolean {
  return (
    Number.isFinite(min[0])
    && Number.isFinite(min[1])
    && Number.isFinite(min[2])
    && Number.isFinite(max[0])
    && Number.isFinite(max[1])
    && Number.isFinite(max[2])
  );
}

function normalizeZoneId(zoneId?: string | null): string | null {
  return typeof zoneId === 'string' && zoneId.length > 0 ? zoneId : null;
}

/**
 * 零分配 AABB 与视锥平面相交检测（Positive-Vertex 法，数学等价于 8 顶点 IsInFrustum）。
 * 支持保守外扩容差 padding，以及可选将 Near 平面（planes[0]）退回相机眼睛位置，防止贴近门洞时闪黑穿帮。
 */
function isAabbInFrustumConservative(
  minX: number,
  minY: number,
  minZ: number,
  maxX: number,
  maxY: number,
  maxZ: number,
  planes: readonly Plane[],
  camX: number,
  camY: number,
  camZ: number,
  moveMargin: number,
  sinAngleMargin: number,
  relaxNearPlaneToCameraEye: boolean,
): boolean {
  let padding = moveMargin;
  if (sinAngleMargin > 0) {
    const cx = (minX + maxX) * 0.5;
    const cy = (minY + maxY) * 0.5;
    const cz = (minZ + maxZ) * 0.5;
    const hx = (maxX - minX) * 0.5;
    const hy = (maxY - minY) * 0.5;
    const hz = (maxZ - minZ) * 0.5;
    const distToCenter = Math.hypot(cx - camX, cy - camY, cz - camZ);
    const halfDiag = Math.hypot(hx, hy, hz);
    padding += (distToCenter + halfDiag) * sinAngleMargin;
  }

  const planeCount = planes.length < 6 ? planes.length : 6;
  for (let i = 0; i < planeCount; i += 1) {
    const plane = planes[i];
    const nx = plane.normal.x;
    const ny = plane.normal.y;
    const nz = plane.normal.z;
    let d = plane.d;
    if (relaxNearPlaneToCameraEye && i === 0) {
      const eyeD = -(nx * camX + ny * camY + nz * camZ);
      if (eyeD > d) {
        d = eyeD;
      }
    }
    const px = nx >= 0 ? maxX : minX;
    const py = ny >= 0 ? maxY : minY;
    const pz = nz >= 0 ? maxZ : minZ;
    if (nx * px + ny * py + nz * pz + d < -padding) {
      return false;
    }
  }
  return true;
}

/**
 * P2-1：面向扁平长条型大厂房的 2D 均匀空间网格（XZ）与车间区域 PVS/Portal 可见性剔除控制器。
 *
 * 设计约束：
 * - 默认关闭、不写入 .scene.json，按需动态加载；
 * - 稳态热路径复用预分配 SmartArray 与帧级整型 stamp，零临时数组/Set 分配；
 * - 严守红线 R3：相机处于所有已注册区域之外（鸟瞰）或门洞在视锥内时 100% 保守放行所有可见网格；
 * - 停用或 dispose() 时 100% 精确恢复原 scene.getActiveMeshCandidates 回调并清理全部监听。
 */
export class SpatialGrid2DAndPvsController {
  private readonly scene: Scene;
  private readonly cellSizeMeters: number;
  private readonly invCellSize: number;
  private readonly cameraMoveThresholdMeters: number;
  private readonly cameraMoveThresholdSq: number;
  private readonly cameraAngleThresholdRad: number;
  private readonly cosAngleThreshold: number;
  private readonly sinAngleMargin: number;
  private readonly maxPortalDepth: number;
  private readonly trackUntrackedSceneMeshes: boolean;

  private readonly staticEntries: StaticMeshEntry[] = [];
  private readonly staticEntryByMesh = new Map<AbstractMesh, StaticMeshEntry>();
  private readonly dynamicEntries: DynamicMeshEntry[] = [];
  private readonly dynamicEntryByMesh = new Map<AbstractMesh, DynamicMeshEntry>();
  private readonly untrackedSceneMeshes: AbstractMesh[] = [];
  private readonly untrackedMeshSet = new Set<AbstractMesh>();

  private readonly cells: GridCell[] = [];
  private readonly globalStaticFallbackEntries: StaticMeshEntry[] = [];

  private compiledZones: CompiledZone[] = [];
  private compiledPortals: CompiledPortal[] = [];
  private readonly zoneIdToIndex = new Map<string, number>();
  private readonly portalIdToIndex = new Map<string, number>();
  private zoneVisibleStamps = new Int32Array(0);
  private bfsQueueZoneIndex = new Int32Array(0);
  private bfsQueueDepth = new Int32Array(0);
  private cameraHitZoneIndices = new Int32Array(0);

  private readonly candidateBuffer: SmartArray<AbstractMesh>;
  private readonly staticStampResetEntriesRef: StaticMeshEntry[];

  private enabled = false;
  private active = false;
  private disposed = false;
  private indexDirty = true;
  private cacheDirty = true;
  private hasCachedResult = false;
  private queryStamp = 0;
  private pvsStamp = 0;

  private lastKnownSceneMeshCount = -1;
  private cachedCamera: Camera | null = null;
  private cachedCamX = 0;
  private cachedCamY = 0;
  private cachedCamZ = 0;
  private cachedForwardX = 0;
  private cachedForwardY = 0;
  private cachedForwardZ = 1;
  private cachedUpX = 0;
  private cachedUpY = 1;
  private cachedUpZ = 0;
  private cachedProj0 = 0;
  private cachedProj5 = 0;
  private cachedProj10 = 0;
  private cachedProj14 = 0;
  private cachedPlane0Nx = 0;
  private cachedPlane0Ny = 0;
  private cachedPlane0Nz = 0;
  private cachedPlane2Nx = 0;
  private cachedPlane2Ny = 0;
  private cachedPlane2Nz = 0;
  private cachedCameraZoneHash = 0;
  private cachedCameraZoneCount = -1;
  private scratchCameraZoneHash = 0;

  private currentZoneId: string | null = null;
  private visibleZoneCount = 0;
  private culledZoneCount = 0;
  private cacheHitCount = 0;
  private evaluationCount = 0;
  private lastQueryCulledStaticMeshCount = 0;

  private meshAddedObserver: Observer<AbstractMesh> | null = null;
  private meshRemovedObserver: Observer<AbstractMesh> | null = null;
  private originalGetActiveMeshCandidates: Scene['getActiveMeshCandidates'] | null = null;
  private installedCandidateOverride: Scene['getActiveMeshCandidates'] | null = null;

  constructor(scene: Scene, options: SpatialGrid2DAndPvsOptions = {}) {
    this.scene = scene;

    const rawCellSize = options.cellSizeMeters ?? DEFAULT_CELL_SIZE_METERS;
    this.cellSizeMeters =
      Number.isFinite(rawCellSize) && rawCellSize > 0 ? rawCellSize : DEFAULT_CELL_SIZE_METERS;
    this.invCellSize = 1 / this.cellSizeMeters;

    const rawMoveThreshold =
      options.cameraMoveThresholdMeters ?? DEFAULT_CAMERA_MOVE_THRESHOLD_METERS;
    this.cameraMoveThresholdMeters =
      Number.isFinite(rawMoveThreshold) && rawMoveThreshold >= 0
        ? rawMoveThreshold
        : DEFAULT_CAMERA_MOVE_THRESHOLD_METERS;
    this.cameraMoveThresholdSq = this.cameraMoveThresholdMeters * this.cameraMoveThresholdMeters;

    const rawAngleThreshold =
      options.cameraAngleThresholdRad ?? DEFAULT_CAMERA_ANGLE_THRESHOLD_RAD;
    this.cameraAngleThresholdRad =
      Number.isFinite(rawAngleThreshold) && rawAngleThreshold >= 0
        ? Math.min(rawAngleThreshold, Math.PI * 0.5)
        : DEFAULT_CAMERA_ANGLE_THRESHOLD_RAD;
    this.cosAngleThreshold =
      this.cameraAngleThresholdRad === 0
        ? ZERO_ANGLE_COS_EPSILON
        : Math.cos(this.cameraAngleThresholdRad);
    this.sinAngleMargin =
      this.cameraAngleThresholdRad === 0 ? 0 : Math.sin(this.cameraAngleThresholdRad);

    const rawMaxDepth = options.maxPortalDepth ?? DEFAULT_MAX_PORTAL_DEPTH;
    this.maxPortalDepth =
      Number.isFinite(rawMaxDepth) && rawMaxDepth >= 0
        ? Math.floor(rawMaxDepth)
        : DEFAULT_MAX_PORTAL_DEPTH;

    const rawCapacity = options.initialCandidateCapacity ?? DEFAULT_INITIAL_CANDIDATE_CAPACITY;
    const capacity =
      Number.isFinite(rawCapacity) && rawCapacity >= 16
        ? Math.floor(rawCapacity)
        : DEFAULT_INITIAL_CANDIDATE_CAPACITY;

    this.trackUntrackedSceneMeshes = options.trackUntrackedSceneMeshes !== false;
    this.candidateBuffer = new SmartArray<AbstractMesh>(capacity);
    this.staticStampResetEntriesRef = this.staticEntries;
  }

  /** 启用或停用控制器；默认关闭，停用时 100% 恢复场景原 getActiveMeshCandidates 回调。 */
  setEnabled(enabled: boolean): boolean {
    if (this.disposed || this.scene.isDisposed) {
      return false;
    }
    const nextEnabled = Boolean(enabled);
    if (nextEnabled === this.enabled) {
      return this.enabled;
    }
    if (!nextEnabled) {
      this.detachHooks();
      this.enabled = false;
      return false;
    }

    this.enabled = true;
    this.attachHooks();
    if (this.indexDirty) {
      this.rebuildIndex();
    }
    this.invalidateCache();
    return this.active;
  }

  isEnabled(): boolean {
    return this.enabled && this.active && !this.disposed;
  }

  /** 注册静态环境或静态/半静态业务设备网格到 2D 空间网格；重复注册将更新其所属区域。 */
  registerStaticMesh(mesh: AbstractMesh, zoneId?: string | null): void {
    if (this.disposed || !mesh || mesh.isDisposed()) {
      return;
    }
    const normalizedZoneId = normalizeZoneId(zoneId);
    const zoneIndex = this.resolveZoneIndex(normalizedZoneId);

    // 若原先在动态列表中，平滑迁移至静态表，避免重复输出。
    if (this.dynamicEntryByMesh.has(mesh)) {
      this.removeFromDynamicEntries(mesh);
    }
    this.removeFromUntrackedMeshes(mesh);

    const existing = this.staticEntryByMesh.get(mesh);
    if (existing) {
      if (existing.zoneId !== normalizedZoneId || existing.zoneIndex !== zoneIndex) {
        existing.zoneId = normalizedZoneId;
        existing.zoneIndex = zoneIndex;
        this.indexDirty = true;
        this.invalidateCache();
      }
      return;
    }

    const entry: StaticMeshEntry = {
      mesh,
      zoneId: normalizedZoneId,
      zoneIndex,
      minX: 0,
      minY: 0,
      minZ: 0,
      maxX: 0,
      maxY: 0,
      maxZ: 0,
      hasValidBounds: false,
      alwaysVisibleInFrustumPass: false,
      stamp: 0,
    };
    this.staticEntries.push(entry);
    this.staticEntryByMesh.set(mesh, entry);
    this.indexDirty = true;
    this.invalidateCache();
  }

  /** 注册动态网格（如 AGV、小车、机械臂）；不绑定 zoneId 时始终保守放行，不被静态格子错杀。 */
  registerDynamicMesh(mesh: AbstractMesh, zoneId?: string | null): void {
    if (this.disposed || !mesh || mesh.isDisposed()) {
      return;
    }
    const normalizedZoneId = normalizeZoneId(zoneId);
    const zoneIndex = this.resolveZoneIndex(normalizedZoneId);

    if (this.staticEntryByMesh.has(mesh)) {
      this.removeFromStaticEntries(mesh);
      this.indexDirty = true;
    }
    this.removeFromUntrackedMeshes(mesh);

    const existing = this.dynamicEntryByMesh.get(mesh);
    if (existing) {
      if (existing.zoneId !== normalizedZoneId || existing.zoneIndex !== zoneIndex) {
        existing.zoneId = normalizedZoneId;
        existing.zoneIndex = zoneIndex;
        this.invalidateCache();
      }
      return;
    }

    const entry: DynamicMeshEntry = {
      mesh,
      zoneId: normalizedZoneId,
      zoneIndex,
    };
    this.dynamicEntries.push(entry);
    this.dynamicEntryByMesh.set(mesh, entry);
    this.invalidateCache();
  }

  /** 从静态或动态管理列表移除指定网格；若该网格仍在场景中且未销毁，将按未纳管全局网格保守放行。 */
  unregisterMesh(mesh: AbstractMesh): boolean {
    if (this.disposed || !mesh) {
      return false;
    }
    let removed = false;
    if (this.removeFromStaticEntries(mesh)) {
      this.indexDirty = true;
      removed = true;
    }
    if (this.removeFromDynamicEntries(mesh)) {
      removed = true;
    }
    if (removed) {
      if (
        this.active
        && this.trackUntrackedSceneMeshes
        && !mesh.isDisposed()
        && this.scene.meshes.includes(mesh)
      ) {
        this.addToUntrackedMeshes(mesh);
      }
      this.invalidateCache();
    }
    return removed;
  }

  /** 声明式配置车间/楼层区域与门洞 Portal 图，并自动重绑定已注册网格的区域下标。 */
  setZonesAndPortals(
    zones: readonly SpatialZoneDefinition[],
    portals: readonly SpatialPortalDefinition[],
  ): void {
    if (this.disposed) {
      return;
    }

    this.zoneIdToIndex.clear();
    this.portalIdToIndex.clear();

    const compiledZones: CompiledZone[] = [];
    const rawAlwaysVisible: Array<readonly string[] | undefined> = [];
    for (let i = 0; i < zones.length; i += 1) {
      const z = zones[i];
      if (!z || typeof z.id !== 'string' || z.id.length === 0) continue;
      if (this.zoneIdToIndex.has(z.id)) continue;
      if (!isFiniteBounds(z.boundsMin, z.boundsMax)) continue;

      const index = compiledZones.length;
      this.zoneIdToIndex.set(z.id, index);
      compiledZones.push({
        id: z.id,
        index,
        minX: Math.min(z.boundsMin[0], z.boundsMax[0]),
        minY: Math.min(z.boundsMin[1], z.boundsMax[1]),
        minZ: Math.min(z.boundsMin[2], z.boundsMax[2]),
        maxX: Math.max(z.boundsMin[0], z.boundsMax[0]),
        maxY: Math.max(z.boundsMin[1], z.boundsMax[1]),
        maxZ: Math.max(z.boundsMin[2], z.boundsMax[2]),
        alwaysVisibleIndices: new Int32Array(0),
        outgoingPortalIndices: new Int32Array(0),
      });
      rawAlwaysVisible.push(z.alwaysVisibleZoneIds);
    }

    for (let i = 0; i < compiledZones.length; i += 1) {
      const ids = rawAlwaysVisible[i];
      if (!ids || ids.length === 0) continue;
      const resolved: number[] = [];
      for (let j = 0; j < ids.length; j += 1) {
        const targetIndex = this.zoneIdToIndex.get(ids[j]);
        if (targetIndex !== undefined && targetIndex !== i && !resolved.includes(targetIndex)) {
          resolved.push(targetIndex);
        }
      }
      compiledZones[i].alwaysVisibleIndices = Int32Array.from(resolved);
    }

    const outgoingBuckets: number[][] = Array.from({ length: compiledZones.length }, () => []);
    const compiledPortals: CompiledPortal[] = [];

    for (let i = 0; i < portals.length; i += 1) {
      const p = portals[i];
      if (!p || typeof p.id !== 'string' || p.id.length === 0) continue;
      if (this.portalIdToIndex.has(p.id)) continue;
      if (!isFiniteBounds(p.boundsMin, p.boundsMax)) continue;
      const fromIndex = this.zoneIdToIndex.get(p.fromZoneId);
      const toIndex = this.zoneIdToIndex.get(p.toZoneId);
      if (fromIndex === undefined || toIndex === undefined || fromIndex === toIndex) continue;

      const portalIndex = compiledPortals.length;
      const bidirectional = p.bidirectional !== false;
      this.portalIdToIndex.set(p.id, portalIndex);
      compiledPortals.push({
        id: p.id,
        fromZoneIndex: fromIndex,
        toZoneIndex: toIndex,
        minX: Math.min(p.boundsMin[0], p.boundsMax[0]),
        minY: Math.min(p.boundsMin[1], p.boundsMax[1]),
        minZ: Math.min(p.boundsMin[2], p.boundsMax[2]),
        maxX: Math.max(p.boundsMin[0], p.boundsMax[0]),
        maxY: Math.max(p.boundsMin[1], p.boundsMax[1]),
        maxZ: Math.max(p.boundsMin[2], p.boundsMax[2]),
        bidirectional,
        open: p.open !== false,
      });

      outgoingBuckets[fromIndex].push(portalIndex);
      if (bidirectional) {
        outgoingBuckets[toIndex].push(portalIndex);
      }
    }

    for (let i = 0; i < compiledZones.length; i += 1) {
      compiledZones[i].outgoingPortalIndices = Int32Array.from(outgoingBuckets[i]);
    }

    this.compiledZones = compiledZones;
    this.compiledPortals = compiledPortals;

    const zoneCount = compiledZones.length;
    this.zoneVisibleStamps = new Int32Array(zoneCount);
    this.bfsQueueZoneIndex = new Int32Array(zoneCount);
    this.bfsQueueDepth = new Int32Array(zoneCount);
    this.cameraHitZoneIndices = new Int32Array(zoneCount);
    this.pvsStamp = 0;

    // 重绑定已注册静态与动态网格的 zoneIndex
    for (let i = 0; i < this.staticEntries.length; i += 1) {
      const entry = this.staticEntries[i];
      entry.zoneIndex = this.resolveZoneIndex(entry.zoneId);
    }
    for (let i = 0; i < this.dynamicEntries.length; i += 1) {
      const entry = this.dynamicEntries[i];
      entry.zoneIndex = this.resolveZoneIndex(entry.zoneId);
    }

    this.currentZoneId = null;
    this.visibleZoneCount = zoneCount;
    this.culledZoneCount = 0;
    this.indexDirty = true;
    this.invalidateCache();
  }

  /** 运行期按 ID 动态切换门洞开关状态（例如工厂电动卷帘门/防火门），零重建区域图。 */
  setPortalOpen(portalId: string, open: boolean): boolean {
    if (this.disposed) {
      return false;
    }
    const index = this.portalIdToIndex.get(portalId);
    if (index === undefined) {
      return false;
    }
    const portal = this.compiledPortals[index];
    const nextOpen = Boolean(open);
    if (portal.open !== nextOpen) {
      portal.open = nextOpen;
      this.invalidateCache();
    }
    return true;
  }

  /** 重建 2D 均匀空间网格（按世界 AABB XZ 投影分格，并紧包各格 Y 范围与单区短路标签）。 */
  rebuildIndex(): void {
    if (this.disposed) {
      return;
    }

    // 顺手清理已销毁静态网格
    for (let i = this.staticEntries.length - 1; i >= 0; i -= 1) {
      const entry = this.staticEntries[i];
      if (entry.mesh.isDisposed()) {
        this.staticEntryByMesh.delete(entry.mesh);
        this.staticEntries.splice(i, 1);
      }
    }

    this.cells.length = 0;
    this.globalStaticFallbackEntries.length = 0;

    const cellMap = new Map<string, GridCell>();
    const cellSize = this.cellSizeMeters;
    const invCellSize = this.invCellSize;

    for (let i = 0; i < this.staticEntries.length; i += 1) {
      const entry = this.staticEntries[i];
      const mesh = entry.mesh;

      if (!mesh.isWorldMatrixFrozen) {
        mesh.computeWorldMatrix();
      }
      const box = mesh.getBoundingInfo()?.boundingBox;
      const minW = box?.minimumWorld;
      const maxW = box?.maximumWorld;
      const valid = Boolean(
        minW
        && maxW
        && Number.isFinite(minW.x)
        && Number.isFinite(minW.y)
        && Number.isFinite(minW.z)
        && Number.isFinite(maxW.x)
        && Number.isFinite(maxW.y)
        && Number.isFinite(maxW.z),
      );

      if (!valid || !minW || !maxW) {
        entry.hasValidBounds = false;
        entry.alwaysVisibleInFrustumPass = true;
        this.globalStaticFallbackEntries.push(entry);
        continue;
      }

      const minX = Math.min(minW.x, maxW.x);
      const minY = Math.min(minW.y, maxW.y);
      const minZ = Math.min(minW.z, maxW.z);
      const maxX = Math.max(minW.x, maxW.x);
      const maxY = Math.max(minW.y, maxW.y);
      const maxZ = Math.max(minW.z, maxW.z);

      entry.minX = minX;
      entry.minY = minY;
      entry.minZ = minZ;
      entry.maxX = maxX;
      entry.maxY = maxY;
      entry.maxZ = maxZ;
      entry.hasValidBounds = true;
      entry.alwaysVisibleInFrustumPass = Boolean(mesh.alwaysSelectAsActiveMesh);

      if (entry.alwaysVisibleInFrustumPass) {
        this.globalStaticFallbackEntries.push(entry);
        continue;
      }

      const cx0 = Math.floor(minX * invCellSize);
      const cx1 = Math.floor(maxX * invCellSize);
      const cz0 = Math.floor(minZ * invCellSize);
      const cz1 = Math.floor(maxZ * invCellSize);
      const spanX = cx1 - cx0 + 1;
      const spanZ = cz1 - cz0 + 1;

      if (
        !Number.isFinite(spanX)
        || !Number.isFinite(spanZ)
        || spanX <= 0
        || spanZ <= 0
        || spanX * spanZ > MAX_CELLS_PER_STATIC_MESH
      ) {
        this.globalStaticFallbackEntries.push(entry);
        continue;
      }

      for (let cx = cx0; cx <= cx1; cx += 1) {
        for (let cz = cz0; cz <= cz1; cz += 1) {
          const key = `${cx},${cz}`;
          let cell = cellMap.get(key);
          if (!cell) {
            cell = {
              cx,
              cz,
              minX: cx * cellSize,
              maxX: (cx + 1) * cellSize,
              minZ: cz * cellSize,
              maxZ: (cz + 1) * cellSize,
              minY,
              maxY,
              uniformZoneIndex: entry.zoneIndex,
              entries: [entry],
            };
            cellMap.set(key, cell);
            this.cells.push(cell);
          } else {
            cell.entries.push(entry);
            if (minY < cell.minY) cell.minY = minY;
            if (maxY > cell.maxY) cell.maxY = maxY;
            if (cell.uniformZoneIndex !== entry.zoneIndex) {
              cell.uniformZoneIndex = -1;
            }
          }
        }
      }
    }

    this.indexDirty = false;
    this.invalidateCache();
  }

  getMetrics(): Readonly<SpatialGrid2DAndPvsMetrics> {
    return Object.freeze({
      enabled: this.enabled,
      active: this.active,
      cellSizeMeters: this.cellSizeMeters,
      totalCellCount: this.cells.length,
      staticMeshCount: this.staticEntries.length,
      dynamicMeshCount: this.dynamicEntries.length,
      untrackedMeshCount: this.untrackedSceneMeshes.length,
      totalZoneCount: this.compiledZones.length,
      visibleZoneCount: this.visibleZoneCount,
      currentZoneId: this.currentZoneId,
      culledZoneCount: this.culledZoneCount,
      candidateMeshCount: this.hasCachedResult ? this.candidateBuffer.length : 0,
      cacheHitCount: this.cacheHitCount,
      evaluationCount: this.evaluationCount,
      lastQueryCulledStaticMeshCount: this.lastQueryCulledStaticMeshCount,
    });
  }

  /** 彻底释放控制器、恢复原场景回调并清空内部数据结构。 */
  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.detachHooks();
    this.enabled = false;

    this.staticEntries.length = 0;
    this.staticEntryByMesh.clear();
    this.dynamicEntries.length = 0;
    this.dynamicEntryByMesh.clear();
    this.untrackedSceneMeshes.length = 0;
    this.untrackedMeshSet.clear();
    this.cells.length = 0;
    this.globalStaticFallbackEntries.length = 0;
    this.compiledZones = [];
    this.compiledPortals = [];
    this.zoneIdToIndex.clear();
    this.portalIdToIndex.clear();
    this.zoneVisibleStamps = new Int32Array(0);
    this.bfsQueueZoneIndex = new Int32Array(0);
    this.bfsQueueDepth = new Int32Array(0);
    this.cameraHitZoneIndices = new Int32Array(0);
    this.candidateBuffer.dispose();
    this.currentZoneId = null;
    this.visibleZoneCount = 0;
    this.culledZoneCount = 0;
    this.lastQueryCulledStaticMeshCount = 0;
  }

  private resolveZoneIndex(zoneId: string | null): number {
    if (!zoneId) return -1;
    const index = this.zoneIdToIndex.get(zoneId);
    return index === undefined ? -1 : index;
  }

  private removeFromStaticEntries(mesh: AbstractMesh): boolean {
    const existing = this.staticEntryByMesh.get(mesh);
    if (!existing) return false;
    this.staticEntryByMesh.delete(mesh);
    const idx = this.staticEntries.indexOf(existing);
    if (idx !== -1) {
      this.staticEntries.splice(idx, 1);
    }
    return true;
  }

  private removeFromDynamicEntries(mesh: AbstractMesh): boolean {
    const existing = this.dynamicEntryByMesh.get(mesh);
    if (!existing) return false;
    this.dynamicEntryByMesh.delete(mesh);
    const idx = this.dynamicEntries.indexOf(existing);
    if (idx !== -1) {
      this.dynamicEntries.splice(idx, 1);
    }
    return true;
  }

  private addToUntrackedMeshes(mesh: AbstractMesh): void {
    if (
      !this.trackUntrackedSceneMeshes
      || mesh.isDisposed()
      || this.staticEntryByMesh.has(mesh)
      || this.dynamicEntryByMesh.has(mesh)
      || this.untrackedMeshSet.has(mesh)
    ) {
      return;
    }
    this.untrackedMeshSet.add(mesh);
    this.untrackedSceneMeshes.push(mesh);
  }

  private removeFromUntrackedMeshes(mesh: AbstractMesh): void {
    if (!this.untrackedMeshSet.delete(mesh)) {
      return;
    }
    const idx = this.untrackedSceneMeshes.indexOf(mesh);
    if (idx !== -1) {
      this.untrackedSceneMeshes.splice(idx, 1);
    }
  }

  private invalidateCache(): void {
    this.cacheDirty = true;
    this.hasCachedResult = false;
  }

  private attachHooks(): void {
    this.detachHooks();

    if (this.trackUntrackedSceneMeshes) {
      const sceneMeshes = this.scene.meshes;
      for (let i = 0; i < sceneMeshes.length; i += 1) {
        this.addToUntrackedMeshes(sceneMeshes[i]);
      }
      this.lastKnownSceneMeshCount = sceneMeshes.length;
    }

    const previousProvider = this.scene.getActiveMeshCandidates;
    const overrideProvider: Scene['getActiveMeshCandidates'] = () =>
      this.evaluateActiveMeshCandidates();

    this.originalGetActiveMeshCandidates = previousProvider;
    this.installedCandidateOverride = overrideProvider;
    this.scene.getActiveMeshCandidates = overrideProvider;

    this.meshAddedObserver = this.scene.onNewMeshAddedObservable.add((mesh) => {
      if (!this.active || this.disposed) return;
      if (this.trackUntrackedSceneMeshes) {
        this.addToUntrackedMeshes(mesh);
        this.lastKnownSceneMeshCount = this.scene.meshes.length;
        this.invalidateCache();
      }
    });

    this.meshRemovedObserver = this.scene.onMeshRemovedObservable.add((mesh) => {
      if (!this.active || this.disposed) return;
      let changed = false;
      if (this.removeFromStaticEntries(mesh)) {
        this.indexDirty = true;
        changed = true;
      }
      if (this.removeFromDynamicEntries(mesh)) {
        changed = true;
      }
      if (this.untrackedMeshSet.has(mesh)) {
        this.removeFromUntrackedMeshes(mesh);
        changed = true;
      }
      this.lastKnownSceneMeshCount = this.scene.meshes.length;
      if (changed) {
        this.invalidateCache();
      }
    });

    this.active = true;
  }

  private detachHooks(): void {
    if (this.meshAddedObserver) {
      this.scene.onNewMeshAddedObservable.remove(this.meshAddedObserver);
      this.meshAddedObserver = null;
    }
    if (this.meshRemovedObserver) {
      this.scene.onMeshRemovedObservable.remove(this.meshRemovedObserver);
      this.meshRemovedObserver = null;
    }
    if (
      this.installedCandidateOverride
      && this.originalGetActiveMeshCandidates
      && this.scene.getActiveMeshCandidates === this.installedCandidateOverride
    ) {
      this.scene.getActiveMeshCandidates = this.originalGetActiveMeshCandidates;
    }
    this.installedCandidateOverride = null;
    this.originalGetActiveMeshCandidates = null;
    this.untrackedSceneMeshes.length = 0;
    this.untrackedMeshSet.clear();
    this.lastKnownSceneMeshCount = -1;
    this.candidateBuffer.reset();
    this.cachedCamera = null;
    this.cachedCameraZoneCount = -1;
    this.hasCachedResult = false;
    this.cacheDirty = true;
    this.active = false;
  }

  /** 兜底同步 TimingTools.SetImmediate 尚未投递的同帧新增/移除场景网格。 */
  private syncUntrackedSceneMeshesIfNeeded(): void {
    if (!this.trackUntrackedSceneMeshes) return;
    const sceneMeshes = this.scene.meshes;
    if (sceneMeshes.length === this.lastKnownSceneMeshCount) return;

    this.lastKnownSceneMeshCount = sceneMeshes.length;
    for (let i = this.untrackedSceneMeshes.length - 1; i >= 0; i -= 1) {
      const m = this.untrackedSceneMeshes[i];
      if (m.isDisposed()) {
        this.untrackedMeshSet.delete(m);
        this.untrackedSceneMeshes.splice(i, 1);
      }
    }
    for (let i = 0; i < sceneMeshes.length; i += 1) {
      const m = sceneMeshes[i];
      if (!m.isDisposed()) {
        this.addToUntrackedMeshes(m);
      }
    }
    this.invalidateCache();
  }

  private fallbackToOriginalProvider(): ISmartArrayLike<AbstractMesh> {
    if (this.originalGetActiveMeshCandidates) {
      return this.originalGetActiveMeshCandidates.call(this.scene);
    }
    return this.scene._getDefaultMeshCandidates();
  }

  /** 定位相机落入的所有已注册车间（处理相邻/重叠边界），零分配返回命中个数并写入 scratchCameraZoneHash。 */
  private locateCameraZones(camX: number, camY: number, camZ: number): number {
    const zones = this.compiledZones;
    const hitIndices = this.cameraHitZoneIndices;
    let count = 0;
    let hash = 2166136261;

    for (let i = 0; i < zones.length; i += 1) {
      const z = zones[i];
      if (
        camX >= z.minX
        && camX <= z.maxX
        && camY >= z.minY
        && camY <= z.maxY
        && camZ >= z.minZ
        && camZ <= z.maxZ
      ) {
        hitIndices[count] = i;
        count += 1;
        hash = Math.imul(hash ^ (i + 1), 16777619) >>> 0;
      }
    }
    this.scratchCameraZoneHash = hash;
    return count;
  }

  /**
   * 热路径入口：返回本帧可见候选网格集合（复用预分配 SmartArray，稳态下零 GC 分配）。
   */
  private evaluateActiveMeshCandidates(): ISmartArrayLike<AbstractMesh> {
    const camera = this.scene.activeCamera;
    const frustumPlanes = this.scene.frustumPlanes;
    if (
      !this.active
      || this.disposed
      || !camera
      || !frustumPlanes
      || frustumPlanes.length < 6
    ) {
      return this.fallbackToOriginalProvider();
    }

    this.syncUntrackedSceneMeshesIfNeeded();

    if (this.indexDirty) {
      this.rebuildIndex();
    }

    const pos = camera.parent ? camera.globalPosition : (camera.position ?? camera.globalPosition);
    const camX = pos ? pos.x : 0;
    const camY = pos ? pos.y : 0;
    const camZ = pos ? pos.z : 0;
    if (!Number.isFinite(camX) || !Number.isFinite(camY) || !Number.isFinite(camZ)) {
      return this.fallbackToOriginalProvider();
    }

    // 视图与投影矩阵（零分配读取）
    const viewMatrix = this.scene.getViewMatrix();
    const projMatrix = this.scene.getProjectionMatrix();
    const vm = viewMatrix?.m;
    const pm = projMatrix?.m;

    let fx = 0;
    let fy = 0;
    let fz = 1;
    let ux = 0;
    let uy = 1;
    let uz = 0;
    let hasValidCameraBasis = false;

    if (vm && vm.length >= 16) {
      const rawFx = vm[2];
      const rawFy = vm[6];
      const rawFz = vm[10];
      const rawUx = vm[1];
      const rawUy = vm[5];
      const rawUz = vm[9];
      const fLen = Math.hypot(rawFx, rawFy, rawFz);
      const uLen = Math.hypot(rawUx, rawUy, rawUz);
      if (fLen > 1e-6 && uLen > 1e-6) {
        fx = rawFx / fLen;
        fy = rawFy / fLen;
        fz = rawFz / fLen;
        ux = rawUx / uLen;
        uy = rawUy / uLen;
        uz = rawUz / uLen;
        hasValidCameraBasis = true;
      }
    }

    const p0 = pm && pm.length >= 16 ? pm[0] : 0;
    const p5 = pm && pm.length >= 16 ? pm[5] : 0;
    const p10 = pm && pm.length >= 16 ? pm[10] : 0;
    const p14 = pm && pm.length >= 16 ? pm[14] : 0;
    const hasValidProj = Boolean(pm && pm.length >= 16);

    const plane0 = frustumPlanes[0];
    const plane2 = frustumPlanes[2];
    const p0Nx = plane0.normal.x;
    const p0Ny = plane0.normal.y;
    const p0Nz = plane0.normal.z;
    const p2Nx = plane2.normal.x;
    const p2Ny = plane2.normal.y;
    const p2Nz = plane2.normal.z;

    // O(zones) 检查相机所在车间是否切换（跨墙微移哪怕小于移动阈值也必须失效缓存！）
    const cameraZoneCount = this.locateCameraZones(camX, camY, camZ);
    const cameraZoneHash = this.scratchCameraZoneHash;

    if (
      this.hasCachedResult
      && !this.cacheDirty
      && this.cachedCamera === camera
      && hasValidCameraBasis
      && hasValidProj
      && cameraZoneCount === this.cachedCameraZoneCount
      && cameraZoneHash === this.cachedCameraZoneHash
    ) {
      const dx = camX - this.cachedCamX;
      const dy = camY - this.cachedCamY;
      const dz = camZ - this.cachedCamZ;
      const distSq = dx * dx + dy * dy + dz * dz;
      const dotF = fx * this.cachedForwardX + fy * this.cachedForwardY + fz * this.cachedForwardZ;
      const dotU = ux * this.cachedUpX + uy * this.cachedUpY + uz * this.cachedUpZ;
      const dotP0 = p0Nx * this.cachedPlane0Nx + p0Ny * this.cachedPlane0Ny + p0Nz * this.cachedPlane0Nz;
      const dotP2 = p2Nx * this.cachedPlane2Nx + p2Ny * this.cachedPlane2Ny + p2Nz * this.cachedPlane2Nz;

      const projUnchanged =
        Math.abs(p0 - this.cachedProj0) <= PROJECTION_DIFF_EPSILON
        && Math.abs(p5 - this.cachedProj5) <= PROJECTION_DIFF_EPSILON
        && Math.abs(p10 - this.cachedProj10) <= PROJECTION_DIFF_EPSILON
        && Math.abs(p14 - this.cachedProj14) <= PROJECTION_DIFF_EPSILON;

      if (
        distSq <= this.cameraMoveThresholdSq
        && dotF >= this.cosAngleThreshold
        && dotU >= this.cosAngleThreshold
        && dotP0 >= this.cosAngleThreshold
        && dotP2 >= this.cosAngleThreshold
        && projUnchanged
      ) {
        this.cacheHitCount += 1;
        return this.candidateBuffer;
      }
    }

    // 执行本帧完整求值：PVS/Portal 有界 BFS + 2D 均匀空间网格视锥裁剪 + 动态/未纳管放行
    this.evaluationCount += 1;
    const pvsActive = this.evaluateZonePvs(
      cameraZoneCount,
      frustumPlanes,
      camX,
      camY,
      camZ,
    );

    const candidates = this.candidateBuffer;
    candidates.reset();

    const stamp = this.nextQueryStamp();
    const visibleStamps = this.zoneVisibleStamps;
    const activePvsStamp = this.pvsStamp;
    const moveMargin = this.cameraMoveThresholdMeters;
    const sinAngleMargin = this.sinAngleMargin;

    let includedStaticCount = 0;

    // 1) 遍历 2D 均匀空间网格
    const cells = this.cells;
    for (let i = 0; i < cells.length; i += 1) {
      const cell = cells[i];

      // 单区域格子快速 PVS 短路：整格不可见则跳过视锥计算与格内遍历
      if (
        pvsActive
        && cell.uniformZoneIndex >= 0
        && visibleStamps[cell.uniformZoneIndex] !== activePvsStamp
      ) {
        continue;
      }

      if (
        !isAabbInFrustumConservative(
          cell.minX,
          cell.minY,
          cell.minZ,
          cell.maxX,
          cell.maxY,
          cell.maxZ,
          frustumPlanes,
          camX,
          camY,
          camZ,
          moveMargin,
          sinAngleMargin,
          false,
        )
      ) {
        continue;
      }

      const entries = cell.entries;
      for (let j = 0; j < entries.length; j += 1) {
        const entry = entries[j];
        if (entry.stamp === stamp) {
          continue;
        }
        if (
          pvsActive
          && entry.zoneIndex >= 0
          && visibleStamps[entry.zoneIndex] !== activePvsStamp
        ) {
          continue;
        }
        if (entry.mesh.isDisposed()) {
          continue;
        }
        entry.stamp = stamp;
        candidates.push(entry.mesh);
        includedStaticCount += 1;
      }
    }

    // 2) 遍历巨型跨格静态网格 / alwaysSelectAsActiveMesh / 无包围盒保守静态网格
    const fallbackEntries = this.globalStaticFallbackEntries;
    for (let i = 0; i < fallbackEntries.length; i += 1) {
      const entry = fallbackEntries[i];
      if (entry.stamp === stamp || entry.mesh.isDisposed()) {
        continue;
      }
      if (
        pvsActive
        && entry.zoneIndex >= 0
        && visibleStamps[entry.zoneIndex] !== activePvsStamp
      ) {
        continue;
      }
      if (
        !entry.alwaysVisibleInFrustumPass
        && entry.hasValidBounds
        && !isAabbInFrustumConservative(
          entry.minX,
          entry.minY,
          entry.minZ,
          entry.maxX,
          entry.maxY,
          entry.maxZ,
          frustumPlanes,
          camX,
          camY,
          camZ,
          moveMargin,
          sinAngleMargin,
          false,
        )
      ) {
        continue;
      }
      entry.stamp = stamp;
      candidates.push(entry.mesh);
      includedStaticCount += 1;
    }

    // 3) 遍历显式动态网格（全局动态网格无条件放行；绑定车间的动态网格遵循 PVS 可见性）
    const dynamicEntries = this.dynamicEntries;
    for (let i = 0; i < dynamicEntries.length; i += 1) {
      const entry = dynamicEntries[i];
      if (entry.mesh.isDisposed()) {
        continue;
      }
      if (
        pvsActive
        && entry.zoneIndex >= 0
        && visibleStamps[entry.zoneIndex] !== activePvsStamp
      ) {
        continue;
      }
      candidates.push(entry.mesh);
    }

    // 4) 遍历未纳管全局场景网格（天空盒、辅助网格等，红线 R3 保守放行）
    if (this.trackUntrackedSceneMeshes) {
      const untracked = this.untrackedSceneMeshes;
      for (let i = 0; i < untracked.length; i += 1) {
        const mesh = untracked[i];
        if (!mesh.isDisposed()) {
          candidates.push(mesh);
        }
      }
    }

    this.lastQueryCulledStaticMeshCount = Math.max(
      0,
      this.staticEntries.length - includedStaticCount,
    );

    // 刷新缓存签名
    this.cachedCamera = camera;
    this.cachedCamX = camX;
    this.cachedCamY = camY;
    this.cachedCamZ = camZ;
    this.cachedForwardX = fx;
    this.cachedForwardY = fy;
    this.cachedForwardZ = fz;
    this.cachedUpX = ux;
    this.cachedUpY = uy;
    this.cachedUpZ = uz;
    this.cachedProj0 = p0;
    this.cachedProj5 = p5;
    this.cachedProj10 = p10;
    this.cachedProj14 = p14;
    this.cachedPlane0Nx = p0Nx;
    this.cachedPlane0Ny = p0Ny;
    this.cachedPlane0Nz = p0Nz;
    this.cachedPlane2Nx = p2Nx;
    this.cachedPlane2Ny = p2Ny;
    this.cachedPlane2Nz = p2Nz;
    this.cachedCameraZoneCount = cameraZoneCount;
    this.cachedCameraZoneHash = cameraZoneHash;
    this.cacheDirty = false;
    this.hasCachedResult = hasValidCameraBasis && hasValidProj;

    return candidates;
  }

  /**
   * 评估车间区域 PVS & Portal 门洞可见性，返回是否启用区域剔除。
   * 相机处于所有区域之外（鸟瞰）时返回 false，所有车间保守放行。
   */
  private evaluateZonePvs(
    cameraZoneCount: number,
    frustumPlanes: readonly Plane[],
    camX: number,
    camY: number,
    camZ: number,
  ): boolean {
    const zones = this.compiledZones;
    const totalZones = zones.length;
    if (totalZones === 0 || cameraZoneCount === 0) {
      this.currentZoneId = null;
      this.visibleZoneCount = totalZones;
      this.culledZoneCount = 0;
      return false;
    }

    const pvsStamp = this.nextPvsStamp();
    const visibleStamps = this.zoneVisibleStamps;
    const queueZones = this.bfsQueueZoneIndex;
    const queueDepth = this.bfsQueueDepth;
    const hitIndices = this.cameraHitZoneIndices;
    const portals = this.compiledPortals;
    const maxDepth = this.maxPortalDepth;
    const moveMargin = this.cameraMoveThresholdMeters;
    const sinAngleMargin = this.sinAngleMargin;

    let head = 0;
    let tail = 0;
    let visibleCount = 0;

    this.currentZoneId = zones[hitIndices[0]].id;

    // 将相机命中的所有初始区域入队，并立即放行其 alwaysVisibleZoneIds
    for (let i = 0; i < cameraZoneCount; i += 1) {
      const zIdx = hitIndices[i];
      if (visibleStamps[zIdx] !== pvsStamp) {
        visibleStamps[zIdx] = pvsStamp;
        visibleCount += 1;
        queueZones[tail] = zIdx;
        queueDepth[tail] = 0;
        tail += 1;
      }
      const alwaysVisible = zones[zIdx].alwaysVisibleIndices;
      for (let j = 0; j < alwaysVisible.length; j += 1) {
        const avIdx = alwaysVisible[j];
        if (visibleStamps[avIdx] !== pvsStamp) {
          visibleStamps[avIdx] = pvsStamp;
          visibleCount += 1;
        }
      }
    }

    // 有界 BFS 沿开启且命中视锥的门洞 Portal 扩展可见车间链
    while (head < tail) {
      const currentIdx = queueZones[head];
      const depth = queueDepth[head];
      head += 1;

      if (depth >= maxDepth) {
        continue;
      }

      const outgoing = zones[currentIdx].outgoingPortalIndices;
      for (let i = 0; i < outgoing.length; i += 1) {
        const portal = portals[outgoing[i]];
        if (!portal.open) {
          continue;
        }
        const targetIdx =
          portal.fromZoneIndex === currentIdx ? portal.toZoneIndex : portal.fromZoneIndex;
        if (visibleStamps[targetIdx] === pvsStamp) {
          continue;
        }
        if (
          !isAabbInFrustumConservative(
            portal.minX,
            portal.minY,
            portal.minZ,
            portal.maxX,
            portal.maxY,
            portal.maxZ,
            frustumPlanes,
            camX,
            camY,
            camZ,
            moveMargin,
            sinAngleMargin,
            true,
          )
        ) {
          continue;
        }

        visibleStamps[targetIdx] = pvsStamp;
        visibleCount += 1;
        queueZones[tail] = targetIdx;
        queueDepth[tail] = depth + 1;
        tail += 1;

        const targetAlwaysVisible = zones[targetIdx].alwaysVisibleIndices;
        for (let j = 0; j < targetAlwaysVisible.length; j += 1) {
          const avIdx = targetAlwaysVisible[j];
          if (visibleStamps[avIdx] !== pvsStamp) {
            visibleStamps[avIdx] = pvsStamp;
            visibleCount += 1;
          }
        }
      }
    }

    this.visibleZoneCount = visibleCount;
    this.culledZoneCount = totalZones - visibleCount;
    return true;
  }

  private nextQueryStamp(): number {
    this.queryStamp += 1;
    if (this.queryStamp >= STAMP_RESET_LIMIT) {
      const entries = this.staticStampResetEntriesRef;
      for (let i = 0; i < entries.length; i += 1) {
        entries[i].stamp = 0;
      }
      this.queryStamp = 1;
    }
    return this.queryStamp;
  }

  private nextPvsStamp(): number {
    this.pvsStamp += 1;
    if (this.pvsStamp >= STAMP_RESET_LIMIT) {
      this.zoneVisibleStamps.fill(0);
      this.pvsStamp = 1;
    }
    return this.pvsStamp;
  }
}
