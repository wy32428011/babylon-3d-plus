import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import { pathToFileURL } from 'node:url';
import { build } from 'vite';
import type { AssetEntry } from '../../src/editor/assets/AssetDatabase.ts';
import type { CadReferenceParseResult } from '../../src/editor/cad/cadReferenceCore.ts';
import type { Entity } from '../../src/editor/model/Entity.ts';
import type { SceneDocument } from '../../src/editor/model/SceneDocument.ts';

// 轻量 Vite SSR 预打包，兼容 node --experimental-strip-types 与无扩展名渲染进程模块图。
const temporaryDir = await mkdtemp(path.join(os.tmpdir(), 'cad-env-builder-test-'));
after(() => rm(temporaryDir, { recursive: true, force: true }));

const ssrEntryFile = path.join(temporaryDir, 'entry.ts');
await writeFile(
  ssrEntryFile,
  [
    `export * as cadMod from ${JSON.stringify(path.resolve('src/editor/agent/cad/index.ts').replace(/\\/g, '/'))};`,
    `export * as historyMod from ${JSON.stringify(path.resolve('src/editor/commands/CommandHistory.ts').replace(/\\/g, '/'))};`,
  ].join('\n'),
);

await build({
  configFile: false,
  logLevel: 'error',
  ssr: { noExternal: true },
  build: {
    ssr: ssrEntryFile,
    outDir: path.join(temporaryDir, 'out'),
    minify: false,
    rollupOptions: { output: { entryFileNames: 'bundle.mjs' } },
  },
}).catch(async (error) => {
  await rm(temporaryDir, { recursive: true, force: true });
  throw error;
});

const loadedBundle = await import(pathToFileURL(path.join(temporaryDir, 'out/bundle.mjs')).href);
const {
  analyzeImportedCad,
  applyCadEnvironmentPlan,
  CAD_AGENT_TOOL_DEFINITIONS,
  classifyCadLayer,
  createCadLayerRuleRegistry,
  DEFAULT_CAD_SEMANTIC_RULES,
  generateCadEnvironmentPlan,
  loadCadParseResultsForScene,
  parseFrozenCadEnvironmentPlan,
  parseRawDxfForCadAgent,
} = loadedBundle.cadMod as typeof import('../../src/editor/agent/cad/index.ts');
const { createCommandHistory, redoCommand, undoCommand } =
  loadedBundle.historyMod as typeof import('../../src/editor/commands/CommandHistory.ts');

function createBaseSceneFixture(): SceneDocument {
  const existingCamEntity: Entity = {
    id: 'entity_existing_light_1',
    name: '主方向光',
    isFolder: false,
    visible: true,
    locked: false,
    parentId: null,
    childrenIds: [],
    components: {
      transform: {
        position: { x: 0, y: 12, z: 0 },
        rotation: { x: 0.6, y: 0.4, z: 0 },
        scale: { x: 1, y: 1, z: 1 },
      },
      light: {
        lightKind: 'directional',
        intensity: 1,
      },
    },
  };

  const cadEntity: Entity = {
    id: 'entity_cad_workshop_01',
    name: '一号智能立库车间',
    isFolder: false,
    visible: true,
    locked: true,
    parentId: null,
    childrenIds: [],
    components: {
      transform: {
        position: { x: 0, y: 0, z: 0 },
        rotation: { x: 0, y: 0, z: 0 },
        scale: { x: 1, y: 1, z: 1 },
      },
      cadReference: {
        sourcePath: 'C:/Projects/Factory/workshop_01.dxf',
        sourceUrl: 'editor-asset://local/C%3A%2FProjects%2FFactory%2Fworkshop_01.dxf',
        sourceFileSizeBytes: 245_760,
        importMode: 'exact',
        sourceUnitCode: 4,
        sourceUnitName: 'millimeter',
        unitDetection: 'insunits',
        unitScaleToMeters: 0.001,
        originMode: 'center',
        lineColor: '#35d6ff',
        opacity: 0.58,
        layerStats: [
          { name: 'A-WALL', entityCount: 4, polylineCount: 1, pointCount: 5 },
          { name: 'S-COLS', entityCount: 6, polylineCount: 6, pointCount: 30 },
          { name: '货架库位', entityCount: 4, polylineCount: 4, pointCount: 20 },
          { name: 'CONVEYOR_LINE', entityCount: 2, polylineCount: 2, pointCount: 6 },
          { name: 'ZONE_AREA', entityCount: 1, polylineCount: 1, pointCount: 5 },
        ],
        bounds: {
          min: { x: -20, y: 0.01, z: -12 },
          max: { x: 20, y: 0.01, z: 12 },
          size: { x: 40, y: 0, z: 24 },
          center: { x: 0, y: 0.01, z: 0 },
        },
        polylineCount: 14,
        pointCount: 66,
      },
    },
  };

  return {
    id: 'scene_test_cad_builder',
    name: '智能车间数字孪生场景',
    entityIds: [existingCamEntity.id, cadEntity.id],
    entities: {
      [existingCamEntity.id]: existingCamEntity,
      [cadEntity.id]: cadEntity,
    },
    selectedEntityId: cadEntity.id,
    mqttConfig: {
      enabled: false,
      ip: '',
      address: '',
      topic: 'dt/factory/logistics/+/+/twindatadriven/joint',
      subscriptions: [],
      simulatorEnabled: false,
      simulatorAssetCode: 'DDJ2',
      simulatorScenario: 'normal',
      simulatorIntervalMs: 500,
    },
    fetchConfig: {
      url: '',
      apiKey: '',
      method: 'POST',
      syncIntervalSeconds: 30,
    },
    sceneSettings: {} as SceneDocument['sceneSettings'],
  };
}

function packPolylines(polylines: Array<Array<[number, number]>>): {
  positions: Float32Array;
  polylinePointCounts: Uint32Array;
  pointCount: number;
} {
  const counts = polylines.map((p) => p.length);
  const totalPoints = counts.reduce((sum, n) => sum + n, 0);
  const positions = new Float32Array(totalPoints * 3);
  let cursor = 0;
  for (const poly of polylines) {
    for (const [x, z] of poly) {
      positions[cursor * 3] = x;
      positions[cursor * 3 + 1] = 0.01;
      positions[cursor * 3 + 2] = z;
      cursor += 1;
    }
  }
  return {
    positions,
    polylinePointCounts: Uint32Array.from(counts),
    pointCount: totalPoints,
  };
}

function createInstanceMatrix(tx: number, tz: number, rotRadians = 0, sx = 1, sz = 1): number[] {
  // 对齐 cadReferenceInstances.ts packInstancedGeometry 行主序约定
  const cos = Math.cos(rotRadians);
  const sin = Math.sin(rotRadians);
  return [
    cos * sx,
    0,
    -sin * sx,
    0,
    0,
    1,
    0,
    0,
    sin * sz,
    0,
    cos * sz,
    0,
    tx,
    0.01,
    tz,
    1,
  ];
}

function createDetailedParseResultFixture(): CadReferenceParseResult {
  // 1. 墙体图层：40m × 24m 闭合车间外墙（4 段墙）+ 1 段 12m 内部斜/直隔墙
  const wallGeo = packPolylines([
    [
      [-20, -12],
      [20, -12],
      [20, 12],
      [-20, 12],
      [-20, -12],
    ],
    [
      [-5, -12],
      [-5, 0],
    ],
  ]);

  // 2. 立柱图层：2x3 = 6 根 0.6m × 0.6m 闭合方柱阵列
  const columnCenters: Array<[number, number]> = [
    [-10, -6],
    [0, -6],
    [10, -6],
    [-10, 6],
    [0, 6],
    [10, 6],
  ];
  const colPolys = columnCenters.map(([cx, cz]): Array<[number, number]> => [
    [cx - 0.3, cz - 0.3],
    [cx + 0.3, cz - 0.3],
    [cx + 0.3, cz + 0.3],
    [cx - 0.3, cz + 0.3],
    [cx - 0.3, cz - 0.3],
  ]);
  const colGeo = packPolylines(colPolys);

  // 3. 货架块实例图层：原型为 4.8m × 1.2m 闭合矩形，通过 INSERT 实例化为 4 排货架
  const rackProto = packPolylines([
    [
      [-2.4, -0.6],
      [2.4, -0.6],
      [2.4, 0.6],
      [-2.4, 0.6],
      [-2.4, -0.6],
    ],
  ]);
  const rackMatrices = new Float32Array([
    ...createInstanceMatrix(-12, -3, 0),
    ...createInstanceMatrix(-12, 0, 0),
    ...createInstanceMatrix(8, -3, 0),
    ...createInstanceMatrix(8, 0, 0),
  ]);

  // 4. 输送线图层：一条 L 型两段折线（10m + 6m）
  const convGeo = packPolylines([
    [
      [-4, 4],
      [6, 4],
      [6, 10],
    ],
  ]);

  // 5. 功能分区图层：一个 8m × 6m 的闭合分区框
  const zoneGeo = packPolylines([
    [
      [-18, 4],
      [-10, 4],
      [-10, 10],
      [-18, 10],
      [-18, 4],
    ],
  ]);

  // 6. 未命名习惯的自定义图层（测试几何启发式或 L1 override）
  const customPathGeo = packPolylines([
    [
      [-2, -8],
      [14, -8],
    ],
  ]);

  return {
    sourceUnitCode: 4,
    sourceUnitName: 'millimeter',
    unitDetection: 'insunits',
    unitScaleToMeters: 0.001,
    layerStats: [
      { name: 'A-WALL', entityCount: 2, polylineCount: 2, pointCount: wallGeo.pointCount },
      { name: 'S-COLS', entityCount: 6, polylineCount: 6, pointCount: colGeo.pointCount },
      { name: '货架库位', entityCount: 4, polylineCount: 4, pointCount: 20 },
      { name: 'CONVEYOR_LINE', entityCount: 1, polylineCount: 1, pointCount: convGeo.pointCount },
      { name: 'ZONE_AREA', entityCount: 1, polylineCount: 1, pointCount: zoneGeo.pointCount },
      { name: 'LAYER_MISC_99', entityCount: 1, polylineCount: 1, pointCount: customPathGeo.pointCount },
    ],
    // 故意模拟全图存在远方飞线 (-300..300)，而 contentBounds 为真实车间主体 (-20..20, -12..12)
    bounds: {
      min: { x: -300, y: 0.01, z: -200 },
      max: { x: 300, y: 0.01, z: 200 },
      size: { x: 600, y: 0, z: 400 },
      center: { x: 0, y: 0.01, z: 0 },
    },
    contentBounds: {
      min: { x: -20, y: 0.01, z: -12 },
      max: { x: 20, y: 0.01, z: 12 },
      size: { x: 40, y: 0, z: 24 },
      center: { x: 0, y: 0.01, z: 0 },
    },
    polylineCount: 15,
    pointCount: 68,
    budgetLimited: false,
    layers: [
      {
        name: 'A-WALL',
        positions: wallGeo.positions,
        polylinePointCounts: wallGeo.polylinePointCounts,
        entityCount: 2,
        polylineCount: 2,
        pointCount: wallGeo.pointCount,
      },
      {
        name: 'S-COLS',
        positions: colGeo.positions,
        polylinePointCounts: colGeo.polylinePointCounts,
        entityCount: 6,
        polylineCount: 6,
        pointCount: colGeo.pointCount,
      },
      {
        name: '货架库位',
        positions: rackProto.positions,
        polylinePointCounts: rackProto.polylinePointCounts,
        instanceMatrices: rackMatrices,
        instanceCount: 4,
        entityCount: 4,
        polylineCount: 4,
        pointCount: 20,
      },
      {
        name: 'CONVEYOR_LINE',
        positions: convGeo.positions,
        polylinePointCounts: convGeo.polylinePointCounts,
        entityCount: 1,
        polylineCount: 1,
        pointCount: convGeo.pointCount,
      },
      {
        name: 'ZONE_AREA',
        positions: zoneGeo.positions,
        polylinePointCounts: zoneGeo.polylinePointCounts,
        entityCount: 1,
        polylineCount: 1,
        pointCount: zoneGeo.pointCount,
      },
      {
        name: 'LAYER_MISC_99',
        positions: customPathGeo.positions,
        polylinePointCounts: customPathGeo.polylinePointCounts,
        entityCount: 1,
        polylineCount: 1,
        pointCount: customPathGeo.pointCount,
      },
    ],
    annotations: [
      {
        text: '收货暂存区',
        layerName: 'ZONE_AREA',
        x: -14,
        y: 7,
        height: 0.8,
        rotationRadians: 0,
        horizontalAlignment: 'center',
        verticalAlignment: 'middle',
      },
    ],
    agvMapOrigin: { x: 0, y: 0 },
    agvMap: {
      schemaVersion: 1,
      id: 'agv_map_1',
      name: '车间AGV主干线',
      nodes: [
        { id: 'N1', name: '站点1', x: -14, y: 2 },
        { id: 'N2', name: '站点2', x: 6, y: 2 },
      ],
      tracks: [
        {
          id: 'T1',
          fromNodeId: 'N1',
          toNodeId: 'N2',
          name: 'AGV主干道1',
          points: [
            { x: -14, y: 2 },
            { x: 6, y: 2 },
          ],
        },
      ],
    },
  };
}

function assertValidSceneHierarchy(scene: SceneDocument): void {
  const idSet = new Set(scene.entityIds);
  assert.equal(idSet.size, scene.entityIds.length, 'entityIds 不得重复');
  assert.deepEqual(
    Object.keys(scene.entities).sort(),
    [...scene.entityIds].sort(),
    'entities 字典键集合必须与 entityIds 完全一致',
  );

  for (const id of scene.entityIds) {
    const entity = scene.entities[id];
    assert.ok(entity, `实体 ${id} 必须存在`);
    if (entity.isFolder) {
      assert.equal(entity.components.meshRenderer, undefined, 'Folder 不得携带 meshRenderer');
      assert.equal(entity.components.locator, undefined, 'Folder 不得携带 locator');
      assert.equal(entity.components.modelAsset, undefined, 'Folder 不得携带 modelAsset');
    } else {
      assert.equal(entity.childrenIds.length, 0, '非 Folder 实体不得包含 childrenIds');
    }

    if (entity.parentId !== null) {
      const parent = scene.entities[entity.parentId];
      assert.ok(parent?.isFolder, `父节点 ${entity.parentId} 必须是 Folder`);
      assert.ok(
        parent.childrenIds.includes(id),
        `父节点 ${entity.parentId} 的 childrenIds 必须包含 ${id}`,
      );
    }

    for (const childId of entity.childrenIds) {
      const child = scene.entities[childId];
      assert.ok(child, `子节点 ${childId} 必须存在`);
      assert.equal(child.parentId, id, `子节点 ${childId} 的 parentId 必须反向指向 ${id}`);
    }
  }
}

test('可扩展图层分类器：支持中英文惯例、XREF 前缀、无命名习惯时的几何启发式及自定义规则覆盖', () => {
  assert.ok(DEFAULT_CAD_SEMANTIC_RULES.length >= 6);
  assert.equal(CAD_AGENT_TOOL_DEFINITIONS.length, 10);

  // 中英文命名与外部参照前缀
  assert.equal(classifyCadLayer('XREF$0$A-WALL-EXT').role, 'wall');
  assert.equal(classifyCadLayer('建筑_内墙隔断').role, 'wall');
  assert.equal(classifyCadLayer('BASE|S-COLS').role, 'column');
  assert.equal(classifyCadLayer('结构钢柱').role, 'column');
  assert.equal(classifyCadLayer('BLDG_OUTLINE').role, 'floor_boundary');
  assert.equal(classifyCadLayer('车间地面边界').role, 'floor_boundary');
  assert.equal(classifyCadLayer('ASRS_RACK_01').role, 'rack_storage');
  assert.equal(classifyCadLayer('高位立体货架').role, 'rack_storage');
  assert.equal(classifyCadLayer('AGV_PATH_MAIN').role, 'conveyor_path');
  assert.equal(classifyCadLayer('滚筒输送线').role, 'conveyor_path');
  assert.equal(classifyCadLayer('ZONE_LABEL').role, 'zone_annotation');
  assert.equal(classifyCadLayer('功能分区文字').role, 'zone_annotation');
  assert.equal(classifyCadLayer('DEFPOINTS').role, 'unclassified');

  // 无固定图层命名习惯（例如 "0" 或 "Layer_1"）时的几何启发式识别
  const colHeuristic = classifyCadLayer('Layer_1', {
    closedPolylineCount: 8,
    circleLikeCount: 8,
    avgElementWidthMeters: 0.6,
    avgElementDepthMeters: 0.6,
    gridRegularityScore: 0.72,
  });
  assert.equal(colHeuristic.role, 'column');
  assert.equal(colHeuristic.matchedBy, 'geometry_heuristic');

  const rackHeuristic = classifyCadLayer('0', {
    instanceCount: 12,
    avgElementWidthMeters: 4.8,
    avgElementDepthMeters: 1.1,
    gridRegularityScore: 0.68,
  });
  assert.equal(rackHeuristic.role, 'rack_storage');
  assert.equal(rackHeuristic.matchedBy, 'geometry_heuristic');

  const boundaryHeuristic = classifyCadLayer('Layer_2', {
    closedPolylineCount: 1,
    polylineCount: 1,
    instanceCount: 0,
    layerSpanXMeters: 48,
    layerSpanZMeters: 30,
    drawingSpanXMeters: 50,
    drawingSpanZMeters: 32,
  });
  assert.equal(boundaryHeuristic.role, 'floor_boundary');
  assert.equal(boundaryHeuristic.matchedBy, 'geometry_heuristic');

  const wallHeuristic = classifyCadLayer('Layer_3', {
    closedPolylineCount: 0,
    openPolylineCount: 3,
    polylineCount: 4,
    instanceCount: 0,
    maxPolylineLengthMeters: 18,
    avgPolylineLengthMeters: 9,
    layerSpanXMeters: 24,
    layerSpanZMeters: 16,
    drawingSpanXMeters: 50,
    drawingSpanZMeters: 32,
  });
  assert.equal(wallHeuristic.role, 'wall');
  assert.equal(wallHeuristic.matchedBy, 'geometry_heuristic');

  // 自定义企业规则扩展 + 单图层显式覆盖最高优先级
  const registry = createCadLayerRuleRegistry({
    customRules: [
      {
        id: 'corp_custom_mezzanine_rack',
        role: 'rack_storage',
        label: '企业阁楼料架编码',
        priority: 120,
        namePatterns: [/^MZ[-_]\d+$/i],
      },
    ],
    layerRoleOverrides: {
      'MZ-01': 'conveyor_path',
    },
  });
  assert.equal(registry.classify('MZ-02').role, 'rack_storage');
  assert.equal(registry.classify('MZ-02').ruleId, 'corp_custom_mezzanine_rack');
  assert.equal(registry.classify('mz-01').role, 'conveyor_path');
  assert.equal(registry.classify('mz-01').matchedBy, 'override');
});

test('L0 CAD 图纸分析器：严格执行米制契约、识别离群飞线与块实例阵列、关联分区文字标注与 AGV 路线', async () => {
  const emptyScene = {
    ...createBaseSceneFixture(),
    entityIds: [],
    entities: {},
    selectedEntityId: null,
  };
  const emptyReport = analyzeImportedCad(emptyScene);
  assert.equal(emptyReport.totalCadEntities, 0);
  assert.equal(emptyReport.primaryDrawing, null);
  assert.equal(emptyReport.warnings.length, 1);

  const scene = createBaseSceneFixture();
  const parseResult = createDetailedParseResultFixture();
  const report = analyzeImportedCad(scene, {
    parseResultsByEntityId: { entity_cad_workshop_01: parseResult },
  });

  assert.equal(report.totalCadEntities, 1);
  const drawing = report.primaryDrawing;
  assert.ok(drawing);
  assert.equal(drawing.unitInfo.sourceUnitName, 'millimeter');
  assert.equal(drawing.unitInfo.unitScaleToMeters, 0.001);
  assert.equal(drawing.hasOutliers, true);
  // 尽管全图含 600m×400m 离群飞线，有效车间主体范围严格锁定在 40m × 24m
  assert.equal(drawing.effectiveBoundsMeters.size.x, 40);
  assert.equal(drawing.effectiveBoundsMeters.size.z, 24);

  assert.equal(drawing.wallSegments.length, 5);
  assert.equal(drawing.columns.length, 6);
  assert.equal(drawing.racks.length, 4);
  assert.equal(drawing.racks[0].lengthMeters, 4.8);
  assert.equal(drawing.racks[0].depthMeters, 1.2);
  assert.equal(drawing.racks[0].inferredColumns, 4);
  assert.equal(drawing.blockArrays.length, 1);
  assert.equal(drawing.blockArrays[0].instanceCount, 4);

  // CONVEYOR_LINE 1 条 + AGV 路网 1 条 + LAYER_MISC_99 几何启发式或未分类核验
  assert.ok(drawing.conveyorPaths.some((p) => p.source === 'agvMap' && p.totalLengthMeters === 20));
  assert.ok(
    drawing.conveyorPaths.some(
      (p) => p.layerName === 'CONVEYOR_LINE' && p.totalLengthMeters === 16,
    ),
  );

  // 分区矩形框自动关联落在框内的文字标注「收货暂存区」
  assert.equal(drawing.zones.length, 1);
  assert.equal(drawing.zones[0].name, '收货暂存区');
  assert.equal(drawing.zones[0].widthMeters, 8);
  assert.equal(drawing.zones[0].depthMeters, 6);

  // 测试 fallback 毫米兜底与过小跨度 (<1m) 疑似米制源图被误缩小的预警
  const tinyCadScene = createBaseSceneFixture();
  const tinyEntity = tinyCadScene.entities.entity_cad_workshop_01;
  tinyCadScene.entities.entity_cad_workshop_01 = {
    ...tinyEntity,
    components: {
      ...tinyEntity.components,
      cadReference: {
        ...tinyEntity.components.cadReference!,
        sourceUnitCode: null,
        sourceUnitName: 'millimeter',
        unitDetection: 'fallback',
        unitScaleToMeters: 0.001,
        bounds: {
          min: { x: -0.02, y: 0.01, z: -0.015 },
          max: { x: 0.02, y: 0.01, z: 0.015 },
          size: { x: 0.04, y: 0, z: 0.03 },
          center: { x: 0, y: 0.01, z: 0 },
        },
      },
    },
  };
  const tinyReport = analyzeImportedCad(tinyCadScene);
  assert.ok(tinyReport.warnings.some((w) => w.includes('未声明')));
  assert.ok(tinyReport.warnings.some((w) => w.includes('< 1m')));

  // 测试 loadCadParseResultsForScene 与原始 DXF 文本解析（含 BLOCK + INSERT 阵列 + LWPOLYLINE + CIRCLE + TEXT）
  const rawFactoryDxf = [
    '0', 'SECTION', '2', 'HEADER', '9', '$INSUNITS', '70', '4', '0', 'ENDSEC',
    '0', 'SECTION', '2', 'BLOCKS',
    '0', 'BLOCK', '2', 'RACK_BLK', '10', '0', '20', '0',
    '0', 'LWPOLYLINE', '8', '0', '70', '1',
    '10', '-1200', '20', '-500', '10', '1200', '20', '-500',
    '10', '1200', '20', '500', '10', '-1200', '20', '500',
    '0', 'ENDBLK',
    '0', 'ENDSEC',
    '0', 'SECTION', '2', 'ENTITIES',
    '0', 'LWPOLYLINE', '8', '墙体', '70', '1',
    '10', '0', '20', '0', '10', '20000', '20', '0',
    '10', '20000', '20', '12000', '10', '0', '20', '12000',
    '0', 'CIRCLE', '8', '立柱', '10', '5000', '20', '6000', '40', '300',
    '0', 'INSERT', '8', '货架', '2', 'RACK_BLK', '10', '8000', '20', '4000',
    '70', '2', '71', '2', '44', '3000', '45', '2500',
    '0', 'TEXT', '8', '分区标注', '10', '15000', '20', '8000', '40', '500', '1', '装配作业区',
    '0', 'ENDSEC', '0', 'EOF',
  ].join('\n');

  const directParsed = parseRawDxfForCadAgent(rawFactoryDxf);
  assert.equal(directParsed.unitScaleToMeters, 0.001);
  assert.equal(directParsed.bounds.size.x, 20);
  assert.equal(directParsed.bounds.size.z, 12);

  const streamedMap = await loadCadParseResultsForScene(scene, {
    openSource: async () => new Response(rawFactoryDxf, { status: 200 }),
  });
  const streamed = streamedMap.entity_cad_workshop_01;
  assert.ok(streamed);
  assert.equal(streamed.unitScaleToMeters, 0.001);
  assert.equal(streamed.bounds.size.x, 20);
  assert.equal(streamed.annotations?.[0]?.text, '装配作业区');

  const rawReport = analyzeImportedCad(scene, {
    rawDxfByEntityId: { entity_cad_workshop_01: rawFactoryDxf },
  });
  assert.equal(rawReport.primaryDrawing?.wallSegments.length, 4);
  assert.equal(rawReport.primaryDrawing?.columns.length, 1);
  assert.equal(rawReport.primaryDrawing?.racks.length, 4);
  assert.equal(rawReport.primaryDrawing?.zones[0]?.name, '装配作业区');
});

test('L1 环境方案生成器：零场景变异、支持图层角色重映射与参数化模型资产匹配、输出合法 cad_env_plan 卡片', () => {
  const scene = createBaseSceneFixture();
  const snapshotBefore = JSON.stringify(scene);
  const parseResult = createDetailedParseResultFixture();

  const analysis = analyzeImportedCad(scene, {
    parseResultsByEntityId: { entity_cad_workshop_01: parseResult },
  });

  // 默认方案：货架使用 Locator 定位线框，墙高 6m、墙厚 0.24m、生成地面
  const defaultGenerated = generateCadEnvironmentPlan(analysis);
  assert.equal(JSON.stringify(scene), snapshotBefore, 'L1 方案生成不得修改原 SceneDocument');
  assert.equal(defaultGenerated.card.cardType, 'cad_env_plan');
  assert.equal(defaultGenerated.plan.options.wallHeightMeters, 6);
  assert.equal(defaultGenerated.plan.options.wallThicknessMeters, 0.24);
  assert.equal(defaultGenerated.plan.options.generateFloor, true);
  assert.equal(defaultGenerated.plan.counts.floors, 1);
  assert.equal(defaultGenerated.plan.counts.walls, 5);
  assert.equal(defaultGenerated.plan.counts.columns, 6);
  assert.equal(defaultGenerated.plan.counts.racks, 4);
  assert.equal(defaultGenerated.plan.counts.zones, 1);
  // 地面尺寸 = 40m + 2*0.5m padding = 41m, 24m + 2*0.5m = 25m
  assert.equal(defaultGenerated.plan.boundsMeters.width, 41);
  assert.equal(defaultGenerated.plan.boundsMeters.depth, 25);

  const locatorRack = defaultGenerated.plan.entities.find((e) => e.category === 'rack_storage');
  assert.ok(locatorRack && locatorRack.kind === 'locator');
  assert.equal(locatorRack.columns, 4);
  assert.equal(locatorRack.cellLengthMeters, 1.2);
  // 货架框中心在 x = -12，4 列 × 1.2m 的第 0 列锚点应偏移 -1.8m 至 x = -13.8，确保几何中心精确重合 -12m
  assert.equal(locatorRack.position.x, -13.8);
  assert.equal(locatorRack.position.y, 0);

  // 进阶方案：自定义墙高 7.5m + 将 LAYER_MISC_99 显式覆盖为墙体 + 自动匹配资产库中的参数化货架模型
  const mockParametricShelfAsset: AssetEntry = {
    id: 'asset_shelf_01',
    name: 'standard_shelf.glb',
    displayName: '重型参数化横梁货架',
    kind: 'model',
    libraryKind: 'model',
    path: 'C:/Projects/Factory/Assets/Models/shelf/standard_shelf.glb',
    sourceUrl: 'editor-asset://local/C%3A%2FProjects%2FFactory%2FAssets%2FModels%2Fshelf%2Fstandard_shelf.glb',
    defaultAssetCode: 'SHELF',
    lengthUnit: 'meter',
    unitScaleToMeters: 1,
    parameterConfig: {
      version: 1,
      parameters: [
        { key: 'totalLength', label: '总长度', type: 'number', unit: 'm', defaultValue: 2.4, min: 1, max: 20 },
        { key: 'columnCount', label: '货格列数', type: 'number', unit: '列', defaultValue: 2, min: 1, max: 20, step: 1 },
        { key: 'layerCount', label: '货格层数', type: 'number', unit: '层', defaultValue: 3, min: 1, max: 12, step: 1 },
      ],
      bindings: [],
    },
  };

  const customGenerated = generateCadEnvironmentPlan(analysis, {
    wallHeightMeters: 7.5,
    wallThicknessMeters: 0.3,
    rackLayers: 5,
    floorColor: '#1E293B',
    layerRoleOverrides: {
      LAYER_MISC_99: 'wall',
    },
    availableLibraryAssets: [mockParametricShelfAsset],
  });

  // LAYER_MISC_99 的 16m 线段现在被重映射为了第 6 段墙体！
  assert.equal(customGenerated.plan.counts.walls, 6);
  assert.equal(customGenerated.plan.options.wallHeightMeters, 7.5);
  assert.equal(customGenerated.plan.options.floorColor, '#1e293b');

  const modelRack = customGenerated.plan.entities.find((e) => e.category === 'rack_storage');
  assert.ok(modelRack && modelRack.kind === 'model');
  assert.ok(modelRack.assetCode.startsWith('SHELF-'));
  assert.deepEqual(modelRack.modelSpec.parameterValues, {
    totalLength: 4.8,
    columnCount: 4,
    layerCount: 5,
  });

  // 验证跨 IPC JSON 冻结反序列化与损坏载荷拦截
  const roundTripped = parseFrozenCadEnvironmentPlan(
    JSON.parse(JSON.stringify({ plan: customGenerated.card.frozenPlan })),
  );
  assert.equal(roundTripped.planId, customGenerated.plan.planId);
  assert.throws(() => parseFrozenCadEnvironmentPlan({ schemaVersion: 99 }), /无效或不受支持/);
});

test('L2 环境搭建 Command：创建标准五类层级结构，并保证 Ctrl+Z 原子完整撤销与 Ctrl+Y 恒定 ID 重做', () => {
  const initialScene = createBaseSceneFixture();
  const initialSnapshot = JSON.stringify(initialScene);
  const initialHistory = createCommandHistory();

  const parseResult = createDetailedParseResultFixture();
  const analysis = analyzeImportedCad(initialScene, {
    parseResultsByEntityId: { entity_cad_workshop_01: parseResult },
  });
  const { plan } = generateCadEnvironmentPlan(analysis, {
    wallHeightMeters: 6,
    wallThicknessMeters: 0.24,
  });
  const frozenPlan = JSON.parse(JSON.stringify(plan)) as typeof plan;

  // 1. 执行 L2 搭建命令
  const applied = applyCadEnvironmentPlan(initialScene, initialHistory, frozenPlan, {
    confirmationId: 'confirm_001',
    executedAt: '2026-12-26T08:30:00.000Z',
  });

  assert.equal(applied.executionCard.cardType, 'execution_result');
  assert.equal(applied.executionCard.ok, true);
  assert.equal(applied.executionCard.undoAvailable, true);
  assert.equal(applied.history.undoStack.length, 1);
  assert.equal(applied.history.redoStack.length, 0);

  const builtScene = applied.scene;
  assertValidSceneHierarchy(builtScene);

  // 校验根分组与五大分类子分组
  const rootFolder = builtScene.entities[applied.rootFolderId];
  assert.ok(rootFolder?.isFolder);
  assert.equal(rootFolder.name, 'CAD环境搭建_一号智能立库车间');
  assert.equal(builtScene.selectedEntityId, rootFolder.id);

  const childFolderNames = rootFolder.childrenIds.map((id) => builtScene.entities[id]?.name);
  assert.deepEqual(childFolderNames, [
    '车间地面',
    '墙体与立柱',
    '库位与货架',
    '输送与通道',
    '功能分区',
  ]);

  // 校验关键三维几何米制位姿
  const floorFolderId = rootFolder.childrenIds[0];
  const floorEntity = builtScene.entities[builtScene.entities[floorFolderId].childrenIds[0]];
  assert.equal(floorEntity.components.meshRenderer?.meshKind, 'cube');
  assert.equal(floorEntity.components.transform.scale.x, 41);
  assert.equal(floorEntity.components.transform.scale.z, 25);
  // 地坪厚 0.06m，中心在 -0.03m，顶面恰好位于 y = 0m
  assert.equal(floorEntity.components.transform.position.y, -0.03);

  const wallColFolderId = rootFolder.childrenIds[1];
  const firstWall = builtScene.entities[builtScene.entities[wallColFolderId].childrenIds[0]];
  assert.equal(firstWall.components.transform.position.y, 3);
  assert.equal(firstWall.components.transform.scale.y, 6);
  assert.equal(firstWall.components.transform.scale.z, 0.24);

  const zoneFolderId = rootFolder.childrenIds[4];
  const zoneEntity = builtScene.entities[builtScene.entities[zoneFolderId].childrenIds[0]];
  assert.equal(zoneEntity.name, '功能分区_收货暂存区');
  assert.equal(zoneEntity.components.meshRenderer?.meshKind, 'plane');
  // Plane 基准尺寸 2m × 2m，因此 8m × 6m 分区的 scale 为 4 × 1 × 3
  assert.equal(zoneEntity.components.transform.scale.x, 4);
  assert.equal(zoneEntity.components.transform.scale.z, 3);

  const firstBuildSnapshot = JSON.stringify(builtScene);
  const firstBuildEntityIds = [...builtScene.entityIds];

  // 2. Ctrl+Z 单步撤销：必须原子移除全部新建分组与实体，100% 恢复原场景状态（含字典键顺序）
  const undone = undoCommand(builtScene, applied.history);
  assert.equal(undone.history.undoStack.length, 0);
  assert.equal(undone.history.redoStack.length, 1);
  assert.deepEqual(undone.scene.entityIds, initialScene.entityIds);
  assert.deepEqual(Object.keys(undone.scene.entities), Object.keys(initialScene.entities));
  assert.equal(undone.scene.selectedEntityId, initialScene.selectedEntityId);
  assert.equal(JSON.stringify(undone.scene), initialSnapshot);

  // 3. Ctrl+Y 单步重做：必须以完全相同的稳定实体 ID、层级和 Transform 恢复搭建环境
  const redone = redoCommand(undone.scene, undone.history);
  assert.equal(redone.history.undoStack.length, 1);
  assert.equal(redone.history.redoStack.length, 0);
  assert.deepEqual(redone.scene.entityIds, firstBuildEntityIds);
  assert.equal(JSON.stringify(redone.scene), firstBuildSnapshot);
  assertValidSceneHierarchy(redone.scene);

  // 4. 在已有搭建结果之上再次执行同一方案：自动去重分配稳定后缀 ID，不破坏第一次实体且同样可独立撤销
  const secondApplied = applyCadEnvironmentPlan(redone.scene, redone.history, frozenPlan);
  assertValidSceneHierarchy(secondApplied.scene);
  assert.notEqual(secondApplied.rootFolderId, applied.rootFolderId);
  const undoneSecond = undoCommand(secondApplied.scene, secondApplied.history);
  assert.equal(JSON.stringify(undoneSecond.scene), firstBuildSnapshot);
});
