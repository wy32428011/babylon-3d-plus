import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import { FreeCamera } from '@babylonjs/core/Cameras/freeCamera.js';
import { NullEngine } from '@babylonjs/core/Engines/nullEngine.js';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { MeshBuilder } from '@babylonjs/core/Meshes/meshBuilder.js';
import type { AbstractMesh } from '@babylonjs/core/Meshes/abstractMesh.js';
import type { ISmartArrayLike } from '@babylonjs/core/Misc/smartArray.js';
import { Scene } from '@babylonjs/core/scene.js';

import {
  SpatialGrid2DAndPvsController,
  type SpatialPortalDefinition,
  type SpatialZoneDefinition,
} from '../../src/runtime/babylon/spatial/SpatialGrid2DAndPvsController.ts';

function createTestScene() {
  const engine = new NullEngine({
    renderWidth: 800,
    renderHeight: 600,
    textureSize: 256,
    deterministicLockstep: false,
    lockstepMaxSteps: 4,
  });
  const scene = new Scene(engine);
  const camera = new FreeCamera('mainCam', new Vector3(0, 5, -20), scene);
  camera.minZ = 1;
  camera.maxZ = 500;
  camera.fov = Math.PI / 3;
  camera.setTarget(new Vector3(0, 5, 0));
  scene.activeCamera = camera;
  scene.updateTransformMatrix(true);

  return {
    engine,
    scene,
    camera,
    syncCamera: (pos: Vector3, target: Vector3) => {
      camera.position.copyFrom(pos);
      camera.setTarget(target);
      camera.getViewMatrix(true);
      camera.getProjectionMatrix(true);
      scene.updateTransformMatrix(true);
    },
    dispose: () => {
      scene.dispose();
      engine.dispose();
    },
  };
}

function toArray(list: ISmartArrayLike<AbstractMesh>): AbstractMesh[] {
  const out: AbstractMesh[] = [];
  for (let i = 0; i < list.length; i += 1) {
    out.push(list.data[i]);
  }
  return out;
}

test('P2-1 静态与编码红线守门：零 @babylonjs/core 根导入、零 three 依赖、UTF-8 无 BOM', () => {
  const sourceUrl = new URL(
    '../../src/runtime/babylon/spatial/SpatialGrid2DAndPvsController.ts',
    import.meta.url,
  );
  const rawBytes = readFileSync(sourceUrl);
  assert.ok(
    !(rawBytes.length >= 3 && rawBytes[0] === 0xef && rawBytes[1] === 0xbb && rawBytes[2] === 0xbf),
    '源码必须是 UTF-8 无 BOM',
  );

  const sourceText = rawBytes.toString('utf8');
  const ast = ts.createSourceFile(
    'SpatialGrid2DAndPvsController.ts',
    sourceText,
    ts.ScriptTarget.ES2022,
    true,
  );

  for (const stmt of ast.statements) {
    if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier)) continue;
    const spec = stmt.moduleSpecifier.text;
    assert.ok(!/^three(?:\/|$)/.test(spec), `严禁引入 three 依赖: ${spec}`);
    if (spec === '@babylonjs/core' || spec === '@babylonjs/loaders') {
      assert.equal(
        stmt.importClause?.isTypeOnly,
        true,
        `严禁从 ${spec} 根入口做运行时值导入`,
      );
    }
  }
});

test('P2-1 默认关闭、安全接管与停用/dispose 100% 精确恢复原回调且无残留监听', () => {
  const { scene, dispose } = createTestScene();
  try {
    const originalProvider = scene.getActiveMeshCandidates;
    const controller = new SpatialGrid2DAndPvsController(scene);

    // 1) 默认关闭：不接管回调、不挂监听
    assert.equal(controller.isEnabled(), false);
    assert.equal(controller.getMetrics().enabled, false);
    assert.equal(controller.getMetrics().active, false);
    assert.equal(scene.getActiveMeshCandidates, originalProvider);
    assert.equal(scene.onNewMeshAddedObservable.hasObservers(), false);
    assert.equal(scene.onMeshRemovedObservable.hasObservers(), false);

    // 2) 启用后接管回调并挂监听
    assert.equal(controller.setEnabled(true), true);
    assert.equal(controller.isEnabled(), true);
    assert.notEqual(scene.getActiveMeshCandidates, originalProvider);
    assert.equal(scene.onNewMeshAddedObservable.hasObservers(), true);
    assert.equal(scene.onMeshRemovedObservable.hasObservers(), true);

    // 3) 停用后 100% 恢复原回调且清空监听
    assert.equal(controller.setEnabled(false), false);
    assert.equal(controller.isEnabled(), false);
    assert.equal(scene.getActiveMeshCandidates, originalProvider);
    assert.equal(scene.onNewMeshAddedObservable.hasObservers(), false);
    assert.equal(scene.onMeshRemovedObservable.hasObservers(), false);

    // 4) 再次启用后 dispose() 同样 100% 精确恢复且不可再启用
    assert.equal(controller.setEnabled(true), true);
    assert.notEqual(scene.getActiveMeshCandidates, originalProvider);
    controller.dispose();
    assert.equal(controller.isEnabled(), false);
    assert.equal(scene.getActiveMeshCandidates, originalProvider);
    assert.equal(scene.onNewMeshAddedObservable.hasObservers(), false);
    assert.equal(scene.onMeshRemovedObservable.hasObservers(), false);
    assert.equal(controller.setEnabled(true), false);
    assert.equal(scene.getActiveMeshCandidates, originalProvider);
  } finally {
    dispose();
  }
});

test('P2-1 2D 均匀空间网格：扁平厂房视锥剔除零遗漏、跨多格大网格整型 stamp 去重与动态/全局网格保护', () => {
  const { scene, syncCamera, dispose } = createTestScene();
  try {
    const controller = new SpatialGrid2DAndPvsController(scene, {
      cellSizeMeters: 24,
      cameraMoveThresholdMeters: 0.5,
      cameraAngleThresholdRad: 0.02,
    });

    // 在 240m x 120m 扁平厂房中均匀布置 100 台静态设备（每格多台）
    const staticMeshes: AbstractMesh[] = [];
    for (let ix = 0; ix < 10; ix += 1) {
      for (let iz = 0; iz < 10; iz += 1) {
        const box = MeshBuilder.CreateBox(`static_${ix}_${iz}`, { size: 2 }, scene);
        box.position.set(ix * 24 + 12, 1, iz * 12 + 6);
        box.computeWorldMatrix(true);
        staticMeshes.push(box);
        controller.registerStaticMesh(box);
      }
    }

    // 跨越 4x2 个 24m 格子的厂房长桁架（跨多格必须通过帧级 stamp 去重，候选集中仅出现 1 次）
    const spanningTruss = MeshBuilder.CreateBox(
      'spanningTruss',
      { width: 80, height: 2, depth: 36 },
      scene,
    );
    spanningTruss.position.set(48, 8, 24);
    spanningTruss.computeWorldMatrix(true);
    controller.registerStaticMesh(spanningTruss);

    // 覆盖范围极大的全域室外地坪（触发 MAX_CELLS_PER_STATIC_MESH 兜底通道）
    const hugeGround = MeshBuilder.CreateBox(
      'hugeGround',
      { width: 600, height: 0.5, depth: 600 },
      scene,
    );
    hugeGround.position.set(120, -0.5, 60);
    hugeGround.computeWorldMatrix(true);
    controller.registerStaticMesh(hugeGround);

    // 动态移动 AGV（不绑区域，无论移动到何处都必须保留在候选集，不被静态格子错杀）
    const agv = MeshBuilder.CreateBox('agv_01', { size: 1.5 }, scene);
    agv.position.set(220, 0.75, 110);
    agv.computeWorldMatrix(true);
    controller.registerDynamicMesh(agv);

    // 未通过 register* 登记的全局天空盒，必须被保守放行（红线 R3）
    const skybox = MeshBuilder.CreateBox('untrackedSkybox', { size: 10 }, scene);
    skybox.position.set(-150, 0, -150);
    skybox.computeWorldMatrix(true);

    controller.setEnabled(true);

    // 相机在西侧 (12, 6, 12) 面向西南外侧（远离 x>=100 的东侧车间）
    syncCamera(new Vector3(12, 6, 12), new Vector3(40, 5, 18));
    const candidates = toArray(scene.getActiveMeshCandidates());
    const metrics = controller.getMetrics();

    // 1) 格子总数符合扁平厂房分格
    assert.ok(metrics.totalCellCount >= 20, `expected >= 20 cells, got ${metrics.totalCellCount}`);
    assert.equal(metrics.staticMeshCount, 102);
    assert.equal(metrics.dynamicMeshCount, 1);
    assert.equal(metrics.untrackedMeshCount, 1);

    // 2) 红线 R3 硬核验证：所有真正在视锥内的静态网格 100% 出现在候选集中，绝不漏剔！
    const frustumPlanes = scene.frustumPlanes;
    const candidateSet = new Set(candidates);
    for (const mesh of staticMeshes) {
      if (mesh.isInFrustum(frustumPlanes)) {
        assert.ok(
          candidateSet.has(mesh),
          `视锥内可见静态网格 ${mesh.name} 绝不能被 2D 网格误剔除！`,
        );
      }
    }

    // 3) 跨多格大网格与全域地坪在候选集中精确出现 1 次（stamp 去重验证）
    assert.equal(
      candidates.filter((m) => m === spanningTruss).length,
      1,
      '跨多格静态网格必须通过帧级 stamp 去重，只出现 1 次',
    );
    assert.equal(
      candidates.filter((m) => m === hugeGround).length,
      1,
      '超大规模静态地坪应命中视锥且只出现 1 次',
    );

    // 4) 相机在 (12,6,12) 朝 (+28, -1, +6) 看向东侧，位于大角度北侧 (z>=100) 且在视锥外的格子应被剔除
    assert.ok(
      metrics.lastQueryCulledStaticMeshCount > 0,
      '视锥外 2D 格子中的静态网格应被实际剔除',
    );
    assert.ok(candidates.length < scene.meshes.length);

    // 5) 动态 AGV 即使在远端移动后未调 rebuildIndex，仍始终在候选集中；未纳管天空盒始终放行
    assert.ok(candidateSet.has(agv), '动态 AGV 必须始终进入候选集');
    assert.ok(candidateSet.has(skybox), '未纳管全局网格必须保守放行');

    agv.position.set(-80, 0.75, -80);
    agv.computeWorldMatrix(true);
    syncCamera(new Vector3(12, 6, 12), new Vector3(-30, 5, -30));
    const movedCandidates = toArray(scene.getActiveMeshCandidates());
    assert.ok(movedCandidates.includes(agv), '动态 AGV 移动后无需 rebuildIndex 也必须可见');
    assert.ok(movedCandidates.includes(skybox), '未纳管天空盒持续保守放行');

    // 6) 运行期动态新增未纳管网格（通过 observable）与静/动互转、注销均无重复
    const lateMesh = MeshBuilder.CreateBox('lateSpawned', { size: 1 }, scene);
    const afterLate = toArray(scene.getActiveMeshCandidates());
    assert.ok(afterLate.includes(lateMesh), '运行期新增网格必须立刻保守放行');

    controller.registerDynamicMesh(spanningTruss);
    assert.equal(controller.getMetrics().staticMeshCount, 101);
    assert.equal(controller.getMetrics().dynamicMeshCount, 2);

    assert.equal(controller.unregisterMesh(agv), true);
    assert.equal(controller.getMetrics().dynamicMeshCount, 1);
    assert.ok(
      toArray(scene.getActiveMeshCandidates()).includes(agv),
      '注销仍在场景中的网格后应转为未纳管保守放行，不凭空隐身',
    );

    controller.dispose();
  } finally {
    dispose();
  }
});

test('P2-1 稳态零分配缓存复用、保守边缘容差（不误杀边缘网格）与相机变化/切换即时失效', () => {
  const { scene, camera, syncCamera, dispose } = createTestScene();
  try {
    const controller = new SpatialGrid2DAndPvsController(scene, {
      cellSizeMeters: 24,
      cameraMoveThresholdMeters: 0.5,
      cameraAngleThresholdRad: 0.02,
    });

    const boxes: AbstractMesh[] = [];
    for (let ix = -3; ix <= 3; ix += 1) {
      for (let iz = 1; iz <= 6; iz += 1) {
        const box = MeshBuilder.CreateBox(`b_${ix}_${iz}`, { size: 2 }, scene);
        box.position.set(ix * 24, 2, iz * 24);
        box.computeWorldMatrix(true);
        boxes.push(box);
        controller.registerStaticMesh(box);
      }
    }

    controller.setEnabled(true);
    syncCamera(new Vector3(0, 5, 0), new Vector3(0, 5, 100));

    // 第 1 次求值
    const firstResult = scene.getActiveMeshCandidates();
    assert.equal(controller.getMetrics().evaluationCount, 1);
    assert.equal(controller.getMetrics().cacheHitCount, 0);

    // 相机完全静止连续读取：必须复用同一个 SmartArray 引用，零分配命中缓存
    const secondResult = scene.getActiveMeshCandidates();
    assert.equal(secondResult, firstResult, '稳态热路径必须直接复用预分配 SmartArray 引用');
    assert.equal(controller.getMetrics().evaluationCount, 1);
    assert.equal(controller.getMetrics().cacheHitCount, 1);

    // 相机微移 0.3m（< 0.5m 阈值）且微转 0.005rad（< 0.02rad 阈值）：命中缓存
    const tinyPos = new Vector3(0.3, 5, 0);
    const tinyTarget = new Vector3(Math.sin(0.005) * 100 + 0.3, 5, Math.cos(0.005) * 100);
    syncCamera(tinyPos, tinyTarget);
    const thirdResult = scene.getActiveMeshCandidates();
    assert.equal(thirdResult, firstResult);
    assert.equal(controller.getMetrics().cacheHitCount, 2);

    // 关键红线 R3 验证：即使在微移/微转命中旧缓存时，新视锥内所有真实可见网格仍 100% 已被保守容差包含！
    const cachedSet = new Set(toArray(thirdResult));
    for (const box of boxes) {
      if (box.isInFrustum(scene.frustumPlanes)) {
        assert.ok(cachedSet.has(box), `微移命中缓存时视锥边缘网格 ${box.name} 绝不能漏画`);
      }
    }

    // 相机平移超过 0.5m（移至 x = 1.2m）：立即触发重算
    syncCamera(new Vector3(1.2, 5, 0), new Vector3(1.2, 5, 100));
    scene.getActiveMeshCandidates();
    assert.equal(controller.getMetrics().evaluationCount, 2);

    // 相机原地大幅旋转（> 0.02rad）：立即触发重算
    syncCamera(new Vector3(1.2, 5, 0), new Vector3(100, 5, 0));
    scene.getActiveMeshCandidates();
    assert.equal(controller.getMetrics().evaluationCount, 3);

    // 修改 FOV 触发投影矩阵变更：立即失效缓存重算
    camera.fov = Math.PI / 2;
    camera.getProjectionMatrix(true);
    scene.updateTransformMatrix(true);
    scene.getActiveMeshCandidates();
    assert.equal(controller.getMetrics().evaluationCount, 4);

    // 切换另一台活动相机：立即失效缓存重算
    const cam2 = new FreeCamera('cam2', new Vector3(0, 30, -40), scene);
    cam2.setTarget(new Vector3(0, 0, 50));
    scene.activeCamera = cam2;
    scene.updateTransformMatrix(true);
    scene.getActiveMeshCandidates();
    assert.equal(controller.getMetrics().evaluationCount, 5);

    controller.dispose();
  } finally {
    dispose();
  }
});

test('P2-1 车间区域 PVS & Portal 剔除：鸟瞰全放行、隔墙整区剔除、有界 BFS 深度链、关门阻断、贴门防穿帮与跨墙即时失效', () => {
  const { scene, syncCamera, dispose } = createTestScene();
  try {
    // 4 个沿 +X 排列的实体隔墙车间（各 40m 宽）+ 1 个与 A 车间常显联动的 E 车间（例如挑空中庭）
    const zones: SpatialZoneDefinition[] = [
      {
        id: 'zone-a',
        boundsMin: [0, 0, 0],
        boundsMax: [40, 20, 40],
        alwaysVisibleZoneIds: ['zone-e'],
      },
      { id: 'zone-b', boundsMin: [40, 0, 0], boundsMax: [80, 20, 40] },
      { id: 'zone-c', boundsMin: [80, 0, 0], boundsMax: [120, 20, 40] },
      { id: 'zone-d', boundsMin: [120, 0, 0], boundsMax: [160, 20, 40] },
      { id: 'zone-e', boundsMin: [0, 0, 40], boundsMax: [40, 20, 80] },
    ];

    const portals: SpatialPortalDefinition[] = [
      {
        id: 'p-ab',
        fromZoneId: 'zone-a',
        toZoneId: 'zone-b',
        boundsMin: [39.5, 0, 16],
        boundsMax: [40.5, 8, 24],
        open: true,
      },
      {
        id: 'p-bc',
        fromZoneId: 'zone-b',
        toZoneId: 'zone-c',
        boundsMin: [79.5, 0, 16],
        boundsMax: [80.5, 8, 24],
        open: true,
      },
      {
        id: 'p-cd',
        fromZoneId: 'zone-c',
        toZoneId: 'zone-d',
        boundsMin: [119.5, 0, 16],
        boundsMax: [120.5, 8, 24],
        open: true,
      },
    ];

    const controller = new SpatialGrid2DAndPvsController(scene, {
      cellSizeMeters: 24,
      cameraMoveThresholdMeters: 0.5,
      cameraAngleThresholdRad: 0.02,
      maxPortalDepth: 2,
    });

    // 每个车间放一个静态核心设备
    const meshA = MeshBuilder.CreateBox('equipA', { size: 3 }, scene);
    meshA.position.set(20, 2, 20);
    const meshB = MeshBuilder.CreateBox('equipB', { size: 3 }, scene);
    meshB.position.set(60, 2, 20);
    const meshC = MeshBuilder.CreateBox('equipC', { size: 3 }, scene);
    meshC.position.set(100, 2, 20);
    const meshD = MeshBuilder.CreateBox('equipD', { size: 3 }, scene);
    meshD.position.set(140, 2, 20);
    const meshE = MeshBuilder.CreateBox('equipE', { size: 3 }, scene);
    meshE.position.set(20, 2, 60);

    // Zone B 内的区域归属动态设备 + 无区域归属的全局室外道路/天空盒
    const dynB = MeshBuilder.CreateBox('robotInB', { size: 2 }, scene);
    dynB.position.set(62, 1, 20);
    const globalAgv = MeshBuilder.CreateBox('globalAgv', { size: 2 }, scene);
    globalAgv.position.set(10, 1, -10);
    const globalRoad = MeshBuilder.CreateBox('globalRoad', { width: 20, height: 0.2, depth: 20 }, scene);
    globalRoad.position.set(20, 0, 20);

    for (const m of [meshA, meshB, meshC, meshD, meshE, dynB, globalAgv, globalRoad]) {
      m.computeWorldMatrix(true);
    }

    // 先注册网格再设置区域，验证 setZonesAndPortals 自动重绑定 zoneIndex
    controller.registerStaticMesh(meshA, 'zone-a');
    controller.registerStaticMesh(meshB, 'zone-b');
    controller.registerStaticMesh(meshC, 'zone-c');
    controller.registerStaticMesh(meshD, 'zone-d');
    controller.registerStaticMesh(meshE, 'zone-e');
    controller.registerStaticMesh(globalRoad); // 无 zoneId：全局静态
    controller.registerDynamicMesh(dynB, 'zone-b');
    controller.registerDynamicMesh(globalAgv); // 无 zoneId：全局动态

    controller.setZonesAndPortals(zones, portals);
    controller.setEnabled(true);

    // 场景 A：鸟瞰视角（相机位于全部已注册区域之外）-> 必须 100% 保守放行所有视锥内网格！
    syncCamera(new Vector3(80, 110, -90), new Vector3(80, 0, 30));
    const aerialCandidates = toArray(scene.getActiveMeshCandidates());
    const aerialMetrics = controller.getMetrics();
    assert.equal(aerialMetrics.currentZoneId, null);
    assert.equal(aerialMetrics.culledZoneCount, 0);
    assert.equal(aerialMetrics.visibleZoneCount, 5);
    for (const m of [meshA, meshB, meshC, meshD, meshE, dynB, globalAgv, globalRoad]) {
      assert.ok(aerialCandidates.includes(m), `鸟瞰视角下 ${m.name} 必须 100% 保守放行`);
    }

    // 场景 B：相机进入 Zone A (15, 5, 20) 正对 +X 门洞链（Portal AB/BC/CD 均在视锥内且开启）
    // maxPortalDepth = 2 => 放行 zone-a (0)、zone-e (alwaysVisible)、zone-b (1)、zone-c (2)，剔除 zone-d！
    syncCamera(new Vector3(15, 5, 20), new Vector3(150, 5, 20));
    const lookThroughCandidates = toArray(scene.getActiveMeshCandidates());
    const lookThroughMetrics = controller.getMetrics();
    assert.equal(lookThroughMetrics.currentZoneId, 'zone-a');
    assert.equal(lookThroughMetrics.visibleZoneCount, 4);
    assert.equal(lookThroughMetrics.culledZoneCount, 1);
    assert.ok(lookThroughCandidates.includes(meshA));
    assert.ok(lookThroughCandidates.includes(meshB));
    assert.ok(lookThroughCandidates.includes(meshC));
    assert.ok(lookThroughCandidates.includes(dynB), '可见车间 B 的动态设备应放行');
    assert.ok(lookThroughCandidates.includes(globalAgv), '全局动态 AGV 应放行');
    assert.ok(lookThroughCandidates.includes(globalRoad), '无归属全局静态网格应放行');
    assert.equal(
      lookThroughCandidates.includes(meshD),
      false,
      '超出 maxPortalDepth=2 的隔墙车间 D 应被剔除',
    );

    // 场景 C：相机在 Zone A 背对门洞（看向 -X 墙角，同时可瞥见 zone-e 方向）
    // 门洞 p-ab 不在视锥内 => zone-b/c/d 全部整区剔除（包含 dynB）！
    syncCamera(new Vector3(15, 5, 20), new Vector3(10, 5, 50));
    const turnAwayCandidates = toArray(scene.getActiveMeshCandidates());
    const turnAwayMetrics = controller.getMetrics();
    assert.equal(turnAwayMetrics.currentZoneId, 'zone-a');
    assert.equal(turnAwayMetrics.visibleZoneCount, 2); // zone-a + alwaysVisible zone-e
    assert.equal(turnAwayMetrics.culledZoneCount, 3); // zone-b, zone-c, zone-d
    assert.ok(turnAwayCandidates.includes(meshA));
    assert.ok(turnAwayCandidates.includes(meshE), 'alwaysVisibleZoneIds 中的 zone-e 必须放行');
    assert.ok(turnAwayCandidates.includes(globalAgv));
    assert.equal(turnAwayCandidates.includes(meshB), false, '背对门洞时隔墙车间 B 静态网格应被剔除');
    assert.equal(turnAwayCandidates.includes(dynB), false, '背对门洞时隔墙车间 B 动态网格应随区剔除');
    assert.equal(turnAwayCandidates.includes(meshC), false);
    assert.equal(turnAwayCandidates.includes(meshD), false);

    // 场景 D：相机重新正对门洞 p-ab，但通过 setPortalOpen('p-ab', false) 关闭电动卷帘门
    syncCamera(new Vector3(15, 5, 20), new Vector3(150, 5, 20));
    assert.equal(controller.setPortalOpen('p-ab', false), true);
    const closedDoorCandidates = toArray(scene.getActiveMeshCandidates());
    assert.equal(controller.getMetrics().culledZoneCount, 3);
    assert.equal(closedDoorCandidates.includes(meshB), false, '门洞关闭后必须阻断车间 B');
    assert.equal(closedDoorCandidates.includes(meshC), false, '门洞关闭后必须阻断下游车间 C');
    assert.equal(closedDoorCandidates.includes(dynB), false);

    // 重新开门后立即恢复可见
    assert.equal(controller.setPortalOpen('p-ab', true), true);
    const reopenedCandidates = toArray(scene.getActiveMeshCandidates());
    assert.ok(reopenedCandidates.includes(meshB), '重新开启门洞后车间 B 应立即恢复可见');
    assert.ok(reopenedCandidates.includes(meshC), '重新开启门洞后车间 C 应立即恢复可见');

    // 场景 E：相机在 Zone A 紧贴门洞 p-ab 正前方 0.3m（< camera.minZ = 1.0）看向 Zone B
    // 验证 Near 平面退回眼睛位置保护生效，绝不因门洞落在近裁剪面前方而闪黑剔除 Zone B！
    syncCamera(new Vector3(39.2, 4, 20), new Vector3(60, 4, 20));
    const huggingPortalCandidates = toArray(scene.getActiveMeshCandidates());
    assert.equal(controller.getMetrics().currentZoneId, 'zone-a');
    assert.ok(
      huggingPortalCandidates.includes(meshB),
      '相机贴近门洞（距门洞 < minZ）正视时必须放行目标车间，绝不闪黑穿帮',
    );

    // 场景 F：双向门洞对称性 — 相机进入 Zone B 回头看向 Zone A，放行 Zone A
    syncCamera(new Vector3(55, 5, 20), new Vector3(10, 5, 20));
    const lookBackCandidates = toArray(scene.getActiveMeshCandidates());
    assert.equal(controller.getMetrics().currentZoneId, 'zone-b');
    assert.ok(lookBackCandidates.includes(meshA), '默认双向门洞在 Zone B 回看应放行 Zone A');

    // 场景 G：跨墙微移（位移 0.2m < 0.5m 阈值，从 Zone A x=39.9 跨入 Zone B x=40.1）必须立刻失效缓存切换区域
    syncCamera(new Vector3(39.9, 5, 20), new Vector3(39.9, 5, 35));
    scene.getActiveMeshCandidates();
    assert.equal(controller.getMetrics().currentZoneId, 'zone-a');
    const evalsBeforeCross = controller.getMetrics().evaluationCount;

    syncCamera(new Vector3(40.1, 5, 20), new Vector3(40.1, 5, 35));
    scene.getActiveMeshCandidates();
    assert.equal(controller.getMetrics().currentZoneId, 'zone-b');
    assert.equal(
      controller.getMetrics().evaluationCount,
      evalsBeforeCross + 1,
      '跨区域边界微移哪怕小于移动阈值也必须立即失效缓存',
    );

    // 场景 H：单向门洞 bidirectional: false 仅从 fromZoneId -> toZoneId 放行
    controller.setZonesAndPortals(zones, [
      {
        id: 'p-ab-oneway',
        fromZoneId: 'zone-a',
        toZoneId: 'zone-b',
        boundsMin: [39.5, 0, 16],
        boundsMax: [40.5, 8, 24],
        open: true,
        bidirectional: false,
      },
    ]);
    syncCamera(new Vector3(55, 5, 20), new Vector3(10, 5, 20));
    const oneWayBackCandidates = toArray(scene.getActiveMeshCandidates());
    assert.equal(oneWayBackCandidates.includes(meshA), false, '单向门洞反向不应放行源车间');

    controller.dispose();
  } finally {
    dispose();
  }
});

test('P2-1 真实 scene.render() 帧循环联动、rebuildIndex 位移刷新、mesh.dispose 清理与异常回退保护', () => {
  const { scene, camera, syncCamera, dispose } = createTestScene();
  try {
    const controller = new SpatialGrid2DAndPvsController(scene, {
      cellSizeMeters: 24,
      cameraMoveThresholdMeters: 0.5,
      cameraAngleThresholdRad: 0.02,
    });

    const meshA = MeshBuilder.CreateBox('renderA', { size: 3 }, scene);
    meshA.position.set(15, 2, 15);
    const meshB = MeshBuilder.CreateBox('renderB', { size: 3 }, scene);
    meshB.position.set(60, 2, 15);
    const removable = MeshBuilder.CreateBox('removable', { size: 2 }, scene);
    removable.position.set(18, 2, 18);
    for (const m of [meshA, meshB, removable]) {
      m.computeWorldMatrix(true);
    }

    controller.registerStaticMesh(meshA, 'zone-a');
    controller.registerStaticMesh(meshB, 'zone-b');
    controller.registerStaticMesh(removable, 'zone-a');
    controller.setZonesAndPortals(
      [
        { id: 'zone-a', boundsMin: [0, 0, 0], boundsMax: [40, 20, 40] },
        { id: 'zone-b', boundsMin: [40, 0, 0], boundsMax: [80, 20, 40] },
        // 非法 NaN 区域必须安全忽略不抛错
        { id: 'bad-zone', boundsMin: [NaN, 0, 0], boundsMax: [10, 10, 10] },
      ],
      [
        {
          id: 'p-closed',
          fromZoneId: 'zone-a',
          toZoneId: 'zone-b',
          boundsMin: [39.5, 0, 12],
          boundsMax: [40.5, 6, 18],
          open: false,
        },
      ],
    );
    assert.equal(controller.getMetrics().totalZoneCount, 2);

    controller.setEnabled(true);
    syncCamera(new Vector3(5, 3, 15), new Vector3(30, 3, 15));

    // 真实执行两帧 scene.render()，验证 Babylon 活跃网格管线与同帧多次候选获取缓存复用
    scene.render();
    const activeFirstFrame = toArray(scene.getActiveMeshes());
    assert.ok(activeFirstFrame.includes(meshA), 'Zone A 网格应在真实 render 中激活');
    assert.ok(activeFirstFrame.includes(removable));
    assert.equal(activeFirstFrame.includes(meshB), false, '隔墙关门 Zone B 网格不应进入 activeMeshes');

    scene.render();
    assert.ok(
      controller.getMetrics().cacheHitCount >= 1,
      '静止连续 render 应命中预分配 SmartArray 缓存',
    );

    // 静态网格被编辑器挪到相机背后并 rebuildIndex() 后，应被 2D 网格正确剔除
    meshA.position.set(-120, 2, 15);
    meshA.computeWorldMatrix(true);
    controller.rebuildIndex();
    scene.render();
    assert.equal(
      toArray(scene.getActiveMeshes()).includes(meshA),
      false,
      '静态网格移至视锥外并 rebuildIndex 后应被剔除',
    );

    // 销毁已注册网格后自动从静态计数移除且不返回已销毁网格
    removable.dispose();
    assert.equal(controller.getMetrics().staticMeshCount, 2);
    const afterDispose = toArray(scene.getActiveMeshCandidates());
    assert.equal(afterDispose.includes(removable), false);

    // 缺少活动相机时安全回退到原 getActiveMeshCandidates，绝不抛错
    scene.activeCamera = null;
    const fallbackList = toArray(scene.getActiveMeshCandidates());
    assert.ok(fallbackList.includes(meshA));
    assert.ok(fallbackList.includes(meshB));
    scene.activeCamera = camera;

    controller.dispose();
  } finally {
    dispose();
  }
});
