import type { CadReferenceBounds } from '../model/components';

export type CadBounds2D = {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
};

export type CadSpatialCluster = CadBounds2D & {
  weight: number;
};

export type CadPoint2D = {
  x: number;
  y: number;
};

export type CadAffine2D = readonly [number, number, number, number, number, number];

export type CadLayoutBoundsResolution = {
  center: CadPoint2D;
  contentBounds: CadBounds2D | null;
};

const DEFAULT_TARGET_LOCAL_CLUSTERS = 24;
const DEFAULT_TARGET_GLOBAL_CLUSTERS = 32;
const COMPACT_TRIGGER_FACTOR = 2;
const MIN_OUTLIER_DETECTION_WEIGHT = 50;
const CORE_COVERAGE_RATIO = 0.95;
const CONNECTED_MARGIN_RATIO = 1.5;
const OUTLIER_DIAGONAL_EXPANSION_RATIO = 2.5;
const OUTLIER_OFF_CENTER_DIAGONAL_RATIO = 1.5;

/**
 * 固定容量 2D 空间簇摘要：以 O(1) 内存保留主图与远方离群图元的空间分离结构，
 * 供精确、实例化与流式三条 DXF 解析路径共享同一稳健居中算法。
 */
export class CadSpatialClusterAccumulator {
  private readonly clusters: CadSpatialCluster[] = [];
  private readonly compactThreshold: number;
  private lastHitIndex = 0;

  constructor(private readonly targetClusters: number = DEFAULT_TARGET_LOCAL_CLUSTERS) {
    this.compactThreshold = Math.max(targetClusters + 8, targetClusters * COMPACT_TRIGGER_FACTOR);
  }

  /** 记录一条折线的 2D 包围盒及点数权重。 */
  addPolyline(points: readonly CadPoint2D[]): void {
    if (points.length === 0) return;
    let minX = points[0].x;
    let minY = points[0].y;
    let maxX = points[0].x;
    let maxY = points[0].y;
    for (let index = 1; index < points.length; index += 1) {
      const point = points[index];
      if (point.x < minX) minX = point.x;
      if (point.x > maxX) maxX = point.x;
      if (point.y < minY) minY = point.y;
      if (point.y > maxY) maxY = point.y;
    }
    this.addBox(minX, minY, maxX, maxY, points.length);
  }

  /** 将局部块簇通过 INSERT 仿射变换后并入当前累加器。 */
  addTransformedCluster(cluster: CadSpatialCluster, transform: CadAffine2D): void {
    let minX = Number.POSITIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    for (const x of [cluster.minX, cluster.maxX]) {
      for (const y of [cluster.minY, cluster.maxY]) {
        const worldX = transform[0] * x + transform[2] * y + transform[4];
        const worldY = transform[1] * x + transform[3] * y + transform[5];
        if (worldX < minX) minX = worldX;
        if (worldX > maxX) maxX = worldX;
        if (worldY < minY) minY = worldY;
        if (worldY > maxY) maxY = worldY;
      }
    }
    if (!Number.isFinite(minX) || !Number.isFinite(minY)) return;
    this.addBox(minX, minY, maxX, maxY, cluster.weight);
  }

  /** 并入一个已有的空间簇；优先 O(1) 命中局部包围簇，满额时批量压缩避免频繁 O(K²)。 */
  addBox(minX: number, minY: number, maxX: number, maxY: number, weight: number): void {
    if (
      !Number.isFinite(minX)
      || !Number.isFinite(minY)
      || !Number.isFinite(maxX)
      || !Number.isFinite(maxY)
      || !Number.isFinite(weight)
      || weight <= 0
    ) {
      return;
    }

    const length = this.clusters.length;
    if (length > 0) {
      const last = this.clusters[this.lastHitIndex < length ? this.lastHitIndex : 0];
      if (
        last.minX <= minX
        && last.maxX >= maxX
        && last.minY <= minY
        && last.maxY >= maxY
      ) {
        last.weight += weight;
        return;
      }
      for (let index = 0; index < length; index += 1) {
        const existing = this.clusters[index];
        if (
          existing.minX <= minX
          && existing.maxX >= maxX
          && existing.minY <= minY
          && existing.maxY >= maxY
        ) {
          existing.weight += weight;
          this.lastHitIndex = index;
          return;
        }
      }
    }

    this.clusters.push({ minX, minY, maxX, maxY, weight });
    if (this.clusters.length >= this.compactThreshold) {
      this.compact();
    }
  }

  /** 返回当前紧凑空间簇只读列表。 */
  getClusters(): readonly CadSpatialCluster[] {
    return this.clusters;
  }

  /** 使用最近邻缓存批量将簇数组压缩回目标容量，始终优先合并最近簇以保护远方离群簇。 */
  private compact(): void {
    const clusters = this.clusters;
    let count = clusters.length;
    const nearestIndex = new Int32Array(count);
    const nearestScore = new Float64Array(count);

    const recomputeNearest = (index: number): void => {
      let bestIndex = -1;
      let bestScore = Number.POSITIVE_INFINITY;
      const current = clusters[index];
      for (let other = 0; other < count; other += 1) {
        if (other === index) continue;
        const score = computeMergeScore(current, clusters[other]);
        if (score < bestScore) {
          bestScore = score;
          bestIndex = other;
        }
      }
      nearestIndex[index] = bestIndex;
      nearestScore[index] = bestScore;
    };

    for (let index = 0; index < count; index += 1) {
      recomputeNearest(index);
    }

    while (count > this.targetClusters) {
      let bestA = 0;
      let bestScore = nearestScore[0];
      for (let index = 1; index < count; index += 1) {
        if (nearestScore[index] < bestScore) {
          bestScore = nearestScore[index];
          bestA = index;
        }
      }
      let bestB = nearestIndex[bestA];
      if (bestB < 0 || bestB >= count || bestB === bestA) break;
      if (bestA > bestB) {
        const temp = bestA;
        bestA = bestB;
        bestB = temp;
      }

      mergeIntoCluster(clusters[bestA], clusters[bestB]);
      const last = count - 1;
      if (bestB !== last) {
        clusters[bestB] = clusters[last];
        nearestIndex[bestB] = nearestIndex[last];
        nearestScore[bestB] = nearestScore[last];
      }
      clusters.pop();
      count = last;

      recomputeNearest(bestA);
      for (let index = 0; index < count; index += 1) {
        if (index === bestA) continue;
        if (nearestIndex[index] === last) {
          nearestIndex[index] = bestB;
        }
        if (nearestIndex[index] === bestA || nearestIndex[index] === bestB) {
          recomputeNearest(index);
          continue;
        }
        const scoreToMerged = computeMergeScore(clusters[index], clusters[bestA]);
        if (scoreToMerged < nearestScore[index]) {
          nearestScore[index] = scoreToMerged;
          nearestIndex[index] = bestA;
        }
      }
    }

    this.lastHitIndex = 0;
  }
}

/** 创建用于汇总全局顶层与实例簇的累加器。 */
export function createGlobalCadClusterAccumulator(): CadSpatialClusterAccumulator {
  return new CadSpatialClusterAccumulator(DEFAULT_TARGET_GLOBAL_CLUSTERS);
}

/**
 * 识别被极少量远方离群飞线拉偏的图纸并计算稳健主体居中点；
 * 普通图纸与双主体图纸保持与全图极值中点完全一致。
 */
export function resolveCadReferenceLayoutBounds(
  fullBounds: CadBounds2D,
  clusters: readonly CadSpatialCluster[],
): CadLayoutBoundsResolution {
  const fullCenter = getBoundsMidpoint(fullBounds);
  const fullSpanX = fullBounds.maxX - fullBounds.minX;
  const fullSpanY = fullBounds.maxY - fullBounds.minY;
  const fullDiagonal = Math.hypot(fullSpanX, fullSpanY);
  if (clusters.length < 2 || !Number.isFinite(fullDiagonal) || fullDiagonal <= 1e-6) {
    return { center: fullCenter, contentBounds: null };
  }

  let totalWeight = 0;
  for (const cluster of clusters) totalWeight += cluster.weight;
  if (totalWeight < MIN_OUTLIER_DETECTION_WEIGHT) {
    return { center: fullCenter, contentBounds: null };
  }

  const medianX = computeWeightedMedianAxis(clusters, totalWeight, 'x');
  const medianY = computeWeightedMedianAxis(clusters, totalWeight, 'y');

  const ordered = clusters
    .map((cluster, index) => ({
      index,
      cluster,
      distanceToMedian: pointToBoxDistance(medianX, medianY, cluster),
    }))
    .sort((left, right) => left.distanceToMedian - right.distanceToMedian);

  const included = new Uint8Array(clusters.length);
  const coreBounds: CadBounds2D = {
    minX: Number.POSITIVE_INFINITY,
    minY: Number.POSITIVE_INFINITY,
    maxX: Number.NEGATIVE_INFINITY,
    maxY: Number.NEGATIVE_INFINITY,
  };
  let coveredWeight = 0;
  const targetWeight = totalWeight * CORE_COVERAGE_RATIO;

  for (const entry of ordered) {
    includeCluster(coreBounds, entry.cluster);
    included[entry.index] = 1;
    coveredWeight += entry.cluster.weight;
    if (coveredWeight >= targetWeight) break;
  }

  // 从核心区做自然邻近扩张，吸纳紧邻主体的图框与厂房外轮廓，隔离数倍跨度外的飞线。
  let expanded = true;
  while (expanded) {
    expanded = false;
    const coreSpan = Math.max(coreBounds.maxX - coreBounds.minX, coreBounds.maxY - coreBounds.minY, 1e-6);
    const maxGap = coreSpan * CONNECTED_MARGIN_RATIO;
    for (let index = 0; index < clusters.length; index += 1) {
      if (included[index]) continue;
      if (computeBoxGap(coreBounds, clusters[index]) <= maxGap) {
        includeCluster(coreBounds, clusters[index]);
        included[index] = 1;
        coveredWeight += clusters[index].weight;
        expanded = true;
      }
    }
  }

  if (coveredWeight / totalWeight < CORE_COVERAGE_RATIO) {
    return { center: fullCenter, contentBounds: null };
  }

  const coreDiagonal = Math.hypot(coreBounds.maxX - coreBounds.minX, coreBounds.maxY - coreBounds.minY);
  const safeCoreDiagonal = Math.max(coreDiagonal, 1e-6);
  const fullCenterOutsideCore = fullCenter.x < coreBounds.minX
    || fullCenter.x > coreBounds.maxX
    || fullCenter.y < coreBounds.minY
    || fullCenter.y > coreBounds.maxY;
  const isSeverelyExpanded = fullDiagonal >= safeCoreDiagonal * OUTLIER_DIAGONAL_EXPANSION_RATIO;
  const isOffCenterExpanded = fullCenterOutsideCore
    && fullDiagonal >= safeCoreDiagonal * OUTLIER_OFF_CENTER_DIAGONAL_RATIO;

  if (!isSeverelyExpanded && !isOffCenterExpanded) {
    return { center: fullCenter, contentBounds: null };
  }

  return {
    center: getBoundsMidpoint(coreBounds),
    contentBounds: coreBounds,
  };
}

/** 根据原始 2D 包围盒、选定居中原点和米制换算系数创建 Babylon 局部地面包围盒。 */
export function createCenteredCadReferenceBounds(
  bounds: CadBounds2D,
  center: CadPoint2D,
  unitScaleToMeters: number,
  yOffsetMeters: number,
): CadReferenceBounds {
  const midpoint = getBoundsMidpoint(bounds);
  if (center.x === midpoint.x && center.y === midpoint.y) {
    const halfSizeX = ((bounds.maxX - bounds.minX) * unitScaleToMeters) / 2;
    const halfSizeZ = ((bounds.maxY - bounds.minY) * unitScaleToMeters) / 2;
    return {
      min: { x: -halfSizeX, y: yOffsetMeters, z: -halfSizeZ },
      max: { x: halfSizeX, y: yOffsetMeters, z: halfSizeZ },
      size: { x: halfSizeX * 2, y: 0, z: halfSizeZ * 2 },
      center: { x: 0, y: yOffsetMeters, z: 0 },
    };
  }
  const minX = (bounds.minX - center.x) * unitScaleToMeters;
  const maxX = (bounds.maxX - center.x) * unitScaleToMeters;
  const minZ = (bounds.minY - center.y) * unitScaleToMeters;
  const maxZ = (bounds.maxY - center.y) * unitScaleToMeters;
  return {
    min: { x: minX, y: yOffsetMeters, z: minZ },
    max: { x: maxX, y: yOffsetMeters, z: maxZ },
    size: { x: maxX - minX, y: 0, z: maxZ - minZ },
    center: { x: (minX + maxX) / 2, y: yOffsetMeters, z: (minZ + maxZ) / 2 },
  };
}

function getBoundsMidpoint(bounds: CadBounds2D): CadPoint2D {
  return {
    x: (bounds.minX + bounds.maxX) / 2,
    y: (bounds.minY + bounds.maxY) / 2,
  };
}

function includeCluster(target: CadBounds2D, source: CadBounds2D): void {
  if (source.minX < target.minX) target.minX = source.minX;
  if (source.minY < target.minY) target.minY = source.minY;
  if (source.maxX > target.maxX) target.maxX = source.maxX;
  if (source.maxY > target.maxY) target.maxY = source.maxY;
}

function mergeIntoCluster(target: CadSpatialCluster, source: CadSpatialCluster): void {
  includeCluster(target, source);
  target.weight += source.weight;
}

function computeBoxGap(left: CadBounds2D, right: CadBounds2D): number {
  const dx = Math.max(0, left.minX - right.maxX, right.minX - left.maxX);
  const dy = Math.max(0, left.minY - right.maxY, right.minY - left.maxY);
  return Math.hypot(dx, dy);
}

function computeMergeScore(left: CadBounds2D, right: CadBounds2D): number {
  const dx = Math.max(0, left.minX - right.maxX, right.minX - left.maxX);
  const dy = Math.max(0, left.minY - right.maxY, right.minY - left.maxY);
  const gap = dx + dy;
  const mergedSpan = (Math.max(left.maxX, right.maxX) - Math.min(left.minX, right.minX))
    + (Math.max(left.maxY, right.maxY) - Math.min(left.minY, right.minY));
  const leftSpan = (left.maxX - left.minX) + (left.maxY - left.minY);
  const rightSpan = (right.maxX - right.minX) + (right.maxY - right.minY);
  const growth = Math.max(0, mergedSpan - Math.max(leftSpan, rightSpan));
  return gap * 16 + growth;
}

function pointToBoxDistance(x: number, y: number, box: CadBounds2D): number {
  const dx = x < box.minX ? box.minX - x : x > box.maxX ? x - box.maxX : 0;
  const dy = y < box.minY ? box.minY - y : y > box.maxY ? y - box.maxY : 0;
  return Math.hypot(dx, dy);
}

function computeWeightedMedianAxis(
  clusters: readonly CadSpatialCluster[],
  totalWeight: number,
  axis: 'x' | 'y',
): number {
  const sorted = clusters
    .map((cluster) => ({
      value: axis === 'x' ? (cluster.minX + cluster.maxX) / 2 : (cluster.minY + cluster.maxY) / 2,
      weight: cluster.weight,
    }))
    .sort((left, right) => left.value - right.value);
  const halfWeight = totalWeight * 0.5;
  let cumulative = 0;
  for (const item of sorted) {
    cumulative += item.weight;
    if (cumulative >= halfWeight) return item.value;
  }
  return sorted[sorted.length - 1].value;
}
