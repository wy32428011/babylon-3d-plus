import assert from 'node:assert/strict';
import test from 'node:test';
import { createP4SsrTestModules } from '../helpers/p4SsrTestModules.mjs';

test('DeviceFloatingBoardRuntime 自动发现静/动设备、O(1) 零延迟同步与图集池回收', async (t) => {
  const server = await createP4SsrTestModules([
    '/src/editor/model/deviceFloatingBoard.ts',
    '/src/editor/model/SceneDocument.ts',
    '/src/runtime/babylon/DeviceFloatingBoardRuntime.ts',
  ]);
  t.after(() => server.close());

  const { NullEngine } = await import('@babylonjs/core/Engines/nullEngine.js');
  const { Scene } = await import('@babylonjs/core/scene.js');
  const { FreeCamera } = await import('@babylonjs/core/Cameras/freeCamera.js');
  const { TransformNode } = await import('@babylonjs/core/Meshes/transformNode.js');
  const { Vector3 } = await import('@babylonjs/core/Maths/math.vector.js');

  const { createDeviceFloatingBoardEntity, normalizeDeviceFloatingBoard } = await server.ssrLoadModule('/src/editor/model/deviceFloatingBoard.ts');
  const { createEmptySceneDocument } = await server.ssrLoadModule('/src/editor/model/SceneDocument.ts');
  const { DeviceFloatingBoardRuntime } = await server.ssrLoadModule('/src/runtime/babylon/DeviceFloatingBoardRuntime.ts');

  const engine = new NullEngine();
  const scene = new Scene(engine);
  const camera = new FreeCamera('cam', new Vector3(0, 6, -10), scene);
  camera.setTarget(new Vector3(0, 0, 10));
  scene.activeCamera = camera;
  camera.getViewMatrix(true);
  camera.getProjectionMatrix(true);
  t.after(() => {
    scene.dispose();
    engine.dispose();
  });

  // 构造 20 台在视野内的移动 AGV（含静态和动态）+ 1 台无关设备 shuttle
  const devices = [];
  const boundsCalls = new Map();
  for (let i = 0; i < 20; i += 1) {
    const root = new TransformNode(`agv_${i}`, scene);
    root.position.set((i % 5 - 2) * 2, 0, 4 + Math.floor(i / 5) * 3);
    const id = i < 10 ? `static_agv_${i}` : `spawned:sp1\u0000AGV-${i}`;
    devices.push({
      targetId: id,
      origin: i < 10 ? 'scene' : 'generated',
      assetCode: `AGV-${String(i).padStart(2, '0')}`,
      deviceNo: `AGV-${String(i).padStart(2, '0')}`,
      deviceType: i === 0 ? '' : 'agv',
      sourceId: 'default',
      spawnerCode: i < 10 ? '' : 'sp1',
      modelAsset: {
        sourcePath: 'C:/models/agv/agv.glb',
        sourceUrl: 'editor-asset://local/agv/agv.glb',
      },
      root,
      meshCount: 3,
      visible: true,
      measureWorldBounds: () => {
        boundsCalls.set(id, (boundsCalls.get(id) ?? 0) + 1);
        const pos = root.position;
        return {
          minimum: new Vector3(pos.x - 0.5, pos.y, pos.z - 0.5),
          maximum: new Vector3(pos.x + 0.5, pos.y + 1.2, pos.z + 0.5),
        };
      },
    });
  }
  const shuttleRoot = new TransformNode('shuttle_0', scene);
  shuttleRoot.position.set(0, 0, 5);
  devices.push({
    targetId: 'shuttle_0',
    origin: 'scene',
    assetCode: 'SH-01',
    deviceNo: 'SH-01',
    deviceType: 'shuttle',
    sourceId: 'default',
    spawnerCode: '',
    root: shuttleRoot,
    meshCount: 2,
    visible: true,
    measureWorldBounds: () => ({
      minimum: new Vector3(-0.5, 0, 4.5),
      maximum: new Vector3(0.5, 1.0, 5.5),
    }),
  });

  const selected = new Set(['static_agv_2']);
  const doc = createEmptySceneDocument('AGV 跟随测试');
  const ruleEntity = createDeviceFloatingBoardEntity({ x: 0, y: 0, z: 0 });
  ruleEntity.components.deviceFloatingBoard = normalizeDeviceFloatingBoard({
    targetModel: {
      kind: 'model',
      assetId: 'asset-agv',
      displayName: '潜伏式AGV',
      modelAsset: {
        sourcePath: 'C:/models/agv/agv.glb',
        sourceUrl: 'editor-asset://local/agv/agv.glb',
        lengthUnit: 'meter',
        unitScaleToMeters: 1,
        deviceType: 'agv',
      },
    },
    backgroundColor: 'transparent',
    displayMode: 'hybrid',
    dataMode: 'mqtt',
    floatHeight: 0.8,
    lodNearMeters: 25,
    lodFarMeters: 45,
    maxActiveIframes: 3,
    screen: {
      projectId: '10',
      screenId: '20',
      name: 'AGV 小大屏',
      screenUrl: 'https://example.com/#/bigscreen-designer/published/20',
    },
  });
  doc.entities[ruleEntity.id] = ruleEntity;
  doc.entityIds.push(ruleEntity.id);

  const runtime = new DeviceFloatingBoardRuntime(scene, {
    isRuleVisible: () => true,
    listDevices: () => devices,
    getSelectedTargetIds: () => selected,
  });
  t.after(() => runtime.dispose());
  runtime.sync(doc);

  // 第 1 帧更新：只匹配 20 台 AGV（忽略 shuttle），每帧重绘受 8 槽预算限制
  runtime.update(1000, false);
  const m1 = runtime.getMetrics();
  assert.equal(m1.matchedDevices, 20);
  assert.equal(m1.visibleCardInstances, 20);
  assert.equal(m1.visibleStemInstances, 20);
  assert.equal(m1.atlasAllocated, 20);
  assert.equal(m1.atlasTotalDraws, 8, '首帧受限于每帧 8 个槽位重绘预算，防止尖峰');
  assert.equal(m1.atlasTotalUploads, 1);

  // 选中设备优先排入大屏升级队列，且严格受 maxActiveIframes = 3 上限约束
  const screenItems = runtime.getActiveScreenBoardItems();
  assert.equal(screenItems.length, 3);
  assert.equal(screenItems[0].targetId, 'static_agv_2');

  // 移动全部 AGV 再更新两帧：局部车顶高度只测量 1 次（O(1) 缓存），绝不每帧重算包围盒
  for (const device of devices) {
    device.root.position.x += 1.5;
  }
  runtime.update(1016, false);
  runtime.update(1032, false);
  for (const count of boundsCalls.values()) {
    assert.equal(count, 1, '每台就绪设备应仅测一次局部车顶高度');
  }
  // 经过 3 帧后 20 张卡片全画完（8+8+4=20），第 4 帧数据不变则 0 重绘 0 上传
  const uploadsAfter3 = runtime.getMetrics().atlasTotalUploads;
  runtime.update(1048, false);
  assert.equal(runtime.getMetrics().atlasTotalDraws, 20);
  assert.equal(runtime.getMetrics().atlasTotalUploads, uploadsAfter3);

  // 模拟 Phase 4 实时大屏接管 2 台车：对应 3D 卡片自动隐藏防重影，其余 18 台保持显示
  runtime.setOverlayManagedTargetKeys(new Set([screenItems[0].key, screenItems[1].key]));
  runtime.update(1064, false);
  assert.equal(runtime.getMetrics().visibleCardInstances, 18);

  // 模拟 10 台动态 AGV 超时下线销毁：图集槽位立即释放归还，零泄漏
  devices.splice(10, 10);
  runtime.setOverlayManagedTargetKeys(new Set());
  runtime.update(1080, false);
  assert.equal(runtime.getMetrics().matchedDevices, 10);
  assert.equal(runtime.getMetrics().atlasAllocated, 10);

  // 结束预览复位清空全部实例与槽位
  runtime.reset();
  assert.equal(runtime.getMetrics().visibleCardInstances, 0);
  assert.equal(runtime.getMetrics().atlasAllocated, 0);
});

test('100 台移动 AGV 连续 120 帧零延迟同步压测：每车仅测一次高度且单帧耗时低于 5ms', async (t) => {
  const server = await createP4SsrTestModules([
    '/src/editor/model/deviceFloatingBoard.ts',
    '/src/editor/model/SceneDocument.ts',
    '/src/runtime/babylon/DeviceFloatingBoardRuntime.ts',
  ]);
  t.after(() => server.close());

  const { NullEngine } = await import('@babylonjs/core/Engines/nullEngine.js');
  const { Scene } = await import('@babylonjs/core/scene.js');
  const { FreeCamera } = await import('@babylonjs/core/Cameras/freeCamera.js');
  const { TransformNode } = await import('@babylonjs/core/Meshes/transformNode.js');
  const { Vector3 } = await import('@babylonjs/core/Maths/math.vector.js');

  const { createDeviceFloatingBoardEntity, normalizeDeviceFloatingBoard } = await server.ssrLoadModule('/src/editor/model/deviceFloatingBoard.ts');
  const { createEmptySceneDocument } = await server.ssrLoadModule('/src/editor/model/SceneDocument.ts');
  const { DeviceFloatingBoardRuntime } = await server.ssrLoadModule('/src/runtime/babylon/DeviceFloatingBoardRuntime.ts');

  const engine = new NullEngine();
  const scene = new Scene(engine);
  const camera = new FreeCamera('stress_cam', new Vector3(0, 18, -30), scene);
  camera.setTarget(new Vector3(0, 0, 20));
  scene.activeCamera = camera;
  camera.getViewMatrix(true);
  camera.getProjectionMatrix(true);
  t.after(() => {
    scene.dispose();
    engine.dispose();
  });

  let totalBoundsMeasurements = 0;
  const devices = Array.from({ length: 100 }, (_, i) => {
    const root = new TransformNode(`stress_agv_${i}`, scene);
    root.position.set((i % 10 - 4.5) * 3, 0, 5 + Math.floor(i / 10) * 3);
    return {
      targetId: `spawned:sp_stress\u0000AGV-${i}`,
      origin: 'generated',
      assetCode: `AGV-${String(i).padStart(3, '0')}`,
      deviceNo: `AGV-${String(i).padStart(3, '0')}`,
      deviceType: 'agv',
      sourceId: 'default',
      spawnerCode: 'sp_stress',
      root,
      meshCount: 4,
      visible: true,
      measureWorldBounds: () => {
        totalBoundsMeasurements += 1;
        const pos = root.position;
        return {
          minimum: new Vector3(pos.x - 0.5, pos.y, pos.z - 0.5),
          maximum: new Vector3(pos.x + 0.5, pos.y + 1.1, pos.z + 0.5),
        };
      },
    };
  });

  const doc = createEmptySceneDocument('100台AGV压测');
  const ruleEntity = createDeviceFloatingBoardEntity({ x: 0, y: 0, z: 0 });
  ruleEntity.components.deviceFloatingBoard = normalizeDeviceFloatingBoard({
    deviceType: 'agv',
    displayMode: 'card',
    dataMode: 'mqtt',
    floatHeight: 0.8,
  });
  doc.entities[ruleEntity.id] = ruleEntity;
  doc.entityIds.push(ruleEntity.id);

  const runtime = new DeviceFloatingBoardRuntime(scene, {
    isRuleVisible: () => true,
    listDevices: () => devices,
  });
  t.after(() => runtime.dispose());
  runtime.sync(doc);

  // 预热首帧（建立缓存）
  runtime.update(1000, false);
  const start = performance.now();
  for (let frame = 1; frame <= 120; frame += 1) {
    for (let i = 0; i < devices.length; i += 1) {
      devices[i].root.position.x += 0.05;
      devices[i].root.position.z += 0.02;
    }
    runtime.update(1000 + frame * 16, false);
  }
  const avgFrameMs = (performance.now() - start) / 120;
  const metrics = runtime.getMetrics();
  assert.equal(totalBoundsMeasurements, 100, '120 帧持续移动中每台 AGV 仅测量 1 次车顶高度');
  assert.equal(metrics.matchedDevices, 100);
  assert.ok(metrics.atlasAllocated <= 100);
  assert.ok(avgFrameMs < 5, `100 台移动 AGV 平均单帧同步耗时过高: ${avgFrameMs.toFixed(3)}ms`);
});
