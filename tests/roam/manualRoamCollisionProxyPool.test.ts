import assert from 'node:assert/strict';
import test from 'node:test';

import { NullEngine, Scene } from '@babylonjs/core';
import { ManualRoamCollisionProxyPool } from '../../src/runtime/roam/ManualRoamCollisionProxyPool.ts';
import type { ManualRoamCollisionBounds } from '../../src/runtime/roam/manualRoamCollisionBounds.ts';
import { UniformSpatialHashGrid2D } from '../../src/runtime/roam/manualRoamSpatialHashGrid.ts';

test('碰撞代理池复用固定数量 Mesh，并按邻域查询启停代理', () => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const pool = new ManualRoamCollisionProxyPool(scene, () => [
    { id: 'rack-a', minimum: { x: 1, y: 0, z: 1 }, maximum: { x: 3, y: 2, z: 5 } },
    { id: 'rack-b', minimum: { x: -4, y: 0, z: -2 }, maximum: { x: -2, y: 3, z: 0 } },
  ], { maxColliders: 4, refreshIntervalMs: 100, refreshDistanceMeters: 0.5 });

  assert.equal(pool.sync({ x: 0, y: 0, z: 0 }, 12, 0, true), true);
  assert.equal(pool.activeCount, 2);
  assert.equal(pool.has(scene.meshes[0]), true);
  assert.equal(scene.meshes[0].checkCollisions, true);
  assert.equal(scene.meshes[0].isPickable, true);
  assert.equal(scene.meshes[0].isVisible, false);

  pool.setDebugVisible(true);
  assert.ok(scene.meshes.slice(0, 2).every((mesh) => mesh.isVisible === true && mesh.visibility > 0));
  pool.setDebugVisible(false);
  assert.ok(scene.meshes.slice(0, 2).every((mesh) => mesh.isVisible === false));

  pool.deactivate();
  assert.equal(pool.activeCount, 0);
  assert.ok(scene.meshes.every((mesh) => !mesh.isEnabled()));

  pool.dispose();
  assert.equal(scene.meshes.length, 0);
  scene.dispose();
  engine.dispose();
});

test('代理池在节流时间和位移阈值内不会重复查询', () => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  let queryCount = 0;
  const pool = new ManualRoamCollisionProxyPool(scene, () => {
    queryCount += 1;
    return [{ id: 'rack-a', minimum: { x: 1, y: 0, z: 1 }, maximum: { x: 3, y: 2, z: 5 } }];
  }, { maxColliders: 1, refreshIntervalMs: 100, refreshDistanceMeters: 1 });

  assert.equal(pool.sync({ x: 0, y: 0, z: 0 }, 12, 0, true), true);
  assert.equal(pool.lastSyncChanged, true);
  assert.equal(pool.sync({ x: 0.2, y: 0, z: 0 }, 12, 50), false);
  assert.equal(pool.sync({ x: 2, y: 0, z: 0 }, 12, 50), true);
  assert.equal(pool.lastSyncChanged, false, '包围盒内容未变时不应重复标记变更');
  assert.equal(pool.sync({ x: 2, y: 0, z: 0 }, 12, 151), true);
  assert.equal(pool.lastSyncChanged, false);
  assert.equal(pool.sync({ x: Number.NaN, y: 0, z: 0 }, 12, 200), false);

  assert.equal(queryCount, 3);
  pool.dispose();
  scene.dispose();
  engine.dispose();
});

test('UniformSpatialHashGrid2D 在 1500 个代理与超大底板下与全量扫描 100% 集合等价', () => {
  const grid = new UniformSpatialHashGrid2D<ManualRoamCollisionBounds>({ cellSizeMeters: 4 });
  const allBounds: ManualRoamCollisionBounds[] = [];

  // 超大厂区地坪（跨 30×30 格 > 16）应自动进入 largeEntries 直查集，绝不漏判。
  const factoryFloor: ManualRoamCollisionBounds = {
    id: 'factory-floor',
    minimum: { x: -60, y: -0.2, z: -60 },
    maximum: { x: 60, y: 0, z: 60 },
  };
  allBounds.push(factoryFloor);
  grid.upsert(factoryFloor, -60, -0.2, -60, 60, 0, 60);

  // 确定性伪随机生成 1500 个分布在 [-200, 200] 的货架/立柱代理。
  let seed = 0x51a7c0de;
  const nextRand = (): number => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 0x100000000;
  };
  for (let index = 0; index < 1500; index += 1) {
    const cx = (nextRand() - 0.5) * 400;
    const cz = (nextRand() - 0.5) * 400;
    const halfX = 0.25 + nextRand() * 2.5;
    const halfZ = 0.25 + nextRand() * 2.5;
    const height = 1 + nextRand() * 4;
    const bound: ManualRoamCollisionBounds = {
      id: `rack-${index}`,
      minimum: { x: cx - halfX, y: 0, z: cz - halfZ },
      maximum: { x: cx + halfX, y: height, z: cz + halfZ },
    };
    allBounds.push(bound);
    grid.upsert(bound, bound.minimum.x, bound.minimum.y, bound.minimum.z, bound.maximum.x, bound.maximum.y, bound.maximum.z);
  }

  assert.equal(grid.size, 1501);
  assert.equal(grid.largeEntryCount, 1);
  assert.ok(grid.bucketCount > 100);

  const out: ManualRoamCollisionBounds[] = [];
  // 1) AABB 邻域查询与全量暴力扫描 100% 等价
  for (let trial = 0; trial < 25; trial += 1) {
    const qx = (nextRand() - 0.5) * 380;
    const qz = (nextRand() - 0.5) * 380;
    const radius = 0.3 + nextRand() * 14;
    const minX = qx - radius;
    const maxX = qx + radius;
    const minZ = qz - radius;
    const maxZ = qz + radius;
    const gridHits = grid.queryAabbXZ(minX, minZ, maxX, maxZ, out).map((item) => item.id).sort();
    const bruteHits = allBounds
      .filter((b) => b.maximum.x >= minX && b.minimum.x <= maxX && b.maximum.z >= minZ && b.minimum.z <= maxZ)
      .map((item) => item.id)
      .sort();
    assert.deepEqual(gridHits, bruteHits);
    assert.equal(new Set(gridHits).size, gridHits.length, '跨格条目不得重复返回');
  }

  // 2) 点查询（含格子边界点 4.0 / -8.0）与暴力扫描 100% 等价
  const probePoints: Array<[number, number]> = [
    [0, 0],
    [4, 4],
    [-8, 12],
    [15.999995, -4.000005],
  ];
  for (let trial = 0; trial < 20; trial += 1) {
    probePoints.push([(nextRand() - 0.5) * 380, (nextRand() - 0.5) * 380]);
  }
  for (const [px, pz] of probePoints) {
    const eps = 1e-5;
    const gridHits = grid.queryPointXZ(px, pz, eps, out).map((item) => item.id).sort();
    const bruteHits = allBounds
      .filter((b) => px >= b.minimum.x - eps && px <= b.maximum.x + eps && pz >= b.minimum.z - eps && pz <= b.maximum.z + eps)
      .map((item) => item.id)
      .sort();
    assert.deepEqual(gridHits, bruteHits);
  }

  // 3) 射线 XZ 查询（覆盖短射线、长对角 DDA、贴轴与纯垂直射线）不得漏掉任何真实相交代理
  const raySpecs: Array<[number, number, number, number, number]> = [
    [0, 0, 0, 0, 12],
    [-40, -40, Math.SQRT1_2, Math.SQRT1_2, 120],
    [12, -30, 0, 1, 90],
    [80, 20, -0.8, 0.6, 150],
    [-10, 4, 1, 0, 60],
  ];
  const bruteRayHit = (
    ox: number,
    oz: number,
    dx: number,
    dz: number,
    length: number,
    b: ManualRoamCollisionBounds,
  ): boolean => {
    let tMin = 0;
    let tMax = length;
    if (Math.abs(dx) <= 1e-9) {
      if (ox < b.minimum.x || ox > b.maximum.x) return false;
    } else {
      const t1 = (b.minimum.x - ox) / dx;
      const t2 = (b.maximum.x - ox) / dx;
      tMin = Math.max(tMin, Math.min(t1, t2));
      tMax = Math.min(tMax, Math.max(t1, t2));
    }
    if (Math.abs(dz) <= 1e-9) {
      if (oz < b.minimum.z || oz > b.maximum.z) return false;
    } else {
      const t1 = (b.minimum.z - oz) / dz;
      const t2 = (b.maximum.z - oz) / dz;
      tMin = Math.max(tMin, Math.min(t1, t2));
      tMax = Math.min(tMax, Math.max(t1, t2));
    }
    return tMin <= tMax && tMax >= 0 && tMin <= length;
  };
  for (const [ox, oz, dx, dz, len] of raySpecs) {
    const gridSet = new Set(grid.queryRayXZ(ox, oz, dx, dz, len, out).map((item) => item.id));
    for (const bound of allBounds) {
      if (bruteRayHit(ox, oz, dx, dz, len, bound)) {
        assert.equal(gridSet.has(bound.id), true, `射线查询遗漏相交代理 ${bound.id}`);
      }
    }
  }
});

test('UniformSpatialHashGrid2D 支持动态代理增量迁桶、大小切换与空桶回收', () => {
  const grid = new UniformSpatialHashGrid2D<string>({ cellSizeMeters: 4, maxSpanCellsPerEntry: 4 });
  assert.equal(grid.upsert('agv', 0.5, 0, 0.5, 1.5, 1, 1.5), true);
  assert.equal(grid.upsert('agv', 0.5, 0, 0.5, 1.5, 1, 1.5), false, '相同包围盒应原地短路');
  assert.equal(grid.bucketCount, 1);

  // 同格微移不产生冗余桶
  assert.equal(grid.upsert('agv', 1.0, 0, 1.0, 2.0, 1, 2.0), true);
  assert.equal(grid.bucketCount, 1);
  assert.deepEqual(grid.queryPointXZ(1.5, 1.5), ['agv']);

  // 跨格大位移后旧桶自动回收、新桶立即命中
  assert.equal(grid.upsert('agv', 40.5, 0, -22.5, 41.5, 1, -21.5), true);
  assert.equal(grid.bucketCount, 1);
  assert.deepEqual(grid.queryPointXZ(1.5, 1.5), []);
  assert.deepEqual(grid.queryPointXZ(41, -22), ['agv']);

  // 扩大为超大跨度升级入 largeEntries，再缩回普通格
  assert.equal(grid.upsert('agv', -30, 0, -30, 30, 1, 30), true);
  assert.equal(grid.largeEntryCount, 1);
  assert.equal(grid.bucketCount, 0);
  assert.deepEqual(grid.queryPointXZ(0, 0), ['agv']);

  assert.equal(grid.upsert('agv', 2, 0, 2, 3, 1, 3), true);
  assert.equal(grid.largeEntryCount, 0);
  assert.equal(grid.bucketCount, 1);

  assert.equal(grid.remove('agv'), true);
  assert.equal(grid.size, 0);
  assert.equal(grid.bucketCount, 0);
  assert.equal(grid.largeEntryCount, 0);
});

test('ManualRoamCollisionProxyPool 千级代理空间哈希查询精准剪枝且与暴力筛选等价', () => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const bounds: ManualRoamCollisionBounds[] = [];
  for (let row = 0; row < 40; row += 1) {
    for (let col = 0; col < 25; col += 1) {
      const x = (row - 20) * 5;
      const z = (col - 12) * 5;
      bounds.push({
        id: `cell-${row}-${col}`,
        minimum: { x: x - 0.6, y: 0, z: z - 0.6 },
        maximum: { x: x + 0.6, y: 2.5, z: z + 0.6 },
      });
    }
  }
  const pool = new ManualRoamCollisionProxyPool(scene, () => bounds, { maxColliders: 1000 });
  assert.equal(pool.sync({ x: 0, y: 0, z: 0 }, 200, 0, true), true);
  assert.equal(pool.activeCount, 1000);

  const nearCapsule = pool.queryActiveBoundsNearCapsule({ x: 0, y: 0, z: 0 }, 0.28);
  assert.deepEqual(nearCapsule.map((item) => item.id), ['cell-20-12']);

  const atPoint = pool.queryActiveBoundsAtPointXZ(5, -5, 1e-5);
  assert.deepEqual(atPoint.map((item) => item.id), ['cell-21-11']);

  const rayMeshes = pool.queryActiveProxiesForRayXZ(-10, 0, 1, 0, 20);
  assert.ok(rayMeshes.length > 0 && rayMeshes.length <= 10, `射线仅应命中小范围候选，实际 ${rayMeshes.length}`);
  assert.ok(rayMeshes.some((mesh) => mesh.name.endsWith('cell-20-12')));

  pool.dispose();
  scene.dispose();
  engine.dispose();
});

test('UniformSpatialHashGrid2D 长射线主轴宽带扫描对平行擦边与格角点零假阴性', () => {
  const grid = new UniformSpatialHashGrid2D<string>({ cellSizeMeters: 4 });
  // 放入 40 个远端干扰项，确保 records.size > majorSteps 进入长射线主轴宽带扫描路径
  for (let index = 0; index < 40; index += 1) {
    const ox = -100 - index * 5;
    grid.upsert(`decoy-${index}`, ox, 0, -100, ox + 1, 2, -99);
  }
  // 反例 1（主轴 Z 平行擦边）：射线 (4.00005, 0) -> (4.00009, 80)，代理仅位于 cx=0, cz=10
  grid.upsert('grazing-z', 3.0, 0, 40.0, 3.99998, 2.5, 42.0);
  // 反例 2（主轴 X 平行擦边）：射线 (0, 4.00005) -> (80, 4.00009)，代理仅位于 cx=10, cz=0
  grid.upsert('grazing-x', 40.0, 0, 3.0, 42.0, 2.5, 3.99998);
  // 反例 3（非单位方向斜穿格角点 (40, 40) 邻格擦边）
  grid.upsert('corner-grazing', 39.0, 0, 40.00004, 39.99996, 2.5, 41.0);

  const zHits = grid.queryRayXZ(4.00005, 0, 0.00004 / 80, 1, 80, [], 1e-4);
  assert.equal(zHits.includes('grazing-z'), true, 'Z 轴长射线平行擦边不得漏判相邻格代理');

  const xHits = grid.queryRayXZ(0, 4.00005, 1, 0.00004 / 80, 80, [], 1e-4);
  assert.equal(xHits.includes('grazing-x'), true, 'X 轴长射线平行擦边不得漏判相邻格代理');

  // 非单位方向 (2, 2) 长度 40，从 (0, 0) 射向 (80, 80)，中段经过 (40, 40)
  const cornerHits = grid.queryRayXZ(0, 0, 2, 2, 40, [], 1e-4);
  assert.equal(cornerHits.includes('corner-grazing'), true, '非单位方向长对角射线格角点擦边不得漏判');
});
