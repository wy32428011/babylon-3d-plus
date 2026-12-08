import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { FreeCamera, Matrix, MeshBuilder, NullEngine, Plane, Scene, StandardMaterial, Vector3 } from '@babylonjs/core';
import ts from 'typescript';
const root = new URL('../../', import.meta.url);
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith('.') && context.parentURL?.startsWith(root.href)) {
      const url = new URL(specifier, context.parentURL);
      if (!existsSync(url) && existsSync(new URL(url.href.replace(/\.js$/, '') + '.ts'))) return next(url.href.replace(/\.js$/, '') + '.ts', context);
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url.startsWith(root.href) && url.endsWith('.ts')) return { format: 'module', shortCircuit: true, source: ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText };
    if (url.startsWith(root.href) && /\.(png|jpe?g|webp|svg|css)$/i.test(url)) return { format: 'module', shortCircuit: true, source: 'export default "";' };
    return next(url, context);
  },
});
const { EntityArrayThinInstanceBatch } = await import('../../src/runtime/babylon/EntityArrayThinInstanceBatch.ts');
const { isTransformedBoxInFrustum } = await import('../../src/runtime/babylon/thinInstanceFrustum.ts');
const { GeneratedModelOutputController } = await import('../../src/runtime/babylon/scene-runtime/GeneratedModelOutputController.ts');
hooks.deregister();

test('独立矩阵模块保持正负缩放、实体拾取和无效更新的原子性', t => {
  const engine = new NullEngine(), scene = new Scene(engine);
  engine.getCaps().instancedArrays = true;
  const source = MeshBuilder.CreateBox('source', { width: 2, height: 1, depth: 1 }, scene);
  source.position.z = 2;
  source.material = new StandardMaterial('source-material', scene);
  const batch = EntityArrayThinInstanceBatch.create('source', [source], { interactive: true });
  assert.ok(batch);
  t.after(() => { batch.dispose(); scene.dispose(); engine.dispose(); });
  const instance = (entityId, x, sx) => ({ entityId, pickable: true, transform: { position: { x, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: sx, y: 1, z: 1 } } });
  assert.equal(batch.updateEntityTransforms(Matrix.Identity(), [instance('a', 3, 2), instance('b', -4, -1)]), true);
  const lighting = batch.getLightingInstances();
  assert.equal(lighting.length, 2);
  const centers = Object.fromEntries(lighting.map(item => [item.entityId, Vector3.TransformCoordinates(Vector3.Zero(), item.worldMatrix).asArray()]));
  assert.deepEqual(centers, { a: [3, 0, 2], b: [-4, 0, 2] });
  const picked = batch.meshes.flatMap(mesh => Array.from({ length: mesh.thinInstanceCount }, (_, index) => batch.getEntityIdForThinInstance(mesh, index))).sort();
  assert.deepEqual(picked, ['a', 'b']);
  batch.setSelectionMask(['b']);
  const matrices = lighting.map(item => Array.from(item.worldMatrix.m));
  assert.equal(batch.updateEntityTransforms(Matrix.Identity(), [instance('a', NaN, 2)]), false);
  assert.deepEqual(batch.getLightingInstances().map(item => Array.from(item.worldMatrix.m)), matrices, '失败不能提交半套实体或矩阵');
  assert.deepEqual(batch.getEntityIds(), ['a', 'b']);
  batch.dispose();
  assert.equal(source.isDisposed(), false);
  assert.equal(scene.meshes.length, 1);
});

test('独立视锥模块按真实盒体半轴保守裁剪，切面接触及非有限矩阵不误删', () => {
  const plane = [new Plane(1, 0, 0, 0)], center = Vector3.Zero(), extent = Vector3.One(), scratch = Vector3.Zero();
  const outside = Matrix.Scaling(2, 1, 1).multiply(Matrix.Translation(-3, 0, 0));
  assert.equal(isTransformedBoxInFrustum(center, extent, outside, plane, scratch), false);
  const tangent = Matrix.Scaling(-2, 1, 1).multiply(Matrix.Translation(-2, 0, 0));
  assert.equal(isTransformedBoxInFrustum(center, extent, tangent, plane, scratch), true);
  const shear = Matrix.Identity(); shear.m[4] = 4; shear.m[12] = -4.5;
  assert.equal(isTransformedBoxInFrustum(center, extent, shear, plane, scratch), true, '剪切后的右侧面穿过裁剪平面');
  const invalid = Matrix.Identity(); invalid.m[12] = NaN;
  assert.equal(isTransformedBoxInFrustum(center, extent, invalid, plane, scratch), true);
});

test('拆解后的薄实例平移/旋转预览保持基线恢复，setLightingHiddenInstances 零展开且幂等', t => {
  const engine = new NullEngine(), scene = new Scene(engine);
  engine.getCaps().instancedArrays = true;
  const source = MeshBuilder.CreateBox('preview-source', { size: 1 }, scene);
  source.material = new StandardMaterial('preview-material', scene);
  const batch = EntityArrayThinInstanceBatch.create('source', [source], { interactive: true });
  assert.ok(batch);
  t.after(() => { batch.dispose(); scene.dispose(); engine.dispose(); });

  const instance = (entityId, x, sx) => ({
    entityId, pickable: true,
    transform: { position: { x, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: sx, y: 1, z: 1 } },
  });
  assert.equal(batch.updateEntityTransforms(Matrix.Identity(), [instance('a', 2, 1), instance('b', -3, -1)]), true);
  const baseline = batch.getLightingInstances().map(item => Array.from(item.worldMatrix.m));

  // 平移预览正负缩放均按世界增量移动，取消后完整回退基线
  assert.equal(batch.beginEntityTranslationPreview(new Set(['a', 'b'])), true);
  assert.equal(batch.updateEntityTranslationPreview({ x: 5, y: 1, z: -2 }), true);
  const translated = Object.fromEntries(
    batch.getLightingInstances().map(item => [item.entityId, Vector3.TransformCoordinates(Vector3.Zero(), item.worldMatrix).asArray()]),
  );
  assert.deepEqual(translated, { a: [7, 1, -2], b: [2, 1, -2] });
  batch.endEntityTranslationPreview(true);
  assert.deepEqual(batch.getLightingInstances().map(item => Array.from(item.worldMatrix.m)), baseline);

  // 旋转预览绕 Y 轴 90 度：拒绝非刚体矩阵，有效刚体取消后恢复基线
  assert.equal(batch.beginEntityRotationPreview(new Set(['a'])), true);
  assert.equal(batch.updateEntityRotationPreview(Array.from(Matrix.Scaling(2, 1, 1).m)), false);
  const rot90 = Matrix.RotationY(Math.PI / 2);
  assert.equal(batch.updateEntityRotationPreview(Array.from(rot90.m)), true);
  const rotatedA = batch.getLightingInstances().find(item => item.entityId === 'a');
  const rotatedPos = Vector3.TransformCoordinates(Vector3.Zero(), rotatedA.worldMatrix);
  assert.ok(Math.abs(rotatedPos.x) < 1e-5 && Math.abs(rotatedPos.z + 2) < 1e-5);
  batch.endEntityRotationPreview(true);
  assert.deepEqual(batch.getLightingInstances().map(item => Array.from(item.worldMatrix.m)), baseline);

  // setLightingHiddenInstances 过滤非法索引、只让被接管实例退出主渲染，且相同集合/双空调用幂等短路
  const mesh = batch.meshes[0];
  const meshId = mesh.uniqueId;
  assert.equal(mesh.thinInstanceCount, 1);
  batch.setLightingHiddenInstances(new Map([[meshId, new Set([-1, 0, 999, 0.5])]]));
  assert.equal(mesh.thinInstanceCount, 0);
  assert.equal(batch.isLightingInstanceVisible(mesh, 0), true, '权威源实例逻辑可见性不受主渲染隐藏影响');
  const revisionAfterHide = batch.getLightingRevision();
  const originalSetBuffer = mesh.thinInstanceSetBuffer.bind(mesh);
  let setBufferCalls = 0;
  mesh.thinInstanceSetBuffer = (...args) => { setBufferCalls += 1; return originalSetBuffer(...args); };
  batch.setLightingHiddenInstances(new Map([[meshId, new Set([0])]]));
  assert.equal(setBufferCalls, 0, '合法集合等价时幂等短路，不重排或重写 GPU 缓冲');
  assert.equal(batch.getLightingRevision(), revisionAfterHide);
  batch.setLightingHiddenInstances(new Map());
  assert.equal(mesh.thinInstanceCount, 1);
  const callsAfterRestore = setBufferCalls;
  batch.setLightingHiddenInstances(new Map());
  assert.equal(setBufferCalls, callsAfterRestore, '双空集合 O(1) 短路');
});

test('GeneratedModelOutputController 60fps 入场遮罩对同帧重复网格零覆盖且完整恢复原 layerMask', t => {
  const engine = new NullEngine(), scene = new Scene(engine);
  new FreeCamera('cam', new Vector3(0, 2, -5), scene);
  const sharedMesh = MeshBuilder.CreateBox('shared-output', { size: 1 }, scene);
  sharedMesh.layerMask = 0x20000001;
  const disposedMesh = MeshBuilder.CreateBox('disposed-output', { size: 1 }, scene);
  disposedMesh.dispose();
  const fallbackMeshes = new Set([sharedMesh, disposedMesh]);

  const controller = new GeneratedModelOutputController(
    { scene, pushLog: () => {}, callbackReceiver: null },
    {
      telemetry: {}, presentation: {},
      readiness: { modelStatisticsFallbackMeshes: fallbackMeshes, notifyModelLoadProgressChanged: () => {} },
      parameters: {}, assets: {}, selection: {}, document: { disposed: false },
    },
  );
  // 同一网格故意同时注册在 generatedOutputOwners、modelStatisticsFallbackMeshes、spawnedDeviceModels 三个来源
  controller.generatedOutputOwners.set('owner-1', { output: { kind: 'mesh', mesh: sharedMesh } });
  controller.spawnedDeviceModels.set('dev-1', { meshes: [sharedMesh], modelArrayBatch: null });
  t.after(() => {
    controller.setModelEntranceOutputsHidden(false);
    scene.dispose();
    engine.dispose();
  });

  const observedDuringRender = [];
  const spyObserver = scene.onBeforeRenderObservable.add(() => {
    observedDuringRender.push(sharedMesh.layerMask);
  });
  scene.onBeforeRenderObservable.remove(spyObserver);

  controller.setModelEntranceOutputsHidden(true);
  // 后加入的观察者在入场遮罩之后执行，应观察到已被置 0
  const afterHideSpy = scene.onBeforeRenderObservable.add(() => {
    observedDuringRender.push(sharedMesh.layerMask);
  });
  for (let frame = 0; frame < 3; frame += 1) {
    scene.render();
    assert.equal(sharedMesh.layerMask, 0x20000001, `第 ${frame + 1} 帧渲染结束后不得将备份 layerMask 覆盖为 0`);
  }
  assert.deepEqual(observedDuringRender, [0, 0, 0]);
  scene.onBeforeRenderObservable.remove(afterHideSpy);

  controller.setModelEntranceOutputsHidden(false);
  sharedMesh.layerMask = 0x0fffffff;
  scene.render();
  assert.equal(sharedMesh.layerMask, 0x0fffffff, '关闭入场遮罩后不得再篡改 layerMask');
});
