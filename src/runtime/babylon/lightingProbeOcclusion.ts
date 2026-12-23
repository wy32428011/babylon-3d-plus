import { Ray } from '@babylonjs/core/Culling/ray.js';
import { Matrix, Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import type { Mesh } from '@babylonjs/core/Meshes/mesh.js';
import {
  MeshBvhCache,
  type MeshBvh,
  type MeshBvhCacheMetrics,
} from './spatial/MeshBvh.ts';

export type LightingProbeOccluder = { key: string; mesh: Mesh; getWorldMatrix: () => Matrix | null };
type PreparedOccluder = {
  key: string;
  mesh: Mesh;
  world: Matrix;
  inverse: Matrix;
  minimum: Vector3;
  maximum: Vector3;
  bvhResolved: boolean;
  bvh: MeshBvh | null;
};

export type LightingProbeOcclusionBvhStats = {
  bvhTests: number;
  fallbackTests: number;
  bvhCacheHits: number;
  bvhBuilds: number;
};

/**
 * 模块级静态遮挡物 BVH 弱引用缓存：
 * 绑定 Geometry / Mesh 身份，网格原地几何更新或释放时自动失效，绝不阻止 GC。
 */
const defaultOcclusionBvhCache = new MeshBvhCache({ minTriangles: 1 });

export function clearLightingProbeOcclusionBvhCache(): void {
  defaultOcclusionBvhCache.clear();
}

export function getLightingProbeOcclusionBvhCacheMetrics(): MeshBvhCacheMetrics {
  return defaultOcclusionBvhCache.getMetrics();
}

/** 带距离上界的世界 AABB Slab 粗筛，排除射线延长线上远超 maxDistance 的遮挡体。 */
function intersectsWorldAabbSegment(
  originX: number,
  originY: number,
  originZ: number,
  dirX: number,
  dirY: number,
  dirZ: number,
  maxDistance: number,
  minimum: Vector3,
  maximum: Vector3,
): boolean {
  let tMin = 0;
  let tMax = maxDistance;
  const pad = 1e-4;

  if (Math.abs(dirX) < 1e-12) {
    if (originX < minimum.x - pad || originX > maximum.x + pad) return false;
  } else {
    const inv = 1 / dirX;
    let t0 = (minimum.x - pad - originX) * inv;
    let t1 = (maximum.x + pad - originX) * inv;
    if (t0 > t1) {
      const tmp = t0;
      t0 = t1;
      t1 = tmp;
    }
    if (t0 > tMin) tMin = t0;
    if (t1 < tMax) tMax = t1;
    if (tMin > tMax) return false;
  }

  if (Math.abs(dirY) < 1e-12) {
    if (originY < minimum.y - pad || originY > maximum.y + pad) return false;
  } else {
    const inv = 1 / dirY;
    let t0 = (minimum.y - pad - originY) * inv;
    let t1 = (maximum.y + pad - originY) * inv;
    if (t0 > t1) {
      const tmp = t0;
      t0 = t1;
      t1 = tmp;
    }
    if (t0 > tMin) tMin = t0;
    if (t1 < tMax) tMax = t1;
    if (tMin > tMax) return false;
  }

  if (Math.abs(dirZ) < 1e-12) {
    if (originZ < minimum.z - pad || originZ > maximum.z + pad) return false;
  } else {
    const inv = 1 / dirZ;
    let t0 = (minimum.z - pad - originZ) * inv;
    let t1 = (maximum.z + pad - originZ) * inv;
    if (t0 > t1) {
      const tmp = t0;
      t0 = t1;
      t1 = tmp;
    }
    if (t0 > tMin) tMin = t0;
    if (t1 < tMax) tMax = t1;
    if (tMin > tMax) return false;
  }

  return true;
}

/** 一次同步动态绑定更新内复用矩阵和包围盒；不得跨调用或跨帧保存。 */
export class LightingProbeOcclusionQuery {
  readonly stats = { matrixReads: 0, matrixInversions: 0, boundsTests: 0, triangleTests: 0 };
  readonly bvhStats: LightingProbeOcclusionBvhStats = {
    bvhTests: 0,
    fallbackTests: 0,
    bvhCacheHits: 0,
    bvhBuilds: 0,
  };
  private readonly sources: readonly LightingProbeOccluder[];
  private readonly bvhCache: MeshBvhCache;
  private readonly prepared = new Map<LightingProbeOccluder, PreparedOccluder | null>();
  private readonly tmpCorner = new Vector3();
  private readonly tmpTransformedCorner = new Vector3();
  private readonly tmpWorldRay = new Ray(new Vector3(), new Vector3(), 0);
  private readonly tmpLocalRay = new Ray(new Vector3(), new Vector3(), 0);

  constructor(
    sources: readonly LightingProbeOccluder[],
    bvhCache: MeshBvhCache = defaultOcclusionBvhCache,
  ) {
    this.sources = sources;
    this.bvhCache = bvhCache;
  }

  private prepare(source: LightingProbeOccluder): PreparedOccluder | null {
    if (this.prepared.has(source)) return this.prepared.get(source)!;
    this.stats.matrixReads++;
    const currentWorld = source.getWorldMatrix();
    if (!currentWorld) {
      this.prepared.set(source, null);
      return null;
    }
    // getWorldMatrix 可能返回业务系统复用的可变矩阵，快照必须拥有自己的值。
    const world = currentWorld.clone();
    const inverse = Matrix.Invert(world);
    this.stats.matrixInversions++;
    const box = source.mesh.rawBoundingInfo?.boundingBox ?? source.mesh.getBoundingInfo().boundingBox;
    const minimum = new Vector3(Infinity, Infinity, Infinity);
    const maximum = new Vector3(-Infinity, -Infinity, -Infinity);
    for (let corner = 0; corner < 8; corner++) {
      this.tmpCorner.set(
        corner & 1 ? box.maximum.x : box.minimum.x,
        corner & 2 ? box.maximum.y : box.minimum.y,
        corner & 4 ? box.maximum.z : box.minimum.z,
      );
      Vector3.TransformCoordinatesToRef(this.tmpCorner, world, this.tmpTransformedCorner);
      minimum.minimizeInPlace(this.tmpTransformedCorner);
      maximum.maximizeInPlace(this.tmpTransformedCorner);
    }
    const prepared: PreparedOccluder = {
      key: source.key,
      mesh: source.mesh,
      world,
      inverse,
      minimum,
      maximum,
      bvhResolved: false,
      bvh: null,
    };
    this.prepared.set(source, prepared);
    return prepared;
  }

  private resolveOccluderBvh(candidate: PreparedOccluder): MeshBvh | null {
    if (candidate.bvhResolved) return candidate.bvh;
    candidate.bvhResolved = true;
    const cached = this.bvhCache.getCached(candidate.mesh);
    if (cached) {
      this.bvhStats.bvhCacheHits += 1;
      candidate.bvh = cached;
      return cached;
    }
    const built = this.bvhCache.getOrBuild(candidate.mesh, 1);
    if (built) {
      this.bvhStats.bvhBuilds += 1;
      candidate.bvh = built;
      return built;
    }
    return null;
  }

  visible(position: Vector3, point: readonly [number, number, number], receiverKey = ''): boolean {
    const dx = point[0] - position.x;
    const dy = point[1] - position.y;
    const dz = point[2] - position.z;
    const distance = Math.hypot(dx, dy, dz);
    if (distance < 0.001) return true;
    const invDistance = 1 / distance;
    const dirX = dx * invDistance;
    const dirY = dy * invDistance;
    const dirZ = dz * invDistance;
    const maxDistance = Math.max(0, distance - 0.01);

    const ray = this.tmpWorldRay;
    ray.origin.set(
      position.x + dirX * 0.005,
      position.y + dirY * 0.005,
      position.z + dirZ * 0.005,
    );
    ray.direction.set(dirX, dirY, dirZ);
    ray.length = maxDistance;

    for (const source of this.sources) {
      if (source.key === receiverKey) continue;
      const candidate = this.prepare(source);
      if (!candidate) continue;
      this.stats.boundsTests++;
      // 世界 AABB 结合 maxDistance 粗筛，只剔除确定不相交或在目标点之后的遮挡体；
      // 旋转、镜像及非均匀缩放统一变换至局部空间通过 MeshBvh 求交。
      if (
        !intersectsWorldAabbSegment(
          ray.origin.x,
          ray.origin.y,
          ray.origin.z,
          dirX,
          dirY,
          dirZ,
          maxDistance,
          candidate.minimum,
          candidate.maximum,
        )
      ) {
        continue;
      }
      this.stats.triangleTests++;

      const bvh = this.resolveOccluderBvh(candidate);
      if (bvh) {
        this.bvhStats.bvhTests += 1;
        Ray.TransformToRef(ray, candidate.inverse, this.tmpLocalRay);
        const lo = this.tmpLocalRay.origin;
        const ld = this.tmpLocalRay.direction;
        if (
          Number.isFinite(lo.x)
          && Number.isFinite(lo.y)
          && Number.isFinite(lo.z)
          && Number.isFinite(ld.x)
          && Number.isFinite(ld.y)
          && Number.isFinite(ld.z)
          && (ld.x !== 0 || ld.y !== 0 || ld.z !== 0)
        ) {
          if (
            bvh.hasAnyOcclusionHit(
              lo.x,
              lo.y,
              lo.z,
              ld.x,
              ld.y,
              ld.z,
              this.tmpLocalRay.length,
              { epsilon: this.tmpLocalRay.epsilon, strictMaxDistance: true },
            )
          ) {
            return false;
          }
          continue;
        }
      }

      this.bvhStats.fallbackTests += 1;
      const hit = candidate.mesh.intersects(
        Ray.Transform(ray, candidate.inverse),
        true,
        undefined,
        false,
        candidate.world,
      );
      if (hit.hit && hit.distance < distance - 0.01) return false;
    }
    return true;
  }
}
