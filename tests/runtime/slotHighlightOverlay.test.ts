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
      if (
        !existsSync(candidate)
        && candidate.href.endsWith('.js')
        && existsSync(new URL(candidate.href.replace(/\.js$/, '.ts')))
      ) {
        return next(candidate.href.replace(/\.js$/, '.ts'), context);
      }
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    if (/\.(png|jpg|jpeg|webp|svg|bin|env|wasm)(\?.*)?$/i.test(url)) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export default ${JSON.stringify(url)};`,
      };
    }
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

const {
  SLOT_HIGHLIGHT_GLOW_SHELL_COUNT,
  SLOT_HIGHLIGHT_MAX_THICKNESS_RATIO,
  applySlotHighlightOverlayPulse,
  buildSeamlessFrameEdgeSegments,
  buildSlotHighlightOverlay,
  computeSlotGlowMaterialAlpha,
  createSlotFrameVertexData,
  createSlotGlowVertexData,
  resolveEffectiveSlotEdgeThickness,
} = await import('../../src/runtime/babylon/scene-runtime/slotHighlightOverlayGeometry.ts');
const { SceneLocatorController } = await import(
  '../../src/runtime/babylon/scene-runtime/SceneLocatorController.ts'
);
const {
  DEFAULT_SCENE_SLOT_INTERACTION_SETTINGS,
  applySlotInteractionPreset,
  resolveSceneSlotInteractionSettings,
} = await import('../../src/editor/model/sceneSlotInteraction.ts');
hooks.deregister();

const { Constants } = await import('@babylonjs/core/Engines/constants.js');
const { NullEngine } = await import('@babylonjs/core/Engines/nullEngine.js');
const { Color3 } = await import('@babylonjs/core/Maths/math.color.js');
const { TransformNode } = await import('@babylonjs/core/Meshes/transformNode.js');
const { Scene } = await import('@babylonjs/core/scene.js');

function countActiveObservers(
  observable: InstanceType<typeof Scene>['onBeforeRenderObservable'],
): number {
  return observable.observers.filter((observer) => !observer._willBeUnregistered).length;
}

function createTestScene() {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  return {
    engine,
    scene,
    dispose() {
      scene.dispose();
      engine.dispose();
    },
  };
}

function createTestLocatorEntity(entityId: string, hostEntityId?: string) {
  return {
    id: entityId,
    name: entityId,
    parentId: hostEntityId ?? null,
    isFolder: false,
    visible: true,
    locked: false,
    components: {
      transform: {
        position: { x: 0, y: 0, z: 0 },
        rotation: { x: 0, y: 0, z: 0 },
        scale: { x: 1, y: 1, z: 1 },
      },
      locator: {
        assetId: `LOC_${entityId}`,
        storageDepth: 'single' as const,
        length: 1.2,
        width: 1.0,
        height: 1.4,
        columns: 3,
        layers: 2,
        startColumn: 1,
        startLayer: 1,
        columnReversed: false,
        columnGap: 0.1,
        layerGap: 0.1,
        deviceAssetCode: '',
        aisleCode: '',
        rowNumber: 1,
        ...(hostEntityId
          ? {
              builtInBinding: {
                hostEntityId,
                rowIndex: 0,
                originOffset: { x: 0, y: 0, z: 0 },
              },
            }
          : {}),
      },
    },
  };
}

function createLocatorControllerHarness(scene: InstanceType<typeof Scene>, options?: {
  telemetryPreviewActive?: boolean;
}) {
  const syncedEntities = new Map<string, ReturnType<typeof createTestLocatorEntity>>();
  const entityStates = new Map<string, { visible: boolean; locked: boolean }>();
  const selection = {
    selectedEntityIds: new Set<string>(),
    localSlotHighlight: null as { entityId: string; coordinate: { row: number; column: number; layer: number } } | null,
    externalSlotHighlight: null as { entityId: string; coordinate: { row: number; column: number; layer: number } } | null,
    localSlotHighlightOverlay: null as ReturnType<typeof buildSlotHighlightOverlay> | null,
    externalSlotHighlightOverlay: null as ReturnType<typeof buildSlotHighlightOverlay> | null,
    isEntityHighlighted: (id: string) => selection.selectedEntityIds.has(id),
    externalHighlightedEntityIds: new Set<string>(),
  };
  const telemetry = {
    specializedTelemetryRuntime: {
      disposeRetainedSlotCargoForLocator: () => undefined,
    },
    telemetryPreviewActive: options?.telemetryPreviewActive ?? false,
  };
  const context = {
    scene,
    pushLog: () => undefined,
    onModelMeasurementChanged: () => undefined,
    callbackReceiver: null,
    canDeferPreparationClassification: () => false,
    isScenePreparing: () => false,
    notifyEnvironmentSnapshot: () => undefined,
    onModelStatisticsChanged: undefined,
    onAlarmActivated: undefined,
  };
  const dependencies = {
    outputs: {
      reportedCargoIssues: new Set<string>(),
      modelGenerators: new Map(),
      defaultCargoGeneratorId: null,
    },
    assets: {
      models: new Map(),
    },
    presentation: {
      meshes: new Map(),
      applyTransform: () => undefined,
      applyMeshInteractivity: (mesh: { isVisible: boolean; isPickable: boolean }, entityId: string) => {
        const visible = entityStates.get(entityId)?.visible !== false;
        mesh.isVisible = visible;
        mesh.isPickable = visible;
      },
    },
    arrays: {
      modelArrayInstanceEntities: new Map(),
      modelArrayTelemetryProxies: new Map(),
      createModelArrayRenderSignature: () => '',
    },
    document: {
      syncedEntities,
      entityStates,
      isEntityVisible: (entityId: string) => entityStates.get(entityId)?.visible !== false,
    },
    variants: {
      modelArrayParameterVariantByEntityId: new Map(),
    },
    selection,
    bounds: {
      resolveModelArrayRenderModel: () => null,
    },
    fetch: {
      locatorFetchRuntimes: new Map(),
      disposeLocatorFetchRuntime: () => undefined,
      modelEntranceHidden: false,
      sharedMaterialPool: new Map(),
    },
    readiness: {
      invalidateModelStatistics: () => undefined,
    },
    transforms: {
      clearEntityArrayPreviewIfSource: () => undefined,
    },
    telemetry,
  };

  const controller = new SceneLocatorController(context as never, dependencies as never);
  return { controller, selection, syncedEntities, entityStates, telemetry };
}

test('单 Mesh 无缝线框几何：12 棱合并为 1 个 Mesh、角点无缝补齐零重叠且小格受 20% 厚度上限保护', () => {
  const size = { x: 1.2, y: 1.4, z: 1.0 };
  const thickness = resolveEffectiveSlotEdgeThickness(size, 0.008);
  assert.equal(thickness, 0.008);

  const segments = buildSeamlessFrameEdgeSegments(size, thickness);
  assert.equal(segments.length, 12);

  // 4 条 X 棱占满角点（长 size.x + t），Y/Z 棱内接（size - t）零重叠零缺口
  const xSegments = segments.slice(0, 4);
  const ySegments = segments.slice(4, 8);
  const zSegments = segments.slice(8, 12);
  for (const seg of xSegments) assert.ok(Math.abs(seg.size[0] - (size.x + thickness)) < 1e-9);
  for (const seg of ySegments) assert.ok(Math.abs(seg.size[1] - (size.y - thickness)) < 1e-9);
  for (const seg of zSegments) assert.ok(Math.abs(seg.size[2] - (size.z - thickness)) < 1e-9);

  // 检验任意两段在三维内部体积零重叠
  for (let i = 0; i < segments.length; i += 1) {
    for (let j = i + 1; j < segments.length; j += 1) {
      const a = segments[i];
      const b = segments[j];
      const overlapX =
        Math.min(a.center[0] + a.size[0] / 2, b.center[0] + b.size[0] / 2)
        - Math.max(a.center[0] - a.size[0] / 2, b.center[0] - b.size[0] / 2);
      const overlapY =
        Math.min(a.center[1] + a.size[1] / 2, b.center[1] + b.size[1] / 2)
        - Math.max(a.center[1] - a.size[1] / 2, b.center[1] - b.size[1] / 2);
      const overlapZ =
        Math.min(a.center[2] + a.size[2] / 2, b.center[2] + b.size[2] / 2)
        - Math.max(a.center[2] - a.size[2] / 2, b.center[2] - b.size[2] / 2);
      assert.ok(
        overlapX <= 1e-7 || overlapY <= 1e-7 || overlapZ <= 1e-7,
        `棱段 ${i} 与 ${j} 不应存在体素重叠`,
      );
    }
  }

  // 检验单份 VertexData 顶点数与外包络精确覆盖 8 角点
  const vertexData = createSlotFrameVertexData(size, thickness);
  assert.equal(vertexData.positions?.length, 12 * 24 * 3);
  assert.equal(vertexData.indices?.length, 12 * 36);
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < vertexData.positions!.length; i += 3) {
    minX = Math.min(minX, vertexData.positions![i]);
    maxX = Math.max(maxX, vertexData.positions![i]);
    minY = Math.min(minY, vertexData.positions![i + 1]);
    maxY = Math.max(maxY, vertexData.positions![i + 1]);
    minZ = Math.min(minZ, vertexData.positions![i + 2]);
    maxZ = Math.max(maxZ, vertexData.positions![i + 2]);
  }
  assert.ok(Math.abs(maxX - (size.x + thickness) / 2) < 1e-6);
  assert.ok(Math.abs(minX + (size.x + thickness) / 2) < 1e-6);
  assert.ok(Math.abs(maxY - (size.y + thickness) / 2) < 1e-6);
  assert.ok(Math.abs(minY + (size.y + thickness) / 2) < 1e-6);
  assert.ok(Math.abs(maxZ - (size.z + thickness) / 2) < 1e-6);
  assert.ok(Math.abs(minZ + (size.z + thickness) / 2) < 1e-6);

  // 极小货格保护：厚度被安全限制在最小边 20%
  const tinySize = { x: 0.05, y: 0.1, z: 0.08 };
  const clamped = resolveEffectiveSlotEdgeThickness(tinySize, 0.03);
  assert.ok(Math.abs(clamped - 0.05 * SLOT_HIGHLIGHT_MAX_THICKNESS_RATIO) < 1e-9);
});

test('多层软边光晕 VertexData 顶点数与逐层高斯衰减归一化权重', () => {
  const vertexData = createSlotGlowVertexData({ x: 1.0, y: 1.2, z: 0.8 }, 0.008, 0.024);
  const verticesPerShell = 12 * 24;
  assert.equal(vertexData.positions?.length, SLOT_HIGHLIGHT_GLOW_SHELL_COUNT * verticesPerShell * 3);
  assert.equal(vertexData.colors?.length, SLOT_HIGHLIGHT_GLOW_SHELL_COUNT * verticesPerShell * 4);

  const shellAlphas: number[] = [];
  for (let shell = 0; shell < SLOT_HIGHLIGHT_GLOW_SHELL_COUNT; shell += 1) {
    const firstColorIndex = shell * verticesPerShell * 4;
    shellAlphas.push(vertexData.colors![firstColorIndex + 3]);
  }
  for (let i = 1; i < shellAlphas.length; i += 1) {
    assert.ok(shellAlphas[i] < shellAlphas[i - 1], '外层光晕权重应严格递减');
  }
  const totalWeight = shellAlphas.reduce((sum, w) => sum + w, 0);
  assert.ok(Math.abs(totalWeight - 1) < 1e-6, '多层光晕权重归一化总和应为 1');
});

test('3 种遮挡模式（occluded / xray / always-on-top）渲染组、深度函数与零 EffectLayer 约束', () => {
  const env = createTestScene();
  try {
    const parent = new TransformNode('locatorRoot', env.scene);
    const baseStyle = resolveSceneSlotInteractionSettings(undefined).highlight;

    // 1. occluded（默认）
    const occluded = buildSlotHighlightOverlay({
      scene: env.scene,
      source: 'local',
      entityId: 'slot-1',
      coordinate: { row: 1, column: 1, layer: 1 },
      parent,
      localCenter: { x: 0, y: 0.7, z: 0 },
      localSize: { x: 1.2, y: 1.4, z: 1.0 },
      style: { ...baseStyle, occlusionMode: 'occluded', edgeOpacity: 1.0 },
    });
    assert.equal(occluded.meshes.length, 3, '默认开启填充+光晕应恰好为 3 个单 Mesh（边+面+光晕）');
    for (const mesh of occluded.meshes) assert.equal(mesh.renderingGroupId, 0);
    assert.equal(occluded.edgeMaterial.depthFunction, Constants.LEQUAL);
    assert.equal(occluded.edgeMaterial.disableDepthWrite, false);
    assert.equal(occluded.fillMaterial?.depthFunction, Constants.LEQUAL);
    assert.equal(occluded.fillMaterial?.disableDepthWrite, true);
    assert.equal(occluded.fillMaterial?.backFaceCulling, false);
    assert.equal(occluded.fillMaterial?.zOffset, -1);
    assert.equal(occluded.glowMaterial?.depthFunction, Constants.LEQUAL);
    assert.equal(occluded.glowMaterial?.disableDepthWrite, true);
    assert.equal(occluded.glowMaterial?.backFaceCulling, false);
    assert.equal(occluded.glowMaterial?.alphaMode, Constants.ALPHA_ADD);
    assert.equal(occluded.glowMesh?.useVertexColors, true);
    assert.equal(occluded.glowMesh?.hasVertexAlpha, true);
    assert.equal(occluded.occludedEdgeMesh, null);
    assert.equal(occluded.occludedFillMesh, null);
    assert.equal(occluded.occludedGlowMesh, null);
    assert.equal(env.scene.effectLayers.length, 0, '禁止创建 GlowLayer / HighlightLayer');

    // 2. xray 双遍渲染（全在 renderingGroupId = 0）
    const xray = buildSlotHighlightOverlay({
      scene: env.scene,
      source: 'local',
      entityId: 'slot-2',
      coordinate: { row: 1, column: 2, layer: 1 },
      parent,
      localCenter: { x: 1.3, y: 0.7, z: 0 },
      localSize: { x: 1.2, y: 1.4, z: 1.0 },
      style: {
        ...baseStyle,
        occlusionMode: 'xray',
        occludedOpacity: 0.3,
        edgeOpacity: 0.9,
        fillOpacity: 0.2,
        glowEnabled: true,
        glowIntensity: 1.0,
      },
    });
    assert.equal(xray.meshes.length, 6, 'xray 双遍包含可见3层 + 透视3层');
    for (const mesh of xray.meshes) assert.equal(mesh.renderingGroupId, 0);
    assert.equal(xray.edgeMaterial.depthFunction, Constants.LEQUAL);
    assert.equal(xray.edgeMaterial.disableDepthWrite, true);
    assert.equal(xray.occludedEdgeMaterial?.depthFunction, Constants.GREATER);
    assert.equal(xray.occludedEdgeMaterial?.disableDepthWrite, true);
    assert.ok(Math.abs((xray.occludedEdgeMaterial?.alpha ?? 0) - 0.9 * 0.3) < 1e-6);

    // 2b. xray 且 edgeOpacity = 1.0 时可见边框仍必须关闭深度写入，避免透视层自遮挡叠影
    const xrayOpaqueEdge = buildSlotHighlightOverlay({
      scene: env.scene,
      source: 'local',
      entityId: 'slot-2b',
      coordinate: { row: 1, column: 2, layer: 2 },
      parent,
      localCenter: { x: 1.3, y: 2.2, z: 0 },
      localSize: { x: 1.2, y: 1.4, z: 1.0 },
      style: {
        ...baseStyle,
        occlusionMode: 'xray',
        edgeOpacity: 1.0,
      },
    });
    assert.equal(xrayOpaqueEdge.edgeMaterial.depthFunction, Constants.LEQUAL);
    assert.equal(
      xrayOpaqueEdge.edgeMaterial.disableDepthWrite,
      true,
      'xray 模式下即使 edgeOpacity=1.0 也必须关闭深度写入防止自遮挡叠影',
    );
    assert.equal(xrayOpaqueEdge.occludedEdgeMaterial?.depthFunction, Constants.GREATER);
    assert.equal(xrayOpaqueEdge.occludedEdgeMaterial?.disableDepthWrite, true);
    assert.equal(xray.occludedFillMaterial?.depthFunction, Constants.GREATER);
    assert.equal(xray.occludedFillMaterial?.disableDepthWrite, true);
    assert.ok(Math.abs((xray.occludedFillMaterial?.alpha ?? 0) - 0.2 * 0.3) < 1e-6);
    assert.equal(xray.occludedGlowMaterial?.depthFunction, Constants.GREATER);
    assert.equal(xray.occludedGlowMaterial?.disableDepthWrite, true);
    assert.equal(xray.occludedGlowMaterial?.alphaMode, Constants.ALPHA_ADD);
    assert.ok(
      Math.abs((xray.occludedGlowMaterial?.alpha ?? 0) - computeSlotGlowMaterialAlpha(1.0, 0.3))
        < 1e-6,
    );
    assert.equal(env.scene.effectLayers.length, 0, 'xray 零 RTT 不得新增 EffectLayer');

    // 3. always-on-top（经典兼容）
    const legacy = applySlotInteractionPreset('legacy').highlight;
    const alwaysOnTop = buildSlotHighlightOverlay({
      scene: env.scene,
      source: 'external',
      entityId: 'slot-3',
      coordinate: { row: 1, column: 3, layer: 1 },
      parent,
      localCenter: { x: 2.6, y: 0.7, z: 0 },
      localSize: { x: 1.2, y: 1.4, z: 1.0 },
      style: legacy,
    });
    assert.equal(alwaysOnTop.glowMesh, null, 'legacy 预设关闭光晕不应创建光晕网格');
    assert.equal(alwaysOnTop.meshes.length, 2);
    for (const mesh of alwaysOnTop.meshes) assert.equal(mesh.renderingGroupId, 1);
    assert.equal(alwaysOnTop.edgeMaterial.depthFunction, Constants.ALWAYS);
    assert.equal(alwaysOnTop.fillMaterial?.depthFunction, Constants.ALWAYS);
    assert.equal(env.scene.effectLayers.length, 0);
  } finally {
    env.dispose();
  }
});

test('边/面双色解耦、fillOpacity <= 0.001 省去填充网格、关闭光晕不创建光晕网格', () => {
  const env = createTestScene();
  try {
    const parent = new TransformNode('locatorRoot', env.scene);
    const baseStyle = DEFAULT_SCENE_SLOT_INTERACTION_SETTINGS.highlight;

    const dualColor = buildSlotHighlightOverlay({
      scene: env.scene,
      source: 'local',
      entityId: 'slot-dual',
      coordinate: { row: 1, column: 1, layer: 1 },
      parent,
      localCenter: { x: 0, y: 0.5, z: 0 },
      localSize: { x: 1.0, y: 1.0, z: 1.0 },
      style: {
        ...baseStyle,
        edgeColor: '#ff3366',
        edgeOpacity: 0.85,
        fillColor: '#11cc88',
        fillOpacity: 0.18,
        glowEnabled: true,
        glowColor: '#ffee22',
      },
    });
    assert.ok(dualColor.edgeMaterial.emissiveColor.equals(Color3.FromHexString('#ff3366')));
    assert.ok(dualColor.fillMaterial?.emissiveColor.equals(Color3.FromHexString('#11cc88')));
    assert.ok(dualColor.glowMaterial?.emissiveColor.equals(Color3.FromHexString('#ffee22')));
    assert.ok(Math.abs(dualColor.edgeMaterial.alpha - 0.85) < 1e-6);
    assert.ok(Math.abs((dualColor.fillMaterial?.alpha ?? 0) - 0.18) < 1e-6);

    const noFillNoGlow = buildSlotHighlightOverlay({
      scene: env.scene,
      source: 'local',
      entityId: 'slot-minimal',
      coordinate: { row: 1, column: 1, layer: 1 },
      parent,
      localCenter: { x: 0, y: 0.5, z: 0 },
      localSize: { x: 1.0, y: 1.0, z: 1.0 },
      style: {
        ...baseStyle,
        occlusionMode: 'xray',
        fillOpacity: 0.001,
        glowEnabled: false,
      },
    });
    assert.equal(noFillNoGlow.fillMesh, null);
    assert.equal(noFillNoGlow.fillMaterial, null);
    assert.equal(noFillNoGlow.occludedFillMesh, null);
    assert.equal(noFillNoGlow.glowMesh, null);
    assert.equal(noFillNoGlow.glowMaterial, null);
    assert.equal(noFillNoGlow.occludedGlowMesh, null);
    assert.equal(noFillNoGlow.meshes.length, 2, '仅保留可见边框与透视边框');
  } finally {
    env.dispose();
  }
});

test('SceneLocatorController：实时所见即所得调参、呼吸脉冲 observer 挂载/卸载、入场隐藏、external 线框统一隐藏与无泄漏销毁', () => {
  const env = createTestScene();
  try {
    const harness = createLocatorControllerHarness(env.scene, { telemetryPreviewActive: true });
    const hostId = 'shelf-1';
    const locatorId = 'slot-built-in';
    const entity = createTestLocatorEntity(locatorId, hostId);
    harness.syncedEntities.set(locatorId, entity);
    harness.entityStates.set(hostId, { visible: true, locked: false });
    harness.entityStates.set(locatorId, { visible: true, locked: false });

    harness.controller.syncLocatorEntity(entity as never, false);
    const locator = harness.controller.locators.get(locatorId)!;
    assert.ok(locator);

    const baseBeforeRenderObservers = countActiveObservers(env.scene.onBeforeRenderObservable);

    // 1. 激活 local 与 external 两个独立 overlay（默认 pulseEnabled = false，不注册 observer）
    harness.selection.localSlotHighlight = {
      entityId: locatorId,
      coordinate: { row: 1, column: 1, layer: 1 },
    };
    harness.selection.externalSlotHighlight = {
      entityId: locatorId,
      coordinate: { row: 1, column: 2, layer: 1 },
    };
    harness.controller.refreshSlotHighlightOverlay('local');
    harness.controller.refreshSlotHighlightOverlay('external');

    const initialLocal = harness.selection.localSlotHighlightOverlay!;
    const initialExternal = harness.selection.externalSlotHighlightOverlay!;
    assert.ok(initialLocal && initialExternal);
    assert.notEqual(initialLocal.edgeMaterial, initialExternal.edgeMaterial, 'local/external 材质必须隔离');
    assert.notEqual(initialLocal.edgeMesh, initialExternal.edgeMesh, 'local/external 网格必须隔离');
    assert.equal(
      countActiveObservers(env.scene.onBeforeRenderObservable),
      baseBeforeRenderObservers,
      'pulseEnabled=false 时不得注册每帧 observer',
    );
    assert.equal(env.scene.onBeforeRenderObservable.hasObservers(), false);

    // 2. 仅调整 focus 参数时不重建 overlay（引用保持不变），且 getSlotInteractionSettings 立即返回最新独立副本
    const focusOnlyChanged = resolveSceneSlotInteractionSettings({
      ...DEFAULT_SCENE_SLOT_INTERACTION_SETTINGS,
      focus: { ...DEFAULT_SCENE_SLOT_INTERACTION_SETTINGS.focus, pitchDegrees: 35 },
    });
    harness.controller.setSlotInteractionSettings(focusOnlyChanged);
    assert.equal(harness.selection.localSlotHighlightOverlay, initialLocal);
    assert.equal(harness.selection.externalSlotHighlightOverlay, initialExternal);
    const snapshotAfterFocusUpdate = harness.controller.getSlotInteractionSettings();
    assert.equal(snapshotAfterFocusUpdate.focus.pitchDegrees, 35);
    snapshotAfterFocusUpdate.focus.pitchDegrees = 80;
    assert.equal(
      harness.controller.getSlotInteractionSettings().focus.pitchDegrees,
      35,
      'getSlotInteractionSettings 必须返回独立副本，避免外部修改污染内部状态',
    );

    // 3. 实时修改 highlight（切换 xray + 开启 pulseEnabled），两者立刻重建并只挂 1 个共享脉冲 observer
    const xrayPulseSettings = resolveSceneSlotInteractionSettings({
      ...DEFAULT_SCENE_SLOT_INTERACTION_SETTINGS,
      preset: 'custom',
      highlight: {
        ...DEFAULT_SCENE_SLOT_INTERACTION_SETTINGS.highlight,
        occlusionMode: 'xray',
        occludedOpacity: 0.28,
        edgeColor: '#22ffaa',
        pulseEnabled: true,
        pulseSpeed: 2.0,
      },
    });
    harness.controller.setSlotInteractionSettings(xrayPulseSettings);
    const updatedLocal = harness.selection.localSlotHighlightOverlay!;
    const updatedExternal = harness.selection.externalSlotHighlightOverlay!;
    assert.notEqual(updatedLocal, initialLocal);
    assert.notEqual(updatedExternal, initialExternal);
    assert.equal(initialLocal.edgeMesh.isDisposed(), true, '旧 overlay 网格必须彻底释放');
    assert.ok(updatedLocal.edgeMaterial.emissiveColor.equals(Color3.FromHexString('#22ffaa')));
    assert.equal(updatedLocal.meshes.length, 6);
    assert.equal(
      countActiveObservers(env.scene.onBeforeRenderObservable),
      baseBeforeRenderObservers + 1,
      '多个激活 overlay 共享唯一 1 个脉冲 observer',
    );

    // 验证脉冲调制数值变化
    const beforeGlowAlpha = updatedLocal.glowMaterial!.alpha;
    applySlotHighlightOverlayPulse(updatedLocal, 2.0, 0.125);
    assert.notEqual(updatedLocal.glowMaterial!.alpha, beforeGlowAlpha);
    env.scene.onBeforeRenderObservable.notifyObservers(env.scene);

    // 4. 入场隐藏 setModelEntranceHidden 必须覆盖全部新结构网格（边/面/光晕/xray 透视层）
    const savedMasks = updatedLocal.meshes.map((mesh) => mesh.layerMask);
    harness.controller.setModelEntranceHidden(true);
    for (const mesh of updatedLocal.meshes) assert.equal(mesh.layerMask, 0);
    for (const mesh of updatedExternal.meshes) assert.equal(mesh.layerMask, 0);
    harness.controller.setModelEntranceHidden(false);
    updatedLocal.meshes.forEach((mesh, index) => assert.equal(mesh.layerMask, savedMasks[index]));

    // 5. 统一 externalSlotHighlight 与 localSlotHighlight 隐藏整排内置货格本体线框
    harness.selection.localSlotHighlight = null;
    harness.controller.disposeSlotHighlightOverlay('local');
    // 仍有 external 激活，observer 保持 1 个
    assert.equal(
      countActiveObservers(env.scene.onBeforeRenderObservable),
      baseBeforeRenderObservers + 1,
    );
    harness.controller.refreshLocatorPresentation(locatorId);
    assert.equal(locator.root.isEnabled(), true, 'external 单格高亮应启用 root 承载 overlay');
    assert.equal(locator.fillMesh.isVisible, false, 'external 单格高亮应隐藏整排本体填充');
    assert.equal(locator.edgeLines.isVisible, false, 'external 单格高亮应隐藏整排本体边线');
    assert.equal(locator.columnLabelsRoot.isVisible, false);

    // 6. 关闭 pulseEnabled 立刻卸载 observer
    harness.controller.setSlotInteractionSettings({
      ...xrayPulseSettings,
      highlight: { ...xrayPulseSettings.highlight, pulseEnabled: false },
    });
    assert.equal(
      countActiveObservers(env.scene.onBeforeRenderObservable),
      baseBeforeRenderObservers,
      '关闭 pulseEnabled 必须立刻卸载 observer',
    );
    assert.equal(env.scene.onBeforeRenderObservable.hasObservers(), false);
    const externalAlphaAfterStop = harness.selection.externalSlotHighlightOverlay!.glowMaterial!.alpha;
    env.scene.onBeforeRenderObservable.notifyObservers(env.scene);
    assert.equal(
      harness.selection.externalSlotHighlightOverlay!.glowMaterial!.alpha,
      externalAlphaAfterStop,
      '卸载脉冲 observer 后再触发帧回调不应改动材质透明度',
    );

    // 重新开启 pulse 后清空全部 overlay 也必须立刻卸载 observer
    harness.controller.setSlotInteractionSettings(xrayPulseSettings);
    assert.equal(
      countActiveObservers(env.scene.onBeforeRenderObservable),
      baseBeforeRenderObservers + 1,
    );
    const meshesBeforeClear = [...harness.selection.externalSlotHighlightOverlay!.meshes];
    harness.selection.externalSlotHighlight = null;
    harness.controller.disposeSlotHighlightOverlay('external');
    assert.equal(
      countActiveObservers(env.scene.onBeforeRenderObservable),
      baseBeforeRenderObservers,
    );
    assert.equal(env.scene.onBeforeRenderObservable.hasObservers(), false);
    for (const mesh of meshesBeforeClear) assert.equal(mesh.isDisposed(), true);

    // 7. 反复切换后 dispose 不残留任何 observer 或未释放节点
    harness.selection.localSlotHighlight = {
      entityId: locatorId,
      coordinate: { row: 1, column: 3, layer: 2 },
    };
    harness.controller.refreshSlotHighlightOverlay('local');
    assert.equal(
      countActiveObservers(env.scene.onBeforeRenderObservable),
      baseBeforeRenderObservers + 1,
    );
    harness.controller.dispose();
    assert.equal(
      countActiveObservers(env.scene.onBeforeRenderObservable),
      baseBeforeRenderObservers,
      'controller.dispose 必须彻底清理脉冲 observer',
    );
    assert.equal(env.scene.onBeforeRenderObservable.hasObservers(), false);
    assert.equal(env.scene.effectLayers.length, 0);
  } finally {
    env.dispose();
  }
});
