/**
 * 水平 XZ 平面二维均匀空间哈希网格（Uniform Spatial Hash Grid）。
 *
 * 用于加速手动漫游在大场景（数千货架/墙体/设备碰撞网格或代理盒）下的：
 * - 邻域碰撞网格收集（`updateColliderNeighborhood`）
 * - 垂向贴地/边缘支撑检测（`pickGround`）
 * - 胶囊穿插检测与推离（`depenetrateFromActiveAabbProxies`）
 * - 相机与天花板射线遮挡检测（`pickNearestCollisionRay`）
 *
 * 100% 数学等价保证：仅剪枝水平 XZ AABB 与查询区域严格不相交的远端条目；
 * 超大跨度地坪/厂房外壳与非有限边界条目自动归入 `largeEntries` 直查集，绝不漏判。
 */

export type UniformSpatialHashGrid2DOptions = {
  /** 单个水平格子的边长（米），默认 4m × 4m。 */
  cellSizeMeters?: number;
  /** 单个条目允许写入的最大格子数；超过该跨度的超大网格直接进入 largeEntries 直查集。 */
  maxSpanCellsPerEntry?: number;
};

type SpatialEntryRecord<T> = {
  item: T;
  finiteBounds: boolean;
  minX: number;
  minY: number;
  minZ: number;
  maxX: number;
  maxY: number;
  maxZ: number;
  minCx: number;
  maxCx: number;
  minCz: number;
  maxCz: number;
  isLarge: boolean;
  queryStamp: number;
};

export const DEFAULT_SPATIAL_HASH_CELL_SIZE_METERS = 4;
export const DEFAULT_SPATIAL_HASH_MAX_SPAN_CELLS = 16;

// 2^14 = 16,384：在 4m 格子下安全覆盖 ±65.5 km；打包结果严格落在 30-bit 无符号正整数（V8 SMI），零 HeapNumber 分配。
const CELL_COORD_BIAS = 16_384;
const CELL_COORD_SHIFT = 15;
const CELL_COORD_MIN = -CELL_COORD_BIAS;
const CELL_COORD_MAX = CELL_COORD_BIAS - 1;
const MAX_SAFE_QUERY_STAMP = 0x7fffffff;
const RAY_XZ_EPSILON = 1e-4;
const DIRECT_RAY_AABB_CELL_THRESHOLD = 16;
const MAX_RAY_BAND_STEPS = 1024;

function packCellKey(cx: number, cz: number): number {
  return ((cx + CELL_COORD_BIAS) << CELL_COORD_SHIFT) | (cz + CELL_COORD_BIAS);
}

function isCellRangePackable(minCx: number, maxCx: number, minCz: number, maxCz: number): boolean {
  return (
    minCx >= CELL_COORD_MIN
    && maxCx <= CELL_COORD_MAX
    && minCz >= CELL_COORD_MIN
    && maxCz <= CELL_COORD_MAX
  );
}

function normalizePositiveFinite(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) && value > 0 ? value : fallback;
}

function normalizePositiveInteger(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) && value >= 1 ? Math.floor(value) : fallback;
}

function rayIntersectsAabbXZ(
  originX: number,
  originZ: number,
  dirX: number,
  dirZ: number,
  length: number,
  minX: number,
  minZ: number,
  maxX: number,
  maxZ: number,
  epsilon: number,
): boolean {
  let tMin = 0;
  let tMax = length;
  const exMinX = minX - epsilon;
  const exMaxX = maxX + epsilon;
  const exMinZ = minZ - epsilon;
  const exMaxZ = maxZ + epsilon;

  if (Math.abs(dirX) <= 1e-9) {
    if (originX < exMinX || originX > exMaxX) return false;
  } else {
    const invDirX = 1 / dirX;
    let tx1 = (exMinX - originX) * invDirX;
    let tx2 = (exMaxX - originX) * invDirX;
    if (tx1 > tx2) {
      const swap = tx1;
      tx1 = tx2;
      tx2 = swap;
    }
    if (tx1 > tMin) tMin = tx1;
    if (tx2 < tMax) tMax = tx2;
    if (tMin > tMax) return false;
  }

  if (Math.abs(dirZ) <= 1e-9) {
    if (originZ < exMinZ || originZ > exMaxZ) return false;
  } else {
    const invDirZ = 1 / dirZ;
    let tz1 = (exMinZ - originZ) * invDirZ;
    let tz2 = (exMaxZ - originZ) * invDirZ;
    if (tz1 > tz2) {
      const swap = tz1;
      tz1 = tz2;
      tz2 = swap;
    }
    if (tz1 > tMin) tMin = tz1;
    if (tz2 < tMax) tMax = tz2;
    if (tMin > tMax) return false;
  }

  return tMax >= 0 && tMin <= length;
}

export class UniformSpatialHashGrid2D<T> {
  readonly cellSizeMeters: number;
  readonly maxSpanCellsPerEntry: number;
  private readonly invCellSize: number;
  private readonly records = new Map<T, SpatialEntryRecord<T>>();
  private readonly buckets = new Map<number, SpatialEntryRecord<T>[]>();
  private readonly largeEntries = new Set<SpatialEntryRecord<T>>();
  private queryStamp = 0;

  constructor(options: UniformSpatialHashGrid2DOptions = {}) {
    this.cellSizeMeters = normalizePositiveFinite(
      options.cellSizeMeters,
      DEFAULT_SPATIAL_HASH_CELL_SIZE_METERS,
    );
    this.maxSpanCellsPerEntry = normalizePositiveInteger(
      options.maxSpanCellsPerEntry,
      DEFAULT_SPATIAL_HASH_MAX_SPAN_CELLS,
    );
    this.invCellSize = 1 / this.cellSizeMeters;
  }

  get size(): number {
    return this.records.size;
  }

  get largeEntryCount(): number {
    return this.largeEntries.size;
  }

  get bucketCount(): number {
    return this.buckets.size;
  }

  has(item: T): boolean {
    return this.records.has(item);
  }

  /**
   * 插入或增量更新条目的世界 AABB。
   * 仅当条目跨桶变化时迁移桶归属；边界未变时 O(1) 原地短路返回 false。
   */
  upsert(
    item: T,
    rawMinX: number,
    rawMinY: number,
    rawMinZ: number,
    rawMaxX: number,
    rawMaxY: number,
    rawMaxZ: number,
  ): boolean {
    const finiteBounds = Number.isFinite(rawMinX)
      && Number.isFinite(rawMinY)
      && Number.isFinite(rawMinZ)
      && Number.isFinite(rawMaxX)
      && Number.isFinite(rawMaxY)
      && Number.isFinite(rawMaxZ);

    const minX = finiteBounds ? Math.min(rawMinX, rawMaxX) : Number.NEGATIVE_INFINITY;
    const minY = finiteBounds ? Math.min(rawMinY, rawMaxY) : Number.NEGATIVE_INFINITY;
    const minZ = finiteBounds ? Math.min(rawMinZ, rawMaxZ) : Number.NEGATIVE_INFINITY;
    const maxX = finiteBounds ? Math.max(rawMinX, rawMaxX) : Number.POSITIVE_INFINITY;
    const maxY = finiteBounds ? Math.max(rawMinY, rawMaxY) : Number.POSITIVE_INFINITY;
    const maxZ = finiteBounds ? Math.max(rawMinZ, rawMaxZ) : Number.POSITIVE_INFINITY;

    let minCx = 0;
    let maxCx = 0;
    let minCz = 0;
    let maxCz = 0;
    let isLarge = !finiteBounds;

    if (finiteBounds) {
      minCx = Math.floor(minX * this.invCellSize);
      maxCx = Math.floor(maxX * this.invCellSize);
      minCz = Math.floor(minZ * this.invCellSize);
      maxCz = Math.floor(maxZ * this.invCellSize);
      if (!isCellRangePackable(minCx, maxCx, minCz, maxCz)) {
        isLarge = true;
      } else {
        const spanCount = (maxCx - minCx + 1) * (maxCz - minCz + 1);
        isLarge = spanCount > this.maxSpanCellsPerEntry;
      }
    }

    const existing = this.records.get(item);
    if (existing) {
      if (
        existing.finiteBounds === finiteBounds
        && existing.minX === minX
        && existing.minY === minY
        && existing.minZ === minZ
        && existing.maxX === maxX
        && existing.maxY === maxY
        && existing.maxZ === maxZ
      ) {
        return false;
      }

      const samePlacement = existing.isLarge === isLarge
        && (
          isLarge
          || (
            existing.minCx === minCx
            && existing.maxCx === maxCx
            && existing.minCz === minCz
            && existing.maxCz === maxCz
          )
        );

      if (!samePlacement) {
        this.detachRecord(existing);
      }

      existing.finiteBounds = finiteBounds;
      existing.minX = minX;
      existing.minY = minY;
      existing.minZ = minZ;
      existing.maxX = maxX;
      existing.maxY = maxY;
      existing.maxZ = maxZ;
      existing.minCx = minCx;
      existing.maxCx = maxCx;
      existing.minCz = minCz;
      existing.maxCz = maxCz;
      existing.isLarge = isLarge;

      if (!samePlacement) {
        this.attachRecord(existing);
      }
      return true;
    }

    const record: SpatialEntryRecord<T> = {
      item,
      finiteBounds,
      minX,
      minY,
      minZ,
      maxX,
      maxY,
      maxZ,
      minCx,
      maxCx,
      minCz,
      maxCz,
      isLarge,
      queryStamp: 0,
    };
    this.records.set(item, record);
    this.attachRecord(record);
    return true;
  }

  remove(item: T): boolean {
    const existing = this.records.get(item);
    if (!existing) return false;
    this.detachRecord(existing);
    this.records.delete(item);
    return true;
  }

  clear(): void {
    this.records.clear();
    this.buckets.clear();
    this.largeEntries.clear();
    this.queryStamp = 0;
  }

  /** 查询水平 XZ 区间内所有 AABB 相交的条目，复用调用方 `out` 数组零分配去重。 */
  queryAabbXZ(
    rawMinX: number,
    rawMinZ: number,
    rawMaxX: number,
    rawMaxZ: number,
    out: T[] = [],
  ): T[] {
    out.length = 0;
    if (this.records.size === 0) return out;
    if (
      !Number.isFinite(rawMinX)
      || !Number.isFinite(rawMinZ)
      || !Number.isFinite(rawMaxX)
      || !Number.isFinite(rawMaxZ)
    ) {
      for (const record of this.records.values()) out.push(record.item);
      return out;
    }

    const qMinX = Math.min(rawMinX, rawMaxX);
    const qMaxX = Math.max(rawMinX, rawMaxX);
    const qMinZ = Math.min(rawMinZ, rawMaxZ);
    const qMaxZ = Math.max(rawMinZ, rawMaxZ);
    const stamp = this.nextQueryStamp();

    if (this.largeEntries.size > 0) {
      for (const record of this.largeEntries) {
        if (
          !record.finiteBounds
          || (record.maxX >= qMinX && record.minX <= qMaxX && record.maxZ >= qMinZ && record.minZ <= qMaxZ)
        ) {
          record.queryStamp = stamp;
          out.push(record.item);
        }
      }
    }

    if (this.buckets.size === 0) return out;

    const minCx = Math.floor(qMinX * this.invCellSize);
    const maxCx = Math.floor(qMaxX * this.invCellSize);
    const minCz = Math.floor(qMinZ * this.invCellSize);
    const maxCz = Math.floor(qMaxZ * this.invCellSize);
    const cellCount = isCellRangePackable(minCx, maxCx, minCz, maxCz)
      ? (maxCx - minCx + 1) * (maxCz - minCz + 1)
      : Number.POSITIVE_INFINITY;

    if (cellCount > Math.max(256, this.records.size)) {
      for (const record of this.records.values()) {
        if (record.isLarge || record.queryStamp === stamp) continue;
        if (record.maxX >= qMinX && record.minX <= qMaxX && record.maxZ >= qMinZ && record.minZ <= qMaxZ) {
          record.queryStamp = stamp;
          out.push(record.item);
        }
      }
      return out;
    }

    for (let cx = minCx; cx <= maxCx; cx += 1) {
      for (let cz = minCz; cz <= maxCz; cz += 1) {
        const bucket = this.buckets.get(packCellKey(cx, cz));
        if (!bucket) continue;
        for (let index = 0; index < bucket.length; index += 1) {
          const record = bucket[index];
          if (record.queryStamp === stamp) continue;
          record.queryStamp = stamp;
          if (record.maxX >= qMinX && record.minX <= qMaxX && record.maxZ >= qMinZ && record.minZ <= qMaxZ) {
            out.push(record.item);
          }
        }
      }
    }
    return out;
  }

  /** 查询覆盖水平坐标 `(x, z)`（含数值容差）的条目，常规只命中 1 个单元格 + largeEntries。 */
  queryPointXZ(x: number, z: number, epsilon = 1e-5, out: T[] = []): T[] {
    const safeEpsilon = Number.isFinite(epsilon) && epsilon >= 0 ? epsilon : 0;
    return this.queryAabbXZ(
      x - safeEpsilon,
      z - safeEpsilon,
      x + safeEpsilon,
      z + safeEpsilon,
      out,
    );
  }

  /**
   * 查询与射线水平 XZ 投影段相交的条目。
   * 短射线直接访问覆盖格 + 2D Slab 剪枝；长射线按主轴步进做宽带区间覆罩，数学保证零假阴性。
   */
  queryRayXZ(
    originX: number,
    originZ: number,
    dirX: number,
    dirZ: number,
    length: number,
    out: T[] = [],
    epsilon = RAY_XZ_EPSILON,
  ): T[] {
    out.length = 0;
    if (this.records.size === 0) return out;
    if (
      !Number.isFinite(originX)
      || !Number.isFinite(originZ)
      || !Number.isFinite(dirX)
      || !Number.isFinite(dirZ)
      || !Number.isFinite(length)
      || length <= 0
    ) {
      return out;
    }

    const eps = Number.isFinite(epsilon) && epsilon >= 0 ? epsilon : RAY_XZ_EPSILON;
    const endX = originX + dirX * length;
    const endZ = originZ + dirZ * length;
    if (!Number.isFinite(endX) || !Number.isFinite(endZ)) {
      for (const record of this.records.values()) out.push(record.item);
      return out;
    }

    const qMinX = Math.min(originX, endX) - eps;
    const qMaxX = Math.max(originX, endX) + eps;
    const qMinZ = Math.min(originZ, endZ) - eps;
    const qMaxZ = Math.max(originZ, endZ) + eps;
    const stamp = this.nextQueryStamp();

    if (this.largeEntries.size > 0) {
      for (const record of this.largeEntries) {
        if (
          !record.finiteBounds
          || rayIntersectsAabbXZ(
            originX,
            originZ,
            dirX,
            dirZ,
            length,
            record.minX,
            record.minZ,
            record.maxX,
            record.maxZ,
            eps,
          )
        ) {
          record.queryStamp = stamp;
          out.push(record.item);
        }
      }
    }

    if (this.buckets.size === 0) return out;

    const minCx = Math.floor(qMinX * this.invCellSize);
    const maxCx = Math.floor(qMaxX * this.invCellSize);
    const minCz = Math.floor(qMinZ * this.invCellSize);
    const maxCz = Math.floor(qMaxZ * this.invCellSize);

    if (!isCellRangePackable(minCx, maxCx, minCz, maxCz)) {
      this.scanRecordsForRayXZ(originX, originZ, dirX, dirZ, length, eps, stamp, out);
      return out;
    }

    const aabbCellCount = (maxCx - minCx + 1) * (maxCz - minCz + 1);
    if (aabbCellCount <= DIRECT_RAY_AABB_CELL_THRESHOLD) {
      for (let cx = minCx; cx <= maxCx; cx += 1) {
        for (let cz = minCz; cz <= maxCz; cz += 1) {
          this.visitRayBucket(cx, cz, originX, originZ, dirX, dirZ, length, eps, stamp, out);
        }
      }
      return out;
    }

    // 长射线采用按主轴步进的宽带区间覆罩：对每个主轴格求射线容差带的参数段 [t0, t1]，
    // 映射至副轴对应格区间 [otherStart, otherEnd]；数学上保证覆盖全部可能满足 rayIntersectsAabbXZ 的格子（零假阴性）。
    const spanX = maxCx - minCx + 1;
    const spanZ = maxCz - minCz + 1;
    const majorSteps = Math.max(spanX, spanZ);
    if (majorSteps > MAX_RAY_BAND_STEPS || majorSteps > this.records.size) {
      this.scanRecordsForRayXZ(originX, originZ, dirX, dirZ, length, eps, stamp, out);
      return out;
    }

    const epsPad = eps + 1e-9;
    if (spanX >= spanZ) {
      const invDirX = Math.abs(dirX) > 1e-9 ? 1 / dirX : 0;
      for (let cx = minCx; cx <= maxCx; cx += 1) {
        let t0 = 0;
        let t1 = length;
        if (invDirX !== 0) {
          const bandMinX = cx * this.cellSizeMeters - epsPad;
          const bandMaxX = (cx + 1) * this.cellSizeMeters + epsPad;
          const ta = (bandMinX - originX) * invDirX;
          const tb = (bandMaxX - originX) * invDirX;
          t0 = Math.max(0, Math.min(ta, tb));
          t1 = Math.min(length, Math.max(ta, tb));
          if (t0 > t1) continue;
        }
        const zA = originZ + dirZ * t0;
        const zB = originZ + dirZ * t1;
        const czStart = Math.max(minCz, Math.floor((Math.min(zA, zB) - epsPad) * this.invCellSize));
        const czEnd = Math.min(maxCz, Math.floor((Math.max(zA, zB) + epsPad) * this.invCellSize));
        for (let cz = czStart; cz <= czEnd; cz += 1) {
          this.visitRayBucket(cx, cz, originX, originZ, dirX, dirZ, length, eps, stamp, out);
        }
      }
    } else {
      const invDirZ = Math.abs(dirZ) > 1e-9 ? 1 / dirZ : 0;
      for (let cz = minCz; cz <= maxCz; cz += 1) {
        let t0 = 0;
        let t1 = length;
        if (invDirZ !== 0) {
          const bandMinZ = cz * this.cellSizeMeters - epsPad;
          const bandMaxZ = (cz + 1) * this.cellSizeMeters + epsPad;
          const ta = (bandMinZ - originZ) * invDirZ;
          const tb = (bandMaxZ - originZ) * invDirZ;
          t0 = Math.max(0, Math.min(ta, tb));
          t1 = Math.min(length, Math.max(ta, tb));
          if (t0 > t1) continue;
        }
        const xA = originX + dirX * t0;
        const xB = originX + dirX * t1;
        const cxStart = Math.max(minCx, Math.floor((Math.min(xA, xB) - epsPad) * this.invCellSize));
        const cxEnd = Math.min(maxCx, Math.floor((Math.max(xA, xB) + epsPad) * this.invCellSize));
        for (let cx = cxStart; cx <= cxEnd; cx += 1) {
          this.visitRayBucket(cx, cz, originX, originZ, dirX, dirZ, length, eps, stamp, out);
        }
      }
    }

    return out;
  }

  private visitRayBucket(
    cx: number,
    cz: number,
    originX: number,
    originZ: number,
    dirX: number,
    dirZ: number,
    length: number,
    eps: number,
    stamp: number,
    out: T[],
  ): void {
    const bucket = this.buckets.get(packCellKey(cx, cz));
    if (!bucket) return;
    for (let index = 0; index < bucket.length; index += 1) {
      const record = bucket[index];
      if (record.queryStamp === stamp) continue;
      record.queryStamp = stamp;
      if (
        rayIntersectsAabbXZ(
          originX,
          originZ,
          dirX,
          dirZ,
          length,
          record.minX,
          record.minZ,
          record.maxX,
          record.maxZ,
          eps,
        )
      ) {
        out.push(record.item);
      }
    }
  }

  private scanRecordsForRayXZ(
    originX: number,
    originZ: number,
    dirX: number,
    dirZ: number,
    length: number,
    eps: number,
    stamp: number,
    out: T[],
  ): void {
    for (const record of this.records.values()) {
      if (record.isLarge || record.queryStamp === stamp) continue;
      if (
        rayIntersectsAabbXZ(
          originX,
          originZ,
          dirX,
          dirZ,
          length,
          record.minX,
          record.minZ,
          record.maxX,
          record.maxZ,
          eps,
        )
      ) {
        record.queryStamp = stamp;
        out.push(record.item);
      }
    }
  }

  private attachRecord(record: SpatialEntryRecord<T>): void {
    if (record.isLarge) {
      this.largeEntries.add(record);
      return;
    }
    for (let cx = record.minCx; cx <= record.maxCx; cx += 1) {
      for (let cz = record.minCz; cz <= record.maxCz; cz += 1) {
        const key = packCellKey(cx, cz);
        let bucket = this.buckets.get(key);
        if (!bucket) {
          bucket = [];
          this.buckets.set(key, bucket);
        }
        bucket.push(record);
      }
    }
  }

  private detachRecord(record: SpatialEntryRecord<T>): void {
    if (record.isLarge) {
      this.largeEntries.delete(record);
      return;
    }
    for (let cx = record.minCx; cx <= record.maxCx; cx += 1) {
      for (let cz = record.minCz; cz <= record.maxCz; cz += 1) {
        const key = packCellKey(cx, cz);
        const bucket = this.buckets.get(key);
        if (!bucket) continue;
        const index = bucket.indexOf(record);
        if (index !== -1) {
          const lastIndex = bucket.length - 1;
          if (index !== lastIndex) bucket[index] = bucket[lastIndex];
          bucket.pop();
          if (bucket.length === 0) this.buckets.delete(key);
        }
      }
    }
  }

  private nextQueryStamp(): number {
    this.queryStamp += 1;
    if (this.queryStamp >= MAX_SAFE_QUERY_STAMP) {
      for (const record of this.records.values()) record.queryStamp = 0;
      this.queryStamp = 1;
    }
    return this.queryStamp;
  }
}
