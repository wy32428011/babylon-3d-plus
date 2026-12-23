import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';
import ts from 'typescript';

const root = new URL('../../', import.meta.url);
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith('.') && context.parentURL?.startsWith(root.href)) {
      const candidate = new URL(specifier, context.parentURL);
      if (!existsSync(candidate) && existsSync(new URL(`${candidate.href}.ts`))) {
        return next(`${candidate.href}.ts`, context);
      }
      if (!existsSync(candidate) && candidate.href.endsWith('.js') && existsSync(new URL(candidate.href.replace(/\.js$/, '.ts')))) {
        return next(candidate.href.replace(/\.js$/, '.ts'), context);
      }
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url.startsWith(root.href) && url.endsWith('.ts') && !url.includes('/node_modules/')) {
      return {
        format: 'module',
        shortCircuit: true,
        source: ts.transpileModule(readFileSync(new URL(url), 'utf8'), {
          compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
        }).outputText,
      };
    }
    return next(url, context);
  },
});

const { resolveAutomaticShadowRole } = await import('../../src/runtime/babylon/warehouseShadowFilters.ts');
const { SceneSsaoRuntime } = await import('../../src/runtime/babylon/SceneSsaoRuntime.ts');
const { SceneAppearanceRuntime } = await import('../../src/runtime/babylon/SceneAppearanceRuntime.ts');
const { MobileBlobShadowRuntime } = await import('../../src/runtime/babylon/MobileBlobShadowRuntime.ts');
const { LightingShadowInstanceRuntime } = await import('../../src/runtime/babylon/LightingShadowInstanceRuntime.ts');
const { SceneShadowRuntime } = await import('../../src/runtime/babylon/SceneShadowRuntime.ts');
const { getShadowAppearanceMaterialPlugin } = await import('../../src/runtime/babylon/ShadowAppearanceMaterialPlugin.ts');
const { SceneLightingRuntime } = await import('../../src/runtime/babylon/SceneLightingRuntime.ts');
const { syncBatchSourcePresentation } = await import('../../src/runtime/babylon/thinInstanceMatrixBuilder.ts');
const { getSceneLightingBakeSignature } = await import('../../electron/shared/sceneLightingBakeContract.ts');
const { normalizeSceneAppearanceConfig, normalizeSceneLightingConfig } = await import('../../electron/shared/sceneLightingConfig.ts');
hooks.deregister();

const { ThinEngine } = await import('@babylonjs/core/Engines/thinEngine.js');
const { AbstractEngine } = await import('@babylonjs/core/Engines/abstractEngine.js');
const { Effect } = await import('@babylonjs/core/Materials/effect.js');
const ssaoRequiredEngineMethods = [
  'createMultipleRenderTarget',
  'bindAttachments',
  'buildTextureLayout',
  'createRawTexture',
] as const;
const ssaoRequiredPostProcessMethods = [
  'setTextureFromPostProcess',
  'setTextureFromPostProcessOutput',
] as const;
const readProtoSnapshot = (proto: unknown, methods: readonly string[]) => Object.fromEntries(
  methods.map((methodName) => {
    const fn = (proto as Record<
      string,
      ((...args: unknown[]) => unknown) & { __isSideEffectStub?: boolean }
    >)[methodName];
    return [methodName, { isFunction: typeof fn === 'function', isStub: fn?.__isSideEffectStub === true }];
  }),
);
const sideEffectsBeforeBarrel = readProtoSnapshot(ThinEngine.prototype, ssaoRequiredEngineMethods);
const enginePostProcessBeforeBarrel = readProtoSnapshot(AbstractEngine.prototype, ssaoRequiredPostProcessMethods);
const effectPostProcessBeforeBarrel = readProtoSnapshot(Effect.prototype, ssaoRequiredPostProcessMethods);

const { ArcRotateCamera, AssetContainer, Color3, DirectionalLight, MeshBuilder, NullEngine, PBRMaterial, Scene, SphericalPolynomial, StandardMaterial, Texture, TransformNode, Vector3 } = await import('@babylonjs/core');

function makeSource(
  mesh: InstanceType<typeof MeshBuilder['CreateBox']> extends infer M ? M : never,
  overrides: {
    entityId?: string;
    ownerEntityId?: string;
    deviceType?: string;
    parentDynamic?: boolean;
    automaticShadowMobility?: 'static' | 'dynamic';
    entityLighting?: Record<string, unknown>;
    fieldSources?: Record<string, { kind: string; label: string; value: unknown }>;
    castShadows?: boolean;
    receiveShadows?: boolean;
  } = {},
) {
  const entityId = overrides.entityId ?? 'entity-1';
  const nodeKey = '$mesh';
  return {
    mesh,
    automaticShadowMobility: overrides.automaticShadowMobility ?? 'static',
    getWorldMatrix: () => mesh.computeWorldMatrix(true),
    entry: {
      key: `${entityId}/${nodeKey}`,
      entityId,
      nodeKey,
      name: mesh.name,
      mobility: 'static' as const,
      reason: 'test',
      castShadows: overrides.castShadows ?? true,
      receiveShadows: overrides.receiveShadows ?? true,
      bakeIndirect: true,
      parentDynamic: overrides.parentDynamic ?? false,
      deviceType: overrides.deviceType ?? 'model',
      ...(overrides.fieldSources ? { fieldSources: overrides.fieldSources } : {}),
      policyContext: {
        entityId,
        ...(overrides.ownerEntityId ? { ownerEntityId: overrides.ownerEntityId } : {}),
        nodeKey,
        partKey: nodeKey,
        automatic: { mobility: 'static' as const, reason: 'test' },
        ...(overrides.entityLighting ? { entityLighting: overrides.entityLighting } : {}),
      },
    },
  };
}

test('resolveAutomaticShadowRole 在无过滤可选项时保持全自动原有语义，开启过滤后按仓储规则分层', t => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  t.after(() => {
    scene.dispose();
    engine.dispose();
  });

  const envMesh = MeshBuilder.CreateGround('floor', { width: 20, height: 20 }, scene);
  envMesh.metadata = { editorEnvironmentMesh: true };
  const rackMesh = MeshBuilder.CreateBox('rack', { size: 3 }, scene);
  const boltMesh = MeshBuilder.CreateBox('bolt', { size: 0.3 }, scene);
  const cargoMesh = MeshBuilder.CreateBox('cargo', { size: 1.2 }, scene);
  cargoMesh.metadata = { generatedCargo: true };
  const spawnedAgvMesh = MeshBuilder.CreateBox('agv', { size: 0.6 }, scene);
  spawnedAgvMesh.metadata = { deviceSpawnerSpawned: true };
  const roofMesh = MeshBuilder.CreateBox('roof', { size: 10 }, scene);

  const envSource = makeSource(envMesh, { entityId: '$environment', deviceType: 'environment' });
  const rackSource = makeSource(rackMesh, { entityId: 'rack-1', deviceType: 'model' });
  const boltSource = makeSource(boltMesh, { entityId: 'bolt-1', deviceType: 'model' });
  const cargoSource = makeSource(cargoMesh, {
    entityId: 'cargo-out-1',
    ownerEntityId: 'gen-1',
    parentDynamic: true,
    automaticShadowMobility: 'dynamic',
    deviceType: 'model',
  });
  const agvSource = makeSource(spawnedAgvMesh, {
    entityId: 'spawner/agv01',
    ownerEntityId: 'spawner-1',
    parentDynamic: false,
    automaticShadowMobility: 'dynamic',
    deviceType: 'agv_latent',
  });
  const roofSource = makeSource(roofMesh, {
    entityId: 'roof-1',
    castShadows: false,
    fieldSources: {
      mobility: { kind: 'automatic', label: '自动', value: 'static' },
      castShadows: { kind: 'entity', label: '对象例外', value: false },
      receiveShadows: { kind: 'automatic', label: '自动', value: true },
      bakeIndirect: { kind: 'automatic', label: '自动', value: true },
    },
    entityLighting: {
      mobility: 'auto',
      castShadows: false,
      receiveShadows: true,
      bakeIndirect: true,
      nodeOverrides: {},
      inheritPolicy: ['mobility', 'receiveShadows', 'bakeIndirect'],
    },
  });

  const baseShadows = normalizeSceneLightingConfig({ shadows: { managementMode: 'automatic' } }).shadows;
  for (const s of [envSource, rackSource, boltSource, cargoSource, agvSource, roofSource]) {
    const role = resolveAutomaticShadowRole(s as never, baseShadows);
    assert.equal(role.castShadows, true);
    assert.equal(role.receiveShadows, true);
  }

  const warehouseShadows = normalizeSceneLightingConfig({
    shadows: {
      managementMode: 'automatic',
      receiverScope: 'ground-only',
      skipSmallCastersMeters: 0.8,
      skipGeneratedCargoCasters: true,
      respectEntityShadowOverrides: true,
    },
  }).shadows;

  assert.deepEqual(resolveAutomaticShadowRole(envSource as never, warehouseShadows), {
    mobility: 'static',
    castShadows: true,
    receiveShadows: true,
  });
  assert.deepEqual(resolveAutomaticShadowRole(rackSource as never, warehouseShadows), {
    mobility: 'static',
    castShadows: true,
    receiveShadows: false,
  });
  assert.deepEqual(resolveAutomaticShadowRole(boltSource as never, warehouseShadows), {
    mobility: 'static',
    castShadows: false,
    receiveShadows: false,
  });
  assert.deepEqual(resolveAutomaticShadowRole(cargoSource as never, warehouseShadows), {
    mobility: 'dynamic',
    castShadows: false,
    receiveShadows: false,
  });
  assert.deepEqual(resolveAutomaticShadowRole(agvSource as never, warehouseShadows), {
    mobility: 'dynamic',
    castShadows: true,
    receiveShadows: false,
  });
  assert.deepEqual(resolveAutomaticShadowRole(roofSource as never, warehouseShadows), {
    mobility: 'static',
    castShadows: false,
    receiveShadows: false,
  });
});

test('SceneSsaoRuntime 与 SceneAppearanceRuntime 在 NullEngine 安全降级且不泄漏观察者', t => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  new ArcRotateCamera('cam', 0, 1, 20, Vector3.Zero(), scene);
  const ssao = new SceneSsaoRuntime(scene);
  const appearanceRuntime = new SceneAppearanceRuntime(scene);
  t.after(() => {
    ssao.dispose();
    appearanceRuntime.dispose();
    scene.dispose();
    engine.dispose();
  });

  const baseObservers = scene.onBeforeRenderObservable.observers.length;
  ssao.sync('balanced');
  assert.deepEqual(ssao.getState(), {
    requested: true,
    active: false,
    mode: 'balanced',
    reason: 'unsupported-hardware',
  });
  assert.equal(scene.onBeforeRenderObservable.observers.length, baseObservers);

  ssao.sync('off');
  assert.deepEqual(ssao.getState(), {
    requested: false,
    active: false,
    mode: 'off',
    reason: 'disabled',
  });

  const appearance = normalizeSceneAppearanceConfig({ ssaoMode: 'high' });
  appearanceRuntime.sync(appearance);
  assert.equal(appearanceRuntime.getSsaoState().requested, true);
  assert.equal(appearanceRuntime.getSsaoState().active, false);
  assert.equal(scene.onBeforeRenderObservable.observers.length, baseObservers);
});

test('MobileBlobShadowRuntime 仅跟踪移动设备并在关闭或释放后彻底清理资源', t => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const runtime = new MobileBlobShadowRuntime(scene);
  t.after(() => {
    runtime.dispose();
    scene.dispose();
    engine.dispose();
  });

  const agvRoot = new TransformNode('agv-root', scene);
  agvRoot.position.set(2, 0, 4);
  const agvMesh = MeshBuilder.CreateBox('agv-body', { width: 1.2, height: 0.4, depth: 1.8 }, scene);
  agvMesh.parent = agvRoot;
  agvMesh.position.y = 0.2;

  const rackRoot = new TransformNode('rack-root', scene);
  const rackMesh = MeshBuilder.CreateBox('rack-body', { size: 2 }, scene);
  rackMesh.parent = rackRoot;

  const models = [
    {
      root: agvRoot,
      contentRoot: agvRoot,
      meshes: [agvMesh],
      rgvCapable: false,
      stackerCapable: false,
      telemetryBinding: { deviceType: 'agv' },
      entitySnapshot: null,
    },
    {
      root: rackRoot,
      contentRoot: rackRoot,
      meshes: [rackMesh],
      rgvCapable: false,
      stackerCapable: false,
      telemetryBinding: null,
      entitySnapshot: null,
    },
  ];

  const initialObservers = scene.onBeforeRenderObservable.observers.length;
  const initialMeshes = scene.meshes.length;

  runtime.sync(false, () => models as never);
  assert.equal(runtime.getActiveBlobCount(), 0);
  assert.equal(scene.onBeforeRenderObservable.observers.length, initialObservers);
  assert.equal(scene.meshes.length, initialMeshes);

  runtime.sync(true, () => models as never);
  assert.equal(runtime.getActiveBlobCount(), 1);
  assert.equal(scene.meshes.length, initialMeshes + 1);
  const blobMesh = scene.meshes.find(mesh => mesh.name === '__MobileBlobShadow');
  assert.ok(blobMesh);
  assert.equal(blobMesh.isPickable, false);
  assert.equal(blobMesh.receiveShadows, false);
  assert.equal(blobMesh.metadata?.editorShadowCatcher, true);
  assert.equal(blobMesh.thinInstanceCount, 1);
  const readBlobPos = () => blobMesh.thinInstanceGetWorldMatrices()[0].getTranslation();
  assert.ok(Math.abs(readBlobPos().x - 2) < 1e-4);
  assert.ok(Math.abs(readBlobPos().z - 4) < 1e-4);

  agvRoot.position.set(9, 0, -3);
  scene.onBeforeRenderObservable.notifyObservers(scene);
  assert.ok(Math.abs(readBlobPos().x - 9) < 1e-4);
  assert.ok(Math.abs(readBlobPos().z - (-3)) < 1e-4);

  agvRoot.setEnabled(false);
  scene.onBeforeRenderObservable.notifyObservers(scene);
  assert.equal(runtime.getActiveBlobCount(), 0);
  assert.equal(blobMesh.isEnabled(), false);

  runtime.sync(false, () => models as never);
  assert.equal(scene.meshes.length, initialMeshes);
  assert.equal(scene.onBeforeRenderObservable.observers.length, initialObservers);
});

test('SceneSsaoRuntime 与 MobileBlobShadowRuntime 在未导入核心汇总包前已注册 MRT、原始纹理和后处理绑定扩展', () => {
  for (const methodName of ssaoRequiredEngineMethods) {
    assert.deepEqual(
      sideEffectsBeforeBarrel[methodName],
      { isFunction: true, isStub: false },
      `${methodName} 必须在导入 SceneSsaoRuntime / MobileBlobShadowRuntime 时完成真实注册`,
    );
  }
  for (const methodName of ssaoRequiredPostProcessMethods) {
    assert.deepEqual(
      enginePostProcessBeforeBarrel[methodName],
      { isFunction: true, isStub: false },
      `AbstractEngine.${methodName} 必须在导入 SceneSsaoRuntime 时完成真实注册`,
    );
    assert.deepEqual(
      effectPostProcessBeforeBarrel[methodName],
      { isFunction: true, isStub: false },
      `Effect.${methodName} 必须在导入 SceneSsaoRuntime 时完成真实注册`,
    );
  }
});

test('内置地面图元 plane 在 ground-only 模式下也被识别为地面阴影接收面', t => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  t.after(() => {
    scene.dispose();
    engine.dispose();
  });
  const planeMesh = MeshBuilder.CreateGround('editor-plane', { width: 20, height: 20 }, scene);
  planeMesh.metadata = { editorMeshKind: 'plane' };
  const planeSource = makeSource(planeMesh, { entityId: 'plane-entity', automaticShadowMobility: 'static' });
  const shadows = normalizeSceneLightingConfig({
    shadows: { enabled: true, managementMode: 'automatic', receiverScope: 'ground-only' },
  }).shadows;
  assert.equal(resolveAutomaticShadowRole(planeSource as never, shadows).receiveShadows, true);
});

test('多层建筑（1F/2F 楼板 + 屋顶 + 显式规则）在防屋顶挡光与 ground-only 下每层均正常接收阴影且不被上层挡黑', t => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const blobRuntime = new MobileBlobShadowRuntime(scene);
  t.after(() => {
    blobRuntime.dispose();
    scene.dispose();
    engine.dispose();
  });

  const floor1F = MeshBuilder.CreateGround('floor-1f', { width: 80, height: 40 }, scene);
  floor1F.metadata = { editorEnvironmentMesh: true };
  const floor2F = MeshBuilder.CreateBox('floor-2f-slab', { width: 80, height: 0.3, depth: 40 }, scene);
  floor2F.position.y = 6;
  const roofSlab = MeshBuilder.CreateBox('roof-slab', { width: 82, height: 0.4, depth: 42 }, scene);
  roofSlab.position.y = 12;
  const rack1F = MeshBuilder.CreateBox('rack-1f', { width: 2.4, height: 4.5, depth: 1.2 }, scene);
  rack1F.position.y = 2.25;
  const rack2F = MeshBuilder.CreateBox('rack-2f', { width: 2.4, height: 4.5, depth: 1.2 }, scene);
  rack2F.position.y = 8.25;
  const envColumn = MeshBuilder.CreateBox('env-column', { width: 0.8, height: 6, depth: 0.8 }, scene);
  envColumn.metadata = { editorEnvironmentMesh: true };

  const floor1Source = makeSource(floor1F, { entityId: '$environment', deviceType: 'environment' });
  const floor2Source = makeSource(floor2F, { entityId: 'floor-2f-entity', deviceType: 'model' });
  const roofSource = makeSource(roofSlab, { entityId: 'roof-entity', deviceType: 'model' });
  const rack1Source = makeSource(rack1F, { entityId: 'rack-1f', deviceType: 'model' });
  const rack2Source = makeSource(rack2F, { entityId: 'rack-2f', deviceType: 'model' });
  const envColumnRuleSource = makeSource(envColumn, {
    entityId: '$environment',
    deviceType: 'environment',
    castShadows: true,
    fieldSources: {
      castShadows: { kind: 'rule', label: '分类规则', value: true },
    },
  });

  const indoorStandard = normalizeSceneLightingConfig({
    shadows: {
      enabled: true,
      managementMode: 'automatic',
      excludeEnvironmentShellCasters: true,
      respectEntityShadowOverrides: true,
      skipSmallCastersMeters: 0.8,
    },
  }).shadows;
  assert.deepEqual(resolveAutomaticShadowRole(floor1Source as never, indoorStandard), {
    mobility: 'static',
    castShadows: false,
    receiveShadows: true,
  });
  assert.deepEqual(resolveAutomaticShadowRole(floor2Source as never, indoorStandard), {
    mobility: 'static',
    castShadows: false,
    receiveShadows: true,
  });
  assert.deepEqual(resolveAutomaticShadowRole(roofSource as never, indoorStandard), {
    mobility: 'static',
    castShadows: false,
    receiveShadows: true,
  });
  assert.equal(resolveAutomaticShadowRole(rack1Source as never, indoorStandard).castShadows, true);
  assert.equal(resolveAutomaticShadowRole(rack2Source as never, indoorStandard).castShadows, true);
  assert.equal(
    resolveAutomaticShadowRole(envColumnRuleSource as never, indoorStandard).castShadows,
    true,
    'automatic 模式下 $environment 显式分类规则应优先于默认排壳开关',
  );

  const indoorPerformance = normalizeSceneLightingConfig({
    shadows: {
      enabled: true,
      managementMode: 'automatic',
      receiverScope: 'ground-only',
      excludeEnvironmentShellCasters: true,
    },
  }).shadows;
  assert.equal(resolveAutomaticShadowRole(floor1Source as never, indoorPerformance).receiveShadows, true);
  assert.equal(
    resolveAutomaticShadowRole(floor2Source as never, indoorPerformance).receiveShadows,
    true,
    'ground-only 流畅档下 2F 水平楼板同样接收阴影',
  );
  assert.equal(resolveAutomaticShadowRole(rack2Source as never, indoorPerformance).receiveShadows, false);

  // 2F 上的 AGV 底盘软影贴片停留在 2F 楼板高度（Y≈6.15+0.012），而非掉到 1F（Y=0）
  const agv2FRoot = new TransformNode('agv-2f-root', scene);
  agv2FRoot.position.set(3, 6.15, -2);
  const agv2FBody = MeshBuilder.CreateBox('agv-2f-body', { width: 1.2, height: 0.4, depth: 1.6 }, scene);
  agv2FBody.parent = agv2FRoot;
  agv2FBody.position.y = 0.2;
  blobRuntime.sync(true, () => [{
    root: agv2FRoot,
    contentRoot: agv2FRoot,
    meshes: [agv2FBody],
    rgvCapable: false,
    stackerCapable: false,
    telemetryBinding: { deviceType: 'agv' },
    entitySnapshot: null,
  }] as never);
  const blobMesh = scene.meshes.find(mesh => mesh.name === '__MobileBlobShadow');
  assert.ok(blobMesh);
  const blobPos2F = blobMesh.thinInstanceGetWorldMatrices()[0].getTranslation();
  assert.ok(Math.abs(blobPos2F.y - 6.162) < 0.02, `2F AGV 软影应在 2F 高度，实际 Y=${blobPos2F.y}`);
});

test('离场共享实例模板不发生无谓代理拆散且正常同步 receiveShadows', t => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const shadowRuntime = new SceneShadowRuntime(scene);
  const shadowInstances = new LightingShadowInstanceRuntime(scene, () => undefined);
  const container = new AssetContainer(scene);
  t.after(() => {
    shadowInstances.clear();
    shadowRuntime.dispose();
    container.dispose();
    scene.dispose();
    engine.dispose();
  });

  const light = new DirectionalLight('sun', new Vector3(-0.4, -1, -0.3), scene);
  shadowRuntime.setManagedLight(light);

  const tmpl = MeshBuilder.CreateBox('detached-rack', { width: 0.4, height: 0.4, depth: 0.4 }, scene);
  const mat = new PBRMaterial('detached-rack-mat', scene);
  tmpl.material = mat;
  scene.removeMesh(tmpl);
  container.meshes.push(tmpl);

  const instances = Array.from({ length: 20 }, (_, i) => {
    const inst = container.instantiateModelsToScene(name => `${name}_${i}`, false, { doNotInstantiate: false });
    const mesh = inst.rootNodes[0] as unknown as InstanceType<typeof MeshBuilder['CreateBox']>;
    mesh.position.set(i * 2, 0.2, 0);
    return mesh;
  });

  const sameRoleSources = instances.map((mesh, i) =>
    makeSource(mesh, { entityId: `rack-${i}`, castShadows: false, receiveShadows: true }),
  );
  shadowInstances.sync(sameRoleSources as never, true);
  assert.equal(shadowInstances.records.length, 0, '离场模板全同角色实例不得拆散为独立代理');

  const conflictingSources = sameRoleSources.map((src, i) =>
    i === 0 ? { ...src, entry: { ...src.entry, castShadows: true } } : src,
  );
  shadowInstances.sync(conflictingSources as never, true);
  assert.equal(shadowInstances.records.length, 20, '仅当同组实例彼此角色冲突时才拆分代理');
  shadowInstances.clear();

  shadowRuntime.applySettings({
    enabled: true,
    mode: 'hybrid',
    quality: 'balanced',
    darkness: 0.2,
    catcherEnabled: false,
    sunAzimuthDegrees: 325,
    sunElevationDegrees: 52,
    sunIntensity: 2.0,
    distanceMeters: 0,
    bias: 0.0006,
    normalBias: 0.018,
    fillIntensity: 0.25,
    iblIntensityMax: 0.45,
  });
  assert.equal(tmpl.receiveShadows, true, '开启实时阴影后离场模板 sourceMesh 必须同步打开 receiveShadows');
  assert.equal(instances[0].receiveShadows, true);

  shadowRuntime.applySettings({
    enabled: false,
    mode: 'hybrid',
    quality: 'balanced',
    darkness: 0.2,
    catcherEnabled: false,
    sunAzimuthDegrees: 325,
    sunElevationDegrees: 52,
    sunIntensity: 2.0,
    distanceMeters: 0,
    bias: 0.0006,
    normalBias: 0.018,
    fillIntensity: 0.25,
    iblIntensityMax: 0.45,
  });
  assert.equal(tmpl.receiveShadows, false, '关闭实时阴影后离场模板 receiveShadows 应同步复位');
});

test('syncBatchSourcePresentation 默认不覆写阵列批次的 receiveShadows', t => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  t.after(() => {
    scene.dispose();
    engine.dispose();
  });

  const sourceMesh = MeshBuilder.CreateBox('array-source', { size: 1 }, scene);
  sourceMesh.receiveShadows = false;
  const batchMesh = MeshBuilder.CreateBox('array-batch', { size: 1 }, scene);
  batchMesh.receiveShadows = true;

  syncBatchSourcePresentation({ mesh: batchMesh, sourceMesh, batchSource: sourceMesh } as never);
  assert.equal(batchMesh.receiveShadows, true, '矩阵更新同步不应把已有 receiveShadows 覆写回 false');

  syncBatchSourcePresentation({ mesh: batchMesh, sourceMesh, batchSource: sourceMesh } as never, true);
  assert.equal(batchMesh.receiveShadows, false, '初次准备显式传 true 时才复制源网格 receiveShadows');
});

test('SceneLightingRuntime.applySnapshot 等待异步环境贴图就绪后再锁定 lightSignature，避免打开即误失效', async t => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const floor = MeshBuilder.CreateGround('bake-floor', { width: 10, height: 10 }, scene);
  const floorMat = new PBRMaterial('bake-floor-mat', scene);
  floorMat.albedoColor = new Color3(0.7, 0.7, 0.7);
  floor.material = floorMat;

  let resolveEnv!: () => void;
  const envReady = new Promise<void>(resolve => { resolveEnv = resolve; });

  const document = {
    name: 'async-env-bake-test',
    entityIds: ['floor-1'],
    entities: {
      'floor-1': {
        id: 'floor-1',
        name: 'floor',
        parentId: null,
        isFolder: false,
        visible: true,
        locked: false,
        components: {
          transform: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
          meshRenderer: { meshKind: 'plane', color: '#b3b3b3' },
        },
      },
    },
    sceneSettings: {
      lighting: normalizeSceneLightingConfig({
        environment: { source: 'sandbox', preset: 'warehouse-bright', rotationDegrees: 0 },
        environmentIntensity: 0.45,
        bake: { enabled: true },
      }),
      appearance: normalizeSceneAppearanceConfig(undefined),
    },
  };
  const signature = getSceneLightingBakeSignature(document);
  const positions = Array.from(floor.getVerticesData('position') ?? []);
  const normals = Array.from(floor.getVerticesData('normal') ?? []);
  const indices = Array.from(floor.getIndices() ?? []);
  const uvs = Array.from(floor.getVerticesData('uv') ?? []);
  const snapshot = {
    version: 1 as const,
    signature,
    createdAt: '2026-11-30T00:00:00.000Z',
    engineVersion: '4.2.0',
    assets: [
      { id: 'lm-0', kind: 'lightmap' as const, url: 'Assets/LightingBakes/t/lm.png', byteLength: 64, rgbmRange: 2 },
      { id: 'geo-0', kind: 'geometry' as const, url: 'Assets/LightingBakes/t/g.json', byteLength: 64 },
      { id: 'probes', kind: 'probes' as const, url: 'Assets/LightingBakes/t/p.json', byteLength: 64 },
    ],
    surfaces: [{ key: 'floor-1/$mesh/primitive:0', entityId: 'floor-1', nodeKey: '$mesh', geometryAssetId: 'geo-0', lightmapAssetId: 'lm-0' }],
    probeAssetId: 'probes',
    statistics: { meshCount: 1, triangleCount: indices.length / 3, atlasCount: 1, probeCount: 1, textureBytes: 64, durationMs: 10 },
  };
  document.sceneSettings.lighting = normalizeSceneLightingConfig({ ...document.sceneSettings.lighting, result: snapshot });

  const runtime = new SceneLightingRuntime(scene, {
    getSources: () => [makeSource(floor, { entityId: 'floor-1', deviceType: 'mesh:plane' })] as never,
    setShadowRoles: () => undefined,
    pushLog: () => undefined,
    waitForEnvironmentReady: async () => envReady,
    loadResources: async () => ({
      geometries: new Map([['geo-0', { version: 1 as const, positions, normals, indices, uvs, bakeUvs: uvs }]]),
      textures: new Map([['lm-0', new Texture('', scene)]]),
      probes: { sample: () => Array(18).fill(0.5) } as never,
      dispose() { /* test stub */ },
    }),
  });
  t.after(() => {
    runtime.dispose();
    scene.dispose();
    engine.dispose();
  });

  runtime.sync(document as never);
  // 模拟内置 warehouseBright.env 延迟异步加载完成并绑定到 scene.environmentTexture
  const fakeEnvTex = new Texture('', scene) as unknown as { sphericalPolynomial: InstanceType<typeof SphericalPolynomial>; dispose(): void };
  const poly = new SphericalPolynomial();
  poly.xx.set(0.72, 0.74, 0.76);
  poly.yy.set(0.72, 0.74, 0.76);
  poly.zz.set(0.72, 0.74, 0.76);
  fakeEnvTex.sphericalPolynomial = poly;
  scene.environmentTexture = fakeEnvTex as never;
  resolveEnv();

  await runtime.whenReady();
  scene.onBeforeRenderObservable.notifyObservers(scene);
  scene.onBeforeRenderObservable.notifyObservers(scene);
  assert.equal(runtime.getError(), null, '异步内置环境就绪后再激活离线烘焙，后续帧不得误触发环境变化失效');
});

test('SceneShadowRuntime 按需为 PBR、Standard、冻结与离场实例材质挂载和停用阴影外观插件', t => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const sun = new DirectionalLight('sun-appearance', new Vector3(-0.4, -1, -0.3), scene);
  const shadowRuntime = new SceneShadowRuntime(scene);
  shadowRuntime.setManagedLight(sun);
  t.after(() => {
    shadowRuntime.dispose();
    scene.dispose();
    engine.dispose();
  });

  const pbrFloor = MeshBuilder.CreateGround('pbr-floor', { width: 20, height: 20 }, scene);
  const pbrMat = new PBRMaterial('pbr-floor-mat', scene);
  pbrFloor.material = pbrMat;
  pbrMat.freeze();

  const stdFloor = MeshBuilder.CreateGround('std-floor', { width: 10, height: 10 }, scene);
  const stdMat = new StandardMaterial('std-floor-mat', scene);
  stdFloor.material = stdMat;

  const detachedContainer = new AssetContainer(scene);
  const detachedSrc = MeshBuilder.CreateBox('detached-src', { size: 1 }, scene);
  const detachedMat = new PBRMaterial('detached-src-mat', scene);
  detachedSrc.material = detachedMat;
  scene.removeMesh(detachedSrc);
  detachedContainer.meshes.push(detachedSrc);
  const inst = detachedSrc.createInstance('detached-inst');
  inst.position.set(2, 0.5, 0);

  const baseSettings = {
    enabled: true,
    mode: 'hybrid' as const,
    quality: 'balanced' as const,
    darkness: 0.32,
    catcherEnabled: false,
    sunAzimuthDegrees: 325,
    sunElevationDegrees: 52,
    sunIntensity: 2.0,
    distanceMeters: 0,
    bias: 0.0006,
    normalBias: 0.018,
    fillIntensity: 0.2,
    iblIntensityMax: 0.4,
  };

  // 旧场景未开启 ambientDarkening 且未设阴影色时，走零挂载快路径
  shadowRuntime.applySettings(baseSettings);
  assert.equal(getShadowAppearanceMaterialPlugin(pbrMat), null);
  assert.equal(getShadowAppearanceMaterialPlugin(stdMat), null);
  assert.equal(getShadowAppearanceMaterialPlugin(detachedMat), null);
  assert.equal(pbrMat.isFrozen, true);

  // 开启环境压暗与阴影颜色后，所有接收阴影材质（含冻结与离场源）均激活插件且保持冻结状态
  shadowRuntime.applySettings({ ...baseSettings, darkness: 0, ambientDarkening: 0.72, color: '#102448' });
  assert.equal(getShadowAppearanceMaterialPlugin(pbrMat)?.isActive(), true);
  assert.equal(getShadowAppearanceMaterialPlugin(stdMat)?.isActive(), true);
  assert.equal(getShadowAppearanceMaterialPlugin(detachedMat)?.isActive(), true);
  assert.equal(pbrMat.isFrozen, true, '挂载阴影外观插件后环境材质必须保持冻结状态');

  // 停用环境压暗并重置阴影颜色后，插件自动停用
  shadowRuntime.applySettings({ ...baseSettings, darkness: 0.2, ambientDarkening: 0, color: '#000000' });
  assert.equal(getShadowAppearanceMaterialPlugin(pbrMat)?.isActive(), false);
  assert.equal(getShadowAppearanceMaterialPlugin(stdMat)?.isActive(), false);
  assert.equal(getShadowAppearanceMaterialPlugin(detachedMat)?.isActive(), false);
  assert.equal(pbrMat.isFrozen, true);

  // 移动设备底盘软影也同步阴影颜色与透明度缩放
  const blobRuntime = new MobileBlobShadowRuntime(scene);
  t.after(() => blobRuntime.dispose());
  const agvRoot = new TransformNode('agv-color-root', scene);
  const agvMesh = MeshBuilder.CreateBox('agv-color-body', { width: 1.2, height: 0.6, depth: 1.8 }, scene);
  agvMesh.parent = agvRoot;
  blobRuntime.sync(
    true,
    () => [{ root: agvRoot, meshes: [agvMesh], telemetryBinding: { deviceType: 'agv' } } as never],
    { color: '#14284a', opacityScale: 0.9 },
  );
  const blobMat = scene.getMaterialByName('__MobileBlobShadowMaterial') as InstanceType<typeof StandardMaterial>;
  assert.ok(blobMat);
  assert.equal(blobMat.emissiveColor.toHexString().toLowerCase(), '#14284a');
  assert.ok(Math.abs(blobMat.alpha - 0.9) < 1e-4);
  assert.equal(blobMat.isFrozen, true);
});

test('SceneShadowRuntime 事件驱动增量同步：稳态帧短路、网格增删与等长替换即时响应且释放无观察者残留', async t => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const sun = new DirectionalLight('sun-incremental', new Vector3(-0.4, -1, 0.3), scene);
  sun.intensity = 1.8;
  const floor = MeshBuilder.CreateGround('floor-incremental', { width: 20, height: 20 }, scene);
  floor.metadata = { editorEnvironmentMesh: true };
  const initialBox = MeshBuilder.CreateBox('box-initial', { size: 1 }, scene);

  const addedObserversBefore = scene.onNewMeshAddedObservable.observers.length;
  const removedObserversBefore = scene.onMeshRemovedObservable.observers.length;
  const shadowRuntime = new SceneShadowRuntime(scene);
  t.after(() => {
    shadowRuntime.dispose();
    scene.dispose();
    engine.dispose();
  });
  shadowRuntime.setManagedLight(sun);
  shadowRuntime.applySettings({
    enabled: true,
    mode: 'realtime',
    quality: 'balanced',
    darkness: 0.3,
    catcherEnabled: false,
    sunAzimuthDegrees: 325,
    sunElevationDegrees: 52,
    sunIntensity: 1.8,
    distanceMeters: 0,
    bias: 0.0006,
    normalBias: 0.018,
    fillIntensity: 0.2,
    iblIntensityMax: 0.4,
  });

  const renderList = () => shadowRuntime.getManagedRenderTargets().values().next().value?.renderList ?? [];
  assert.ok(renderList().includes(initialBox), '初始化后已有网格必须注册为阴影投射物');

  // 稳态帧不应触发任何重复 registerMesh 调用
  let registerCalls = 0;
  const internalRuntime = shadowRuntime as unknown as {
    registerMesh: (...args: unknown[]) => void;
    knownMeshes: Set<unknown>;
  };
  const originalRegister = internalRuntime.registerMesh.bind(shadowRuntime);
  internalRuntime.registerMesh = (...args: unknown[]) => {
    registerCalls += 1;
    return originalRegister(...args);
  };

  scene.onBeforeRenderObservable.notifyObservers(scene);
  scene.onBeforeRenderObservable.notifyObservers(scene);
  assert.equal(registerCalls, 0, '稳态帧必须完全短路，不重复遍历或注册已有网格');

  // 新增单个网格仅增量注册新增项，不重扫全场景已有网格
  const addedBox = MeshBuilder.CreateBox('box-added', { size: 1 }, scene);
  scene.onBeforeRenderObservable.notifyObservers(scene);
  assert.equal(registerCalls, 1, '新增 1 个网格应仅增量注册该网格，而非全量重扫');
  assert.ok(renderList().includes(addedBox), '新增网格必须进入阴影投射列表');

  // 同帧等长替换（先删中间网格再新增网格，保持长度与首尾可能重合时仍能经事件即时响应）
  registerCalls = 0;
  initialBox.dispose();
  const replacementBox = MeshBuilder.CreateBox('box-replacement', { size: 1 }, scene);
  scene.onBeforeRenderObservable.notifyObservers(scene);
  assert.equal(registerCalls, 1, '等长删增替换应走增量路径且仅注册新网格');
  assert.equal(renderList().includes(initialBox), false, '已删除网格必须从阴影投射列表移除');
  assert.ok(renderList().includes(replacementBox), '替换新增网格必须进入阴影投射列表');

  // 绕过 observable 直接 push 到 scene.meshes 时，轻量哨兵兜底自动同步
  registerCalls = 0;
  const detachedMesh = MeshBuilder.CreateBox('box-bypass', { size: 1 }, scene);
  scene.removeMesh(detachedMesh);
  scene.onBeforeRenderObservable.notifyObservers(scene);
  assert.equal(renderList().includes(detachedMesh), false);
  scene.meshes.push(detachedMesh);
  scene.onBeforeRenderObservable.notifyObservers(scene);
  assert.ok(renderList().includes(detachedMesh), '绕过 observable 的直接 push 必须由轻量哨兵兜底同步');

  // dispose 后观察者干净解绑（Babylon 9.12 Observable.remove 采用异步延迟反注册）
  shadowRuntime.dispose();
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(scene.onNewMeshAddedObservable.observers.length, addedObserversBefore);
  assert.equal(scene.onMeshRemovedObservable.observers.length, removedObserversBefore);
});
