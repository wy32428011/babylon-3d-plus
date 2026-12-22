import assert from 'node:assert/strict';
import test from 'node:test';
import {
  Constants, DirectionalLight, DynamicTexture, FreeCamera, Material, Matrix, MeshBuilder, MorphTargetManager, MultiMaterial, NullEngine, PBRMaterial, PointLight,
  Scene, Skeleton, SpotLight, SubMesh, TransformNode, Vector3, VertexBuffer,
} from '@babylonjs/core';
import { SceneShadowRuntime } from '../../src/runtime/babylon/SceneShadowRuntime.ts';
import { HybridShadowMeshState } from '../../src/runtime/babylon/HybridShadowCache.ts';
import { BakedLightingMaterialPlugin, LIGHTING_UV_ATTRIBUTE } from '../../src/runtime/babylon/BakedLightingMaterialPlugin.ts';
import { markPaintingLineCarrierSourceMeshSuppressed } from '../../src/runtime/babylon/effects/painting-line/paintingLineBatchSuppression.ts';

const settings = {
  enabled: true, mode: 'hybrid' as const, quality: 'balanced' as const,
  darkness: 0, catcherEnabled: false, sunAzimuthDegrees: 56, sunElevationDegrees: 63,
  sunIntensity: 1.05, distanceMeters: 80, bias: 0.002, normalBias: 0.03,
  fillIntensity: 0.2, iblIntensityMax: 0.45,
};
const staticRole = { mobility: 'static' as const, castShadows: true, receiveShadows: true };
const dynamicRole = { ...staticRole, mobility: 'dynamic' as const };

test('候选过滤的原件仍可查询且保持标志，所有受控阴影只绘制接管批次并能恢复', () => {
  const f = fixture(), runtime = new SceneShadowRuntime(f.scene);
  const sun = new DirectionalLight('sun', new Vector3(-1, -2, 1), f.scene);
  const point = new PointLight('point', new Vector3(0, 6, 0), f.scene);
  const carrier = MeshBuilder.CreateBox('carrier', { size: 2 }, f.scene);
  carrier.material = f.material;
  const roles = new Map([...f.roles, [carrier, dynamicRole]]);
  try {
    runtime.setHybridMeshRoles(roles); runtime.applySettings(settings);
    runtime.syncLight('sun', sun); runtime.syncLight('point', point);
    f.fixed.receiveShadows = false;
    const before = { material: f.fixed.material, parent: f.fixed.parent, layerMask: f.fixed.layerMask,
      geometry: f.fixed.geometry, visible: f.fixed.isVisible, enabled: f.fixed.isEnabled() };
    runtime.setRenderSuppressedMeshes([f.fixed]);
    assert.ok(f.scene.meshes.includes(f.fixed)); assert.equal(f.fixed.receiveShadows, false);
    assert.ok(runtime.getManagedRenderTargets().size >= 2, '主光和局部光都已建立实际阴影目标');
    assert.equal((runtime as unknown as { hybridMeshState: HybridShadowMeshState }).hybridMeshState.staticMeshes.has(f.fixed), false,
      '抑制也必须使静态缓存的caster集合失效，不能继续复制旧阴影');
    for (const target of runtime.getManagedRenderTargets()) {
      if (target.renderList) { assert.ok(!target.renderList.includes(f.fixed)); assert.ok(target.renderList.includes(carrier)); }
    }
    const later = new SpotLight('later', new Vector3(0, 8, 0), Vector3.Down(), Math.PI / 3, 2, f.scene);
    runtime.syncLight('later', later);
    assert.ok(!later.getShadowGenerator()!.getShadowMap()!.renderList!.includes(f.fixed), '后创建的阴影目标同样排除原件');
    assert.deepEqual({ material: f.fixed.material, parent: f.fixed.parent, layerMask: f.fixed.layerMask,
      geometry: f.fixed.geometry, visible: f.fixed.isVisible, enabled: f.fixed.isEnabled() }, before);
    assert.equal(f.fixed.receiveShadows, false, '抑制只改变实际caster列表，不改原件受光标志');
    runtime.setRenderSuppressedMeshes([]);
    assert.ok(later.getShadowGenerator()!.getShadowMap()!.renderList!.includes(f.fixed));
    assert.equal(f.fixed.receiveShadows, true, '恢复后重新应用当前业务光照角色');
  } finally { runtime.dispose(); f.scene.dispose(); f.engine.dispose(); }
});

function fixture() {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const camera = new FreeCamera('camera', new Vector3(0, 10, -15), scene);
  camera.setTarget(Vector3.Zero());
  const floor = MeshBuilder.CreateGround('floor', { width: 30, height: 30, updatable: true }, scene);
  floor.metadata = { editorEnvironmentMesh: true };
  const fixed = MeshBuilder.CreateBox('fixed', { size: 2 }, scene);
  fixed.position.set(-3, 2, 0);
  const moving = MeshBuilder.CreateBox('moving', { size: 2 }, scene);
  moving.position.set(3, 2, 0);
  const material = new PBRMaterial('physical', scene);
  for (const mesh of [floor, fixed, moving]) mesh.material = material;
  const roles = new Map([[floor, staticRole], [fixed, staticRole], [moving, dynamicRole]]);
  return { engine, scene, floor, fixed, moving, material, roles };
}

test('静态缓存仅因静态变换、几何及可见性变化失效，动态运动不污染静态版本', () => {
  const f = fixture();
  const state = new HybridShadowMeshState();
  try {
    state.setMeshes([f.floor, f.fixed, f.moving], f.roles);
    state.refresh();
    const initial = state.revision;
    f.moving.position.x += 2;
    state.refresh();
    assert.equal(state.revision, initial);
    f.fixed.position.y += 1;
    state.refresh();
    assert.ok(state.revision > initial);
    const moved = state.revision;
    const positions = f.floor.getVerticesData(VertexBuffer.PositionKind)!;
    positions[1] = 0.5;
    f.floor.updateVerticesData(VertexBuffer.PositionKind, positions);
    state.refresh();
    assert.ok(state.revision > moved, '原地更新顶点也必须失效');
    const reshaped = state.revision;
    f.fixed.isVisible = false;
    state.refresh();
    assert.ok(state.revision > reshaped);
    const hidden = state.revision;
    f.fixed.renderingGroupId = 1; state.refresh();
    assert.ok(state.revision > hidden, '静态投射物切换原生绘制组必须更新缓存拓扑');
    assert.equal(state.staticMeshes.size, 2);
    assert.equal(state.dynamicMeshes.size, 1);
  } finally { state.dispose(); f.scene.dispose(); f.engine.dispose(); }
});

test('opaque动态贴图不影响深度缓存，真正的alpha裁剪和子材质更新仍使缓存失效', () => {
  const f = fixture(), state = new HybridShadowMeshState();
  const canvas = { width: 2, height: 2, getContext: () => ({}) } as unknown as HTMLCanvasElement;
  const texture = new DynamicTexture('dynamic-business-display', canvas, f.scene, false);
  const masked = new PBRMaterial('masked-child', f.scene);
  const multi = new MultiMaterial('sub-materials', f.scene);
  try {
    texture.hasAlpha = false; masked.albedoTexture = texture;
    multi.subMaterials = [f.material, masked];
    f.fixed.material = multi; f.fixed.releaseSubMeshes();
    new SubMesh(0, 0, f.fixed.getTotalVertices(), 0, 18, f.fixed);
    new SubMesh(1, 0, f.fixed.getTotalVertices(), 18, 18, f.fixed);
    state.setMeshes([f.floor, f.fixed, f.moving], f.roles); state.refresh();
    const opaqueRevision = state.revision;
    f.scene.render(); state.refresh();
    f.scene.render(); state.refresh();
    assert.equal(state.revision, opaqueRevision, '未参与alpha采样的DynamicTexture不能按frameId失效');
    texture.hasAlpha = true; masked.transparencyMode = Material.MATERIAL_ALPHATEST;
    state.refresh();
    assert.ok(state.revision > opaqueRevision, '子材质进入alpha-test路径必须失效');
    const alphaRevision = state.revision;
    f.scene.render(); state.refresh();
    assert.ok(state.revision > alphaRevision, '真实动态alpha保持逐帧有效');
    texture.hasAlpha = false; masked.transparencyMode = Material.MATERIAL_OPAQUE;
    state.refresh(); const restoredOpaque = state.revision;
    texture.uOffset = 0.5; f.scene.render(); state.refresh();
    assert.equal(state.revision, restoredOpaque, 'opaque路径的UV变化只影响颜色，不改变阴影形状');
    texture.hasAlpha = true; masked.transparencyMode = Material.MATERIAL_ALPHATEST;
    state.refresh(); const beforeCutoff = state.revision;
    masked.alphaCutOff = 0.3; state.refresh();
    assert.ok(state.revision > beforeCutoff, '子材质cutoff变化必须失效');
  } finally { state.dispose(); f.scene.dispose(); f.engine.dispose(); }
});

test('未知网格视为动态；混合静态/动态实例批次不能把运动实例写入静态缓存', () => {
  const f = fixture();
  const state = new HybridShadowMeshState();
  const instance = f.fixed.createInstance('instance');
  try {
    state.setMeshes([f.floor, f.fixed, f.moving, instance], f.roles);
    state.refresh();
    assert.equal(state.isStatic(f.floor), true);
    assert.equal(state.isStatic(instance), false);
    assert.equal(state.isStatic(f.fixed), false, '同一原生实例批次必须走动态路径');
  } finally { state.dispose(); f.scene.dispose(); f.engine.dispose(); }
});

test('静态父节点移动、替换几何回调和骨骼/morph 批次都有明确的缓存更新路径', () => {
  const f = fixture(), state = new HybridShadowMeshState();
  const parent = new TransformNode('parent', f.scene);
  f.fixed.parent = parent;
  try {
    state.setMeshes([f.floor, f.fixed, f.moving], f.roles);
    state.refresh();
    const initial = state.revision;
    parent.position.z = 3;
    state.refresh();
    assert.ok(state.revision > initial, '父级变化必须更新静态世界矩阵');
    const existingCallback = f.floor.geometry!.onGeometryUpdated;
    let called = 0;
    f.floor.geometry!.onGeometryUpdated = (geometry, kind) => { called++; existingCallback?.(geometry, kind); };
    state.refresh();
    const beforeEdit = state.revision;
    const positions = f.floor.getVerticesData(VertexBuffer.PositionKind)!;
    positions[1] += 1;
    f.floor.updateVerticesData(VertexBuffer.PositionKind, positions);
    state.refresh();
    assert.equal(called, 1, '保留后续注册的回调且不能递归调用旧包装');
    assert.ok(state.revision > beforeEdit);
    f.fixed.skeleton = new Skeleton('skeleton', 'skeleton', f.scene);
    f.floor.morphTargetManager = new MorphTargetManager(f.scene);
    state.setMeshes([f.floor, f.fixed, f.moving], f.roles);
    assert.equal(state.isStatic(f.fixed), false, '骨骼姿态必须逐帧渲染');
    assert.equal(state.isStatic(f.floor), false, 'morph 姿态必须逐帧渲染');
  } finally { state.dispose(); f.scene.dispose(); f.engine.dispose(); }
});

test('hybrid 的静态/动态都投射及接收，楼板是投射物且所有灯都有生成器', () => {
  const f = fixture(), runtime = new SceneShadowRuntime(f.scene);
  const sun = new DirectionalLight('sun', new Vector3(-1, -2, 1), f.scene);
  const secondSun = new DirectionalLight('secondSun', new Vector3(1, -3, 0), f.scene);
  const point = new PointLight('point', new Vector3(0, 6, 0), f.scene);
  const otherPoint = new PointLight('otherPoint', new Vector3(4, 6, 0), f.scene);
  const spot = new SpotLight('spot', new Vector3(0, 8, 0), Vector3.Down(), Math.PI / 3, 2, f.scene);
  try {
    runtime.setHybridMeshRoles(f.roles);
    runtime.applySettings(settings);
    for (const light of [sun, secondSun, point, otherPoint, spot]) runtime.syncLight(light.name, light);
    f.scene.onBeforeRenderObservable.notifyObservers(f.scene);
    for (const light of [sun, secondSun, point, otherPoint, spot]) {
      const generator = light.getShadowGenerator(f.scene.activeCamera) ?? light.getShadowGenerator();
      assert.ok(generator, light.name + ' 必须有阴影生成器');
      const casters = generator.getShadowMap()!.renderList!;
      for (const mesh of [f.floor, f.fixed, f.moving]) {
        assert.ok(casters.includes(mesh), mesh.name + ' 必须真实写入深度');
        assert.equal(mesh.receiveShadows, true);
      }
    }
    assert.ok(f.material.maxSimultaneousLights >= f.scene.lights.filter(light => light.isEnabled()).length);
    runtime.setHybridMeshRoles(f.roles, { dynamicShadows: false });
    assert.equal(point.getShadowGenerator()!.getShadowMap()!.renderList!.includes(f.moving), false);
    assert.equal(f.moving.receiveShadows, true, '关闭动态投射仍接收静态投影');
    runtime.setHybridMeshRoles(new Map([...f.roles, [f.fixed, { ...staticRole, receiveShadows: false }]]));
    assert.equal(f.fixed.receiveShadows, false);
    assert.equal(point.getShadowGenerator()!.getShadowMap()!.renderList!.includes(f.fixed), true);
    runtime.applySettings({ ...settings, enabled: false });
    assert.equal(runtime.getHybridMetrics().textureBytes, 0);
    assert.equal(f.material.maxSimultaneousLights, 5, '关闭投影不能静默削减 hybrid 的直接灯数量');
    runtime.applySettings(settings);
    runtime.removeLight('sun');
    sun.dispose();
    assert.ok(secondSun.getShadowGenerator(), '从次方向灯接管主方向灯不能误删新生成器');
    runtime.applySettings({ ...settings, quality: 'quality' });
    assert.ok(point.getShadowGenerator());
    runtime.dispose();
    assert.equal(point.getShadowGenerator(), null);
    assert.equal(secondSun.getShadowGenerator(), null);
    assert.equal(f.material.maxSimultaneousLights, 4);
    assert.equal(runtime.getHybridMetrics().textureBytes, 0);
  } finally { runtime.dispose(); f.scene.dispose(); f.engine.dispose(); }
});

test('成本诊断按真实光源区分cube、cascade、阴影图与缓存，且可安全序列化', () => {
  const f = fixture(), runtime = new SceneShadowRuntime(f.scene);
  const sun = new DirectionalLight('sun', new Vector3(-1, -2, 1), f.scene);
  const point = new PointLight('point', new Vector3(0, 6, 0), f.scene);
  try {
    runtime.setHybridMeshRoles(f.roles); runtime.applySettings({ ...settings, quality: 'quality' });
    runtime.syncLight('sun-entity', sun); runtime.syncLight('point-entity', point);
    const metrics = runtime.getHybridMetrics();
    const pointCost = metrics.lights.find(light => light.entityId === 'point-entity')!;
    const sunCost = metrics.lights.find(light => light.entityId === 'sun-entity')!;
    assert.equal(pointCost.type, 'point'); assert.equal(pointCost.faces, 6); assert.equal(pointCost.cubeFaces, 6);
    assert.equal(sunCost.type, 'directional'); assert.equal(sunCost.faces, 1); assert.equal(sunCost.cascades, 1, 'NullEngine不支持CSM时必须报告实际单面回退，不能报告配置级联数');
    assert.ok(sunCost.shadowMapBytes > 0);
    const cubeTexture = point.getShadowGenerator()?.getShadowMap()?.getInternalTexture();
    assert.equal(pointCost.shadowMapBytes > 0, Boolean(cubeTexture), '只计入 RTT 实际持有的纹理');
    assert.equal(metrics.shadowMapBytes, pointCost.shadowMapBytes + sunCost.shadowMapBytes);
    for (const light of metrics.lights) assert.equal(light.cacheBytes, 0);
    assert.equal(metrics.cacheBytes, 0);
    assert.equal(metrics.textureBytes, metrics.cacheBytes, '整图复用没有独立深度副本');
    assert.deepEqual(JSON.parse(JSON.stringify(metrics)), metrics);
    runtime.applySettings({ ...settings, enabled: false });
    assert.equal(runtime.getHybridMetrics().lights.length, 0);
    assert.equal(runtime.getHybridMetrics().shadowMapBytes, 0);
  } finally { runtime.dispose(); f.scene.dispose(); f.engine.dispose(); }
});

test('材质采样器接近上限时给出可定位诊断且不裁掉灯光', () => {
  const f = fixture(), runtime = new SceneShadowRuntime(f.scene);
  const point = new PointLight('point', new Vector3(0, 6, 0), f.scene);
  const sun = new DirectionalLight('sun', new Vector3(-1, -2, 1), f.scene);
  const caps = f.engine.getCaps(), originalLimit = caps.maxTexturesImageUnits;
  try {
    caps.maxTexturesImageUnits = 3;
    runtime.setHybridMeshRoles(f.roles); runtime.applySettings(settings);
    runtime.syncLight('sun', sun); runtime.syncLight('point', point);
    const diag = runtime.getHybridMetrics().samplerDiagnostics.find(item => item.materialName === f.material.name)!;
    assert.equal(diag.severity, 'near-limit'); assert.equal(diag.requiredSamplers, 2); assert.equal(diag.limit, 3);
    assert.ok(diag.meshNames.includes('fixed')); assert.ok(point.getShadowGenerator());
    caps.maxTexturesImageUnits = 1;
    assert.equal(runtime.getHybridMetrics().samplerDiagnostics.find(item => item.materialName === f.material.name)!.severity, 'over-limit');
  } finally { caps.maxTexturesImageUnits = originalLimit; runtime.dispose(); f.scene.dispose(); f.engine.dispose(); }
});

test('材质成本包含GI插件图集采样器而不只统计业务纹理', t => {
  const f = fixture(), runtime = new SceneShadowRuntime(f.scene);
  const sun = new DirectionalLight('sun', new Vector3(-1, -2, 1), f.scene);
  const originalLimit = f.engine.getCaps().maxTexturesImageUnits;
  try {
    f.engine.getCaps().maxTexturesImageUnits = 3;
    new BakedLightingMaterialPlugin(f.material, () => ({ enabled: true }));
    f.fixed.setVerticesData(LIGHTING_UV_ATTRIBUTE, Array(f.fixed.getTotalVertices() * 2).fill(0), false, 2);
    runtime.setHybridMeshRoles(f.roles); runtime.applySettings(settings); runtime.syncLight('sun', sun);
    const diag = runtime.getHybridMetrics().samplerDiagnostics.find(item => item.materialName === f.material.name)!;
    assert.equal(diag.requiredSamplers, 2, '单灯阴影和GI图集都占用片元采样器');
    f.engine.getCaps().maxTexturesImageUnits = 1;
    t.mock.method(console, 'error', () => undefined);
    runtime.setHybridMeshRoles(f.roles); f.scene.onBeforeRenderObservable.notifyObservers(f.scene);
    assert.ok(runtime.getValidationErrors().some(message => message.includes(f.material.name)), '正式应用验证和成本面板必须使用同一GI采样器预算');
  } finally { f.engine.getCaps().maxTexturesImageUnits = originalLimit; runtime.dispose(); f.scene.dispose(); f.engine.dispose(); }
});

test('漫游辅助碰撞网格和带骨骼人物不进入阴影投射集合，不破坏全厂静态阴影缓存', async () => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const camera = new FreeCamera('camera', new Vector3(0, 10, -15), scene);
  camera.setTarget(Vector3.Zero());
  const floor = MeshBuilder.CreateGround('floor', { width: 30, height: 30 }, scene);
  floor.metadata = { editorEnvironmentMesh: true };
  const staticRack = MeshBuilder.CreateBox('static-rack', { size: 2 }, scene);
  staticRack.position.set(0, 1, 0);
  const material = new PBRMaterial('physical', scene);
  floor.material = material;
  staticRack.material = material;

  const collider = MeshBuilder.CreateBox('roam-collider', { size: 1 }, scene);
  collider.metadata = { manualRoamCollider: true };
  const proxy = MeshBuilder.CreateBox('roam-proxy', { size: 1 }, scene);
  proxy.metadata = { manualRoamCollisionProxy: true };
  const localTri = MeshBuilder.CreateBox('roam-local-tri', { size: 1 }, scene);
  localTri.metadata = { manualRoamLocalTriangleCollider: true };
  const fallbackGround = MeshBuilder.CreateGround('roam-fallback', { width: 10, height: 10 }, scene);
  fallbackGround.metadata = { manualRoamFallbackGround: true };
  const blobShadow = MeshBuilder.CreateGround('roam-blob', { width: 1, height: 1 }, scene);
  blobShadow.metadata = { manualRoamAvatarShadow: true };
  const avatarMesh = MeshBuilder.CreateBox('roam-avatar', { size: 1 }, scene);
  avatarMesh.skeleton = new Skeleton('avatar-skel', 'avatar-skel', scene);
  avatarMesh.material = material;
  avatarMesh.metadata = { manualRoamAvatar: true };

  const runtime = new SceneShadowRuntime(scene);
  const sun = new DirectionalLight('sun', new Vector3(-1, -2, 1), scene);
  const roles = new Map([
    [floor, staticRole],
    [staticRack, staticRole],
  ]);

  try {
    runtime.setHybridMeshRoles(roles);
    runtime.applySettings(settings);
    runtime.syncLight('sun', sun);
    scene.render();
    await scene.whenReadyAsync();
    scene.render();

    const renderList = sun.getShadowGenerator()!.getShadowMap()!.renderList!;
    assert.ok(renderList.includes(floor));
    assert.ok(renderList.includes(staticRack));
    for (const roamMesh of [collider, proxy, localTri, fallbackGround, blobShadow, avatarMesh]) {
      assert.equal(renderList.includes(roamMesh), false, `${roamMesh.name} 不应写入阴影贴图`);
    }
    assert.equal(avatarMesh.receiveShadows, true, '漫游人物仍可接收场景实时阴影');

    const beforeHit = runtime.getHybridMetrics().cacheHits;
    const beforeRenders = runtime.getHybridMetrics().nativeMapRenders;
    avatarMesh.position.x += 2;
    scene.render();
    const after = runtime.getHybridMetrics();
    assert.equal(after.cacheHits, beforeHit + 1, '人物移动不应使静态阴影缓存失效重绘');
    assert.equal(after.nativeMapRenders, beforeRenders);
  } finally {
    runtime.dispose();
    scene.dispose();
    engine.dispose();
  }
});

test('涂装线编辑标记、停止器批次和被薄实例接管的原车网格不进入阴影投射集合，但可见小车批次保留阴影', async () => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const camera = new FreeCamera('camera', new Vector3(0, 10, -15), scene);
  camera.setTarget(Vector3.Zero());
  const floor = MeshBuilder.CreateGround('floor', { width: 30, height: 30 }, scene);
  floor.metadata = { editorEnvironmentMesh: true };
  const staticLine = MeshBuilder.CreateBox('static-line', { size: 2 }, scene);
  staticLine.position.set(0, 1, 0);
  const material = new PBRMaterial('physical', scene);
  floor.material = material;
  staticLine.material = material;

  const deviceGroup = new TransformNode('map_paintingLineDevices', scene);
  const devicePin = MeshBuilder.CreateSphere('map_ST1_paintingLineDevice', { diameter: 0.4 }, scene);
  devicePin.parent = deviceGroup;
  devicePin.metadata = { editorEntityId: 'map', paintingLineDeviceId: 'ST1', editorOverlay: true };

  const devicePath = MeshBuilder.CreateBox('map_SEG1_paintingLinePath', { size: 0.5 }, scene);
  devicePath.parent = deviceGroup;
  devicePath.metadata = { editorEntityId: 'map', paintingLineSegmentId: 'SEG1', editorOverlay: true };

  const stopperBatch = MeshBuilder.CreateSphere('gen_paintingLineStopperPins', { diameter: 0.4 }, scene);
  stopperBatch.metadata = { paintingLineStopperBatch: true };

  const suppressedSource = MeshBuilder.CreateBox('carrier_source_part', { size: 1 }, scene);
  suppressedSource.material = material;
  markPaintingLineCarrierSourceMeshSuppressed(suppressedSource, true);

  const centerlineMesh = MeshBuilder.CreateBox('CL_Lo_ST1', { size: 1 }, scene);
  centerlineMesh.overrideRenderingFillMode = Constants.MATERIAL_LineListDrawMode;
  centerlineMesh.material = material;

  const visibleCarrierBatch = MeshBuilder.CreateBox('painting_line_carrier_batch_0_body', { size: 1 }, scene);
  visibleCarrierBatch.material = material;
  visibleCarrierBatch.metadata = { paintingLineCarrierBatch: true };
  visibleCarrierBatch.setEnabled(false);

  const runtime = new SceneShadowRuntime(scene);
  const sun = new DirectionalLight('sun', new Vector3(-1, -2, 1), scene);
  const staticOnlyRoles = new Map([
    [floor, staticRole],
    [staticLine, staticRole],
    [suppressedSource, dynamicRole],
  ]);

  try {
    runtime.setHybridMeshRoles(staticOnlyRoles);
    runtime.applySettings(settings);
    runtime.syncLight('sun', sun);
    scene.render();
    await scene.whenReadyAsync();
    scene.render();

    const renderList = sun.getShadowGenerator()!.getShadowMap()!.renderList!;
    assert.ok(renderList.includes(floor));
    assert.ok(renderList.includes(staticLine));
    for (const excluded of [devicePin, devicePath, stopperBatch, suppressedSource, centerlineMesh]) {
      assert.equal(renderList.includes(excluded), false, `${excluded.name} 不应进入阴影投射集合`);
    }

    const beforeHits = runtime.getHybridMetrics().cacheHits;
    const beforeRenders = runtime.getHybridMetrics().nativeMapRenders;
    devicePin.position.x += 1;
    stopperBatch.position.z += 1;
    suppressedSource.position.x += 2;
    scene.render();
    const after = runtime.getHybridMetrics();
    assert.equal(after.cacheHits, beforeHits + 1, '辅助标记与被隐藏原车网格变动不应破坏全厂静态阴影缓存');
    assert.equal(after.nativeMapRenders, beforeRenders);

    visibleCarrierBatch.setEnabled(true);
    const runtimeRoles = new Map([
      ...staticOnlyRoles,
      [visibleCarrierBatch, dynamicRole],
    ]);
    runtime.setHybridMeshRoles(runtimeRoles);
    const runtimeList = sun.getShadowGenerator()!.getShadowMap()!.renderList!;
    assert.ok(runtimeList.includes(visibleCarrierBatch), '可见涂装线小车薄实例批次必须保留真实阴影投射');
    assert.equal(runtimeList.includes(suppressedSource), false, '已接管原车网格仍被排除');

    markPaintingLineCarrierSourceMeshSuppressed(suppressedSource, false);
    scene.render();
    const restoredList = sun.getShadowGenerator()!.getShadowMap()!.renderList!;
    assert.ok(restoredList.includes(suppressedSource), '仅经由帧循环无需重传 roles，解除薄实例抑制后原网格应自动恢复阴影投射资格');

    markPaintingLineCarrierSourceMeshSuppressed(suppressedSource, true);
    scene.render();
    assert.equal(
      sun.getShadowGenerator()!.getShadowMap()!.renderList!.includes(suppressedSource),
      false,
      '运行态中途接管隐藏原车网格时，帧循环应自动将其踢出阴影投射集合',
    );
  } finally {
    markPaintingLineCarrierSourceMeshSuppressed(suppressedSource, false);
    runtime.dispose();
    scene.dispose();
    engine.dispose();
  }
});

test('运动箭头排除阴影投射，且带版本戳的静态货箱 ThinInstance 批次可缓存并在版本递增后失效重绘', async () => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const camera = new FreeCamera('camera', new Vector3(0, 10, -15), scene);
  camera.setTarget(Vector3.Zero());
  const floor = MeshBuilder.CreateGround('floor', { width: 30, height: 30 }, scene);
  floor.metadata = { editorEnvironmentMesh: true };
  const material = new PBRMaterial('fetch_mat', scene);
  floor.material = material;

  const arrowFlags = [
    'conveyorSurfaceArrow',
    'rgvMotionArrow',
    'stackerMotionArrow',
    'liftMotionArrow',
  ] as const;
  const arrows = arrowFlags.map((flag) => {
    const mesh = MeshBuilder.CreateBox(`arrow_${flag}`, { size: 0.5 }, scene);
    mesh.material = material;
    mesh.metadata = { [flag]: true };
    return mesh;
  });

  const fetchBatch = MeshBuilder.CreateBox('fetch_batch_loc1_static_0', { size: 1 }, scene);
  fetchBatch.material = material;
  fetchBatch.metadata = {
    generatedCargo: true,
    locatorFetchBatch: true,
    locatorEntityId: 'loc1',
    locatorFetchBatchVersion: 1,
  };
  const buffer = new Float32Array(32);
  Matrix.Translation(-1, 0.5, 0).copyToArray(buffer, 0);
  Matrix.Translation(1, 0.5, 0).copyToArray(buffer, 16);
  fetchBatch.thinInstanceSetBuffer('matrix', buffer, 16, true);
  fetchBatch.thinInstanceRefreshBoundingInfo?.(true);

  const runtime = new SceneShadowRuntime(scene);
  const sun = new DirectionalLight('sun', new Vector3(-1, -2, 1), scene);
  const roles = new Map([
    [floor, staticRole],
    [fetchBatch, staticRole],
    ...arrows.map((mesh) => [mesh, dynamicRole] as const),
  ]);

  try {
    runtime.setHybridMeshRoles(roles);
    runtime.applySettings(settings);
    runtime.syncLight('sun', sun);
    scene.render();
    await scene.whenReadyAsync();
    scene.render();

    const renderList = sun.getShadowGenerator()!.getShadowMap()!.renderList!;
    for (const arrow of arrows) {
      assert.equal(renderList.includes(arrow), false, `${arrow.name} 不应进入阴影投射集合`);
    }
    assert.ok(renderList.includes(fetchBatch), '静态货箱 ThinInstance 批次应保留投影');

    const beforeHits = runtime.getHybridMetrics().cacheHits;
    const beforeRenders = runtime.getHybridMetrics().nativeMapRenders;
    scene.render();
    const steady = runtime.getHybridMetrics();
    assert.equal(steady.cacheHits, beforeHits + 1, '带版本戳的静态货箱批次稳态帧应命中静态阴影缓存');
    assert.equal(steady.nativeMapRenders, beforeRenders);

    fetchBatch.metadata = { ...fetchBatch.metadata, locatorFetchBatchVersion: 2 };
    scene.render();
    const afterBump = runtime.getHybridMetrics();
    assert.ok(afterBump.nativeMapRenders > beforeRenders, 'locatorFetchBatchVersion 递增必须触发静态阴影重绘');

    const rendersAfterBump = afterBump.nativeMapRenders;
    const hitsAfterBump = afterBump.cacheHits;
    scene.render();
    const steadyAgain = runtime.getHybridMetrics();
    assert.equal(steadyAgain.cacheHits, hitsAfterBump + 1, '重绘后稳态帧应再次命中静态阴影缓存');
    assert.equal(steadyAgain.nativeMapRenders, rendersAfterBump);
  } finally {
    runtime.dispose();
    scene.dispose();
    engine.dispose();
  }
});
