import { normalizeSceneLightingConfig } from '../../electron/shared/sceneLightingConfig.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import { MeshBuilder, NullEngine, Scene, TransformNode } from '@babylonjs/core';
import { collectLightingRuntimeSources } from '../../src/runtime/babylon/lightingClassificationRuntime.ts';

test('真实节点分类复用运动目标，固定轨道可静态、移动父级下的部件不能强制静态', () => {
  const engine = new NullEngine(), scene = new Scene(engine);
  try {
    const root = new TransformNode('model', scene);
    const track = MeshBuilder.CreateBox('track', {}, scene); track.parent = root;
    const carriage = new TransformNode('carriage', scene); carriage.parent = root;
    const deck = MeshBuilder.CreateBox('deck', {}, scene); deck.parent = carriage;
    const entity = {
      id: 'machine', name: 'machine', parentId: null, childrenIds: [],
      components: { transform: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
        lighting: { mobility: 'auto', nodeOverrides: { 'carriage[0]/deck[0]': { mobility: 'static' } } } },
    };
    const model = {
      contentRoot: root, root, meshes: [track, deck], assetRevision: 'r1', parameterSignature: '', sourceUrl: 'editor-asset://first/location.glb',
      entitySnapshot: entity, assetHandle: null, externalScriptRuntime: null,
    };
    const context = {
      scene, document: { entities: { machine: entity }, entityIds: ['machine'], sceneSettings: { lighting: normalizeSceneLightingConfig(undefined) } },
      models: [['machine', model]], primitiveMeshes: new Map(), environment: [], batches: [],
      getMotionTargets: () => ({ moving: [carriage], fixed: [track], known: true }), readEntityId: () => null,
    };
    const result = collectLightingRuntimeSources(context as unknown as Parameters<typeof collectLightingRuntimeSources>[0]);
    assert.equal(result.find(item => item.mesh === track)?.entry.mobility, 'static');
    assert.equal(result.find(item => item.mesh === deck)?.entry.mobility, 'dynamic');
    assert.equal(result.find(item => item.mesh === deck)?.entry.parentDynamic, true);
    const identity = result[0].entry.resourceIdentity;
    model.sourceUrl = 'editor-asset://different/project/location.glb';
    assert.equal(collectLightingRuntimeSources(context as unknown as Parameters<typeof collectLightingRuntimeSources>[0])[0].entry.resourceIdentity, identity);
  } finally { scene.dispose(); engine.dispose(); }
});

test('绑定启用中的 explode 结构特效时，静态模型自动升级为动态光照对象', () => {
  const engine = new NullEngine(), scene = new Scene(engine);
  try {
    const root = new TransformNode('pump_root', scene);
    const body = MeshBuilder.CreateBox('body', {}, scene); body.parent = root;
    const pump = {
      id: 'pump-1', name: '泵', visible: true, parentId: null, childrenIds: [],
      components: {
        transform: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
        modelAsset: { sourceUrl: 'editor-asset://local/pump.glb' },
      },
    };
    const explodeFx = {
      id: 'fx-explode', name: '模型散开', visible: true, parentId: null, childrenIds: [],
      components: {
        transform: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
        poiEffect: { effectKind: 'explode', enabled: true, visual: { targetEntityId: 'pump-1' } },
      },
    };
    const model = {
      contentRoot: root, root, meshes: [body], assetRevision: 'r1', parameterSignature: '', sourceUrl: 'editor-asset://local/pump.glb',
      entitySnapshot: pump, assetHandle: null, externalScriptRuntime: null,
    };
    const result = collectLightingRuntimeSources({
      scene,
      document: { entities: { 'pump-1': pump, 'fx-explode': explodeFx }, entityIds: ['pump-1', 'fx-explode'], sceneSettings: { lighting: normalizeSceneLightingConfig(undefined) } },
      models: [['pump-1', model]], primitiveMeshes: new Map(), environment: [], batches: [],
      getMotionTargets: () => ({ moving: [], fixed: [body], known: true }), readEntityId: () => null,
    } as unknown as Parameters<typeof collectLightingRuntimeSources>[0]);
    assert.equal(result[0].entry.mobility, 'dynamic');
    assert.equal(result[0].entry.motionRole, 'moving');
  } finally { scene.dispose(); engine.dispose(); }
});

test('缺少 document.entityIds 的最小遗留文档仍能安全识别结构展开特效而不抛异常', () => {
  const engine = new NullEngine(), scene = new Scene(engine);
  try {
    const root = new TransformNode('legacy_root', scene);
    const body = MeshBuilder.CreateBox('body', {}, scene); body.parent = root;
    const pump = {
      id: 'pump-legacy', name: '遗留泵', visible: true, parentId: null, childrenIds: [],
      components: {
        transform: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
        modelAsset: { sourceUrl: 'editor-asset://local/pump.glb' },
      },
    };
    const explodeFx = {
      id: 'fx-legacy', name: '散开', visible: true, parentId: null, childrenIds: [],
      components: {
        transform: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
        poiEffect: { effectKind: 'explode', enabled: true, visual: { targetEntityId: 'pump-legacy' } },
      },
    };
    const model = {
      contentRoot: root, root, meshes: [body], assetRevision: 'r1', parameterSignature: '', sourceUrl: 'editor-asset://local/pump.glb',
      entitySnapshot: pump, assetHandle: null, externalScriptRuntime: null,
    };
    const result = collectLightingRuntimeSources({
      scene,
      document: { entities: { 'pump-legacy': pump, 'fx-legacy': explodeFx }, sceneSettings: { lighting: normalizeSceneLightingConfig(undefined) } },
      models: [['pump-legacy', model]], primitiveMeshes: new Map(), environment: [], batches: [],
      getMotionTargets: () => ({ moving: [], fixed: [body], known: true }), readEntityId: () => null,
    } as unknown as Parameters<typeof collectLightingRuntimeSources>[0]);
    assert.equal(result[0].entry.mobility, 'dynamic');
    assert.equal(result[0].entry.motionRole, 'moving');
  } finally { scene.dispose(); engine.dispose(); }
});
