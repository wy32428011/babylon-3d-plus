import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import { pathToFileURL } from 'node:url';
import { build } from 'vite';

// 使用轻量 Vite SSR 预打包被测模块图，确保同时兼容 node --experimental-strip-types 与 Vite Bundler 模块解析。
const temporaryDir = await mkdtemp(path.join(os.tmpdir(), 'opt-param-agent-test-'));
after(() => rm(temporaryDir, { recursive: true, force: true }));

const ssrEntries = [
  'src/editor/agent/diagnostics/index.ts',
  'src/editor/agent/parametric/index.ts',
  'src/editor/model/SceneDocument.ts',
  'src/editor/commands/CommandHistory.ts',
  'src/editor/model/modelGenerator.ts',
  'src/editor/model/modelParameters.ts',
];

const entryFile = path.join(temporaryDir, 'entry.ts');
await writeFile(
  entryFile,
  ssrEntries
    .map(
      (entry, index) =>
        `export * as mod${index} from ${JSON.stringify(path.resolve(entry).replace(/\\/g, '/'))};`,
    )
    .join('\n'),
);

await build({
  configFile: false,
  logLevel: 'error',
  ssr: { noExternal: true },
  build: {
    ssr: entryFile,
    outDir: path.join(temporaryDir, 'out'),
    minify: false,
    rollupOptions: { output: { entryFileNames: 'bundle.mjs' } },
  },
}).catch(async (error) => {
  await rm(temporaryDir, { recursive: true, force: true });
  throw error;
});

const bundle = await import(pathToFileURL(path.join(temporaryDir, 'out/bundle.mjs')).href);

const diagnostics = bundle.mod0 as typeof import('../../src/editor/agent/diagnostics/index.ts');
const parametric = bundle.mod1 as typeof import('../../src/editor/agent/parametric/index.ts');
const sceneDocMod = bundle.mod2 as typeof import('../../src/editor/model/SceneDocument.ts');
const historyMod = bundle.mod3 as typeof import('../../src/editor/commands/CommandHistory.ts');
const generatorMod = bundle.mod4 as typeof import('../../src/editor/model/modelGenerator.ts');
const modelParamsMod = bundle.mod5 as typeof import('../../src/editor/model/modelParameters.ts');

import type { AuthoringProject } from '../../src/editor/authoring/types.ts';
import type { ModelParameterConfig } from '../../src/editor/model/modelParameters.ts';

const {
  auditModelOptimization,
  previewModelOptimizationAction,
  applyModelOptimizationAction,
  auditSceneOptimization,
  previewSceneOptimizationAction,
  applySceneOptimizationAction,
  MODEL_OPTIMIZATION_TOOL_DEFINITIONS,
  SCENE_OPTIMIZATION_TOOL_DEFINITIONS,
} = diagnostics;

const {
  WORKBENCH_TARGET_ENTITY_ID,
  inspectParametricTargets,
  previewParametricAdjustments,
  applyParametricAdjustments,
  registerParametricWorkbenchSessionHook,
  getRegisteredParametricWorkbenchSessionHook,
  PARAMETRIC_ADJUSTMENT_TOOL_DEFINITIONS,
} = parametric;

const {
  createEmptySceneDocument,
  createLightEntity,
  createLocatorEntity,
  createModelEntity,
  createModelGeneratorEntity,
  createPaintingLineGeneratorEntity,
  createPoiEffectEntity,
  createDeviceSpawnerEntity,
} = sceneDocMod;

const { createCommandHistory, undoCommand, redoCommand } = historyMod;
const { sanitizeModelGeneratorTarget } = generatorMod;
const { normalizeModelParameterConfig } = modelParamsMod;

function createShelfParameterConfig(): ModelParameterConfig {
  const config = normalizeModelParameterConfig({
    schema: 'babylon-editor.model-parameters',
    version: 1,
    parameters: [
      {
        key: 'length',
        label: '货架总长',
        type: 'number',
        unit: 'm',
        defaultValue: 2.4,
        min: 0.5,
        max: 30,
        step: 0.1,
      },
      {
        key: 'height',
        label: '货架总高',
        type: 'number',
        unit: 'm',
        defaultValue: 4.0,
        min: 1.0,
        max: 20,
        step: 0.1,
      },
      {
        key: 'columnCount',
        label: '货位列数',
        type: 'number',
        defaultValue: 4,
        min: 1,
        max: 50,
        step: 1,
      },
      {
        key: 'layerCount',
        label: '货位层数',
        type: 'number',
        defaultValue: 3,
        min: 1,
        max: 20,
        step: 1,
      },
      {
        key: 'enableBuiltInSlots',
        label: '启用内置货格',
        type: 'boolean',
        defaultValue: false,
      },
      {
        key: 'frameColor',
        label: '立柱颜色',
        type: 'color',
        defaultValue: '#1f6feb',
      },
      {
        key: 'beamStyle',
        label: '横梁规格',
        type: 'enum',
        defaultValue: 'standard',
        options: [
          { value: 'standard', label: '标准横梁' },
          { value: 'heavy', label: '重载横梁' },
        ],
      },
      {
        key: 'offsetVec',
        label: '局部偏移',
        type: 'vector3',
        unit: 'm',
        defaultValue: { x: 0, y: 0, z: 0 },
        min: -10,
        max: 10,
      },
      {
        key: 'labelTexture',
        label: '铭牌贴图',
        type: 'texture',
        defaultValue: 'textures/plate-default.png',
        allowedExtensions: ['.png', '.webp'],
      },
      {
        key: 'zoneTag',
        label: '库区编码',
        type: 'string',
        defaultValue: 'A-01',
      },
    ],
    bindings: [],
  });
  assert.ok(config, '测试货架参数配置必须通过正式 normalizeModelParameterConfig');
  return config;
}

test('工具元数据注册完整且权限分级（L0/L1/L2）与功能码严格匹配', () => {
  assert.equal(MODEL_OPTIMIZATION_TOOL_DEFINITIONS.length, 3);
  assert.equal(SCENE_OPTIMIZATION_TOOL_DEFINITIONS.length, 3);
  assert.equal(PARAMETRIC_ADJUSTMENT_TOOL_DEFINITIONS.length, 3);

  for (const def of [
    ...MODEL_OPTIMIZATION_TOOL_DEFINITIONS,
    ...SCENE_OPTIMIZATION_TOOL_DEFINITIONS,
    ...PARAMETRIC_ADJUSTMENT_TOOL_DEFINITIONS,
  ]) {
    assert.equal(def.executesIn, 'renderer');
    if (def.riskTier === 'L2') {
      assert.ok(
        def.requiredFeatures.includes('agent.tools.write'),
        `L2 写工具 ${def.name} 必须要求 agent.tools.write 授权`,
      );
    }
  }
});

test('模型优化方案诊断：识别高密小模型、SubMesh拆分、非KTX2大图、ThinInstance规则及单位缩放异常，且绝不伪造健康分', () => {
  const scene = createEmptySceneDocument('模型优化诊断测试场景');
  const shelfConfig = createShelfParameterConfig();

  // 4 台使用已认证参数化脚本 shelf.model.ts + shelf.glb 的货架（满足 editModeModelThinInstances 合批条件）
  const verifiedShelves = Array.from({ length: 4 }, (_, idx) => {
    const entity = createModelEntity(
      'Assets/Models/Shelf/shelf.glb',
      'editor-asset://local/Assets/Models/Shelf/shelf.glb',
      `横梁货架_${idx + 1}`,
      { lengthUnit: 'meter', unitScaleToMeters: 1 },
      { x: idx * 3, y: 0, z: 0 },
      shelfConfig,
      [
        {
          name: 'shelf.model.ts',
          path: 'Assets/Models/Shelf/shelf.model.ts',
          sourceUrl: 'editor-asset://local/Assets/Models/Shelf/shelf.model.ts',
        },
      ],
    );
    scene.entities[entity.id] = entity;
    scene.entityIds.push(entity.id);
    return entity;
  });

  // 2 台带未认证外置脚本 + dataDriven.motion 的动态设备（按真实规则不可自动 ThinInstance）
  for (let i = 0; i < 2; i += 1) {
    const stacker = createModelEntity(
      'Assets/Models/Stacker/stacker.glb',
      'editor-asset://local/Assets/Models/Stacker/stacker.glb',
      `堆垛机_${i + 1}`,
      { lengthUnit: 'meter', unitScaleToMeters: 1 },
      { x: i * 6, y: 0, z: 10 },
      undefined,
      [
        {
          name: 'custom-stacker.model.ts',
          path: 'Assets/Models/Stacker/custom-stacker.model.ts',
          sourceUrl: 'editor-asset://local/Assets/Models/Stacker/custom-stacker.model.ts',
        },
      ],
      undefined,
      undefined,
      'DDJ',
      undefined,
      { device: { devType: 'stacker' }, motion: true, fixedNodes: [] },
    );
    scene.entities[stacker.id] = stacker;
    scene.entityIds.push(stacker.id);
  }

  // 1 台存在典型 mm/m 缩放错配 + 高面数 + 非 KTX2 4K 贴图 + 轴心偏移的精雕模型
  const heavyMotor = createModelEntity(
    'Assets/Models/Motor/motor.glb',
    'editor-asset://local/Assets/Models/Motor/motor.glb',
    '精雕伺服电机',
    { lengthUnit: 'meter', unitScaleToMeters: 1 },
    { x: 5, y: 0, z: -4 },
  );
  heavyMotor.components.transform.scale = { x: 0.001, y: 0.001, z: 0.001 };
  scene.entities[heavyMotor.id] = heavyMotor;
  scene.entityIds.push(heavyMotor.id);

  const audit = auditModelOptimization({
    scene,
    scope: 'scene',
    runtimeTelemetry: {
      entities: {
        [heavyMotor.id]: {
          vertexCount: 165_000,
          triangleCount: 120_000,
          subMeshCount: 52,
          materialCount: 26,
          duplicateMaterialCount: 4,
          textures: [
            {
              name: 'motor_albedo.png',
              url: 'editor-asset://local/Assets/Models/Motor/motor_albedo.png',
              width: 4096,
              height: 4096,
              format: 'png',
              isKtx2: false,
            },
          ],
          worldBounds: {
            min: { x: 18, y: 0, z: -4.2 },
            max: { x: 18.3, y: 0.3, z: -3.9 },
            size: { x: 0.3, y: 0.3, z: 0.3 },
            center: { x: 18.15, y: 0.15, z: -4.05 },
          },
        },
      },
    },
  });

  const { card } = audit;
  assert.equal(card.cardType, 'model_optimization_report');
  assert.equal(card.auditedModelCount, 7);

  // 红线核验：绝不能存在任何虚假健康分字段
  const rawRecord = card as unknown as Record<string, unknown>;
  assert.equal('healthScore' in rawRecord, false);
  assert.equal('score' in rawRecord, false);
  assert.doesNotMatch(JSON.stringify(card), /健康分|healthScore/i);

  // 指标核验：4 台认证货架中 1 台为源、3 台为可合批候选；两组重复资产（货架 + 堆垛机）；1 个单位错配
  assert.equal(card.metrics.duplicateAssetGroups, 2);
  assert.equal(card.metrics.thinInstanceCandidates, 3);
  assert.equal(card.metrics.unitScaleAnomalies, 1);
  assert.equal(card.metrics.totalTriangles, 120_000);
  assert.ok((card.metrics.estimatedVramReductionMb ?? 0) > 40, '4K 未压缩 PNG 转 KTX2 应计算出显著显存节省');
  assert.ok((card.metrics.estimatedDrawCallReduction ?? 0) >= 3);

  // 验证发现列表按严重级别降序排列（high 在最前）
  const severities = card.findings.map((f) => f.severity);
  const rank = { high: 0, medium: 1, low: 2, info: 3 };
  for (let i = 1; i < severities.length; i += 1) {
    assert.ok(rank[severities[i]] >= rank[severities[i - 1]], 'findings 必须按严重度排序');
  }

  // 验证同时检出了高密网格、SubMesh 拆分、KTX2 压缩、单位错配、轴心偏移、可合批货架与受限堆垛机
  assert.ok(card.findings.some((f) => f.id === `poly_density_${heavyMotor.id}`));
  assert.ok(card.findings.some((f) => f.id === `submesh_material_${heavyMotor.id}`));
  assert.ok(card.findings.some((f) => f.id === `texture_ktx2_${heavyMotor.id}`));
  assert.ok(card.findings.some((f) => f.id === `scale_unit_mismatch_${heavyMotor.id}`));
  assert.ok(card.findings.some((f) => f.id === `pivot_offset_${heavyMotor.id}`));
  assert.ok(card.findings.some((f) => f.id.startsWith('thin_ineligible_')));

  // 验证 L1 预览零修改 + L2 执行与单步 Undo/Redo 保真（单位缩放等价归一）
  const history0 = createCommandHistory();
  const scalePreview = previewModelOptimizationAction(scene, {
    actionKind: 'normalize_unit_scale',
  });
  assert.equal(scalePreview.valid, true);
  assert.deepEqual(
    scene.entities[heavyMotor.id].components.transform.scale,
    { x: 0.001, y: 0.001, z: 0.001 },
    'L1 预览绝不能改动原 SceneDocument',
  );

  const scaleApplied = applyModelOptimizationAction(scene, history0, {
    actionKind: 'normalize_unit_scale',
  });
  assert.equal(scaleApplied.history.undoStack.length, 1);
  const fixedMotor = scaleApplied.scene.entities[heavyMotor.id];
  assert.equal(fixedMotor.components.modelAsset?.lengthUnit, 'millimeter');
  assert.equal(fixedMotor.components.modelAsset?.unitScaleToMeters, 0.001);
  assert.deepEqual(fixedMotor.components.transform.scale, { x: 1, y: 1, z: 1 });

  const scaleUndone = undoCommand(scaleApplied.scene, scaleApplied.history);
  assert.equal(scaleUndone.scene.entities[heavyMotor.id].components.modelAsset?.lengthUnit, 'meter');
  assert.deepEqual(scaleUndone.scene.entities[heavyMotor.id].components.transform.scale, {
    x: 0.001,
    y: 0.001,
    z: 0.001,
  });

  // 验证 ThinInstance 合批归一与顶层重复模型归组的 Undo / Redo 确定性
  const thinApplied = applyModelOptimizationAction(scene, history0, {
    actionKind: 'normalize_thin_instances',
  });
  const linkedCount = verifiedShelves.filter(
    (s) => Boolean(thinApplied.scene.entities[s.id].components.modelArrayInstance?.sourceEntityId),
  ).length;
  assert.equal(linkedCount, 3);

  const groupApplied = applyModelOptimizationAction(
    thinApplied.scene,
    thinApplied.history,
    {
      actionKind: 'group_duplicate_models',
      targetEntityIds: verifiedShelves.map((s) => s.id),
      folderName: 'A区货架组',
    },
  );
  const createdFolderId = groupApplied.scene.entities[verifiedShelves[0].id].parentId;
  assert.ok(createdFolderId && groupApplied.scene.entities[createdFolderId]?.isFolder);

  const groupUndone = undoCommand(groupApplied.scene, groupApplied.history);
  assert.equal(groupUndone.scene.entities[createdFolderId!], undefined);
  assert.equal(groupUndone.scene.entities[verifiedShelves[0].id].parentId, null);

  const groupRedone = redoCommand(groupUndone.scene, groupUndone.history);
  assert.equal(
    groupRedone.scene.entities[verifiedShelves[0].id].parentId,
    createdFolderId,
    'Redo 恢复新建文件夹必须保持确定性的相同文件夹实体 ID',
  );
});

test('场景优化方案诊断：精确核算多光源阴影预算、烘焙昼夜冲突、仓储实时光影方案及单步可撤销补丁（严守实验开关红线）', () => {
  const scene = createEmptySceneDocument('高动态仓储场景优化测试');

  // 配置高开销初始光影：quality (2048² 3级联) + bake.enabled=true (无结果) + allowDayNightCycle=true + Bloom MSAA + 高 SSAO2 + 16000m 视距
  scene.sceneSettings = {
    ...scene.sceneSettings,
    lighting: {
      ...scene.sceneSettings.lighting,
      allowDayNightCycle: true,
      shadows: {
        ...scene.sceneSettings.lighting.shadows,
        enabled: true,
        quality: 'quality',
        distanceMeters: 450,
      },
      bake: {
        ...scene.sceneSettings.lighting.bake,
        enabled: true,
      },
      result: null,
    },
    appearance: {
      ...scene.sceneSettings.appearance,
      bloomEnabled: true,
      bloomMsaaEnabled: true,
      ssaoMode: 'high',
    },
    camera: {
      ...scene.sceneSettings.camera,
      viewDistance: 16000,
    },
  };

  // 添加 6 盏点光源（每盏在 quality 下有 6 * 2048² = 25.16M 阴影贴图像素）+ 1 盏半球光（不投射阴影）
  for (let i = 0; i < 6; i += 1) {
    const pt = createLightEntity('point', { x: i * 5, y: 6, z: 0 });
    scene.entities[pt.id] = pt;
    scene.entityIds.push(pt.id);
  }
  const hemi = createLightEntity('hemispheric', { x: 0, y: 10, z: 0 });
  scene.entities[hemi.id] = hemi;
  scene.entityIds.push(hemi.id);

  // 添加动态仓储设备产生器 + 2 个定位线框 + 昼夜切换特效 + 3 个 IFrame 内嵌大屏
  const spawner = createDeviceSpawnerEntity({ x: 0, y: 0, z: 0 });
  scene.entities[spawner.id] = spawner;
  scene.entityIds.push(spawner.id);

  for (let i = 0; i < 2; i += 1) {
    const loc = createLocatorEntity({ x: i * 4, y: 0, z: 4 });
    scene.entities[loc.id] = loc;
    scene.entityIds.push(loc.id);
  }

  const dayNight = createPoiEffectEntity('day-night', { x: 0, y: 0, z: 0 });
  scene.entities[dayNight.id] = dayNight;
  scene.entityIds.push(dayNight.id);

  for (let i = 0; i < 3; i += 1) {
    const screenEntity = createModelEntity(
      'Assets/Models/Screen/panel.glb',
      'editor-asset://local/Assets/Models/Screen/panel.glb',
      `车间看板_${i + 1}`,
    );
    screenEntity.components.dataPlatformScreen = {
      projectId: '1001',
      screenId: `200${i}`,
      screenUrl: `http://127.0.0.1:8000/#/bigscreen-designer/published/200${i}`,
      renderMode: 'iframe',
      widthMeters: 4,
      heightMeters: 2.25,
    };
    scene.entities[screenEntity.id] = screenEntity;
    scene.entityIds.push(screenEntity.id);
  }

  const { card } = auditSceneOptimization({
    scene,
    runtimeTelemetry: {
      fps: 22.4,
      drawCalls: 2480,
      activeMeshes: 1920,
    },
  });

  assert.equal(card.cardType, 'scene_optimization_report');
  // 1 盏统一主光(3级联 * 2048²) + 6 盏点光源(6 * 6面 * 2048²) = 39 * 4,194,304 = 163,577,856 px；半球光不计入投影灯
  assert.equal(card.metrics.shadowCastingLights, 7);
  assert.equal(card.metrics.totalShadowMapBudgetPx, 39 * 2048 * 2048);
  assert.equal(card.metrics.fps, 22.4);
  assert.equal(card.metrics.drawCalls, 2480);

  assert.ok(card.findings.some((f) => f.id === 'runtime_low_fps'));
  assert.ok(card.findings.some((f) => f.id === 'excess_dynamic_lights'));
  assert.ok(card.findings.some((f) => f.id === 'shadow_map_budget_overrun'));
  assert.ok(card.findings.some((f) => f.id === 'bake_day_night_conflict'));
  assert.ok(card.findings.some((f) => f.id === 'bake_missing_or_expired'));
  assert.ok(card.findings.some((f) => f.id === 'postprocess_and_clip_plane'));
  assert.ok(card.findings.some((f) => f.id === 'excess_iframe_screens'));

  // 先验证 L1 预览零修改，再应用智慧仓储实时光影动作 + 后处理视距收敛动作，验证零实验标志污染及单步撤销
  const warehousePreview = previewSceneOptimizationAction(scene, {
    actionKind: 'switch_to_warehouse_realtime_lighting',
    skipSmallCastersMeters: 0.8,
  });
  assert.equal(warehousePreview.valid, true);
  assert.equal(
    scene.sceneSettings.lighting.bake.enabled,
    true,
    'L1 场景优化预览绝不能改动原 SceneDocument',
  );

  const h0 = createCommandHistory();
  const appliedWarehouse = applySceneOptimizationAction(scene, h0, {
    actionKind: 'switch_to_warehouse_realtime_lighting',
    skipSmallCastersMeters: 0.8,
  });
  assert.equal(appliedWarehouse.preview.valid, true);
  assert.equal(appliedWarehouse.scene.sceneSettings.lighting.bake.enabled, false);
  assert.equal(
    appliedWarehouse.scene.sceneSettings.lighting.shadows.skipGeneratedCargoCasters,
    true,
  );
  assert.equal(
    appliedWarehouse.scene.sceneSettings.lighting.shadows.skipSmallCastersMeters,
    0.8,
  );

  // 硬红线核验：绝不能把默认关闭的运行时实验开关写入 SceneDocument
  const serializedSettings = JSON.stringify(appliedWarehouse.scene.sceneSettings);
  assert.doesNotMatch(
    serializedSettings,
    /readonlyGeometrySharing|sparseMatrixUploads|lightingGiBatching|preparationClassification/,
  );

  const undoneWarehouse = undoCommand(appliedWarehouse.scene, appliedWarehouse.history);
  assert.equal(undoneWarehouse.scene.sceneSettings.lighting.bake.enabled, true);
  assert.equal(
    undoneWarehouse.scene.sceneSettings.lighting.shadows.skipGeneratedCargoCasters,
    undefined,
  );

  const appliedPost = applySceneOptimizationAction(scene, h0, {
    actionKind: 'trim_postprocess_and_view_distance',
    targetViewDistanceMeters: 4000,
  });
  assert.equal(appliedPost.scene.sceneSettings.appearance.bloomMsaaEnabled, false);
  assert.equal(appliedPost.scene.sceneSettings.appearance.ssaoMode, 'balanced');
  assert.equal(appliedPost.scene.sceneSettings.camera.viewDistance, 4000);

  const undonePost = undoCommand(appliedPost.scene, appliedPost.history);
  assert.equal(undonePost.scene.sceneSettings.appearance.bloomMsaaEnabled, true);
  assert.equal(undonePost.scene.sceneSettings.appearance.ssaoMode, 'high');
  assert.equal(undonePost.scene.sceneSettings.camera.viewDistance, 16000);
});

test('参数化调整引擎：支持场景模型 + 模型生成器 + 涂装线产生器，精确执行 mm/cm -> m 换算、越界拦截、内置货格派生及原子 Undo/Redo', () => {
  const scene = createEmptySceneDocument('参数化引擎全链路测试');
  const shelfConfig = createShelfParameterConfig();

  const shelf = createModelEntity(
    'Assets/Models/Shelf/shelf.glb',
    'editor-asset://local/Assets/Models/Shelf/shelf.glb',
    '一号巷道货架',
    { lengthUnit: 'meter', unitScaleToMeters: 1 },
    { x: 0, y: 0, z: 0 },
    shelfConfig,
    undefined,
    undefined,
    undefined,
    'RACK',
    undefined,
    undefined,
    {
      enabledParam: 'enableBuiltInSlots',
      dimensionMapping: {
        columns: 'columnCount',
        layers: 'layerCount',
        length: 'length',
        height: 'height',
      },
      columnDirection: '+x',
    },
  );
  scene.entities[shelf.id] = shelf;
  scene.entityIds.push(shelf.id);
  scene.selectedEntityId = shelf.id;

  // 创建绑定了参数化货箱模板的 ModelGenerator
  const cargoGen = createModelGeneratorEntity({ x: 2, y: 0, z: 0 });
  const boxConfig = normalizeModelParameterConfig({
    schema: 'babylon-editor.model-parameters',
    version: 1,
    parameters: [
      {
        key: 'boxWidth',
        label: '料箱宽度',
        type: 'number',
        unit: 'm',
        defaultValue: 0.6,
        min: 0.2,
        max: 2.5,
      },
    ],
    bindings: [],
  })!;
  cargoGen.components.modelGenerator!.defaultTarget = sanitizeModelGeneratorTarget({
    kind: 'model',
    assetId: 'box_asset_1',
    displayName: '标准料箱',
    modelAsset: {
      sourcePath: 'Assets/Models/Box/box.glb',
      sourceUrl: 'editor-asset://local/Assets/Models/Box/box.glb',
      lengthUnit: 'meter',
      unitScaleToMeters: 1,
      parameterConfig: boxConfig,
      parameterValues: { boxWidth: 0.6 },
    },
  });
  scene.entities[cargoGen.id] = cargoGen;
  scene.entityIds.push(cargoGen.id);

  // 创建涂装线产生器
  const paintingGen = createPaintingLineGeneratorEntity({ x: 10, y: 0, z: 0 });
  scene.entities[paintingGen.id] = paintingGen;
  scene.entityIds.push(paintingGen.id);

  // 1. L0 检视测试
  const inspected = inspectParametricTargets({ scene, scope: 'scene' });
  assert.equal(inspected.totalTargets, 3);
  assert.ok(inspected.targets.some((t) => t.targetKind === 'scene_model_entity'));
  assert.ok(inspected.targets.some((t) => t.targetKind === 'scene_model_generator'));
  assert.ok(inspected.targets.some((t) => t.targetKind === 'scene_painting_line_generator'));

  // 2. L1 异常与越界校验测试（零副作用）
  const invalidPreview = previewParametricAdjustments({
    scene,
    requests: [
      { entityId: shelf.id, parameterKey: 'height', value: '99000mm' }, // 99m > max 20m
      { entityId: shelf.id, parameterKey: 'beamStyle', value: 'non_existent' }, // 非法枚举
      { entityId: shelf.id, parameterKey: 'labelTexture', value: '../escape/hack.png' }, // 非法贴图路径穿越
      { entityId: shelf.id, parameterKey: 'columnCount', value: '4500mm' }, // 非长度列数拒绝长度单位换算
    ],
  });
  assert.equal(invalidPreview.card.valid, false);
  assert.equal(invalidPreview.frozenBatch, null);
  assert.equal(invalidPreview.card.changes.every((c) => c.valid === false), true);
  assert.equal(
    scene.entities[shelf.id].components.modelAsset?.parameterValues?.height,
    4.0,
    '校验失败绝不改动原场景',
  );

  // 3. L1 合法多实体批量预览（含 "4500mm" -> 4.5、"450厘米" -> 4.5、Vector3 混合单位、中文枚举标签、内置货格开启）
  const validPreview = previewParametricAdjustments({
    scene,
    requests: [
      { entityId: shelf.id, parameterKey: 'length', value: '4500mm' },
      { entityId: shelf.id, parameterKey: '货架总高', value: '450厘米' },
      { entityId: shelf.id, parameterKey: 'columnCount', value: 8 },
      { entityId: shelf.id, parameterKey: 'layerCount', value: 5 },
      { entityId: shelf.id, parameterKey: 'enableBuiltInSlots', value: true },
      { entityId: shelf.id, parameterKey: 'frameColor', value: '#247BAB' },
      { entityId: shelf.id, parameterKey: 'beamStyle', value: '重载横梁' },
      {
        entityId: shelf.id,
        parameterKey: 'offsetVec',
        value: { x: '1200mm', y: '50厘米', z: -0.5 },
      },
      { entityId: shelf.id, parameterKey: 'labelTexture', value: 'textures/plate-heavy.webp' },
      { entityId: cargoGen.id, parameterKey: 'defaultTarget.boxWidth', value: '800mm' },
      {
        entityId: paintingGen.id,
        parameterKey: 'route.straightLengthMeters',
        value: '18500mm',
      },
    ],
  });

  assert.equal(validPreview.card.valid, true);
  assert.ok(validPreview.frozenBatch);
  const lengthChange = validPreview.card.changes.find((c) => c.parameterKey === 'length')!;
  assert.equal(lengthChange.oldValue, 2.4);
  assert.equal(lengthChange.newValue, 4.5);
  assert.equal(lengthChange.convertedFromUnit, 'mm');

  const heightChange = validPreview.card.changes.find((c) => c.parameterKey === 'height')!;
  assert.equal(heightChange.oldValue, 4.0);
  assert.equal(heightChange.newValue, 4.5);
  assert.equal(heightChange.convertedFromUnit, 'cm');

  const vecChange = validPreview.card.changes.find((c) => c.parameterKey === 'offsetVec')!;
  assert.deepEqual(vecChange.newValue, { x: 1.2, y: 0.5, z: -0.5 });

  // L1 后原场景依旧零修改
  assert.equal(scene.entities[shelf.id].components.modelAsset?.parameterValues?.length, 2.4);

  // 4. L2 原子批量提交 -> 单条 CommandHistory + 内置货格自动生成对账 + 完整 Undo / Redo 保真
  const history = createCommandHistory();
  const applied = applyParametricAdjustments({
    scene,
    history,
    frozenBatch: validPreview.frozenBatch,
  });

  assert.equal(applied.ok, true);
  assert.equal(
    applied.history.undoStack.length,
    1,
    '跨 3 个实体的 11 项参数修改及货格派生必须合并为单条撤销历史',
  );

  const updatedShelfValues =
    applied.scene.entities[shelf.id].components.modelAsset!.parameterValues!;
  assert.equal(updatedShelfValues.length, 4.5);
  assert.equal(updatedShelfValues.height, 4.5);
  assert.equal(updatedShelfValues.columnCount, 8);
  assert.equal(updatedShelfValues.layerCount, 5);
  assert.equal(updatedShelfValues.enableBuiltInSlots, true);
  assert.equal(updatedShelfValues.frameColor, '#247bab');
  assert.equal(updatedShelfValues.beamStyle, 'heavy');
  assert.deepEqual(updatedShelfValues.offsetVec, { x: 1.2, y: 0.5, z: -0.5 });
  assert.equal(updatedShelfValues.labelTexture, 'textures/plate-heavy.webp');

  assert.equal(
    (
      applied.scene.entities[cargoGen.id].components.modelGenerator!.defaultTarget as {
        kind: 'model';
        modelAsset: { parameterValues?: Record<string, unknown> };
      }
    ).modelAsset.parameterValues?.boxWidth,
    0.8,
  );
  assert.equal(
    applied.scene.entities[paintingGen.id].components.paintingLineGenerator!.route
      .straightLengthMeters,
    18.5,
  );

  // 验证内置货格已同步自动创建并按参数派生出 8 列 × 5 层、4.5m × 4.5m
  const derivedSlots = Object.values(applied.scene.entities).filter(
    (e) => e.components.locator?.builtInBinding?.hostEntityId === shelf.id,
  );
  assert.equal(derivedSlots.length, 1);
  assert.equal(derivedSlots[0].components.locator?.columns, 8);
  assert.equal(derivedSlots[0].components.locator?.layers, 5);
  assert.equal(derivedSlots[0].components.locator?.length, 4.5);
  assert.equal(derivedSlots[0].components.locator?.height, 4.5);
  const firstSlotId = derivedSlots[0].id;

  // 单步 Ctrl+Z 撤销：所有参数回退原值，派生的内置货格一并干净移除
  const undone = undoCommand(applied.scene, applied.history);
  assert.equal(undone.scene.entities[shelf.id].components.modelAsset?.parameterValues?.length, 2.4);
  assert.equal(
    undone.scene.entities[shelf.id].components.modelAsset?.parameterValues?.enableBuiltInSlots,
    false,
  );
  assert.equal(undone.scene.entities[firstSlotId], undefined);
  assert.deepEqual(undone.scene.entityIds, scene.entityIds);

  // 单步 Ctrl+Y 重做：所有参数与派生内置货格精确恢复，且货格实体 ID 完全一致
  const redone = redoCommand(undone.scene, undone.history);
  assert.equal(redone.scene.entities[shelf.id].components.modelAsset?.parameterValues?.length, 4.5);
  assert.ok(redone.scene.entities[firstSlotId], 'Redo 后派生内置货格必须恢复完全相同的实体 ID');
  assert.equal(redone.scene.entities[firstSlotId].components.locator?.columns, 8);
});

test('参数化调整引擎：支持活跃 ParametricWorkbench 会话钩子、派生表达式只读保护与 stretch 固定端几何规则联合校验', () => {
  const scene = createEmptySceneDocument('工作台会话测试');

  let workbenchProject: AuthoringProject = {
    schema: 'zending.parametric-authoring',
    version: 1,
    id: 'wb_proj_conveyor',
    name: '参数化辊道输送线工程',
    createdAt: '2026-12-26T00:00:00.000Z',
    updatedAt: '2026-12-26T00:00:00.000Z',
    source: {
      id: 'src_1',
      name: 'conveyor',
      fileName: 'conveyor.glb',
      modelAssetId: 'asset_glb',
      sha256: '0'.repeat(64),
      unit: 'meter',
      unitScale: 1,
      originalModelJson: {},
      originalMeta: {},
      scripts: [],
    },
    nodes: [
      {
        id: 'node_frame',
        name: 'Frame',
        selector: { name: 'Frame', path: ['Frame'], occurrence: 0 },
        isMesh: true,
        vertexCount: 24,
        indexCount: 36,
        geometryFingerprint: 'fp_1',
        bounds: { min: [0, 0, 0], max: [2, 0.8, 0.9] },
      },
    ],
    parts: [],
    parameters: [
      {
        key: 'totalLength',
        label: '输送线总长',
        type: 'number',
        unit: 'mm',
        defaultValue: 2.0,
        value: 2.0,
        min: 0.4,
        max: 15,
      },
      {
        key: 'rollerCount',
        label: '派生滚筒数',
        type: 'number',
        defaultValue: 10,
        value: 10,
        expression: 'floor(totalLength * 5)',
      },
    ],
    rules: [
      {
        id: 'rule_stretch_frame',
        label: '机架两端刚性伸缩',
        enabled: true,
        type: 'stretch',
        targets: ['node_frame'],
        axis: 'x',
        expression: 'totalLength',
        anchor: 'min',
        fixedStart: 0.35,
        fixedEnd: 0.35,
      },
    ],
    regions: [],
    layers: [],
    textureAssets: [],
    legacy: { enabled: false },
    limits: { maxInstances: 1000, maxLayers: 8 },
  };

  const unregister = registerParametricWorkbenchSessionHook({
    getProject: () => workbenchProject,
    applyProjectMutation: (mutate) => {
      const draft = structuredClone(workbenchProject);
      mutate(draft);
      workbenchProject = draft;
    },
  });

  try {
    assert.ok(getRegisteredParametricWorkbenchSessionHook());
    const inspected = inspectParametricTargets({ scene, scope: 'workbench' });
    assert.equal(inspected.hasActiveWorkbench, true);
    assert.equal(inspected.totalTargets, 1);
    assert.equal(inspected.targets[0].entityId, WORKBENCH_TARGET_ENTITY_ID);

    // 1. 拒绝直接修改带派生公式 expression 的只读参数
    const derivedAttempt = previewParametricAdjustments({
      scene,
      requests: [{ targetScope: 'workbench', parameterKey: 'rollerCount', value: 20 }],
    });
    assert.equal(derivedAttempt.card.valid, false);
    assert.match(derivedAttempt.card.changes[0].validationMessage ?? '', /派生公式/);

    // 2. 拒绝违反工作台 stretch 规则两端固定长度（0.35 + 0.35 = 0.70m，传入 "600mm" = 0.6m 虽然 >= min 0.4m，但 <= 0.70m！）
    const stretchConflict = previewParametricAdjustments({
      scene,
      requests: [{ targetScope: 'workbench', parameterKey: 'totalLength', value: '600mm' }],
    });
    assert.equal(stretchConflict.card.valid, false);
    assert.match(
      stretchConflict.card.changes[0].validationMessage ?? '',
      /固定端长度之和/,
    );

    // 3. 合法输入 "3600mm" -> 工作台内部精确换算为 3.6 米并通过 L2 应用
    const validWbPreview = previewParametricAdjustments({
      scene,
      requests: [{ targetScope: 'workbench', parameterKey: '输送线总长', value: '3600mm' }],
    });
    assert.equal(validWbPreview.card.valid, true);
    assert.equal(validWbPreview.card.changes[0].newValue, 3.6);
    assert.equal(validWbPreview.card.changes[0].convertedFromUnit, 'mm');

    const wbApplied = applyParametricAdjustments({
      scene,
      history: createCommandHistory(),
      frozenBatch: validWbPreview.frozenBatch,
    });
    assert.equal(wbApplied.ok, true);
    assert.equal(wbApplied.workbenchUpdated, true);
    assert.equal(workbenchProject.parameters[0].value, 3.6);
  } finally {
    unregister();
    assert.equal(getRegisteredParametricWorkbenchSessionHook(), null);
  }
});
