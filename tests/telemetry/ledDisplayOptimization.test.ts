import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CreateBox,
  DynamicTexture,
  NullEngine,
  PBRMaterial,
  Scene,
  StandardMaterial,
  Texture,
  TransformNode,
} from '@babylonjs/core';
import type { ModelAssetComponent } from '../../src/editor/model/components.ts';
import {
  getLedTextAtlasCache,
  LedTextAtlasCache,
  type LedTextAtlasOptions,
} from '../../src/runtime/babylon/led/LedTextAtlasCache.ts';
import {
  computeLedUvTransform,
  LedGpuScrollPlugin,
} from '../../src/runtime/babylon/led/LedGpuScrollPlugin.ts';
import {
  attachOptimizedLedRuntime,
  getLedDisplayCoordinator,
} from '../../src/runtime/babylon/led/LedDisplayRuntime.ts';
import { ModelArrayRuntimeController } from '../../src/runtime/babylon/scene-runtime/ModelArrayRuntimeController.ts';
import type { ModelRuntimeEntry } from '../../src/runtime/babylon/scene-runtime/sceneRuntimeTypes.ts';
import type { Entity } from '../../src/editor/model/Entity.ts';
import { createDefaultTelemetryBinding } from '../../src/editor/model/telemetryBinding.ts';

function installStubCanvas(engine: NullEngine) {
  let allocations = 0;
  let drawCalls = 0;
  const makeContext = (canvas: { width: number; height: number }) => ({
    canvas,
    font: '',
    textAlign: 'left',
    textBaseline: 'middle',
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    lineJoin: 'round',
    miterLimit: 2,
    setTransform() {},
    clearRect() {},
    fillRect() {},
    save() {},
    restore() {},
    beginPath() {},
    rect() {},
    clip() {},
    strokeText() {
      drawCalls += 1;
    },
    fillText() {
      drawCalls += 1;
    },
    measureText(text: string) {
      return {
        width: Math.max(10, text.length * 60),
        actualBoundingBoxLeft: 0,
        actualBoundingBoxRight: Math.max(10, text.length * 60),
        actualBoundingBoxAscent: 64,
        actualBoundingBoxDescent: 16,
      };
    },
  });
  (engine as unknown as { createCanvas: (w: number, h: number) => unknown }).createCanvas = (
    w: number,
    h: number,
  ) => {
    allocations += 1;
    const canvas = { width: w, height: h, getContext: () => ctx };
    const ctx = makeContext(canvas);
    return canvas;
  };
  const originalGetCaps = engine.getCaps.bind(engine);
  engine.getCaps = () => ({ ...originalGetCaps(), maxTextureSize: 4096 });
  return {
    get allocations() {
      return allocations;
    },
    get drawCalls() {
      return drawCalls;
    },
    recordDraw() {
      drawCalls += 1;
    },
  };
}

function patchDynamicTextureContext(scene: Scene, tracker: { recordDraw(): void }) {
  const originalGetContext = DynamicTexture.prototype.getContext;
  const originalUpdate = DynamicTexture.prototype.update;
  const originalIsReady = DynamicTexture.prototype.isReady;
  const originalGetInternalTexture = DynamicTexture.prototype.getInternalTexture;
  const fakeInternalTextures = new WeakMap<DynamicTexture, { isReady: boolean }>();
  let updates = 0;

  DynamicTexture.prototype.getContext = function (this: DynamicTexture) {
    const size = this.getSize();
    const canvas = { width: size.width, height: size.height };
    return {
      canvas,
      font: '',
      textAlign: 'left',
      textBaseline: 'middle',
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      lineJoin: 'round',
      miterLimit: 2,
      setTransform() {},
      clearRect() {},
      fillRect() {},
      save() {},
      restore() {},
      beginPath() {},
      rect() {},
      clip() {},
      strokeText() {
        tracker.recordDraw();
      },
      fillText() {
        tracker.recordDraw();
      },
      measureText() {
        return { width: 100 };
      },
    } as unknown as ReturnType<DynamicTexture['getContext']>;
  };
  DynamicTexture.prototype.update = function (this: DynamicTexture) {
    updates += 1;
    fakeInternalTextures.set(this, { isReady: true });
    if (!scene.textures.includes(this)) scene.textures.push(this);
  };
  DynamicTexture.prototype.isReady = function (this: DynamicTexture) {
    return fakeInternalTextures.has(this) || originalIsReady.call(this);
  };
  DynamicTexture.prototype.getInternalTexture = function (this: DynamicTexture) {
    return (
      (fakeInternalTextures.get(this) as unknown as ReturnType<
        DynamicTexture['getInternalTexture']
      >) ?? originalGetInternalTexture.call(this)
    );
  };

  return {
    get updates() {
      return updates;
    },
    restore() {
      DynamicTexture.prototype.getContext = originalGetContext;
      DynamicTexture.prototype.update = originalUpdate;
      DynamicTexture.prototype.isReady = originalIsReady;
      DynamicTexture.prototype.getInternalTexture = originalGetInternalTexture;
    },
  };
}

function baseAtlasOptions(overrides: Partial<LedTextAtlasOptions> = {}): LedTextAtlasOptions {
  return {
    textureWidth: 1200,
    textureHeight: 256,
    backgroundColor: 'transparent',
    textColor: '#ff0000',
    textStrokeColor: 'rgba(0,0,0,0.65)',
    textStrokeWidthPx: 3,
    fontSizePx: 80,
    fontFamily: 'Microsoft YaHei, Arial, sans-serif',
    fontBold: true,
    padding: 24,
    unlit: true,
    textureUploadInvertY: false,
    textVerticalNudgePx: 48,
    singleLineTextBaseline: 'middle',
    ...overrides,
  };
}

function createFakeLedScriptInstance(
  node: TransformNode,
  params: { displayText: string; runningColor: string },
  mode: 'edit' | 'runtime' = 'runtime',
) {
  return {
    node,
    runtimeMode: mode,
    runtimeTelemetry: null as { deviceType?: string; fields?: Record<string, unknown> } | null,
    lastTelemetryDisplayText: '',
    telemetryDisplayCompleted: true,
    scrollPhaseText: '',
    scrollXPx: 0,
    readParamValues() {
      return { displayText: params.displayText, runningColor: params.runningColor };
    },
    readDisplayText(values: Record<string, unknown>) {
      const fallback = String(values.displayText ?? '欢迎光临，新年快乐！').trim() || '欢迎光临，新年快乐！';
      if (this.runtimeMode !== 'runtime') {
        this.lastTelemetryDisplayText = '';
        this.telemetryDisplayCompleted = true;
        return fallback;
      }
      const telemetry = this.runtimeTelemetry;
      if (telemetry?.deviceType === 'led') {
        for (const key of ['deviceErrorMessage', 'wmsShowMessage']) {
          const text = String(telemetry.fields?.[key] ?? '').trim();
          if (text) {
            if (text !== this.lastTelemetryDisplayText) {
              this.lastTelemetryDisplayText = text;
              this.telemetryDisplayCompleted = false;
            }
            return text;
          }
        }
        this.lastTelemetryDisplayText = '';
        this.telemetryDisplayCompleted = true;
        return fallback;
      }
      if (!telemetry && this.lastTelemetryDisplayText && !this.telemetryDisplayCompleted) {
        return this.lastTelemetryDisplayText;
      }
      return fallback;
    },
    readRunningColorCss(values: Record<string, unknown>) {
      return String(values.runningColor ?? '#2ecc71');
    },
    getModelNodes() {
      // 模拟原 led.model.ts 全场景遍历
      const scene = node.getScene();
      return [...scene.transformNodes, ...scene.meshes];
    },
    getMeshesByNodeNamePattern(pattern: RegExp) {
      return node
        .getChildMeshes(false)
        .filter((mesh) => pattern.test(mesh.name) && mesh.getTotalVertices() > 0);
    },
    applyIfNeeded() {},
    ensureLedScrollingText(_values: Record<string, unknown>, _resetScroll: boolean) {},
    disposeLedScrollingText() {},
    scrollPeriod(innerWidth: number, contentWidth: number) {
      return Math.max(1, Math.max(contentWidth, 1) + innerWidth);
    },
    getInnerTexWidth() {
      return 1152;
    },
  };
}

function createLedModelAsset(): ModelAssetComponent {
  return {
    assetCode: 'LED_TEST',
    deviceType: 'led',
    sourcePath: 'LED.glb',
    sourceUrl: 'editor-asset://local/LED.glb',
    lengthUnit: 'meter',
    unitScaleToMeters: 1,
    dataDrivenConfig: { device: { devType: 'led' }, fixedNodes: [] },
    parameterValues: { length: 1.3, height: 2.8, runningColor: '#ff0000', displayText: '同诺共力，加成未来' },
    scriptAssets: [],
  };
}

test('共享 LED 图集缓存：同文案同色共享 1 张纹理并复用测量 Canvas，支持 LRU 淘汰与场景释放', () => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const canvasStub = installStubCanvas(engine);
  const texPatch = patchDynamicTextureContext(scene, canvasStub);
  try {
    const cache = new LedTextAtlasCache(scene, { maxIdleEntries: 2, maxIdleBytes: 1024 * 1024 * 16 });
    const leases = [];
    for (let i = 0; i < 8; i += 1) {
      leases.push(cache.acquire('同诺共力，加成未来', baseAtlasOptions({ textColor: '#ff0000' })));
    }
    const redTexture = leases[0].entry.texture;
    assert.ok(leases.every((lease) => lease.entry.texture === redTexture));
    assert.equal(redTexture.uScale, 1);
    assert.equal(redTexture.vScale, 1);
    assert.equal(redTexture.uOffset, 0);
    assert.equal(redTexture.vOffset, 0);

    const altLeaseA = cache.acquire('同诺共力，加成未来', baseAtlasOptions({ textColor: '#ed0c0c' }));
    const altLeaseB = cache.acquire('同诺共力，加成未来', baseAtlasOptions({ textColor: '#ed0c0c' }));
    assert.equal(altLeaseA.entry.texture, altLeaseB.entry.texture);
    assert.notEqual(altLeaseA.entry.texture, redTexture);

    assert.equal(cache.getMetrics().measureCanvasAllocations, 1, '全场景应只分配 1 个 1x1 测量 Canvas');
    assert.equal(canvasStub.allocations, 3, '1 个复用测量 Canvas + 2 张独立图集 DynamicTexture');
    const metrics = cache.getMetrics();
    assert.equal(metrics.misses, 2);
    assert.equal(metrics.hits, 8);
    assert.equal(metrics.activeEntries, 2);
    assert.equal(metrics.activeRefs, 10);

    // 全部释放后进入 LRU 空闲池，再次获取零重绘
    for (const lease of leases) lease.release();
    altLeaseA.release();
    altLeaseB.release();
    assert.equal(cache.getMetrics().activeEntries, 0);
    assert.equal(cache.getMetrics().idleEntries, 2);
    const updatesBefore = texPatch.updates;
    const warmHit = cache.acquire('同诺共力，加成未来', baseAtlasOptions({ textColor: '#ff0000' }));
    assert.equal(warmHit.entry.texture, redTexture);
    assert.equal(texPatch.updates, updatesBefore, '命中空闲池不应触发重新上传');
    warmHit.release();

    // 超过 maxIdleEntries=2 时淘汰最旧空闲项
    const third = cache.acquire('第三条文案', baseAtlasOptions({ textColor: '#00ff00' }));
    const fourth = cache.acquire('第四条文案', baseAtlasOptions({ textColor: '#0000ff' }));
    third.release();
    fourth.release();
    assert.equal(cache.getMetrics().idleEntries, 2);

    // 场景释放时彻底销毁缓存
    scene.dispose();
    assert.equal(cache.getMetrics().activeEntries, 0);
    assert.equal(cache.getMetrics().idleEntries, 0);
  } finally {
    texPatch.restore();
    engine.dispose();
  }
});

test('LedGpuScrollPlugin UV 换算支持不同网格 UV 范围独立映射且共享纹理保持单位矩阵', () => {
  const newGlbUv = computeLedUvTransform(
    { uMin: 0.1, uMax: 0.9, vMin: 0.5, vMax: 1.0 },
    { textureUploadInvertY: false, flipU: false, flipV: true },
  );
  assert.ok(Math.abs(newGlbUv.uScale - 1.25) < 1e-6);
  assert.ok(Math.abs(newGlbUv.uOffset - -0.125) < 1e-6);
  assert.ok(Math.abs(newGlbUv.vScale - -2) < 1e-6);
  assert.ok(Math.abs(newGlbUv.vOffset - 2) < 1e-6);

  const engine = new NullEngine();
  const scene = new Scene(engine);
  try {
    const mat = new StandardMaterial('led-mat', scene);
    const plugin = new LedGpuScrollPlugin(
      mat,
      { width: 512, height: 260, tileWidth: 508, tileHeight: 260, rows: 1, textMinX: -2, textSpan: 508 },
      { textureWidth: 1200, textureHeight: 256, padding: 24 },
      false,
      newGlbUv,
    );
    const rev0 = plugin.getUniformRevision();
    plugin.setUvTransform(newGlbUv);
    assert.equal(plugin.getUniformRevision(), rev0, '相同 UV 变换不应递增 revision');
    plugin.setUvTransform({ uScale: 1, vScale: 1, uOffset: 0, vOffset: 0 });
    assert.equal(plugin.getUniformRevision(), rev0 + 1);
    plugin.updateAtlas({ width: 600, height: 260, tileWidth: 596, tileHeight: 260, rows: 1, textMinX: -2, textSpan: 596 });
    assert.equal(plugin.getUniformRevision(), rev0 + 2);
  } finally {
    scene.dispose();
    engine.dispose();
  }
});

test('运行态连续 MQTT 推送原地复用材质与插件、零 Texture 包装泄漏、零 per-LED beforeRender 回调', () => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const canvasStub = installStubCanvas(engine);
  const texPatch = patchDynamicTextureContext(scene, canvasStub);
  try {
    const otherNode = new TransformNode('unrelated-factory-node', scene);
    const root = new TransformNode('LED2', scene);
    const box010 = CreateBox('Box010', { size: 1 }, scene);
    box010.parent = root;
    const baseMaterial = new PBRMaterial('base-led-pbr', scene);
    const baseAlbedo = new Texture('data:image/png;base64,AAAA', scene);
    const baseNormal = new Texture('data:image/png;base64,BBBB', scene);
    const baseMask = new Texture('data:image/png;base64,CCCC', scene);
    baseMaterial.albedoTexture = baseAlbedo;
    baseMaterial.bumpTexture = baseNormal;
    baseMaterial.metallicTexture = baseMask;
    box010.material = baseMaterial;

    const beforeRenderCount0 = scene.onBeforeRenderObservable.observers.length;
    const texturesCount0 = scene.textures.length;

    const instance = createFakeLedScriptInstance(
      root,
      { displayText: '默认文案', runningColor: '#ff0000' },
      'runtime',
    );
    const controller = attachOptimizedLedRuntime(instance, root, createLedModelAsset())!;
    assert.ok(controller);

    // 子树节点查找不得包含无关节点
    const modelNodes = instance.getModelNodes();
    assert.equal(modelNodes.includes(otherNode), false);
    assert.equal(modelNodes.includes(root), true);
    assert.equal(modelNodes.includes(box010), true);

    instance.ensureLedScrollingText(instance.readParamValues(), true);
    const overlayMaterial = box010.material!;
    const overlayMaterialId = overlayMaterial.uniqueId;
    const plugin = controller.getPlugin()!;
    assert.ok(plugin);
    assert.notEqual(overlayMaterial, baseMaterial);
    assert.equal(
      scene.onBeforeRenderObservable.observers.length,
      beforeRenderCount0,
      '稳态 LED 不应注册任何 scene.onBeforeRenderObservable 回调',
    );

    const texturesAfterFirstOverlay = scene.textures.length;

    // 连续推送 20 条不同 MQTT 文案
    for (let i = 1; i <= 20; i += 1) {
      instance.runtimeTelemetry = {
        deviceType: 'led',
        fields: { wmsShowMessage: `MQTT 动态消息 #${i}` },
      };
      instance.ensureLedScrollingText(instance.readParamValues(), false);
      assert.equal(
        box010.material!.uniqueId,
        overlayMaterialId,
        '运行态换字必须原地复用同一材质实例',
      );
    }

    assert.equal(
      controller.getPlugin()!.getUniformRevision() >= 20,
      true,
      '每次切换新图集必须递增 plugin uniformRevision',
    );
    // 最多增长 16 张空闲 LRU 图集，绝无 PBR 基底 Texture 包装泄漏
    const atlasMetrics = getLedTextAtlasCache(scene).getMetrics();
    assert.equal(
      scene.textures.length - texturesAfterFirstOverlay,
      atlasMetrics.activeEntries + atlasMetrics.idleEntries - 1,
      'scene.textures 不应出现克隆基底 Texture 包装泄漏',
    );

    // 断流长文案保留：按需挂载单个场景级观察器，完成后立即卸载
    const coordinator = getLedDisplayCoordinator(scene);
    assert.equal(coordinator.getActiveObserverCount(), 0);
    instance.runtimeTelemetry = null;
    instance.ensureLedScrollingText(instance.readParamValues(), false);
    assert.equal(coordinator.getActiveObserverCount(), 1, '断流未滚完时按需启用协调器观察器');
    instance.scrollXPx = 100_000;
    scene.onBeforeRenderObservable.notifyObservers(scene);
    assert.equal(coordinator.getActiveObserverCount(), 0, '断流文案滚完后立即卸载协调器观察器');
    assert.equal(instance.telemetryDisplayCompleted, true);

    controller.dispose();
    assert.equal(box010.material, baseMaterial, '释放后应恢复原材质');
    assert.equal(baseMaterial.albedoTexture, baseAlbedo);
    assert.equal(baseMaterial.bumpTexture, baseNormal);
    assert.equal(baseMaterial.metallicTexture, baseMask);
    assert.equal(scene.textures.includes(baseAlbedo), true);
    assert.equal(scene.textures.includes(baseNormal), true);
    assert.equal(scene.textures.includes(baseMask), true);
    assert.ok(scene.textures.length >= texturesCount0);
  } finally {
    texPatch.restore();
    scene.dispose();
    engine.dispose();
  }
});

test('LED 阵列运行态挂起宿主屏幕资源，退出运行预览时先恢复宿主再重建编辑态批次', () => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  try {
    const hostRoot = new TransformNode('host-root', scene);
    const screen = CreateBox('Box010', { size: 1 }, scene);
    screen.parent = hostRoot;
    screen.material = new StandardMaterial('clean-screen', scene);
    const events: string[] = [];
    const host = {
      sourceUrl: 'editor-asset://local/LED.glb',
      assetSignature: 'host',
      assetHandle: { kind: 'owned-container', animationGroups: [], dispose: () => {} },
      measurementReady: true,
      stackerTelemetryReady: true,
      root: hostRoot,
      contentRoot: hostRoot,
      meshes: [screen],
      modelArrayBatch: null,
      modelArraySuspendedMeshes: new Set(),
      externalScriptRuntime: {
        setLedDisplaySuspended(suspended: boolean) {
          events.push(`suspend:${suspended}`);
        },
        updateAssetCode() {},
        updateParameterValues() {},
        updateRuntimeContext() {},
        dispose() {},
      },
    } as unknown as ModelRuntimeEntry;
    const sourceEntity = {
      id: 'source',
      components: {
        transform: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
        modelAsset: createLedModelAsset(),
        telemetryBinding: createDefaultTelemetryBinding('led'),
      },
    } as unknown as Entity;
    const copyEntity = {
      ...sourceEntity,
      id: 'copy',
      components: {
        ...sourceEntity.components,
        modelArrayInstance: { sourceEntityId: 'source' },
      },
    } as unknown as Entity;
    host.entitySnapshot = sourceEntity;

    const telemetry = { telemetryPreviewActive: true, isModelEntranceHidden: false };
    const controller = new ModelArrayRuntimeController({ scene } as never, {
      presentation: { applyTransform: () => {} },
      telemetry,
      variants: {
        modelArrayParameterVariantByEntityId: new Map(),
        modelArrayParameterVariants: new Map(),
      },
      assets: { models: new Map([['source', host]]) },
      document: { isEntityVisible: () => true },
    } as never);
    controller.modelArrayInstanceEntities.set(copyEntity.id, copyEntity);
    controller.refreshModelArrayRuntimeRepresentation = () => {
      events.push('refresh');
    };

    controller.syncModelArrayTelemetryProxies();
    assert.ok(events.includes('suspend:true'), '进入运行态应挂起阵列宿主屏幕资源');

    events.length = 0;
    telemetry.telemetryPreviewActive = false;
    controller.syncModelArrayTelemetryProxies();
    assert.deepEqual(events, ['suspend:false', 'refresh'], '退出运行态必须先恢复宿主屏幕资源再重建批次');

    controller.dispose();
  } finally {
    scene.dispose();
    engine.dispose();
  }
});

test('交错 VertexBuffer 下稳态渲染帧不重复调用 getVerticesData(uv)', () => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const canvasStub = installStubCanvas(engine);
  const texPatch = patchDynamicTextureContext(scene, canvasStub);
  try {
    const root = new TransformNode('LED2', scene);
    const box010 = CreateBox('Box010', { size: 1 }, scene);
    box010.parent = root;
    box010.material = new StandardMaterial('base-led', scene);

    const staticUvData = new Float32Array(box010.getVerticesData('uv')!);
    const gpuBuffer = { id: 'gpu-buf-1' };
    const fakeVertexBuffer = {
      byteOffset: 40,
      byteStride: 48,
      getData: () => staticUvData,
      getBuffer: () => gpuBuffer,
      getSize: () => 2,
      isUpdatable: () => false,
    };
    const originalGetVertexBuffer = box010.getVertexBuffer.bind(box010);
    const originalGetVerticesData = box010.getVerticesData.bind(box010);
    let uvReadCalls = 0;
    box010.getVertexBuffer = ((kind: string) =>
      kind === 'uv' ? fakeVertexBuffer : originalGetVertexBuffer(kind)) as typeof box010.getVertexBuffer;
    box010.getVerticesData = ((kind: string, ...args: unknown[]) => {
      if (kind === 'uv') uvReadCalls += 1;
      return originalGetVerticesData(kind, ...(args as []));
    }) as typeof box010.getVerticesData;

    const instance = createFakeLedScriptInstance(
      root,
      { displayText: 'UV 缓存验证', runningColor: '#ff0000' },
      'runtime',
    );
    const controller = attachOptimizedLedRuntime(instance, root, createLedModelAsset())!;
    assert.ok(controller);

    instance.ensureLedScrollingText(instance.readParamValues(), true);
    assert.equal(uvReadCalls, 1, '首次初始化仅应读取一次 UV 数据');

    const plugin = controller.getPlugin()!;
    const mockUniformBuffer = {
      useUbo: true,
      updateFloat4() {},
      updateFloat2() {},
      updateFloat3() {},
      update() {},
    };
    const mockSubMesh = { effect: { setFloat() {} } };
    for (let frame = 0; frame < 30; frame += 1) {
      plugin.hardBindForSubMesh(
        mockUniformBuffer as never,
        scene,
        engine,
        mockSubMesh as never,
      );
    }
    assert.equal(uvReadCalls, 1, '稳态帧命中 VertexBuffer 缓存后不应重复调用 getVerticesData(uv)');

    controller.dispose();
  } finally {
    texPatch.restore();
    scene.dispose();
    engine.dispose();
  }
});
