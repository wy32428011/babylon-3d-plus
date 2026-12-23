import type { AssetContainer, Scene } from '@babylonjs/core';
import type { VramBudgetLedger } from '../../assets/vramBudgetLedger.ts';

export const DEFAULT_CHUNK_LOAD_DISTANCE_METERS = 80;
export const DEFAULT_CHUNK_SOFT_UNLOAD_DISTANCE_METERS = 110;
export const DEFAULT_CHUNK_HARD_DISPOSE_DISTANCE_METERS = 160;
export const DEFAULT_CHUNK_MAX_CONCURRENT_LOADS = 2;

export type Vector3Tuple = readonly [number, number, number];

export type SpatialChunkLifecycleState =
  | 'unloaded'
  | 'loading'
  | 'active'
  | 'soft-unloaded'
  | 'hard-disposed';

export type SpatialChunkManifestEntry = {
  chunkId: string;
  uri: string;
  boundsMin: Vector3Tuple;
  boundsMax: Vector3Tuple;
  estimatedBytes: number;
  triangleCount?: number;
  sharedTextureHashes?: readonly string[];
  cell?: readonly [number, number];
  kind?: string;
};

export type SpatialChunkSharedTextureDescriptor = {
  sha256: string;
  mimeType?: string;
  byteLength?: number;
  name?: string;
  referenceCount?: number;
  chunkIds?: readonly string[];
};

export type SpatialChunkManifest = {
  version: number;
  sourceSha256?: string;
  cellSizeMeters: number;
  chunks: readonly SpatialChunkManifestEntry[];
  sharedTextures?: Readonly<Record<string, SpatialChunkSharedTextureDescriptor>>;
};

export type SpatialChunkHysteresisConfig = {
  /** 进入加载与激活态的阈值距离（米），必须严格小于 softUnloadDistanceMeters。 */
  loadDistanceMeters: number;
  /** 退出活跃态进入 L1 软卸载（removeAllFromScene）的阈值距离（米）。 */
  softUnloadDistanceMeters: number;
  /** 退出 L1 软卸载进入 L2 硬释放（dispose）的阈值距离（米）。 */
  hardDisposeDistanceMeters: number;
};

export type SpatialChunkFrustumPlane = {
  normal: Vector3Tuple;
  d: number;
};

export type SpatialChunkCameraState = {
  position: Vector3Tuple;
  /** 可选相机前向方向，用于无完整视锥平面时的轻量前向加权。 */
  forward?: Vector3Tuple;
  /** 可选 6 个视锥平面（满足 dot(normal, p) + d >= 0 视为平面内侧）。 */
  frustumPlanes?: readonly SpatialChunkFrustumPlane[];
  /** 可选外部视锥测试回调（如 Babylon Scene/Camera 视锥测试）。 */
  isInFrustum?: (boundsMin: Vector3Tuple, boundsMax: Vector3Tuple) => boolean;
};

export type StreamableTextureHandle = {
  dispose: () => void;
  name?: string;
  url?: string;
  metadata?: Record<string, unknown> | null;
  uniqueId?: number;
};

export type StreamableAssetContainer = {
  addAllToScene: () => void;
  removeAllFromScene: () => void;
  dispose: () => void;
  textures?: StreamableTextureHandle[];
  materials?: Array<{
    getActiveTextures?: () => StreamableTextureHandle[];
    [key: string]: unknown;
  }>;
  meshes?: readonly unknown[];
  /** 可选显式共享纹理映射表（textureHash -> 纹理实例），便于精准接管跨块引用计数。 */
  sharedTexturesByHash?: Readonly<Record<string, StreamableTextureHandle>>;
};

export type SpatialChunkLoadContext = {
  /** 查询已在共享纹理池存活的同哈希纹理，方便加载器直接复用避免重复上传。 */
  getSharedTexture: (textureHash: string) => StreamableTextureHandle | null;
  /** 当前分块加载任务的代数令牌。 */
  generation: number;
  /** 可选基础 URL 前缀。 */
  rootUrl: string;
};

export type SpatialChunkLoader = (
  chunk: SpatialChunkManifestEntry,
  signal: AbortSignal,
  context: SpatialChunkLoadContext,
) => Promise<StreamableAssetContainer>;

export type SpatialChunkStreamingControllerOptions = {
  /** 是否初始启用；遵循项目红线默认 false，需显式开启或由桥接按需启用。 */
  enabled?: boolean;
  /** 三段滞后带配置；必须满足 0 < load < softUnload < hardDispose。 */
  hysteresis?: Partial<SpatialChunkHysteresisConfig>;
  /** 最大并发加载分块数，默认 2。 */
  maxConcurrentLoads?: number;
  /** 解析相对分块 URI 时使用的根 URL（默认空字符串）。 */
  rootUrl?: string;
  /** 可注入的分块容器加载器；缺省时按需动态导入 Babylon LoadAssetContainerAsync。 */
  loadChunkContainer?: SpatialChunkLoader;
  /** 可选全局 VRAM 预算账本，绑定后自动记账并响应压力事件。 */
  vramLedger?: VramBudgetLedger | null;
  /** VRAM 账本资源键前缀，默认 'spatial-chunk:'。 */
  ledgerKeyPrefix?: string;
  /** 当 VRAM 账本触发超限压力事件时是否自动按 LRU 硬释放软卸载分块，默认 true。 */
  autoEvictOnVramPressure?: boolean;
  /** 可注入时钟（毫秒），便于确定性单元测试。 */
  now?: () => number;
  /** 错误回调（非取消导致的加载异常）。 */
  onLoadError?: (chunkId: string, error: unknown) => void;
};

export type SpatialChunkUpdateResult = {
  startedLoads: string[];
  abortedLoads: string[];
  softRestored: string[];
  softUnloaded: string[];
  hardDisposed: string[];
};

export type SpatialChunkEvictionResult = {
  evictedChunkIds: string[];
  evictedCount: number;
  freedBytes: number;
  remainingResidentBytes: number;
  targetBytes: number;
};

export type SpatialChunkStreamingMetrics = {
  enabled: boolean;
  disposed: boolean;
  hasManifest: boolean;
  totalChunks: number;
  unloadedCount: number;
  loadingCount: number;
  activeCount: number;
  softUnloadedCount: number;
  hardDisposedCount: number;
  inFlightCount: number;
  maxConcurrentLoads: number;
  residentBytes: number;
  activeBytes: number;
  softUnloadedBytes: number;
  sharedTextureCount: number;
  sharedTextureDisposedCount: number;
  loadStartedCount: number;
  loadCompletedCount: number;
  loadFailedCount: number;
  abortedLoadCount: number;
  staleLoadDiscardedCount: number;
  softUnloadCount: number;
  softRestoreCount: number;
  hardDisposeCount: number;
  vramEvictionCount: number;
  vramEvictedBytes: number;
  hysteresis: SpatialChunkHysteresisConfig;
};

type InternalChunkRecord = {
  entry: SpatialChunkManifestEntry;
  state: SpatialChunkLifecycleState;
  container: StreamableAssetContainer | null;
  generation: number;
  abortController: AbortController | null;
  releaseInFlightSlot: (() => void) | null;
  pendingPromise: Promise<void> | null;
  lastDistanceMeters: number;
  lastInFrustum: boolean;
  lruOrder: number;
  lastStateChangedAt: number;
  estimatedBytes: number;
  retainedTextureHashes: string[];
  everLoaded: boolean;
};

type SharedTexturePoolEntry = {
  hash: string;
  refCount: number;
  chunkIds: Set<string>;
  texture: StreamableTextureHandle | null;
  disposed: boolean;
};

function normalizeNonNegativeBytes(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? Math.ceil(value)
    : 0;
}

/** 严格校验三段滞后带单调递增（0 < load < softUnload < hardDispose），防止边界频繁抖动。 */
export function validateSpatialChunkHysteresis(
  config: Partial<SpatialChunkHysteresisConfig> | undefined,
): SpatialChunkHysteresisConfig {
  const loadDistanceMeters = config?.loadDistanceMeters ?? DEFAULT_CHUNK_LOAD_DISTANCE_METERS;
  const softUnloadDistanceMeters = config?.softUnloadDistanceMeters ?? DEFAULT_CHUNK_SOFT_UNLOAD_DISTANCE_METERS;
  const hardDisposeDistanceMeters = config?.hardDisposeDistanceMeters ?? DEFAULT_CHUNK_HARD_DISPOSE_DISTANCE_METERS;

  if (
    !Number.isFinite(loadDistanceMeters)
    || !Number.isFinite(softUnloadDistanceMeters)
    || !Number.isFinite(hardDisposeDistanceMeters)
    || loadDistanceMeters <= 0
    || !(loadDistanceMeters < softUnloadDistanceMeters && softUnloadDistanceMeters < hardDisposeDistanceMeters)
  ) {
    throw new RangeError(
      `空间分块滞后带阈值必须满足 0 < loadDistanceMeters (${loadDistanceMeters}) < softUnloadDistanceMeters (${softUnloadDistanceMeters}) < hardDisposeDistanceMeters (${hardDisposeDistanceMeters})。`,
    );
  }
  return {
    loadDistanceMeters,
    softUnloadDistanceMeters,
    hardDisposeDistanceMeters,
  };
}

/** 计算相机位置到分块 AABB 的最近欧氏距离（相机位于分块内部时为 0）。 */
export function computePointToAabbDistance(
  point: Vector3Tuple,
  boundsMin: Vector3Tuple,
  boundsMax: Vector3Tuple,
): number {
  const dx = point[0] < boundsMin[0]
    ? boundsMin[0] - point[0]
    : point[0] > boundsMax[0]
      ? point[0] - boundsMax[0]
      : 0;
  const dy = point[1] < boundsMin[1]
    ? boundsMin[1] - point[1]
    : point[1] > boundsMax[1]
      ? point[1] - boundsMax[1]
      : 0;
  const dz = point[2] < boundsMin[2]
    ? boundsMin[2] - point[2]
    : point[2] > boundsMax[2]
      ? point[2] - boundsMax[2]
      : 0;
  return Math.hypot(dx, dy, dz);
}

function testAabbAgainstCameraFrustum(
  camera: SpatialChunkCameraState,
  boundsMin: Vector3Tuple,
  boundsMax: Vector3Tuple,
  distanceMeters: number,
): boolean {
  if (camera.isInFrustum) {
    return Boolean(camera.isInFrustum(boundsMin, boundsMax));
  }
  if (camera.frustumPlanes && camera.frustumPlanes.length > 0) {
    for (const plane of camera.frustumPlanes) {
      const px = plane.normal[0] >= 0 ? boundsMax[0] : boundsMin[0];
      const py = plane.normal[1] >= 0 ? boundsMax[1] : boundsMin[1];
      const pz = plane.normal[2] >= 0 ? boundsMax[2] : boundsMin[2];
      const signedDist = plane.normal[0] * px + plane.normal[1] * py + plane.normal[2] * pz + plane.d;
      if (signedDist < 0) return false;
    }
    return true;
  }
  if (camera.forward) {
    if (distanceMeters <= 1e-4) return true;
    const cx = (boundsMin[0] + boundsMax[0]) * 0.5 - camera.position[0];
    const cy = (boundsMin[1] + boundsMax[1]) * 0.5 - camera.position[1];
    const cz = (boundsMin[2] + boundsMax[2]) * 0.5 - camera.position[2];
    const dot = cx * camera.forward[0] + cy * camera.forward[1] + cz * camera.forward[2];
    return dot >= 0;
  }
  return true;
}

function resolveChunkUrlParts(rootUrl: string, uri: string): { rootUrl: string; fileName: string } {
  const normalizedUri = uri.replace(/\\/g, '/');
  const slashIndex = normalizedUri.lastIndexOf('/');
  if (slashIndex < 0) {
    return { rootUrl, fileName: normalizedUri };
  }
  const uriDir = normalizedUri.slice(0, slashIndex + 1);
  const fileName = normalizedUri.slice(slashIndex + 1);
  if (!rootUrl) {
    return { rootUrl: uriDir, fileName };
  }
  const prefix = rootUrl.endsWith('/') ? rootUrl : `${rootUrl}/`;
  const cleanDir = uriDir.startsWith('/') ? uriDir.slice(1) : uriDir;
  return { rootUrl: `${prefix}${cleanDir}`, fileName };
}

function isAbortError(error: unknown, signal: AbortSignal): boolean {
  if (signal.aborted) return true;
  if (error instanceof Error && error.name === 'AbortError') return true;
  return false;
}

/**
 * 超大环境外部空间分块流式加载状态机（P2-2）。
 * - 严禁从 `@babylonjs/core` 根入口做运行时值导入，由 `sceneP2OptimizationsBridge.ts` 按需动态加载；
 * - 五态生命周期：`unloaded` -> `loading` -> `active` <-> `soft-unloaded` (L1) -> `hard-disposed` (L2)；
 * - 三段滞后带防抖 + 并发限流 + `AbortSignal` + 代数令牌防竞态孤儿泄漏；
 * - 跨分块共享纹理引用计数池（仅引用归零才 dispose）+ `VramBudgetLedger` 自动联动与 LRU 淘汰。
 */
export class SpatialChunkStreamingController {
  private readonly scene: Scene | null;
  private readonly now: () => number;
  private readonly rootUrl: string;
  private readonly customLoader?: SpatialChunkLoader;
  private readonly ledgerKeyPrefix: string;
  private readonly autoEvictOnVramPressure: boolean;
  private readonly onLoadError?: (chunkId: string, error: unknown) => void;

  private readonly chunks = new Map<string, InternalChunkRecord>();
  private readonly sharedTexturePool = new Map<string, SharedTexturePoolEntry>();

  private manifest: SpatialChunkManifest | null = null;
  private enabled: boolean;
  private disposed = false;
  private hysteresis: SpatialChunkHysteresisConfig;
  private maxConcurrentLoads: number;
  private inFlightCount = 0;
  private lruClock = 0;
  private lastCameraState: SpatialChunkCameraState | null = null;

  private vramLedger: VramBudgetLedger | null = null;
  private unsubscribeVramPressure: (() => void) | null = null;

  private loadStartedCount = 0;
  private loadCompletedCount = 0;
  private loadFailedCount = 0;
  private abortedLoadCount = 0;
  private staleLoadDiscardedCount = 0;
  private softUnloadCount = 0;
  private softRestoreCount = 0;
  private hardDisposeCount = 0;
  private sharedTextureDisposedCount = 0;
  private vramEvictionCount = 0;
  private vramEvictedBytes = 0;

  constructor(
    scene: Scene | null = null,
    options: SpatialChunkStreamingControllerOptions = {},
  ) {
    this.scene = scene;
    this.now = options.now ?? Date.now;
    this.rootUrl = options.rootUrl ?? '';
    this.customLoader = options.loadChunkContainer;
    this.ledgerKeyPrefix = options.ledgerKeyPrefix ?? 'spatial-chunk:';
    this.autoEvictOnVramPressure = options.autoEvictOnVramPressure !== false;
    this.onLoadError = options.onLoadError;
    this.enabled = options.enabled === true;
    this.hysteresis = validateSpatialChunkHysteresis(options.hysteresis);

    const maxConcurrent = options.maxConcurrentLoads ?? DEFAULT_CHUNK_MAX_CONCURRENT_LOADS;
    if (!Number.isInteger(maxConcurrent) || maxConcurrent < 1 || maxConcurrent > 32) {
      throw new RangeError('maxConcurrentLoads 必须为 1 至 32 之间的正整数。');
    }
    this.maxConcurrentLoads = maxConcurrent;

    if (options.vramLedger) {
      this.attachVramBudgetLedger(options.vramLedger);
    }
  }

  isEnabled(): boolean {
    return this.enabled && !this.disposed;
  }

  /**
   * 开启或关闭外部空间分块流式调度。
   * 关闭时立即中止所有在途请求，并将当前活跃分块 L1 软卸载（不销毁状态以便恢复）。
   */
  setEnabled(enabled: boolean): boolean {
    if (this.disposed) return false;
    const next = Boolean(enabled);
    if (this.enabled === next) return this.enabled;
    this.enabled = next;
    if (!next) {
      for (const record of this.chunks.values()) {
        if (record.state === 'loading') {
          this.abortLoadingRecord(record);
        } else if (record.state === 'active') {
          this.transitionActiveToSoftUnloaded(record);
        }
      }
    }
    return this.enabled;
  }

  setHysteresisDistances(config: Partial<SpatialChunkHysteresisConfig>): void {
    this.hysteresis = validateSpatialChunkHysteresis({
      loadDistanceMeters: config.loadDistanceMeters ?? this.hysteresis.loadDistanceMeters,
      softUnloadDistanceMeters: config.softUnloadDistanceMeters ?? this.hysteresis.softUnloadDistanceMeters,
      hardDisposeDistanceMeters: config.hardDisposeDistanceMeters ?? this.hysteresis.hardDisposeDistanceMeters,
    });
  }

  getHysteresisDistances(): SpatialChunkHysteresisConfig {
    return { ...this.hysteresis };
  }

  /** 绑定或解绑全局 VRAM 预算账本，在超限时自动按 LRU 硬释放最远软卸载分块。 */
  attachVramBudgetLedger(ledger: VramBudgetLedger | null): void {
    if (this.vramLedger === ledger) return;
    if (this.unsubscribeVramPressure) {
      this.unsubscribeVramPressure();
      this.unsubscribeVramPressure = null;
    }
    if (this.vramLedger) {
      for (const chunkId of this.chunks.keys()) {
        this.vramLedger.remove(this.toLedgerKey(chunkId));
      }
    }
    this.vramLedger = ledger;
    if (!ledger || this.disposed) return;

    for (const record of this.chunks.values()) {
      if (record.state === 'active' || record.state === 'soft-unloaded') {
        this.syncRecordToVramLedger(record);
      }
    }

    this.unsubscribeVramPressure = ledger.onPressure((event) => {
      if (this.disposed || !this.autoEvictOnVramPressure) return;
      const excess = Math.max(event.excessHardBytes, event.excessSoftBytes);
      if (excess <= 0) return;
      const currentResident = this.computeResidentBytes();
      const targetBytes = Math.max(0, currentResident - excess);
      this.evictToVramBudget(targetBytes);
    });
  }

  /** 装载或替换空间分块清单；切换清单前安全中止旧在途请求并硬释放全部旧分块。 */
  setManifest(manifest: SpatialChunkManifest | null): void {
    if (this.disposed) {
      throw new Error('SpatialChunkStreamingController 已释放，无法设置新清单。');
    }
    this.clearAllChunks();
    this.manifest = manifest;
    if (!manifest) return;

    const seenIds = new Set<string>();
    for (const chunk of manifest.chunks) {
      const chunkId = chunk.chunkId.trim();
      if (!chunkId) {
        throw new Error('SpatialChunkManifest 包含空的 chunkId。');
      }
      if (seenIds.has(chunkId)) {
        throw new Error(`SpatialChunkManifest 包含重复的 chunkId：${chunkId}`);
      }
      seenIds.add(chunkId);
      this.chunks.set(chunkId, {
        entry: {
          ...chunk,
          chunkId,
          sharedTextureHashes: chunk.sharedTextureHashes ? [...chunk.sharedTextureHashes] : [],
        },
        state: 'unloaded',
        container: null,
        generation: 0,
        abortController: null,
        releaseInFlightSlot: null,
        pendingPromise: null,
        lastDistanceMeters: Number.POSITIVE_INFINITY,
        lastInFrustum: false,
        lruOrder: 0,
        lastStateChangedAt: this.now(),
        estimatedBytes: normalizeNonNegativeBytes(chunk.estimatedBytes),
        retainedTextureHashes: [],
        everLoaded: false,
      });
    }
  }

  getManifest(): SpatialChunkManifest | null {
    return this.manifest;
  }

  getChunkState(chunkId: string): SpatialChunkLifecycleState | null {
    return this.chunks.get(chunkId)?.state ?? null;
  }

  getChunkStates(): Record<string, SpatialChunkLifecycleState> {
    const out: Record<string, SpatialChunkLifecycleState> = {};
    for (const [chunkId, record] of this.chunks) {
      out[chunkId] = record.state;
    }
    return out;
  }

  getSharedTextureRefCount(textureHash: string): number {
    return this.sharedTexturePool.get(textureHash)?.refCount ?? 0;
  }

  /**
   * 驱动一轮空间分块状态机评估：
   * 1. 距离计算与视锥判定；
   * 2. 中止移出加载半径的在途请求；
   * 3. 执行滞后带保护下的 L1 软卸载 / 0 延迟软恢复 / L2 硬释放；
   * 4. 按视锥优先 + 距离升序，在 maxConcurrentLoads 限流下发起新分块加载。
   */
  update(cameraState: SpatialChunkCameraState): SpatialChunkUpdateResult {
    const result: SpatialChunkUpdateResult = {
      startedLoads: [],
      abortedLoads: [],
      softRestored: [],
      softUnloaded: [],
      hardDisposed: [],
    };
    this.lastCameraState = cameraState;
    if (this.disposed || !this.enabled || !this.manifest) {
      return result;
    }

    const { loadDistanceMeters, softUnloadDistanceMeters, hardDisposeDistanceMeters } = this.hysteresis;
    const loadCandidates: InternalChunkRecord[] = [];

    for (const record of this.chunks.values()) {
      const distance = computePointToAabbDistance(
        cameraState.position,
        record.entry.boundsMin,
        record.entry.boundsMax,
      );
      const inFrustum = testAabbAgainstCameraFrustum(
        cameraState,
        record.entry.boundsMin,
        record.entry.boundsMax,
        distance,
      );
      record.lastDistanceMeters = distance;
      record.lastInFrustum = inFrustum;

      if (record.state === 'loading') {
        if (distance > loadDistanceMeters) {
          this.abortLoadingRecord(record);
          result.abortedLoads.push(record.entry.chunkId);
        }
        continue;
      }

      if (record.state === 'active') {
        if (distance > hardDisposeDistanceMeters) {
          this.transitionActiveToSoftUnloaded(record);
          this.transitionToHardDisposed(record);
          result.hardDisposed.push(record.entry.chunkId);
        } else if (distance > softUnloadDistanceMeters) {
          this.transitionActiveToSoftUnloaded(record);
          result.softUnloaded.push(record.entry.chunkId);
        }
        continue;
      }

      if (record.state === 'soft-unloaded') {
        if (distance <= loadDistanceMeters) {
          this.transitionSoftUnloadedToActive(record);
          result.softRestored.push(record.entry.chunkId);
        } else if (distance > hardDisposeDistanceMeters) {
          this.transitionToHardDisposed(record);
          result.hardDisposed.push(record.entry.chunkId);
        }
        continue;
      }

      // unloaded 或 hard-disposed：进入加载距离则加入候选队列。
      if (distance <= loadDistanceMeters) {
        loadCandidates.push(record);
      }
    }

    this.scheduleLoadCandidates(loadCandidates, result.startedLoads);
    return result;
  }

  /**
   * 按 VRAM 预算淘汰：优先硬释放最远且最久未访问（LRU）的 `soft-unloaded` 分块，
   * 绝不强杀正在视野内渲染的 `active` 分块（守门 R3/R6）。
   */
  evictToVramBudget(targetBytes: number): SpatialChunkEvictionResult {
    const safeTargetBytes = Number.isFinite(targetBytes) && targetBytes > 0
      ? Math.floor(targetBytes)
      : 0;
    const evictedChunkIds: string[] = [];
    let freedBytes = 0;

    if (this.disposed) {
      return {
        evictedChunkIds,
        evictedCount: 0,
        freedBytes: 0,
        remainingResidentBytes: 0,
        targetBytes: safeTargetBytes,
      };
    }

    let currentResident = this.computeResidentBytes();
    if (currentResident <= safeTargetBytes) {
      return {
        evictedChunkIds,
        evictedCount: 0,
        freedBytes: 0,
        remainingResidentBytes: currentResident,
        targetBytes: safeTargetBytes,
      };
    }

    // 优先按距离最远（降序）、同距离按最久未访问（lruOrder 升序）依次硬释放 soft-unloaded 块。
    const candidates = [...this.chunks.values()]
      .filter((record) => record.state === 'soft-unloaded')
      .sort((left, right) => {
        const distanceDelta = right.lastDistanceMeters - left.lastDistanceMeters;
        if (Math.abs(distanceDelta) > 1e-3) {
          return distanceDelta;
        }
        if (left.lruOrder !== right.lruOrder) {
          return left.lruOrder - right.lruOrder;
        }
        return left.entry.chunkId.localeCompare(right.entry.chunkId);
      });

    for (const record of candidates) {
      if (currentResident <= safeTargetBytes) break;
      const chunkBytes = record.estimatedBytes;
      this.transitionToHardDisposed(record);
      evictedChunkIds.push(record.entry.chunkId);
      freedBytes += chunkBytes;
      currentResident = Math.max(0, currentResident - chunkBytes);
      this.vramEvictionCount += 1;
      this.vramEvictedBytes += chunkBytes;
    }

    return {
      evictedChunkIds,
      evictedCount: evictedChunkIds.length,
      freedBytes,
      remainingResidentBytes: this.computeResidentBytes(),
      targetBytes: safeTargetBytes,
    };
  }

  /** 等待当前所有在途加载请求结束（含正常落地、中止或异常处理），便于测试与就绪同步。 */
  async flushPendingLoads(): Promise<void> {
    while (true) {
      const pending: Promise<void>[] = [];
      for (const record of this.chunks.values()) {
        if (record.pendingPromise) pending.push(record.pendingPromise);
      }
      if (pending.length === 0) break;
      await Promise.allSettled(pending);
    }
  }

  getMetrics(): SpatialChunkStreamingMetrics {
    let unloadedCount = 0;
    let loadingCount = 0;
    let activeCount = 0;
    let softUnloadedCount = 0;
    let hardDisposedCount = 0;
    let activeBytes = 0;
    let softUnloadedBytes = 0;

    for (const record of this.chunks.values()) {
      switch (record.state) {
        case 'unloaded':
          unloadedCount += 1;
          break;
        case 'loading':
          loadingCount += 1;
          break;
        case 'active':
          activeCount += 1;
          activeBytes += record.estimatedBytes;
          break;
        case 'soft-unloaded':
          softUnloadedCount += 1;
          softUnloadedBytes += record.estimatedBytes;
          break;
        case 'hard-disposed':
          hardDisposedCount += 1;
          break;
      }
    }

    return {
      enabled: this.enabled && !this.disposed,
      disposed: this.disposed,
      hasManifest: this.manifest !== null,
      totalChunks: this.chunks.size,
      unloadedCount,
      loadingCount,
      activeCount,
      softUnloadedCount,
      hardDisposedCount,
      inFlightCount: this.inFlightCount,
      maxConcurrentLoads: this.maxConcurrentLoads,
      residentBytes: activeBytes + softUnloadedBytes,
      activeBytes,
      softUnloadedBytes,
      sharedTextureCount: this.sharedTexturePool.size,
      sharedTextureDisposedCount: this.sharedTextureDisposedCount,
      loadStartedCount: this.loadStartedCount,
      loadCompletedCount: this.loadCompletedCount,
      loadFailedCount: this.loadFailedCount,
      abortedLoadCount: this.abortedLoadCount,
      staleLoadDiscardedCount: this.staleLoadDiscardedCount,
      softUnloadCount: this.softUnloadCount,
      softRestoreCount: this.softRestoreCount,
      hardDisposeCount: this.hardDisposeCount,
      vramEvictionCount: this.vramEvictionCount,
      vramEvictedBytes: this.vramEvictedBytes,
      hysteresis: { ...this.hysteresis },
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.enabled = false;
    if (this.unsubscribeVramPressure) {
      this.unsubscribeVramPressure();
      this.unsubscribeVramPressure = null;
    }
    this.clearAllChunks();
    this.manifest = null;
    this.lastCameraState = null;
    this.vramLedger = null;
  }

  private scheduleLoadCandidates(
    candidates: InternalChunkRecord[],
    startedLoadsOut?: string[],
  ): void {
    if (this.disposed || !this.enabled || this.inFlightCount >= this.maxConcurrentLoads) return;
    if (candidates.length === 0) return;

    candidates.sort((left, right) => {
      if (left.lastInFrustum !== right.lastInFrustum) {
        return left.lastInFrustum ? -1 : 1;
      }
      if (left.lastDistanceMeters !== right.lastDistanceMeters) {
        return left.lastDistanceMeters - right.lastDistanceMeters;
      }
      return left.entry.chunkId.localeCompare(right.entry.chunkId);
    });

    for (const record of candidates) {
      if (this.inFlightCount >= this.maxConcurrentLoads) break;
      if (record.state !== 'unloaded' && record.state !== 'hard-disposed') continue;
      this.startLoadingRecord(record);
      startedLoadsOut?.push(record.entry.chunkId);
    }
  }

  private pumpNextPendingLoad(): void {
    if (this.disposed || !this.enabled || !this.lastCameraState) return;
    if (this.inFlightCount >= this.maxConcurrentLoads) return;
    const { loadDistanceMeters } = this.hysteresis;
    const waiting: InternalChunkRecord[] = [];
    for (const record of this.chunks.values()) {
      if (
        (record.state === 'unloaded' || record.state === 'hard-disposed')
        && record.lastDistanceMeters <= loadDistanceMeters
      ) {
        waiting.push(record);
      }
    }
    this.scheduleLoadCandidates(waiting);
  }

  private startLoadingRecord(record: InternalChunkRecord): void {
    const generation = ++record.generation;
    const abortController = new AbortController();
    record.state = 'loading';
    record.abortController = abortController;
    record.lastStateChangedAt = this.now();
    this.inFlightCount += 1;
    this.loadStartedCount += 1;

    let slotReleased = false;
    const releaseSlot = () => {
      if (slotReleased) return;
      slotReleased = true;
      this.inFlightCount = Math.max(0, this.inFlightCount - 1);
      if (record.abortController === abortController) {
        record.abortController = null;
      }
      if (record.releaseInFlightSlot === releaseSlot) {
        record.releaseInFlightSlot = null;
      }
    };
    record.releaseInFlightSlot = releaseSlot;

    const loadContext: SpatialChunkLoadContext = {
      getSharedTexture: (textureHash: string) => {
        const entry = this.sharedTexturePool.get(textureHash);
        return entry && !entry.disposed && entry.refCount > 0 ? entry.texture : null;
      },
      generation,
      rootUrl: this.rootUrl,
    };

    const run = async (): Promise<void> => {
      try {
        const container = await this.invokeLoader(record.entry, abortController.signal, loadContext);
        releaseSlot();

        const isStale = this.disposed
          || !this.enabled
          || abortController.signal.aborted
          || record.generation !== generation
          || this.chunks.get(record.entry.chunkId) !== record;

        if (isStale) {
          this.staleLoadDiscardedCount += 1;
          this.disposeUntrackedContainer(container);
          return;
        }

        const latestDistance = this.lastCameraState
          ? computePointToAabbDistance(
              this.lastCameraState.position,
              record.entry.boundsMin,
              record.entry.boundsMax,
            )
          : record.lastDistanceMeters;
        record.lastDistanceMeters = latestDistance;

        // 加载落盘瞬间若相机已超出硬释放距离，直接丢弃避免孤儿驻留。
        if (latestDistance > this.hysteresis.hardDisposeDistanceMeters) {
          this.staleLoadDiscardedCount += 1;
          this.disposeUntrackedContainer(container);
          record.state = record.everLoaded ? 'hard-disposed' : 'unloaded';
          record.lastStateChangedAt = this.now();
          return;
        }

        record.container = container;
        record.everLoaded = true;
        this.retainSharedTexturesForRecord(record, container);
        this.loadCompletedCount += 1;

        if (latestDistance <= this.hysteresis.softUnloadDistanceMeters) {
          container.addAllToScene();
          record.state = 'active';
          record.lastStateChangedAt = this.now();
          this.syncRecordToVramLedger(record);
        } else {
          container.removeAllFromScene();
          record.state = 'soft-unloaded';
          record.lruOrder = ++this.lruClock;
          record.lastStateChangedAt = this.now();
          this.softUnloadCount += 1;
          this.syncRecordToVramLedger(record);
        }
      } catch (error) {
        releaseSlot();
        const aborted = isAbortError(error, abortController.signal)
          || record.generation !== generation
          || this.disposed;
        if (aborted) {
          return;
        }
        this.loadFailedCount += 1;
        if (record.generation === generation && record.state === 'loading') {
          record.state = record.everLoaded ? 'hard-disposed' : 'unloaded';
          record.lastStateChangedAt = this.now();
        }
        this.onLoadError?.(record.entry.chunkId, error);
      } finally {
        if (record.pendingPromise === pending) {
          record.pendingPromise = null;
        }
        this.pumpNextPendingLoad();
      }
    };

    const pending = run();
    record.pendingPromise = pending;
  }

  private async invokeLoader(
    chunk: SpatialChunkManifestEntry,
    signal: AbortSignal,
    context: SpatialChunkLoadContext,
  ): Promise<StreamableAssetContainer> {
    if (this.customLoader) {
      return this.customLoader(chunk, signal, context);
    }
    if (!this.scene) {
      throw new Error('未提供 Babylon Scene 且未注入 loadChunkContainer，无法加载外部空间分块。');
    }
    if (signal.aborted) {
      const abortErr = new Error(`空间分块 ${chunk.chunkId} 加载已中止。`);
      abortErr.name = 'AbortError';
      throw abortErr;
    }
    const { LoadAssetContainerAsync } = await import('@babylonjs/core/Loading/sceneLoader.js');
    if (signal.aborted) {
      const abortErr = new Error(`空间分块 ${chunk.chunkId} 加载已中止。`);
      abortErr.name = 'AbortError';
      throw abortErr;
    }
    const { rootUrl, fileName } = resolveChunkUrlParts(this.rootUrl, chunk.uri);
    const container: AssetContainer = await LoadAssetContainerAsync(fileName, this.scene, {
      rootUrl,
    });
    return container as unknown as StreamableAssetContainer;
  }

  private abortLoadingRecord(record: InternalChunkRecord): void {
    record.generation += 1;
    const controller = record.abortController;
    const releaseSlot = record.releaseInFlightSlot;
    record.abortController = null;
    record.releaseInFlightSlot = null;
    record.state = record.everLoaded ? 'hard-disposed' : 'unloaded';
    record.lastStateChangedAt = this.now();
    this.abortedLoadCount += 1;
    releaseSlot?.();
    controller?.abort();
  }

  private transitionActiveToSoftUnloaded(record: InternalChunkRecord): void {
    if (record.state !== 'active' || !record.container) return;
    record.container.removeAllFromScene();
    record.state = 'soft-unloaded';
    record.lruOrder = ++this.lruClock;
    record.lastStateChangedAt = this.now();
    this.softUnloadCount += 1;
    this.syncRecordToVramLedger(record);
  }

  private transitionSoftUnloadedToActive(record: InternalChunkRecord): void {
    if (record.state !== 'soft-unloaded' || !record.container) return;
    record.container.addAllToScene();
    record.state = 'active';
    record.lastStateChangedAt = this.now();
    this.softRestoreCount += 1;
    this.syncRecordToVramLedger(record);
  }

  private transitionToHardDisposed(record: InternalChunkRecord): void {
    const container = record.container;
    record.container = null;
    record.generation += 1;
    record.state = 'hard-disposed';
    record.lastStateChangedAt = this.now();
    this.hardDisposeCount += 1;

    this.vramLedger?.remove(this.toLedgerKey(record.entry.chunkId));
    if (container) {
      // 共享纹理已由共享池接管所有权，此处调用 container.dispose() 只释放私有几何/材质/私有纹理。
      this.stripPoolManagedTexturesFromContainer(container, record.retainedTextureHashes);
      try {
        container.dispose();
      } catch (error) {
        console.warn(`[SpatialChunkStreaming] 释放分块 ${record.entry.chunkId} 容器失败。`, error);
      }
    }
    this.releaseSharedTexturesForRecord(record);
  }

  /**
   * 登记分块对跨块共享纹理的引用计数，并将共享纹理的释放所有权移交池统一托管，
   * 避免单个分块 `container.dispose()` 误杀其他活跃分块正在使用的共享纹理（守门 R6）。
   */
  private retainSharedTexturesForRecord(
    record: InternalChunkRecord,
    container: StreamableAssetContainer,
  ): void {
    const hashes = record.entry.sharedTextureHashes ?? [];
    if (hashes.length === 0) return;

    const retained: string[] = [];
    const seenInChunk = new Set<string>();
    for (const hash of hashes) {
      if (!hash || seenInChunk.has(hash)) continue;
      seenInChunk.add(hash);

      const resolvedTexture = this.resolveContainerTextureByHash(container, hash);
      let poolEntry = this.sharedTexturePool.get(hash);
      if (!poolEntry || poolEntry.disposed) {
        poolEntry = {
          hash,
          refCount: 0,
          chunkIds: new Set<string>(),
          texture: resolvedTexture,
          disposed: false,
        };
        this.sharedTexturePool.set(hash, poolEntry);
      } else if (!poolEntry.texture && resolvedTexture) {
        poolEntry.texture = resolvedTexture;
      }

      poolEntry.refCount += 1;
      poolEntry.chunkIds.add(record.entry.chunkId);
      retained.push(hash);

      // 若容器数组内持有池托管的共享纹理对象，将其从容器自动销毁列表剥离，交由池引用计数归零时统一释放。
      if (poolEntry.texture && Array.isArray(container.textures)) {
        const idx = container.textures.indexOf(poolEntry.texture);
        if (idx >= 0) {
          container.textures.splice(idx, 1);
        }
      }
    }
    record.retainedTextureHashes = retained;
  }

  private stripPoolManagedTexturesFromContainer(
    container: StreamableAssetContainer,
    retainedHashes: readonly string[],
  ): void {
    if (!Array.isArray(container.textures) || container.textures.length === 0) return;
    const managedTextures = new Set<StreamableTextureHandle>();
    for (const hash of retainedHashes) {
      const poolEntry = this.sharedTexturePool.get(hash);
      if (poolEntry?.texture) managedTextures.add(poolEntry.texture);
    }
    if (managedTextures.size === 0) return;
    for (let i = container.textures.length - 1; i >= 0; i -= 1) {
      if (managedTextures.has(container.textures[i])) {
        container.textures.splice(i, 1);
      }
    }
  }

  private releaseSharedTexturesForRecord(record: InternalChunkRecord): void {
    if (record.retainedTextureHashes.length === 0) return;
    const hashes = record.retainedTextureHashes;
    record.retainedTextureHashes = [];

    for (const hash of hashes) {
      const poolEntry = this.sharedTexturePool.get(hash);
      if (!poolEntry || poolEntry.disposed) continue;
      poolEntry.chunkIds.delete(record.entry.chunkId);
      poolEntry.refCount = Math.max(0, poolEntry.refCount - 1);
      if (poolEntry.refCount === 0) {
        poolEntry.disposed = true;
        const texture = poolEntry.texture;
        poolEntry.texture = null;
        this.sharedTexturePool.delete(hash);
        if (texture) {
          try {
            texture.dispose();
            this.sharedTextureDisposedCount += 1;
          } catch (error) {
            console.warn(`[SpatialChunkStreaming] 释放共享纹理 ${hash} 失败。`, error);
          }
        }
      }
    }
  }

  private resolveContainerTextureByHash(
    container: StreamableAssetContainer,
    hash: string,
  ): StreamableTextureHandle | null {
    const explicit = container.sharedTexturesByHash?.[hash];
    if (explicit) return explicit;
    if (Array.isArray(container.textures)) {
      for (const tex of container.textures) {
        if (!tex) continue;
        const metaSha = typeof tex.metadata?.sha256 === 'string' ? tex.metadata.sha256 : null;
        if (metaSha === hash) return tex;
        if (typeof tex.name === 'string' && tex.name.includes(hash)) return tex;
        if (typeof tex.url === 'string' && tex.url.includes(hash)) return tex;
      }
    }
    return null;
  }

  private disposeUntrackedContainer(container: StreamableAssetContainer): void {
    // 过期返回容器若复用了池中仍在活跃的共享纹理，切忌误杀池内共享纹理！
    if (Array.isArray(container.textures) && this.sharedTexturePool.size > 0) {
      const activeManaged = new Set<StreamableTextureHandle>();
      for (const entry of this.sharedTexturePool.values()) {
        if (!entry.disposed && entry.refCount > 0 && entry.texture) {
          activeManaged.add(entry.texture);
        }
      }
      for (let i = container.textures.length - 1; i >= 0; i -= 1) {
        if (activeManaged.has(container.textures[i])) {
          container.textures.splice(i, 1);
        }
      }
    }
    try {
      container.removeAllFromScene();
    } catch {
      // 未加入场景时忽略
    }
    try {
      container.dispose();
    } catch (error) {
      console.warn('[SpatialChunkStreaming] 丢弃过期分块容器释放失败。', error);
    }
  }

  private clearAllChunks(): void {
    for (const record of this.chunks.values()) {
      record.generation += 1;
      record.releaseInFlightSlot?.();
      record.releaseInFlightSlot = null;
      if (record.abortController) {
        record.abortController.abort();
        record.abortController = null;
        this.abortedLoadCount += 1;
      }
      if (record.container) {
        if (record.state === 'active') {
          try {
            record.container.removeAllFromScene();
          } catch {
            // 忽略卸载清理错误
          }
        }
        this.stripPoolManagedTexturesFromContainer(record.container, record.retainedTextureHashes);
        try {
          record.container.dispose();
        } catch {
          // 忽略释放错误
        }
        record.container = null;
      }
      this.releaseSharedTexturesForRecord(record);
      this.vramLedger?.remove(this.toLedgerKey(record.entry.chunkId));
    }
    this.chunks.clear();
    // 兜底清理可能残留的共享纹理条目
    for (const poolEntry of this.sharedTexturePool.values()) {
      if (!poolEntry.disposed && poolEntry.texture) {
        poolEntry.disposed = true;
        try {
          poolEntry.texture.dispose();
          this.sharedTextureDisposedCount += 1;
        } catch {
          // 忽略释放错误
        }
      }
    }
    this.sharedTexturePool.clear();
    this.inFlightCount = 0;
  }

  private computeResidentBytes(): number {
    let total = 0;
    for (const record of this.chunks.values()) {
      if (record.state === 'active' || record.state === 'soft-unloaded') {
        total += record.estimatedBytes;
      }
    }
    return total;
  }

  private toLedgerKey(chunkId: string): string {
    return `${this.ledgerKeyPrefix}${chunkId}`;
  }

  private syncRecordToVramLedger(record: InternalChunkRecord): void {
    if (!this.vramLedger || this.disposed) return;
    this.vramLedger.record({
      resourceKey: this.toLedgerKey(record.entry.chunkId),
      category: 'environment',
      label: record.entry.chunkId,
      bytes: record.estimatedBytes,
      referenceCount: record.state === 'active' ? 1 : 0,
    });
  }
}
