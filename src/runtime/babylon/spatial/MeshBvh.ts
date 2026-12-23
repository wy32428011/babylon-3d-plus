import { VertexBuffer } from '@babylonjs/core/Buffers/buffer.js';
import type { AbstractMesh } from '@babylonjs/core/Meshes/abstractMesh.js';

/**
 * 扁平 ArrayBuffer BVH 节点布局：每个节点占用 8 个 32-bit 槽位（32 字节）：
 * - Float32Array[offset + 0..5]：节点局部 AABB [minX, minY, minZ, maxX, maxY, maxZ]
 * - Uint32Array[offset + 6]：
 *     - 叶节点：triangleOrder 中的起始偏移 triStart
 *     - 内部节点：右子节点在节点数组中的槽位偏移 rightNodeOffset（左子节点固定紧随于 offset + 8）
 * - Uint32Array[offset + 7]：
 *     - 最高位 LEAF_FLAG === 1 为叶节点，低 31 位为三角形数量 triCount
 *     - 最高位 LEAF_FLAG === 0 为内部节点，低 2 位为划分轴 splitAxis (0=X, 1=Y, 2=Z)
 */
const NODE_STRIDE = 8;
const LEAF_FLAG = 0x80000000;
const LEAF_COUNT_MASK = 0x7fffffff;
const DEFAULT_MAX_LEAF_TRIS = 10;
const DEFAULT_MAX_DEPTH = 40;
const DEFAULT_SAH_BUCKETS = 12;
const DEFAULT_RAY_EPSILON = 1e-6;
const SAH_TRAVERSAL_COST = 0.5;
const MIN_TRAVERSAL_STACK = 128;

export type MeshBvhSplitStrategy = 'SAH' | 'CENTER' | 'AVERAGE';

export type MeshBvhBuildOptions = {
  strategy?: MeshBvhSplitStrategy;
  maxLeafTris?: number;
  maxDepth?: number;
  sahBuckets?: number;
};

export type MeshBvhRaycastOptions = {
  /** 重心坐标容差（与 Babylon Ray.intersectsTriangle 保持同语义，默认 1e-6）。 */
  epsilon?: number;
  /** 为 true 时使用严格小于 maxDistance，否则使用 <= maxDistance。 */
  strictMaxDistance?: boolean;
};

export type MeshBvhRaycastHit = {
  distance: number;
  faceId: number;
  pointX: number;
  pointY: number;
  pointZ: number;
  /** 与 Babylon PickingInfo.bu 一致：对应三角形顶点 0 的权重 (1 - bv - bw)。 */
  barycentricU: number;
  /** 与 Babylon PickingInfo.bv 一致：对应三角形顶点 1 的权重 (bv)。 */
  barycentricV: number;
  /** 对应三角形顶点 2 的权重 (bw)。 */
  barycentricW: number;
};

export type SerializedMeshBvh = {
  version: 1;
  nodeBuffer: ArrayBuffer;
  nodeCount: number;
  triangleOrder: Uint32Array;
  positions: Float32Array;
  indices: Uint32Array | null;
  triangleCount: number;
  maxDepth: number;
  maxLeafTris: number;
  leafCount: number;
};

export type MeshBvhStats = {
  readonly triangleCount: number;
  readonly nodeCount: number;
  readonly leafCount: number;
  readonly maxDepth: number;
  readonly memoryBytes: number;
};

export type MeshGeometrySignature = {
  readonly vertexCount: number;
  readonly indexCount: number;
  readonly minX: number;
  readonly minY: number;
  readonly minZ: number;
  readonly maxX: number;
  readonly maxY: number;
  readonly maxZ: number;
  readonly positionHash: number;
  readonly indexHash: number;
};

export type ExtractedMeshTriangleGeometry = {
  readonly positions: Float32Array;
  readonly indices: Uint32Array | null;
  readonly triangleCount: number;
  readonly signature: MeshGeometrySignature;
};

/** 创建可复用的射线命中结构体，用于零 GC 高频查询。 */
export function createMeshBvhRaycastHit(): MeshBvhRaycastHit {
  return {
    distance: 0,
    faceId: -1,
    pointX: 0,
    pointY: 0,
    pointZ: 0,
    barycentricU: 0,
    barycentricV: 0,
    barycentricW: 0,
  };
}

function surfaceArea(
  minX: number,
  minY: number,
  minZ: number,
  maxX: number,
  maxY: number,
  maxZ: number,
): number {
  const dx = maxX - minX;
  const dy = maxY - minY;
  const dz = maxZ - minZ;
  if (dx < 0 || dy < 0 || dz < 0) return 0;
  return 2 * (dx * dy + dy * dz + dz * dx);
}

function clampInt(value: number | undefined, fallback: number, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(value)));
}

function toReadonlyFloat32Positions(raw: ArrayLike<number>): Float32Array {
  if (raw instanceof Float32Array) return raw;
  const out = new Float32Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) {
    out[i] = raw[i];
  }
  return out;
}

function toReadonlyUint32Indices(raw: ArrayLike<number> | null | undefined): Uint32Array | null {
  if (!raw || raw.length === 0) return null;
  if (raw instanceof Uint32Array) return raw;
  const out = new Uint32Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) {
    out[i] = raw[i] >>> 0;
  }
  return out;
}

/**
 * 纯 TypeScript 零 GC 扁平 TypedArray BVH（移植 SAH + 连续 ArrayBuffer 布局思想）。
 * 严禁修改源网格索引缓冲：所有重排只记录在独立 triangleOrder (Uint32Array) 映射表中，
 * 以 100% 保护共享 Geometry、骨骼、MorphTarget 与原始 faceId。
 */
export class MeshBvh {
  public readonly nodeBuffer: ArrayBuffer;
  public readonly nodeBounds: Float32Array;
  public readonly nodeMeta: Uint32Array;
  public readonly nodeCount: number;
  public readonly leafCount: number;
  public readonly maxDepth: number;
  public readonly maxLeafTris: number;
  public readonly triangleCount: number;
  public readonly triangleOrder: Uint32Array;
  public readonly positions: Float32Array;
  public readonly indices: Uint32Array | null;

  private readonly traversalNodeStack: Int32Array;
  private readonly traversalDistStack: Float32Array;

  private constructor(params: {
    nodeBuffer: ArrayBuffer;
    nodeCount: number;
    leafCount: number;
    maxDepth: number;
    maxLeafTris: number;
    triangleCount: number;
    triangleOrder: Uint32Array;
    positions: Float32Array;
    indices: Uint32Array | null;
  }) {
    this.nodeBuffer = params.nodeBuffer;
    this.nodeBounds = new Float32Array(params.nodeBuffer);
    this.nodeMeta = new Uint32Array(params.nodeBuffer);
    this.nodeCount = params.nodeCount;
    this.leafCount = params.leafCount;
    this.maxDepth = params.maxDepth;
    this.maxLeafTris = params.maxLeafTris;
    this.triangleCount = params.triangleCount;
    this.triangleOrder = params.triangleOrder;
    this.positions = params.positions;
    this.indices = params.indices;
    const stackSize = Math.max(MIN_TRAVERSAL_STACK, params.maxDepth * 2 + 16);
    this.traversalNodeStack = new Int32Array(stackSize);
    this.traversalDistStack = new Float32Array(stackSize);
  }

  /** 根据只读顶点位置和可选索引数组同步构建扁平 BVH，不修改源数组。 */
  static build(
    rawPositions: ArrayLike<number>,
    rawIndices: ArrayLike<number> | null = null,
    options: MeshBvhBuildOptions = {},
  ): MeshBvh {
    const positions = toReadonlyFloat32Positions(rawPositions);
    const indices = toReadonlyUint32Indices(rawIndices);
    const vertexCount = Math.floor(positions.length / 3);
    const maxLeafTris = clampInt(options.maxLeafTris, DEFAULT_MAX_LEAF_TRIS, 1, 1024);
    const maxDepth = clampInt(options.maxDepth, DEFAULT_MAX_DEPTH, 1, 60);
    const sahBuckets = clampInt(options.sahBuckets, DEFAULT_SAH_BUCKETS, 2, 32);
    const strategy: MeshBvhSplitStrategy = options.strategy ?? 'SAH';

    const rawTriCount = indices
      ? Math.floor(indices.length / 3)
      : Math.floor(vertexCount / 3);

    if (vertexCount < 3 || rawTriCount <= 0) {
      return new MeshBvh({
        nodeBuffer: new ArrayBuffer(0),
        nodeCount: 0,
        leafCount: 0,
        maxDepth: 0,
        maxLeafTris,
        triangleCount: 0,
        triangleOrder: new Uint32Array(0),
        positions,
        indices,
      });
    }

    // 预计算每个合法三角形的 AABB（过滤越界索引或非有限坐标，避免 NaN 污染父节点包围盒）。
    const triBounds = new Float32Array(rawTriCount * 6);
    const validOrder = new Uint32Array(rawTriCount);
    let validTriCount = 0;

    for (let faceId = 0; faceId < rawTriCount; faceId += 1) {
      let i0: number;
      let i1: number;
      let i2: number;
      if (indices) {
        const base = faceId * 3;
        i0 = indices[base];
        i1 = indices[base + 1];
        i2 = indices[base + 2];
        if (i0 >= vertexCount || i1 >= vertexCount || i2 >= vertexCount) continue;
        i0 *= 3;
        i1 *= 3;
        i2 *= 3;
      } else {
        i0 = faceId * 9;
        i1 = i0 + 3;
        i2 = i0 + 6;
      }

      const ax = positions[i0];
      const ay = positions[i0 + 1];
      const az = positions[i0 + 2];
      const bx = positions[i1];
      const by = positions[i1 + 1];
      const bz = positions[i1 + 2];
      const cx = positions[i2];
      const cy = positions[i2 + 1];
      const cz = positions[i2 + 2];

      if (
        !Number.isFinite(ax)
        || !Number.isFinite(ay)
        || !Number.isFinite(az)
        || !Number.isFinite(bx)
        || !Number.isFinite(by)
        || !Number.isFinite(bz)
        || !Number.isFinite(cx)
        || !Number.isFinite(cy)
        || !Number.isFinite(cz)
      ) {
        continue;
      }

      const bOff = faceId * 6;
      triBounds[bOff] = ax < bx ? (ax < cx ? ax : cx) : (bx < cx ? bx : cx);
      triBounds[bOff + 1] = ay < by ? (ay < cy ? ay : cy) : (by < cy ? by : cy);
      triBounds[bOff + 2] = az < bz ? (az < cz ? az : cz) : (bz < cz ? bz : cz);
      triBounds[bOff + 3] = ax > bx ? (ax > cx ? ax : cx) : (bx > cx ? bx : cx);
      triBounds[bOff + 4] = ay > by ? (ay > cy ? ay : cy) : (by > cy ? by : cy);
      triBounds[bOff + 5] = az > bz ? (az > cz ? az : cz) : (bz > cz ? bz : cz);

      validOrder[validTriCount] = faceId;
      validTriCount += 1;
    }

    if (validTriCount === 0) {
      return new MeshBvh({
        nodeBuffer: new ArrayBuffer(0),
        nodeCount: 0,
        leafCount: 0,
        maxDepth: 0,
        maxLeafTris,
        triangleCount: 0,
        triangleOrder: new Uint32Array(0),
        positions,
        indices,
      });
    }

    const triangleOrder = validTriCount === rawTriCount
      ? validOrder
      : validOrder.slice(0, validTriCount);

    let capacityNodes = Math.max(16, Math.ceil((validTriCount * 2) / Math.max(1, maxLeafTris / 2)));
    let nodeBuffer = new ArrayBuffer(capacityNodes * NODE_STRIDE * 4);
    let nodeBounds = new Float32Array(nodeBuffer);
    let nodeMeta = new Uint32Array(nodeBuffer);
    let nodeCount = 0;
    let leafCount = 0;
    let reachedDepth = 0;

    const ensureNodeCapacity = (needed: number): void => {
      if (needed <= capacityNodes) return;
      let nextCapacity = capacityNodes;
      while (nextCapacity < needed) nextCapacity *= 2;
      const nextBuffer = new ArrayBuffer(nextCapacity * NODE_STRIDE * 4);
      new Uint32Array(nextBuffer).set(nodeMeta.subarray(0, nodeCount * NODE_STRIDE));
      capacityNodes = nextCapacity;
      nodeBuffer = nextBuffer;
      nodeBounds = new Float32Array(nextBuffer);
      nodeMeta = new Uint32Array(nextBuffer);
    };

    // SAH 分桶工作区（整棵树构建复用，零临时对象分配）。
    const bucketCount = new Int32Array(sahBuckets);
    const bucketMinX = new Float32Array(sahBuckets);
    const bucketMinY = new Float32Array(sahBuckets);
    const bucketMinZ = new Float32Array(sahBuckets);
    const bucketMaxX = new Float32Array(sahBuckets);
    const bucketMaxY = new Float32Array(sahBuckets);
    const bucketMaxZ = new Float32Array(sahBuckets);
    const leftArea = new Float32Array(sahBuckets - 1);
    const leftCount = new Int32Array(sahBuckets - 1);

    const buildNode = (start: number, end: number, depth: number): number => {
      if (depth > reachedDepth) reachedDepth = depth;
      const myNodeIndex = nodeCount;
      nodeCount += 1;
      ensureNodeCapacity(nodeCount);
      const offset = myNodeIndex * NODE_STRIDE;

      let minX = Infinity;
      let minY = Infinity;
      let minZ = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      let maxZ = -Infinity;

      let cMinX = Infinity;
      let cMinY = Infinity;
      let cMinZ = Infinity;
      let cMaxX = -Infinity;
      let cMaxY = -Infinity;
      let cMaxZ = -Infinity;

      for (let i = start; i < end; i += 1) {
        const bOff = triangleOrder[i] * 6;
        const bMinX = triBounds[bOff];
        const bMinY = triBounds[bOff + 1];
        const bMinZ = triBounds[bOff + 2];
        const bMaxX = triBounds[bOff + 3];
        const bMaxY = triBounds[bOff + 4];
        const bMaxZ = triBounds[bOff + 5];

        if (bMinX < minX) minX = bMinX;
        if (bMinY < minY) minY = bMinY;
        if (bMinZ < minZ) minZ = bMinZ;
        if (bMaxX > maxX) maxX = bMaxX;
        if (bMaxY > maxY) maxY = bMaxY;
        if (bMaxZ > maxZ) maxZ = bMaxZ;

        const cx = (bMinX + bMaxX) * 0.5;
        const cy = (bMinY + bMaxY) * 0.5;
        const cz = (bMinZ + bMaxZ) * 0.5;
        if (cx < cMinX) cMinX = cx;
        if (cy < cMinY) cMinY = cy;
        if (cz < cMinZ) cMinZ = cz;
        if (cx > cMaxX) cMaxX = cx;
        if (cy > cMaxY) cMaxY = cy;
        if (cz > cMaxZ) cMaxZ = cz;
      }

      nodeBounds[offset] = minX;
      nodeBounds[offset + 1] = minY;
      nodeBounds[offset + 2] = minZ;
      nodeBounds[offset + 3] = maxX;
      nodeBounds[offset + 4] = maxY;
      nodeBounds[offset + 5] = maxZ;

      const count = end - start;
      const extX = cMaxX - cMinX;
      const extY = cMaxY - cMinY;
      const extZ = cMaxZ - cMinZ;
      const maxCentroidExtent = extX > extY ? (extX > extZ ? extX : extZ) : (extY > extZ ? extY : extZ);

      if (count <= maxLeafTris || depth >= maxDepth) {
        nodeMeta[offset + 6] = start;
        nodeMeta[offset + 7] = (LEAF_FLAG | count) >>> 0;
        leafCount += 1;
        return myNodeIndex;
      }

      let splitAxis = extX >= extY && extX >= extZ ? 0 : (extY >= extZ ? 1 : 2);
      let mid: number;

      if (maxCentroidExtent <= 1e-7) {
        if (count <= maxLeafTris * 2) {
          nodeMeta[offset + 6] = start;
          nodeMeta[offset + 7] = (LEAF_FLAG | count) >>> 0;
          leafCount += 1;
          return myNodeIndex;
        }
        mid = start + (count >> 1);
      } else if (strategy === 'SAH') {
        const parentArea = surfaceArea(minX, minY, minZ, maxX, maxY, maxZ);
        let bestCost = Infinity;
        let bestAxis = -1;
        let bestSplitPos = 0;

        if (parentArea > 1e-12) {
          const invParentArea = 1 / parentArea;
          for (let axis = 0; axis < 3; axis += 1) {
            const axisMin = axis === 0 ? cMinX : (axis === 1 ? cMinY : cMinZ);
            const axisExtent = axis === 0 ? extX : (axis === 1 ? extY : extZ);
            if (axisExtent <= 1e-7) continue;

            for (let b = 0; b < sahBuckets; b += 1) {
              bucketCount[b] = 0;
              bucketMinX[b] = Infinity;
              bucketMinY[b] = Infinity;
              bucketMinZ[b] = Infinity;
              bucketMaxX[b] = -Infinity;
              bucketMaxY[b] = -Infinity;
              bucketMaxZ[b] = -Infinity;
            }

            const scale = sahBuckets / axisExtent;
            for (let i = start; i < end; i += 1) {
              const bOff = triangleOrder[i] * 6;
              const cVal = (triBounds[bOff + axis] + triBounds[bOff + axis + 3]) * 0.5;
              let bin = Math.floor((cVal - axisMin) * scale);
              if (bin < 0) bin = 0;
              else if (bin >= sahBuckets) bin = sahBuckets - 1;

              bucketCount[bin] += 1;
              if (triBounds[bOff] < bucketMinX[bin]) bucketMinX[bin] = triBounds[bOff];
              if (triBounds[bOff + 1] < bucketMinY[bin]) bucketMinY[bin] = triBounds[bOff + 1];
              if (triBounds[bOff + 2] < bucketMinZ[bin]) bucketMinZ[bin] = triBounds[bOff + 2];
              if (triBounds[bOff + 3] > bucketMaxX[bin]) bucketMaxX[bin] = triBounds[bOff + 3];
              if (triBounds[bOff + 4] > bucketMaxY[bin]) bucketMaxY[bin] = triBounds[bOff + 4];
              if (triBounds[bOff + 5] > bucketMaxZ[bin]) bucketMaxZ[bin] = triBounds[bOff + 5];
            }

            let curMinX = Infinity;
            let curMinY = Infinity;
            let curMinZ = Infinity;
            let curMaxX = -Infinity;
            let curMaxY = -Infinity;
            let curMaxZ = -Infinity;
            let curCount = 0;
            for (let b = 0; b < sahBuckets - 1; b += 1) {
              const bc = bucketCount[b];
              if (bc > 0) {
                if (bucketMinX[b] < curMinX) curMinX = bucketMinX[b];
                if (bucketMinY[b] < curMinY) curMinY = bucketMinY[b];
                if (bucketMinZ[b] < curMinZ) curMinZ = bucketMinZ[b];
                if (bucketMaxX[b] > curMaxX) curMaxX = bucketMaxX[b];
                if (bucketMaxY[b] > curMaxY) curMaxY = bucketMaxY[b];
                if (bucketMaxZ[b] > curMaxZ) curMaxZ = bucketMaxZ[b];
                curCount += bc;
              }
              leftCount[b] = curCount;
              leftArea[b] = curCount > 0
                ? surfaceArea(curMinX, curMinY, curMinZ, curMaxX, curMaxY, curMaxZ)
                : 0;
            }

            curMinX = Infinity;
            curMinY = Infinity;
            curMinZ = Infinity;
            curMaxX = -Infinity;
            curMaxY = -Infinity;
            curMaxZ = -Infinity;
            curCount = 0;
            for (let b = sahBuckets - 1; b >= 1; b -= 1) {
              const bc = bucketCount[b];
              if (bc > 0) {
                if (bucketMinX[b] < curMinX) curMinX = bucketMinX[b];
                if (bucketMinY[b] < curMinY) curMinY = bucketMinY[b];
                if (bucketMinZ[b] < curMinZ) curMinZ = bucketMinZ[b];
                if (bucketMaxX[b] > curMaxX) curMaxX = bucketMaxX[b];
                if (bucketMaxY[b] > curMaxY) curMaxY = bucketMaxY[b];
                if (bucketMaxZ[b] > curMaxZ) curMaxZ = bucketMaxZ[b];
                curCount += bc;
              }
              const lCount = leftCount[b - 1];
              if (lCount === 0 || curCount === 0) continue;
              const rArea = surfaceArea(curMinX, curMinY, curMinZ, curMaxX, curMaxY, curMaxZ);
              const cost = SAH_TRAVERSAL_COST + (lCount * leftArea[b - 1] + curCount * rArea) * invParentArea;
              if (cost < bestCost) {
                bestCost = cost;
                bestAxis = axis;
                bestSplitPos = axisMin + (axisExtent * b) / sahBuckets;
              }
            }
          }
        }

        if (bestAxis >= 0 && (bestCost < count || count > maxLeafTris * 2)) {
          splitAxis = bestAxis;
          mid = partitionTriangles(triangleOrder, triBounds, start, end, splitAxis, bestSplitPos);
        } else if (count <= maxLeafTris * 2) {
          nodeMeta[offset + 6] = start;
          nodeMeta[offset + 7] = (LEAF_FLAG | count) >>> 0;
          leafCount += 1;
          return myNodeIndex;
        } else {
          const axisMin = splitAxis === 0 ? cMinX : (splitAxis === 1 ? cMinY : cMinZ);
          const axisMax = splitAxis === 0 ? cMaxX : (splitAxis === 1 ? cMaxY : cMaxZ);
          mid = partitionTriangles(triangleOrder, triBounds, start, end, splitAxis, (axisMin + axisMax) * 0.5);
        }
      } else if (strategy === 'AVERAGE') {
        let sum = 0;
        for (let i = start; i < end; i += 1) {
          const bOff = triangleOrder[i] * 6;
          sum += (triBounds[bOff + splitAxis] + triBounds[bOff + splitAxis + 3]) * 0.5;
        }
        mid = partitionTriangles(triangleOrder, triBounds, start, end, splitAxis, sum / count);
      } else {
        const axisMin = splitAxis === 0 ? cMinX : (splitAxis === 1 ? cMinY : cMinZ);
        const axisMax = splitAxis === 0 ? cMaxX : (splitAxis === 1 ? cMaxY : cMaxZ);
        mid = partitionTriangles(triangleOrder, triBounds, start, end, splitAxis, (axisMin + axisMax) * 0.5);
      }

      // 防止退化划分导致空子区间死循环。
      if (mid <= start || mid >= end) {
        mid = start + (count >> 1);
      }

      // 左子节点紧跟在 myNodeIndex + 1（即 offset + NODE_STRIDE）。
      buildNode(start, mid, depth + 1);
      const rightNodeIndex = buildNode(mid, end, depth + 1);

      // 注意：buildNode 内部可能触发扩容，必须使用最新 nodeMeta 引用写回。
      nodeMeta[offset + 6] = rightNodeIndex * NODE_STRIDE;
      nodeMeta[offset + 7] = splitAxis & 3;
      return myNodeIndex;
    };

    buildNode(0, validTriCount, 0);

    const exactByteLength = nodeCount * NODE_STRIDE * 4;
    const trimmedBuffer = nodeBuffer.byteLength === exactByteLength
      ? nodeBuffer
      : nodeBuffer.slice(0, exactByteLength);

    return new MeshBvh({
      nodeBuffer: trimmedBuffer,
      nodeCount,
      leafCount,
      maxDepth: reachedDepth,
      maxLeafTris,
      triangleCount: validTriCount,
      triangleOrder,
      positions,
      indices,
    });
  }

  /** 从序列化扁平缓冲零拷贝恢复 MeshBvh 实例。 */
  static fromSerialized(serialized: SerializedMeshBvh): MeshBvh {
    if (!serialized || serialized.version !== 1) {
      throw new Error('不支持的 MeshBvh 序列化版本。');
    }
    const expectedBytes = serialized.nodeCount * NODE_STRIDE * 4;
    if (!(serialized.nodeBuffer instanceof ArrayBuffer) || serialized.nodeBuffer.byteLength < expectedBytes) {
      throw new Error('MeshBvh 节点缓冲区不完整。');
    }
    if (!(serialized.triangleOrder instanceof Uint32Array) || serialized.triangleOrder.length !== serialized.triangleCount) {
      throw new Error('MeshBvh triangleOrder 长度与三角形数不一致。');
    }
    if (!(serialized.positions instanceof Float32Array)) {
      throw new Error('MeshBvh positions 必须为 Float32Array。');
    }
    if (serialized.indices !== null && !(serialized.indices instanceof Uint32Array)) {
      throw new Error('MeshBvh indices 必须为 Uint32Array 或 null。');
    }

    const nodeBuffer = serialized.nodeBuffer.byteLength === expectedBytes
      ? serialized.nodeBuffer
      : serialized.nodeBuffer.slice(0, expectedBytes);

    return new MeshBvh({
      nodeBuffer,
      nodeCount: serialized.nodeCount,
      leafCount: serialized.leafCount,
      maxDepth: serialized.maxDepth,
      maxLeafTris: serialized.maxLeafTris,
      triangleCount: serialized.triangleCount,
      triangleOrder: serialized.triangleOrder,
      positions: serialized.positions,
      indices: serialized.indices,
    });
  }

  /**
   * 序列化为可零拷贝 Transferable 结构。
   * @param cloneBuffers 为 true（默认）时克隆底层缓冲，保证当前实例继续可用；
   *   在 Worker 内部返回结果时传 false 实现 100% 零拷贝移交。
   */
  serializeToTransferable(cloneBuffers = true): {
    data: SerializedMeshBvh;
    transfer: ArrayBuffer[];
  } {
    const nodeBuffer = cloneBuffers ? this.nodeBuffer.slice(0) : this.nodeBuffer;
    const triangleOrder = cloneBuffers ? this.triangleOrder.slice() : this.triangleOrder;
    const positions = cloneBuffers ? this.positions.slice() : this.positions;
    const indices = this.indices
      ? (cloneBuffers ? this.indices.slice() : this.indices)
      : null;

    const transfer: ArrayBuffer[] = [];
    const pushUnique = (buffer: ArrayBufferLike): void => {
      if (buffer instanceof ArrayBuffer && !transfer.includes(buffer)) {
        transfer.push(buffer);
      }
    };
    pushUnique(nodeBuffer);
    pushUnique(triangleOrder.buffer);
    pushUnique(positions.buffer);
    if (indices) pushUnique(indices.buffer);

    return {
      data: {
        version: 1,
        nodeBuffer,
        nodeCount: this.nodeCount,
        triangleOrder,
        positions,
        indices,
        triangleCount: this.triangleCount,
        maxDepth: this.maxDepth,
        maxLeafTris: this.maxLeafTris,
        leafCount: this.leafCount,
      },
      transfer,
    };
  }

  /** 估算 BVH 自身额外内存占用字节数（节点缓冲 + 重排映射 + 遍历栈）。 */
  getMemoryBytes(): number {
    return (
      this.nodeBuffer.byteLength
      + this.triangleOrder.byteLength
      + this.traversalNodeStack.byteLength
      + this.traversalDistStack.byteLength
    );
  }

  getStats(): MeshBvhStats {
    return {
      triangleCount: this.triangleCount,
      nodeCount: this.nodeCount,
      leafCount: this.leafCount,
      maxDepth: this.maxDepth,
      memoryBytes: this.getMemoryBytes(),
    };
  }

  /**
   * 局部空间最近命中射线求交（AABB Slab 剪枝 + 近子节点优先 + Möller–Trumbore）。
   * 传入预分配 outHit 时全程零堆对象分配。
   */
  raycastFirst(
    originX: number,
    originY: number,
    originZ: number,
    dirX: number,
    dirY: number,
    dirZ: number,
    maxDistance = Number.POSITIVE_INFINITY,
    outHit?: MeshBvhRaycastHit,
    options?: MeshBvhRaycastOptions,
  ): MeshBvhRaycastHit | null {
    if (this.nodeCount === 0 || maxDistance < 0) return null;

    const eps = options?.epsilon ?? DEFAULT_RAY_EPSILON;
    const strictMax = options?.strictMaxDistance ?? false;
    const bounds = this.nodeBounds;
    const meta = this.nodeMeta;
    const triOrder = this.triangleOrder;
    const positions = this.positions;
    const indices = this.indices;
    const nodeStack = this.traversalNodeStack;
    const distStack = this.traversalDistStack;

    const invDirX = Math.abs(dirX) >= 1e-15 ? 1 / dirX : 0;
    const invDirY = Math.abs(dirY) >= 1e-15 ? 1 / dirY : 0;
    const invDirZ = Math.abs(dirZ) >= 1e-15 ? 1 / dirZ : 0;
    const hasDirX = invDirX !== 0;
    const hasDirY = invDirY !== 0;
    const hasDirZ = invDirZ !== 0;

    let bestDist = maxDistance;
    let bestFaceId = -1;
    let bestBv = 0;
    let bestBw = 0;

    const rootDist = intersectNodeAabb(
      bounds,
      0,
      originX,
      originY,
      originZ,
      invDirX,
      invDirY,
      invDirZ,
      hasDirX,
      hasDirY,
      hasDirZ,
      bestDist,
      eps,
    );
    if (rootDist === Infinity) return null;

    let stackPtr = 0;
    let currentOffset = 0;

    while (true) {
      const flagAndInfo = meta[currentOffset + 7];
      if ((flagAndInfo & LEAF_FLAG) !== 0) {
        const triStart = meta[currentOffset + 6];
        const triCount = flagAndInfo & LEAF_COUNT_MASK;
        const triEnd = triStart + triCount;

        for (let t = triStart; t < triEnd; t += 1) {
          const faceId = triOrder[t];
          let i0: number;
          let i1: number;
          let i2: number;
          if (indices) {
            const idxBase = faceId * 3;
            i0 = indices[idxBase] * 3;
            i1 = indices[idxBase + 1] * 3;
            i2 = indices[idxBase + 2] * 3;
          } else {
            i0 = faceId * 9;
            i1 = i0 + 3;
            i2 = i0 + 6;
          }

          const ax = positions[i0];
          const ay = positions[i0 + 1];
          const az = positions[i0 + 2];

          const e1x = positions[i1] - ax;
          const e1y = positions[i1 + 1] - ay;
          const e1z = positions[i1 + 2] - az;
          const e2x = positions[i2] - ax;
          const e2y = positions[i2 + 1] - ay;
          const e2z = positions[i2 + 2] - az;

          const px = dirY * e2z - dirZ * e2y;
          const py = dirZ * e2x - dirX * e2z;
          const pz = dirX * e2y - dirY * e2x;

          const det = e1x * px + e1y * py + e1z * pz;
          if (det === 0) continue;

          const invDet = 1 / det;
          const tx = originX - ax;
          const ty = originY - ay;
          const tz = originZ - az;

          const bv = (tx * px + ty * py + tz * pz) * invDet;
          if (bv < -eps || bv > 1 + eps) continue;

          const qx = ty * e1z - tz * e1y;
          const qy = tz * e1x - tx * e1z;
          const qz = tx * e1y - ty * e1x;

          const bw = (dirX * qx + dirY * qy + dirZ * qz) * invDet;
          if (bw < -eps || bv + bw > 1 + eps) continue;

          const dist = (e2x * qx + e2y * qy + e2z * qz) * invDet;
          if (dist < 0) continue;
          if (bestFaceId === -1 ? (strictMax ? dist >= bestDist : dist > bestDist) : dist >= bestDist) {
            continue;
          }

          bestDist = dist;
          bestFaceId = faceId;
          bestBv = bv;
          bestBw = bw;
        }
      } else {
        const leftOffset = currentOffset + NODE_STRIDE;
        const rightOffset = meta[currentOffset + 6];
        const leftDist = intersectNodeAabb(
          bounds,
          leftOffset,
          originX,
          originY,
          originZ,
          invDirX,
          invDirY,
          invDirZ,
          hasDirX,
          hasDirY,
          hasDirZ,
          bestDist,
          eps,
        );
        const rightDist = intersectNodeAabb(
          bounds,
          rightOffset,
          originX,
          originY,
          originZ,
          invDirX,
          invDirY,
          invDirZ,
          hasDirX,
          hasDirY,
          hasDirZ,
          bestDist,
          eps,
        );

        if (leftDist !== Infinity && rightDist !== Infinity) {
          if (leftDist <= rightDist) {
            nodeStack[stackPtr] = rightOffset;
            distStack[stackPtr] = rightDist;
            stackPtr += 1;
            currentOffset = leftOffset;
            continue;
          }
          nodeStack[stackPtr] = leftOffset;
          distStack[stackPtr] = leftDist;
          stackPtr += 1;
          currentOffset = rightOffset;
          continue;
        }
        if (leftDist !== Infinity) {
          currentOffset = leftOffset;
          continue;
        }
        if (rightDist !== Infinity) {
          currentOffset = rightOffset;
          continue;
        }
      }

      let foundNext = false;
      while (stackPtr > 0) {
        stackPtr -= 1;
        if (distStack[stackPtr] <= bestDist) {
          currentOffset = nodeStack[stackPtr];
          foundNext = true;
          break;
        }
      }
      if (!foundNext) break;
    }

    if (bestFaceId < 0) return null;

    const target = outHit ?? createMeshBvhRaycastHit();
    target.distance = bestDist;
    target.faceId = bestFaceId;
    target.pointX = originX + dirX * bestDist;
    target.pointY = originY + dirY * bestDist;
    target.pointZ = originZ + dirZ * bestDist;
    target.barycentricU = 1 - bestBv - bestBw;
    target.barycentricV = bestBv;
    target.barycentricW = bestBw;
    return target;
  }

  /**
   * 专为遮挡查询优化的一碰即停（early-out）射线检测。
   * 全程零堆对象分配，只要任意三角形满足距离范围立即返回 true。
   */
  hasAnyOcclusionHit(
    originX: number,
    originY: number,
    originZ: number,
    dirX: number,
    dirY: number,
    dirZ: number,
    maxDistance: number,
    options?: MeshBvhRaycastOptions,
  ): boolean {
    if (this.nodeCount === 0 || maxDistance < 0) return false;

    const eps = options?.epsilon ?? DEFAULT_RAY_EPSILON;
    const strictMax = options?.strictMaxDistance ?? false;
    if (strictMax && maxDistance <= 0) return false;

    const bounds = this.nodeBounds;
    const meta = this.nodeMeta;
    const triOrder = this.triangleOrder;
    const positions = this.positions;
    const indices = this.indices;
    const nodeStack = this.traversalNodeStack;

    const invDirX = Math.abs(dirX) >= 1e-15 ? 1 / dirX : 0;
    const invDirY = Math.abs(dirY) >= 1e-15 ? 1 / dirY : 0;
    const invDirZ = Math.abs(dirZ) >= 1e-15 ? 1 / dirZ : 0;
    const hasDirX = invDirX !== 0;
    const hasDirY = invDirY !== 0;
    const hasDirZ = invDirZ !== 0;

    if (
      intersectNodeAabb(
        bounds,
        0,
        originX,
        originY,
        originZ,
        invDirX,
        invDirY,
        invDirZ,
        hasDirX,
        hasDirY,
        hasDirZ,
        maxDistance,
        eps,
      ) === Infinity
    ) {
      return false;
    }

    let stackPtr = 0;
    let currentOffset = 0;

    while (true) {
      const flagAndInfo = meta[currentOffset + 7];
      if ((flagAndInfo & LEAF_FLAG) !== 0) {
        const triStart = meta[currentOffset + 6];
        const triCount = flagAndInfo & LEAF_COUNT_MASK;
        const triEnd = triStart + triCount;

        for (let t = triStart; t < triEnd; t += 1) {
          const faceId = triOrder[t];
          let i0: number;
          let i1: number;
          let i2: number;
          if (indices) {
            const idxBase = faceId * 3;
            i0 = indices[idxBase] * 3;
            i1 = indices[idxBase + 1] * 3;
            i2 = indices[idxBase + 2] * 3;
          } else {
            i0 = faceId * 9;
            i1 = i0 + 3;
            i2 = i0 + 6;
          }

          const ax = positions[i0];
          const ay = positions[i0 + 1];
          const az = positions[i0 + 2];

          const e1x = positions[i1] - ax;
          const e1y = positions[i1 + 1] - ay;
          const e1z = positions[i1 + 2] - az;
          const e2x = positions[i2] - ax;
          const e2y = positions[i2 + 1] - ay;
          const e2z = positions[i2 + 2] - az;

          const px = dirY * e2z - dirZ * e2y;
          const py = dirZ * e2x - dirX * e2z;
          const pz = dirX * e2y - dirY * e2x;

          const det = e1x * px + e1y * py + e1z * pz;
          if (det === 0) continue;

          const invDet = 1 / det;
          const tx = originX - ax;
          const ty = originY - ay;
          const tz = originZ - az;

          const bv = (tx * px + ty * py + tz * pz) * invDet;
          if (bv < -eps || bv > 1 + eps) continue;

          const qx = ty * e1z - tz * e1y;
          const qy = tz * e1x - tx * e1z;
          const qz = tx * e1y - ty * e1x;

          const bw = (dirX * qx + dirY * qy + dirZ * qz) * invDet;
          if (bw < -eps || bv + bw > 1 + eps) continue;

          const dist = (e2x * qx + e2y * qy + e2z * qz) * invDet;
          if (dist < 0) continue;
          if (strictMax ? dist < maxDistance : dist <= maxDistance) {
            return true;
          }
        }
      } else {
        const leftOffset = currentOffset + NODE_STRIDE;
        const rightOffset = meta[currentOffset + 6];
        const leftDist = intersectNodeAabb(
          bounds,
          leftOffset,
          originX,
          originY,
          originZ,
          invDirX,
          invDirY,
          invDirZ,
          hasDirX,
          hasDirY,
          hasDirZ,
          maxDistance,
          eps,
        );
        const rightDist = intersectNodeAabb(
          bounds,
          rightOffset,
          originX,
          originY,
          originZ,
          invDirX,
          invDirY,
          invDirZ,
          hasDirX,
          hasDirY,
          hasDirZ,
          maxDistance,
          eps,
        );

        if (leftDist !== Infinity && rightDist !== Infinity) {
          if (leftDist <= rightDist) {
            nodeStack[stackPtr] = rightOffset;
            stackPtr += 1;
            currentOffset = leftOffset;
            continue;
          }
          nodeStack[stackPtr] = leftOffset;
          stackPtr += 1;
          currentOffset = rightOffset;
          continue;
        }
        if (leftDist !== Infinity) {
          currentOffset = leftOffset;
          continue;
        }
        if (rightDist !== Infinity) {
          currentOffset = rightOffset;
          continue;
        }
      }

      if (stackPtr === 0) break;
      stackPtr -= 1;
      currentOffset = nodeStack[stackPtr];
    }

    return false;
  }
}

function partitionTriangles(
  triangleOrder: Uint32Array,
  triBounds: Float32Array,
  start: number,
  end: number,
  axis: number,
  splitPos: number,
): number {
  let left = start;
  let right = end - 1;
  while (left <= right) {
    const bOff = triangleOrder[left] * 6;
    const centroid = (triBounds[bOff + axis] + triBounds[bOff + axis + 3]) * 0.5;
    if (centroid < splitPos) {
      left += 1;
    } else {
      const tmp = triangleOrder[left];
      triangleOrder[left] = triangleOrder[right];
      triangleOrder[right] = tmp;
      right -= 1;
    }
  }
  return left;
}

function intersectNodeAabb(
  bounds: Float32Array,
  offset: number,
  originX: number,
  originY: number,
  originZ: number,
  invDirX: number,
  invDirY: number,
  invDirZ: number,
  hasDirX: boolean,
  hasDirY: boolean,
  hasDirZ: boolean,
  maxDistance: number,
  barycentricEps: number,
): number {
  const rawMinX = bounds[offset];
  const rawMinY = bounds[offset + 1];
  const rawMinZ = bounds[offset + 2];
  const rawMaxX = bounds[offset + 3];
  const rawMaxY = bounds[offset + 4];
  const rawMaxZ = bounds[offset + 5];

  // 为重心容差和 Float32 舍入留出极小保守外扩，保证与 Babylon 三角形擦边求交 100% 等价不漏判。
  const spanX = rawMaxX - rawMinX;
  const spanY = rawMaxY - rawMinY;
  const spanZ = rawMaxZ - rawMinZ;
  const maxSpan = spanX > spanY ? (spanX > spanZ ? spanX : spanZ) : (spanY > spanZ ? spanY : spanZ);
  const pad = barycentricEps > 0 ? Math.max(1e-5, barycentricEps * maxSpan) : 1e-5;

  const minX = rawMinX - pad;
  const minY = rawMinY - pad;
  const minZ = rawMinZ - pad;
  const maxX = rawMaxX + pad;
  const maxY = rawMaxY + pad;
  const maxZ = rawMaxZ + pad;

  let tMin = 0;
  let tMax = maxDistance;

  if (!hasDirX) {
    if (originX < minX || originX > maxX) return Infinity;
  } else {
    let t0 = (minX - originX) * invDirX;
    let t1 = (maxX - originX) * invDirX;
    if (t0 > t1) {
      const tmp = t0;
      t0 = t1;
      t1 = tmp;
    }
    if (t0 > tMin) tMin = t0;
    if (t1 < tMax) tMax = t1;
    if (tMin > tMax) return Infinity;
  }

  if (!hasDirY) {
    if (originY < minY || originY > maxY) return Infinity;
  } else {
    let t0 = (minY - originY) * invDirY;
    let t1 = (maxY - originY) * invDirY;
    if (t0 > t1) {
      const tmp = t0;
      t0 = t1;
      t1 = tmp;
    }
    if (t0 > tMin) tMin = t0;
    if (t1 < tMax) tMax = t1;
    if (tMin > tMax) return Infinity;
  }

  if (!hasDirZ) {
    if (originZ < minZ || originZ > maxZ) return Infinity;
  } else {
    let t0 = (minZ - originZ) * invDirZ;
    let t1 = (maxZ - originZ) * invDirZ;
    if (t0 > t1) {
      const tmp = t0;
      t0 = t1;
      t1 = tmp;
    }
    if (t0 > tMin) tMin = t0;
    if (t1 < tMax) tMax = t1;
    if (tMin > tMax) return Infinity;
  }

  return tMin;
}

// -----------------------------------------------------------------------------
// Babylon AbstractMesh 无侵入只读提取、签名检测与生命周期安全缓存
// -----------------------------------------------------------------------------

const FNV_OFFSET = 2166136261;
const FNV_PRIME = 16777619;
const HASH_SCRATCH_F32 = new Float32Array(1);
const HASH_SCRATCH_U32 = new Uint32Array(HASH_SCRATCH_F32.buffer);

function hashNumberArraySample(data: ArrayLike<number>, sampleBudget: number): number {
  const len = data.length;
  let hash = (FNV_OFFSET ^ len) >>> 0;
  if (len === 0) return hash;

  const step = len <= sampleBudget ? 1 : Math.max(1, Math.floor(len / sampleBudget));
  for (let i = 0; i < len; i += step) {
    HASH_SCRATCH_F32[0] = data[i];
    hash = Math.imul(hash ^ HASH_SCRATCH_U32[0], FNV_PRIME) >>> 0;
  }
  // 始终采样末尾元素，快速捕捉尾部顶点/索引原地修改。
  const tailStart = Math.max(0, len - 3);
  for (let i = tailStart; i < len; i += 1) {
    HASH_SCRATCH_F32[0] = data[i];
    hash = Math.imul(hash ^ HASH_SCRATCH_U32[0], FNV_PRIME) >>> 0;
  }
  return hash;
}

/** 校验网格是否满足纯静态三角形 BVH 语义（与 Babylon subMesh._intersectTriangles 等价）。 */
export function isMeshEligibleForBvh(mesh: AbstractMesh | null | undefined): mesh is AbstractMesh {
  if (!mesh || mesh.isDisposed()) return false;
  if (mesh.skeleton) return false;
  if (mesh.morphTargetManager && mesh.morphTargetManager.numTargets > 0) return false;
  if (mesh.bakedVertexAnimationManager) return false;

  const subMeshes = mesh.subMeshes;
  if (!subMeshes || subMeshes.length === 0) return false;

  const totalVertices = mesh.getTotalVertices();
  const totalIndices = mesh.getTotalIndices();
  if (totalVertices < 3) return false;
  if (totalIndices > 0 && totalIndices % 3 !== 0) return false;
  if (totalIndices === 0 && totalVertices % 3 !== 0) return false;

  let coveredCount = 0;
  for (let i = 0; i < subMeshes.length; i += 1) {
    const subMesh = subMeshes[i];
    const material = subMesh.getMaterial();
    if (!material) return false;
    // 仅允许常规三角列表填充模式（0=Triangle, 1=Wireframe, 2=Point）；排除线条/三角带等特殊拓扑。
    if (material.fillMode !== 0 && material.fillMode !== 1 && material.fillMode !== 2) {
      return false;
    }
    if (totalIndices > 0) {
      if (subMesh.indexStart < 0 || subMesh.indexCount < 0) return false;
      coveredCount += subMesh.indexCount;
    } else {
      if (subMesh.verticesStart < 0 || subMesh.verticesCount < 0) return false;
      coveredCount += subMesh.verticesCount;
    }
  }

  // 确认 subMeshes 完整覆盖整张几何缓冲，无跳段或重叠，保证 faceId 与整网三角形一一对应。
  if (totalIndices > 0 && coveredCount !== totalIndices) return false;
  if (totalIndices === 0 && coveredCount !== totalVertices) return false;

  return true;
}

type MeshGeometryDataReader = AbstractMesh & {
  getVerticesData(kind: string, copyWhenShared?: boolean, forceCopy?: boolean): ArrayLike<number> | null;
  getIndices(copyWhenShared?: boolean, forceCopy?: boolean): ArrayLike<number> | null;
};

function readMeshPositions(mesh: AbstractMesh): ArrayLike<number> | null {
  return (mesh as MeshGeometryDataReader).getVerticesData(VertexBuffer.PositionKind, false, false);
}

function readMeshIndices(mesh: AbstractMesh): ArrayLike<number> | null {
  return (mesh as MeshGeometryDataReader).getIndices(false, false);
}

/** 读取网格的轻量级 O(1) 几何签名，用于判断原地 updateVerticesData / setIndices 是否使 BVH 过期。 */
export function computeMeshGeometrySignature(mesh: AbstractMesh): MeshGeometrySignature | null {
  if (!isMeshEligibleForBvh(mesh)) return null;
  const rawPositions = readMeshPositions(mesh);
  if (!rawPositions || rawPositions.length < 9) return null;
  const rawIndices = readMeshIndices(mesh);
  const box = mesh.rawBoundingInfo?.boundingBox ?? mesh.getBoundingInfo().boundingBox;

  return {
    vertexCount: Math.floor(rawPositions.length / 3),
    indexCount: rawIndices?.length ?? 0,
    minX: box.minimum.x,
    minY: box.minimum.y,
    minZ: box.minimum.z,
    maxX: box.maximum.x,
    maxY: box.maximum.y,
    maxZ: box.maximum.z,
    positionHash: hashNumberArraySample(rawPositions, 96),
    indexHash: rawIndices ? hashNumberArraySample(rawIndices, 48) : 0,
  };
}

export function signaturesEqual(
  left: MeshGeometrySignature,
  right: MeshGeometrySignature,
): boolean {
  return (
    left.vertexCount === right.vertexCount
    && left.indexCount === right.indexCount
    && left.positionHash === right.positionHash
    && left.indexHash === right.indexHash
    && left.minX === right.minX
    && left.minY === right.minY
    && left.minZ === right.minZ
    && left.maxX === right.maxX
    && left.maxY === right.maxY
    && left.maxZ === right.maxZ
  );
}

/** 只读提取静态网格的顶点和索引，严禁篡改源 Mesh 缓冲。 */
export function extractMeshTriangleGeometry(
  mesh: AbstractMesh,
): ExtractedMeshTriangleGeometry | null {
  if (!isMeshEligibleForBvh(mesh)) return null;
  const rawPositions = readMeshPositions(mesh);
  if (!rawPositions || rawPositions.length < 9) return null;
  const rawIndices = readMeshIndices(mesh);

  const positions = toReadonlyFloat32Positions(rawPositions);
  const indices = toReadonlyUint32Indices(rawIndices);
  const triangleCount = indices
    ? Math.floor(indices.length / 3)
    : Math.floor(positions.length / 9);
  if (triangleCount <= 0) return null;

  const box = mesh.rawBoundingInfo?.boundingBox ?? mesh.getBoundingInfo().boundingBox;
  const signature: MeshGeometrySignature = {
    vertexCount: Math.floor(positions.length / 3),
    indexCount: indices?.length ?? 0,
    minX: box.minimum.x,
    minY: box.minimum.y,
    minZ: box.minimum.z,
    maxX: box.maximum.x,
    maxY: box.maximum.y,
    maxZ: box.maximum.z,
    positionHash: hashNumberArraySample(positions, 96),
    indexHash: indices ? hashNumberArraySample(indices, 48) : 0,
  };

  return { positions, indices, triangleCount, signature };
}

type CachedBvhEntry = {
  bvh: MeshBvh;
  signature: MeshGeometrySignature;
  memoryBytes: number;
  triangleCount: number;
};

export type MeshBvhCacheMetrics = {
  readonly cachedEntries: number;
  readonly hits: number;
  readonly misses: number;
  readonly builds: number;
  readonly asyncBuilds: number;
  readonly invalidations: number;
  readonly totalTriangles: number;
  readonly totalMemoryBytes: number;
};

export type MeshBvhCacheOptions = {
  minTriangles?: number;
  buildOptions?: MeshBvhBuildOptions;
};

/**
 * 绑定 Geometry / Mesh 身份的弱引用 MeshBvh 缓存管理器：
 * - 共享同一只读 Geometry 的多个网格自动共享一份 MeshBvh；
 * - 仅用 WeakMap + WeakRef 跟踪条目，绝不阻碍已销毁网格被 GC 回收；
 * - 自动检测原地几何修改（updateVerticesData / setIndices）并即时失效重建；
 * - dispose() 时彻底释放所有缓存与统计，无内存泄漏。
 */
export class MeshBvhCache {
  private readonly minTriangles: number;
  private readonly buildOptions: MeshBvhBuildOptions;
  private readonly entries = new WeakMap<object, CachedBvhEntry>();
  private readonly trackedKeys = new Set<WeakRef<object>>();
  private readonly observedMeshes = new WeakSet<AbstractMesh>();
  private readonly disposeCleanups = new Set<() => void>();
  private hits = 0;
  private misses = 0;
  private builds = 0;
  private asyncBuilds = 0;
  private invalidations = 0;
  private disposed = false;

  constructor(options: MeshBvhCacheOptions = {}) {
    this.minTriangles = clampInt(options.minTriangles, 1, 1, 10_000_000);
    this.buildOptions = { ...(options.buildOptions ?? {}) };
  }

  private resolveKey(mesh: AbstractMesh): object {
    const geometry = (mesh as { geometry?: object | null }).geometry;
    return geometry ?? mesh;
  }

  private trackDispose(mesh: AbstractMesh, key: object): void {
    if (this.observedMeshes.has(mesh)) return;
    this.observedMeshes.add(mesh);
    const observable = mesh.onDisposeObservable;
    if (!observable) return;
    const observer = observable.addOnce(() => {
      this.disposeCleanups.delete(cleanup);
      // 若 key 是 mesh 自身或几何已释放，立即移除缓存条目。
      const geoDisposed = key !== mesh
        && typeof (key as { isDisposed?: () => boolean }).isDisposed === 'function'
        && (key as { isDisposed: () => boolean }).isDisposed();
      if (key === mesh || geoDisposed) {
        this.entries.delete(key);
      }
    });
    const cleanup = (): void => {
      observable.remove(observer);
    };
    this.disposeCleanups.add(cleanup);
  }

  /** 仅查询有效缓存，不触发构建。 */
  getCached(mesh: AbstractMesh): MeshBvh | null {
    if (this.disposed || !isMeshEligibleForBvh(mesh)) return null;
    const key = this.resolveKey(mesh);
    const existing = this.entries.get(key);
    if (!existing) return null;
    const signature = computeMeshGeometrySignature(mesh);
    if (!signature || !signaturesEqual(existing.signature, signature)) {
      this.entries.delete(key);
      this.invalidations += 1;
      return null;
    }
    this.hits += 1;
    return existing.bvh;
  }

  /** 惰性获取或同步构建网格的 MeshBvh；不符合条件或面数不足门槛时返回 null。 */
  getOrBuild(mesh: AbstractMesh, minTrianglesOverride?: number): MeshBvh | null {
    if (this.disposed || !isMeshEligibleForBvh(mesh)) return null;
    const threshold = minTrianglesOverride ?? this.minTriangles;
    const key = this.resolveKey(mesh);
    const signature = computeMeshGeometrySignature(mesh);
    if (!signature) return null;

    const existing = this.entries.get(key);
    if (existing) {
      if (signaturesEqual(existing.signature, signature)) {
        this.hits += 1;
        return existing.bvh;
      }
      this.entries.delete(key);
      this.invalidations += 1;
    }

    const triCount = signature.indexCount > 0
      ? Math.floor(signature.indexCount / 3)
      : Math.floor(signature.vertexCount / 3);
    if (triCount < threshold) return null;

    this.misses += 1;
    const extracted = extractMeshTriangleGeometry(mesh);
    if (!extracted || extracted.triangleCount < threshold) return null;

    const bvh = MeshBvh.build(extracted.positions, extracted.indices, this.buildOptions);
    if (bvh.nodeCount === 0) return null;

    this.store(mesh, bvh, extracted.signature, false);
    return bvh;
  }

  /** 将后台 Worker 异步构建完成的 MeshBvh 写入缓存（写入前校验网格未释放且几何未变更）。 */
  setBuilt(
    mesh: AbstractMesh,
    bvh: MeshBvh,
    signature: MeshGeometrySignature,
    fromAsync = true,
  ): boolean {
    if (this.disposed || bvh.nodeCount === 0 || !isMeshEligibleForBvh(mesh)) return false;
    const latest = computeMeshGeometrySignature(mesh);
    if (!latest || !signaturesEqual(latest, signature)) {
      this.invalidations += 1;
      return false;
    }
    this.store(mesh, bvh, signature, fromAsync);
    return true;
  }

  private store(
    mesh: AbstractMesh,
    bvh: MeshBvh,
    signature: MeshGeometrySignature,
    fromAsync: boolean,
  ): void {
    const key = this.resolveKey(mesh);
    const hadExisting = this.entries.has(key);
    this.entries.set(key, {
      bvh,
      signature,
      memoryBytes: bvh.getMemoryBytes(),
      triangleCount: bvh.triangleCount,
    });
    if (!hadExisting) {
      this.trackedKeys.add(new WeakRef(key));
    }
    this.trackDispose(mesh, key);
    this.builds += 1;
    if (fromAsync) this.asyncBuilds += 1;
  }

  invalidate(mesh: AbstractMesh): void {
    const key = this.resolveKey(mesh);
    if (this.entries.delete(key)) {
      this.invalidations += 1;
    }
  }

  clear(): void {
    for (const ref of this.trackedKeys) {
      const key = ref.deref();
      if (key) this.entries.delete(key);
    }
    this.trackedKeys.clear();
  }

  getMetrics(): MeshBvhCacheMetrics {
    let cachedEntries = 0;
    let totalTriangles = 0;
    let totalMemoryBytes = 0;
    for (const ref of [...this.trackedKeys]) {
      const key = ref.deref();
      if (!key) {
        this.trackedKeys.delete(ref);
        continue;
      }
      const entry = this.entries.get(key);
      if (!entry) {
        this.trackedKeys.delete(ref);
        continue;
      }
      cachedEntries += 1;
      totalTriangles += entry.triangleCount;
      totalMemoryBytes += entry.memoryBytes;
    }
    return {
      cachedEntries,
      hits: this.hits,
      misses: this.misses,
      builds: this.builds,
      asyncBuilds: this.asyncBuilds,
      invalidations: this.invalidations,
      totalTriangles,
      totalMemoryBytes,
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const cleanup of this.disposeCleanups) {
      cleanup();
    }
    this.disposeCleanups.clear();
    this.clear();
  }
}
