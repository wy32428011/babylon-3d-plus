import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, truncate, writeFile } from 'node:fs/promises';
import path from 'node:path';
import test, { after } from 'node:test';
import { pathToFileURL } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { build } from 'vite';
import {
  REFERENCE_SCENE_FILE_MAX_BYTES,
  readAndValidateReferenceSceneFile,
} from '../../electron/editor-agent/referenceSceneFileValidator.ts';
import type { AssetEntry } from '../../src/editor/assets/AssetDatabase.ts';
import type { Entity } from '../../src/editor/model/Entity.ts';
import type { ModelParameterConfig } from '../../src/editor/model/modelParameters.ts';
import type { SceneDocument } from '../../src/editor/model/SceneDocument.ts';

const cacheBaseDir = path.join(process.cwd(), 'node_modules', '.cache');
await mkdir(cacheBaseDir, { recursive: true });
const temporaryDir = await mkdtemp(path.join(cacheBaseDir, 'cad-calibration-recognition-test-'));
after(() => rm(temporaryDir, { recursive: true, force: true }));

const ssrEntries = [
  'src/editor/agent/cad/index.ts',
  'src/editor/agent/managedAssetPath.ts',
  'src/editor/agent/cadReferenceSceneState.ts',
  'src/editor/agent/cadRegionModelPicker.ts',
  'src/editor/agent/toolRegistry.ts',
  'src/editor/agent/ui/agentUiUtils.ts',
  'src/editor/agent/ui/cards/EditorAgentCards.tsx',
  'src/editor/cad/cadReferenceStreamingDxf.ts',
  'src/editor/model/SceneDocument.ts',
];

const entryFile = path.join(temporaryDir, 'entry.tsx');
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
  root: process.cwd(),
  configFile: false,
  logLevel: 'error',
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

const loaded = (await import(pathToFileURL(path.join(temporaryDir, 'out/bundle.mjs')).href)) as {
  mod0: typeof import('../../src/editor/agent/cad/index.ts');
  mod1: typeof import('../../src/editor/agent/managedAssetPath.ts');
  mod2: typeof import('../../src/editor/agent/cadReferenceSceneState.ts');
  mod3: typeof import('../../src/editor/agent/cadRegionModelPicker.ts');
  mod4: typeof import('../../src/editor/agent/toolRegistry.ts');
  mod5: typeof import('../../src/editor/agent/ui/agentUiUtils.ts');
  mod6: typeof import('../../src/editor/agent/ui/cards/EditorAgentCards.tsx');
  mod7: typeof import('../../src/editor/cad/cadReferenceStreamingDxf.ts');
  mod8: typeof import('../../src/editor/model/SceneDocument.ts');
};

const cadMod = loaded.mod0;
const managedMod = loaded.mod1;
const refStateMod = loaded.mod2;
const pickerMod = loaded.mod3;
const registryMod = loaded.mod4;
const uiUtilsMod = loaded.mod5;
const cardsMod = loaded.mod6;
const streamDxfMod = loaded.mod7;
const sceneDocMod = loaded.mod8;

function makeRectLwpolyline(
  layer: string,
  minX: number,
  minY: number,
  maxX: number,
  maxY: number,
): string {
  return [
    '0',
    'LWPOLYLINE',
    '8',
    layer,
    '90',
    '4',
    '70',
    '1',
    '10',
    String(minX),
    '20',
    String(minY),
    '10',
    String(maxX),
    '20',
    String(minY),
    '10',
    String(maxX),
    '20',
    String(maxY),
    '10',
    String(minX),
    '20',
    String(maxY),
  ].join('\n');
}

function makeTextEntity(layer: string, x: number, y: number, text: string, height = 300): string {
  return [
    '0',
    'TEXT',
    '8',
    layer,
    '10',
    String(x),
    '20',
    String(y),
    '40',
    String(height),
    '1',
    text,
  ].join('\n');
}

function makeInsertEntity(
  layer: string,
  blockName: string,
  x: number,
  y: number,
  rotationDeg = 0,
): string {
  return [
    '0',
    'INSERT',
    '8',
    layer,
    '2',
    blockName,
    '10',
    String(x),
    '20',
    String(y),
    '41',
    '1',
    '42',
    '1',
    '50',
    String(rotationDeg),
  ].join('\n');
}

function wrapDxf(blocksBody: string, entitiesBody: string): string {
  return [
    '0',
    'SECTION',
    '2',
    'HEADER',
    '9',
    '$INSUNITS',
    '70',
    '4',
    '0',
    'ENDSEC',
    '0',
    'SECTION',
    '2',
    'BLOCKS',
    blocksBody,
    '0',
    'ENDSEC',
    '0',
    'SECTION',
    '2',
    'ENTITIES',
    entitiesBody,
    '0',
    'ENDSEC',
    '0',
    'EOF',
  ]
    .filter((s) => s.length > 0)
    .join('\n');
}

function createModelEntityFixture(params: {
  id: string;
  name: string;
  sourcePath: string;
  sourceUrl?: string;
  deviceType?: string;
  position?: { x: number; y: number; z: number };
  rotation?: { x: number; y: number; z: number };
  scale?: { x: number; y: number; z: number };
  parameterConfig?: ModelParameterConfig;
  parameterValues?: Record<string, unknown>;
  parameterScriptMetadata?: unknown[];
  dataDrivenConfig?: Record<string, unknown>;
}): Entity {
  return {
    id: params.id,
    name: params.name,
    parentId: null,
    childrenIds: [],
    visible: true,
    locked: false,
    components: {
      transform: {
        position: params.position ?? { x: 0, y: 0, z: 0 },
        rotation: params.rotation ?? { x: 0, y: 0, z: 0 },
        scale: params.scale ?? { x: 1, y: 1, z: 1 },
      },
      modelAsset: {
        sourcePath: params.sourcePath,
        sourceUrl: params.sourceUrl ?? `editor-asset://project/${params.sourcePath}`,
        assetCode: params.name,
        deviceType: params.deviceType,
        lengthUnit: 'meter',
        unitScaleToMeters: 1,
        ...(params.parameterConfig ? { parameterConfig: params.parameterConfig } : {}),
        ...(params.parameterValues
          ? { parameterValues: params.parameterValues as Record<string, string | number | boolean> }
          : {}),
        ...(params.parameterScriptMetadata
          ? { parameterScriptMetadata: params.parameterScriptMetadata as never }
          : {}),
        ...(params.dataDrivenConfig ? { dataDrivenConfig: params.dataDrivenConfig as never } : {}),
      },
    },
  };
}

function createChainConveyorParamConfig(): ModelParameterConfig {
  return {
    parameters: [
      { key: 'length', label: '长度', type: 'number', defaultValue: 2.0, min: 0.5, max: 20, unit: 'm' },
      { key: 'width', label: '宽度', type: 'number', defaultValue: 1.2, min: 0.4, max: 5, unit: 'm' },
      { key: 'showPlateA', label: '显示挡板A', type: 'boolean', defaultValue: true },
      { key: 'showPlateB', label: '显示挡板B', type: 'boolean', defaultValue: true },
    ],
  };
}

function createStackerParamConfig(): ModelParameterConfig {
  return {
    parameters: [
      { key: 'bodyLength', label: '轨道长度', type: 'number', defaultValue: 20, min: 5, max: 120, unit: 'm' },
      { key: 'bodyHeight', label: '立柱高度', type: 'number', defaultValue: 12, min: 3, max: 40, unit: 'm' },
    ],
  };
}

function createCadSceneWithParseResult(
  parseResult: ReturnType<typeof cadMod.parseRawDxfForCadAgent>,
  extraEntities: readonly Entity[] = [],
): { scene: SceneDocument; cadEntityId: string } {
  const base = sceneDocMod.createEmptySceneDocument('合成CAD测试场景');
  const cadEntityId = 'ent_cad_synth_1';
  const cadEntity: Entity = {
    id: cadEntityId,
    name: 'synth-warehouse.dxf',
    parentId: null,
    childrenIds: [],
    visible: true,
    locked: false,
    components: {
      transform: {
        position: { x: 0, y: 0, z: 0 },
        rotation: { x: 0, y: 0, z: 0 },
        scale: { x: 1, y: 1, z: 1 },
      },
      cadReference: {
        sourcePath: 'Cad/synth-warehouse.dxf',
        sourceUrl: 'editor-asset://project/Cad/synth-warehouse.dxf',
        fileName: 'synth-warehouse.dxf',
        unitScaleToMeters: parseResult.unitScaleToMeters ?? 0.001,
        sourceUnitName: parseResult.sourceUnitName ?? '毫米',
        bounds: parseResult.bounds,
        layerCount: parseResult.layers.length,
        visibleLayerNames: parseResult.layers.map((l) => l.name),
      } as never,
    },
  };
  const entities: Record<string, Entity> = { ...base.entities, [cadEntityId]: cadEntity };
  const entityIds = [...base.entityIds, cadEntityId];
  for (const ent of extraEntities) {
    entities[ent.id] = ent;
    entityIds.push(ent.id);
  }
  return {
    cadEntityId,
    scene: {
      ...base,
      entityIds,
      entities,
    },
  };
}

// =============================================================================
// 方向 1：匿名块子图层穿透 + 块内文字标注 + 机械碎零件过滤 + 包络聚类 + 中文设备标注锚点
// =============================================================================
test('方向1：穿透匿名嵌套块子图层与块内中文标注，同时在 Raw 与 Streaming 两条解析路径一致生效', async () => {
  const blocksBody = [
    // 子块：含货架立柱片/横梁子图层 + 中文标注 + 纯数字尺寸
    '0\nBLOCK\n8\n0\n2\nSUB_INNER_PART\n10\n0\n20\n0',
    makeRectLwpolyline('ACADFrame立柱片', -100, -100, 100, 100),
    makeRectLwpolyline('ACADbeam横梁', 0, 0, 2400, 1100),
    makeTextEntity('文字', 1200, 550, '工位一体机'),
    makeTextEntity('尺寸线层', 1200, 200, '2400'),
    '0\nENDBLK',
    // 匿名块嵌套上述子块并带有额外水平交叉子图层 + 电柜标注
    '0\nBLOCK\n8\n0\n2\nC$ANON_ASSEMBLY_1\n10\n0\n20\n0',
    makeInsertEntity('0', 'SUB_INNER_PART', 0, 0),
    makeRectLwpolyline('ACAD水平交叉', 0, 0, 2400, 1100),
    makeTextEntity('01-设备', 3000, 500, '电柜'),
    '0\nENDBLK',
    // 机械碎零件子块（0.14m x 0.14m）
    '0\nBLOCK\n8\n0\n2\nBOLT_PLATE_TINY\n10\n0\n20\n0',
    makeRectLwpolyline('粗实线层', -70, -70, 70, 70),
    '0\nENDBLK',
    // 完整设备包络块（3.2m x 2.0m），内部嵌有 6 个碎零件子块
    '0\nBLOCK\n8\n0\n2\nEQ_PACKER_UNIT\n10\n0\n20\n0',
    makeRectLwpolyline('01-设备', 0, 0, 3200, 2000),
    makeInsertEntity('0', 'BOLT_PLATE_TINY', 200, 200),
    makeInsertEntity('0', 'BOLT_PLATE_TINY', 3000, 200),
    makeInsertEntity('0', 'BOLT_PLATE_TINY', 200, 1800),
    makeInsertEntity('0', 'BOLT_PLATE_TINY', 3000, 1800),
    makeInsertEntity('0', 'BOLT_PLATE_TINY', 1600, 1000),
    makeInsertEntity('0', 'BOLT_PLATE_TINY', 800, 1000),
    '0\nENDBLK',
  ].join('\n');

  const entitiesBody = [
    makeInsertEntity('0', 'C$ANON_ASSEMBLY_1', 10000, 10000),
    makeInsertEntity('0', 'EQ_PACKER_UNIT', 25000, 10000),
  ].join('\n');

  const dxfText = wrapDxf(blocksBody, entitiesBody);

  // 路径 A：Raw DXF 解析器
  const rawParsed = cadMod.parseRawDxfForCadAgent(dxfText, { includeAnnotations: true });
  const rawInnerLayers = new Set<string>();
  for (const layer of rawParsed.layers) {
    for (const inner of layer.innerLayerNames ?? []) {
      rawInnerLayers.add(inner);
    }
  }
  assert.ok(rawInnerLayers.has('ACADFrame立柱片'), 'Raw 路径应透传嵌套匿名块内部立柱片子图层');
  assert.ok(rawInnerLayers.has('ACADbeam横梁'), 'Raw 路径应透传嵌套匿名块内部横梁子图层');
  assert.ok(rawInnerLayers.has('ACAD水平交叉'), 'Raw 路径应透传水平交叉子图层');
  const rawTexts = rawParsed.annotations.map((a) => a.text);
  assert.ok(rawTexts.includes('工位一体机'), 'Raw 路径应透传块内中文设备标注「工位一体机」');
  assert.ok(rawTexts.includes('电柜'), 'Raw 路径应透传块内中文设备标注「电柜」');
  assert.ok(!rawTexts.includes('2400'), '块内纯数字尺寸标注应被过滤');
  assert.ok((rawParsed.blockEnvelopes?.length ?? 0) >= 2, 'Raw 路径应输出设备级 blockEnvelopes');
  const packerEnv = rawParsed.blockEnvelopes!.find((e) => e.blockName === 'EQ_PACKER_UNIT');
  assert.ok(packerEnv, '应生成 EQ_PACKER_UNIT 整块包络');
  assert.ok(Math.abs(packerEnv!.widthMeters - 3.2) < 0.05);
  assert.ok(Math.abs(packerEnv!.depthMeters - 2.0) < 0.05);

  // 路径 B：Streaming DXF 解析器（模拟 Response 流）
  const streamParsed = await streamDxfMod.parseCadReferenceDxfStream(
    async () => new Response(dxfText, { status: 200 }),
    { includeAnnotations: true },
  );
  const streamInnerLayers = new Set<string>();
  for (const layer of streamParsed.layers) {
    for (const inner of layer.innerLayerNames ?? []) {
      streamInnerLayers.add(inner);
    }
  }
  assert.ok(streamInnerLayers.has('ACADFrame立柱片'), 'Streaming 路径应透传内部立柱片子图层');
  assert.ok(streamInnerLayers.has('ACADbeam横梁'), 'Streaming 路径应透传内部横梁子图层');
  const streamTexts = (streamParsed.annotations ?? []).map((a) => a.text);
  assert.ok(streamTexts.includes('工位一体机'), 'Streaming 路径应透传块内「工位一体机」文字标注');
  assert.ok(streamTexts.includes('电柜'), 'Streaming 路径应透传块内「电柜」文字标注');
  assert.ok(
    (streamParsed.blockEnvelopes?.length ?? 0) >= 2,
    `Streaming 生产路径应与 Raw 路径一致输出设备级 blockEnvelopes，实际=${streamParsed.blockEnvelopes?.length ?? 0}`,
  );
  const streamPackerEnv = streamParsed.blockEnvelopes!.find((e) => e.blockName === 'EQ_PACKER_UNIT');
  assert.ok(streamPackerEnv, 'Streaming 路径应生成 EQ_PACKER_UNIT 整块包络');
  assert.ok(Math.abs(streamPackerEnv!.widthMeters - 3.2) < 0.05);
  assert.ok(Math.abs(streamPackerEnv!.depthMeters - 2.0) < 0.05);
  const streamTinyLayer = streamParsed.layers.find((l) => l.blockName === 'BOLT_PLATE_TINY');
  assert.ok(streamTinyLayer && (streamTinyLayer.insertDepth ?? 0) >= 1, 'Streaming 路径应标注嵌套子块 insertDepth >= 1');
});

test('方向1：过滤300+机械碎零件不误判厂房立柱、识别中文设备锚点并拦截包装噪声与<2.5m假堆垛机', () => {
  const blocksBody = [
    // 紧固件碎件块 0.16m x 0.16m
    '0\nBLOCK\n8\n0\n2\nFASTENER_TINY\n10\n0\n20\n0',
    makeRectLwpolyline('0', -80, -80, 80, 80),
    '0\nENDBLK',
    // 真实建筑柱 0.65m x 0.65m
    '0\nBLOCK\n8\n0\n2\nBLDG_COL\n10\n0\n20\n0',
    makeRectLwpolyline('柱子', -325, -325, 325, 325),
    '0\nENDBLK',
    // 小型非堆垛机块 1.1m x 0.8m（测试即使旁边有“堆垛机”文字也不应被误标为 stacker）
    '0\nBLOCK\n8\n0\n2\nA$C_SMALL_BOX\n10\n0\n20\n0',
    makeRectLwpolyline('01-设备', -550, -400, 550, 400),
    '0\nENDBLK',
  ].join('\n');

  const entities: string[] = [];
  // 生成 300 个 <0.35m 紧固件碎零件分布在粗实线层与 0 层
  for (let i = 0; i < 300; i += 1) {
    const col = i % 30;
    const row = Math.floor(i / 30);
    entities.push(
      makeInsertEntity(i % 2 === 0 ? '粗实线层' : '0', 'FASTENER_TINY', 1000 + col * 600, 1000 + row * 600),
    );
  }
  // 2 根真实结构立柱
  entities.push(makeInsertEntity('柱子', 'BLDG_COL', 40000, 10000));
  entities.push(makeInsertEntity('柱子', 'BLDG_COL', 48000, 10000));
  // 2 个中文设备标注锚点 + 1 条木箱包装噪声说明
  entities.push(makeTextEntity('文字', 42000, 20000, '工位一体机'));
  entities.push(makeTextEntity('文字', 46000, 20000, '电柜'));
  entities.push(makeTextEntity('文字', 44000, 24000, '堆垛机小件木箱2台/箱'));
  // 1 个 1.1m x 0.8m 匿名小块紧邻“堆垛机”标注（物理尺度守卫应拦截假 stacker）
  entities.push(makeInsertEntity('01-设备', 'A$C_SMALL_BOX', 55000, 20000));
  entities.push(makeTextEntity('文字', 55500, 20000, '堆垛机检修位'));

  const dxfText = wrapDxf(blocksBody, entities.join('\n'));
  const rawParsed = cadMod.parseRawDxfForCadAgent(dxfText, { includeAnnotations: true });
  const { scene, cadEntityId } = createCadSceneWithParseResult(rawParsed);
  const imported = cadMod.analyzeImportedCad(scene, {
    parseResultsByEntityId: { [cadEntityId]: rawParsed },
  });
  const drawing = imported.primaryDrawing!;
  assert.ok(drawing, '应成功分析合成 DXF');

  // 300 个碎零件绝不可被误判为建筑柱子；仅 2 根真正结构柱被检出
  assert.ok(
    drawing.columns.length <= 4,
    `300 个 <0.35m 机械碎件不应误判为建筑立柱，实际检出 columns=${drawing.columns.length}`,
  );
  assert.ok(drawing.columns.length >= 2, '2 根真正 0.65m 结构柱应正常保留');

  const extracted = cadMod.extractCadEquipmentFeatures(drawing);
  assert.ok(
    extracted.filteredFragmentCount >= 250,
    `机械碎零件应被过滤并计入 filteredFragmentCount，实际=${extracted.filteredFragmentCount}`,
  );

  // 中文设备标注锚点应识别到「工位一体机」与「电柜」，且不包含木箱包装噪声
  const anchors = extracted.features.filter((f) => f.sourceKind === 'annotation_anchor');
  const anchorTexts = anchors.map((a) => a.nearbyAnnotations.join(' '));
  assert.ok(
    anchorTexts.some((t) => /工位一体机/u.test(t)),
    `应检出「工位一体机」中文设备锚点，实际=${JSON.stringify(anchorTexts)}`,
  );
  assert.ok(
    anchorTexts.some((t) => /电柜/u.test(t)),
    `应检出「电柜」中文设备锚点，实际=${JSON.stringify(anchorTexts)}`,
  );
  assert.ok(
    !anchorTexts.some((t) => /木箱/u.test(t)),
    '木箱包装说明文字不应被误识别为设备锚点',
  );

  // <2.5m 的匿名小块绝不因邻近“堆垛机”文字误标为 stacker
  const smallStackers = extracted.features.filter(
    (f) => f.category === 'stacker' && Math.max(f.lengthMeters, f.depthMeters) < 2.5,
  );
  assert.equal(smallStackers.length, 0, '<2.5m 非堆垛机块不应被误标为 stacker');
});

// =============================================================================
// 方向 2：双立柱堆垛机局部 +Z 端头基准 + 单/双侧交接站台挡板复核 + 修复双模式
// =============================================================================
test('方向2：双立柱堆垛机默认局部+Z端头轨道与单/双侧交接站台挡板复核（含端头延申垂足判定与向后兼容）', () => {
  const stackerEntity = createModelEntityFixture({
    id: 'ent_ddj_1',
    name: 'DDJ1',
    sourcePath: 'Models/Model-101-双立柱堆垛机-abcd1234/EQ_双立柱单工堆垛机_修改.glb',
    deviceType: 'stacker',
    // 位于 (0, 0, 0)，rotation.y = 0，modelForwardAxis 留空；端头基准应沿世界 +Z 延伸 [0, +20]
    position: { x: 0, y: 0, z: 0 },
    rotation: { x: 0, y: 0, z: 0 },
    parameterConfig: createStackerParamConfig(),
    parameterValues: { bodyLength: 20, bodyHeight: 12 },
    dataDrivenConfig: {
      device: { devType: 'stacker' },
      specializedMotion: { travel: { enabled: true } },
    },
  });

  // 链条机默认约定：showPlateA = 局部 +Z，showPlateB = 局部 -Z；
  // 当链条机 rotation.y = PI/2 时，Babylon 绕 Y 轴旋转 +90°：局部 +Z 指向世界 +X，局部 -Z 指向世界 -X。
  // 当链条机 rotation.y = 0 时，局部 +Z 指向世界 +Z，局部 -Z 指向世界 -Z。
  // 1) 双侧全关合规（位于轨道起点端 +X 侧 x=2.2, z=2.0）
  const convBothClosed = createModelEntityFixture({
    id: 'ent_conv_both_closed',
    name: 'CONV_BOTH_CLOSED',
    sourcePath: 'Models/Model-102-链条机_链条-11112222/model.glb',
    position: { x: 2.2, y: 0, z: 2.0 },
    rotation: { x: 0, y: Math.PI / 2, z: 0 },
    parameterConfig: createChainConveyorParamConfig(),
    parameterValues: { length: 2.0, width: 1.2, showPlateA: false, showPlateB: false },
  });

  // 2) 靠堆垛机 A 侧关、外侧 B 保留防滑落（位于轨道起点端延申处 x=-2.2, z=-2.4，rotation.y = +PI/2）
  //    链条机平行于堆垛机轨道（局部 +X 沿世界 -Z），局部 +Z 指向世界 +X（指向轨道中心延长线垂足），故 stackerSide = 'A'
  const convSideAClosed = createModelEntityFixture({
    id: 'ent_conv_side_a',
    name: 'CONV_SIDE_A_CLOSED',
    sourcePath: 'Models/Model-102-链条机_链条-11112222/model.glb',
    position: { x: -2.2, y: 0, z: -2.4 },
    rotation: { x: 0, y: Math.PI / 2, z: 0 },
    parameterConfig: createChainConveyorParamConfig(),
    parameterValues: { length: 2.0, width: 1.2, showPlateA: false, showPlateB: true },
  });

  // 3) 靠堆垛机 B 侧关、外侧 A 保留防滑落（位于轨道末端 +X 侧 x=2.2, z=19.5，rotation.y = +PI/2）
  //    局部 -Z 指向世界 -X（指向堆垛机轨道！），故 stackerSide = 'B'
  const convSideBClosed = createModelEntityFixture({
    id: 'ent_conv_side_b',
    name: 'CONV_SIDE_B_CLOSED',
    sourcePath: 'Models/Model-102-链条机_链条-11112222/model.glb',
    position: { x: 2.2, y: 0, z: 19.5 },
    rotation: { x: 0, y: Math.PI / 2, z: 0 },
    parameterConfig: createChainConveyorParamConfig(),
    parameterValues: { length: 2.0, width: 1.2, showPlateA: true, showPlateB: false },
  });

  // 4) A/B 侧配反不合规（位于起点端 -X 侧 x=-2.2, z=1.5，stackerSide='A'，却开 A 关 B）
  const convWrongSide = createModelEntityFixture({
    id: 'ent_conv_wrong_side',
    name: 'CONV_WRONG_SIDE',
    sourcePath: 'Models/Model-102-链条机_链条-11112222/model.glb',
    position: { x: -2.2, y: 0, z: 1.5 },
    rotation: { x: 0, y: Math.PI / 2, z: 0 },
    parameterConfig: createChainConveyorParamConfig(),
    parameterValues: { length: 2.0, width: 1.2, showPlateA: true, showPlateB: false },
  });

  // 5) 两侧全开不合规（位于末端 +X 侧 x=2.2, z=21.2，stackerSide='B'，A/B 全开）
  const convBothOpen = createModelEntityFixture({
    id: 'ent_conv_both_open',
    name: 'CONV_BOTH_OPEN',
    sourcePath: 'Models/Model-102-链条机_链条-11112222/model.glb',
    position: { x: 2.2, y: 0, z: 21.2 },
    rotation: { x: 0, y: Math.PI / 2, z: 0 },
    parameterConfig: createChainConveyorParamConfig(),
    parameterValues: { length: 2.0, width: 1.2, showPlateA: true, showPlateB: true },
  });

  // 6) 距轨道 15m 远的普通链条机（不应误判为交接站台）
  const convFarNormal = createModelEntityFixture({
    id: 'ent_conv_far',
    name: 'CONV_FAR_NORMAL',
    sourcePath: 'Models/Model-102-链条机_链条-11112222/model.glb',
    position: { x: 16, y: 0, z: 10 },
    rotation: { x: 0, y: Math.PI / 2, z: 0 },
    parameterConfig: createChainConveyorParamConfig(),
    parameterValues: { length: 2.0, width: 1.2, showPlateA: true, showPlateB: true },
  });

  const base = sceneDocMod.createEmptySceneDocument('双立柱堆垛机交接站台测试');
  const allEnts = [
    stackerEntity,
    convBothClosed,
    convSideAClosed,
    convSideBClosed,
    convWrongSide,
    convBothOpen,
    convFarNormal,
  ];
  const scene: SceneDocument = {
    ...base,
    entityIds: [...base.entityIds, ...allEnts.map((e) => e.id)],
    entities: {
      ...base.entities,
      ...Object.fromEntries(allEnts.map((e) => [e.id, e])),
    },
  };

  const report = cadMod.auditWarehouseCadScene({ scene });
  assert.equal(report.handoffStations.length, 5, '应准确识别沿 +Z 端头轨道分布的 5 台交接站台，排除远处普通段');

  const byName = new Map(report.handoffStations.map((h) => [h.entityName, h]));
  assert.equal(byName.get('CONV_BOTH_CLOSED')?.compliant, true);
  assert.equal(byName.get('CONV_BOTH_CLOSED')?.baffleMode, 'both_closed');

  assert.equal(byName.get('CONV_SIDE_A_CLOSED')?.compliant, true);
  assert.equal(byName.get('CONV_SIDE_A_CLOSED')?.baffleMode, 'stacker_side_closed');
  assert.equal(byName.get('CONV_SIDE_A_CLOSED')?.stackerSide, 'A');

  assert.equal(byName.get('CONV_SIDE_B_CLOSED')?.compliant, true);
  assert.equal(byName.get('CONV_SIDE_B_CLOSED')?.baffleMode, 'stacker_side_closed');
  assert.equal(byName.get('CONV_SIDE_B_CLOSED')?.stackerSide, 'B');

  assert.equal(byName.get('CONV_WRONG_SIDE')?.compliant, false, 'A/B 侧配反必须拦截为不合规');
  assert.equal(byName.get('CONV_WRONG_SIDE')?.stackerSide, 'A');
  assert.equal(byName.get('CONV_BOTH_OPEN')?.compliant, false, '两侧全开必须拦截为不合规');
  assert.equal(byName.get('CONV_BOTH_OPEN')?.stackerSide, 'B');
  assert.equal(byName.has('CONV_FAR_NORMAL'), false, '远处普通输送段不得被误判为交接站台');

  // 测试 previewFixHandoffBaffles：close_both 模式 vs close_stacker_side_only 模式
  const fixBoth = cadMod.previewFixHandoffBaffles({ scene, baffleMode: 'close_both' });
  assert.ok(fixBoth.frozenBatch);
  const bothPairs = fixBoth.frozenBatch!.mutations.map((m) => `${scene.entities[m.entityId].name}.${m.parameterKey}`);
  assert.ok(bothPairs.includes('CONV_BOTH_OPEN.showPlateA'));
  assert.ok(bothPairs.includes('CONV_BOTH_OPEN.showPlateB'));
  assert.ok(bothPairs.includes('CONV_WRONG_SIDE.showPlateA'));
  assert.equal(bothPairs.length, 3);

  const fixSingle = cadMod.previewFixHandoffBaffles({ scene, baffleMode: 'close_stacker_side_only' });
  assert.ok(fixSingle.frozenBatch);
  const singlePairs = fixSingle.frozenBatch!.mutations.map((m) => `${scene.entities[m.entityId].name}.${m.parameterKey}`);
  assert.deepEqual(
    singlePairs.sort(),
    ['CONV_BOTH_OPEN.showPlateB', 'CONV_WRONG_SIDE.showPlateA'],
    '单侧模式应仅关闭靠堆垛机侧挡板并保留外侧防滑落',
  );
  assert.match(fixSingle.card.title, /靠堆垛机一侧/u);

  // 向后兼容测试：无标准双立柱签名、无 specializedMotion 的简化旧堆垛机仍按中心 +X 工作
  const legacyStacker = createModelEntityFixture({
    id: 'ent_legacy_srm',
    name: 'SRM_LEGACY',
    sourcePath: 'Models/legacy_srm.glb',
    position: { x: 0, y: 0, z: 0 },
    rotation: { x: 0, y: 0, z: 0 },
    parameterConfig: createStackerParamConfig(),
    parameterValues: { bodyLength: 20, bodyHeight: 10 },
  });
  const legacyConv = createModelEntityFixture({
    id: 'ent_legacy_conv',
    name: 'LEGACY_CONV',
    sourcePath: 'Models/legacy_chain.glb',
    position: { x: -8, y: 0, z: 2.2 },
    rotation: { x: 0, y: 0, z: 0 },
    parameterConfig: createChainConveyorParamConfig(),
    parameterValues: { showPlateA: true, showPlateB: true },
  });
  const legacyScene: SceneDocument = {
    ...base,
    entityIds: [...base.entityIds, legacyStacker.id, legacyConv.id],
    entities: {
      ...base.entities,
      [legacyStacker.id]: legacyStacker,
      [legacyConv.id]: legacyConv,
    },
  };
  const legacyAudit = cadMod.auditWarehouseCadScene({ scene: legacyScene });
  assert.equal(legacyAudit.handoffStations.length, 1, '旧版中心+X堆垛机夹具应保持兼容');
});

// =============================================================================
// 方向 3：官方模型名解析 + 中文标签优先参数拟合 + 真实设备参数模板
// =============================================================================
test('方向3：官方中文模型名解析屏蔽实例编号改名，且场景模型采集与目录不受误导', () => {
  assert.equal(
    managedMod.extractOfficialModelNameFromPath('Models/Model-1024-辊道输送线-a1b2c3d4/model.glb'),
    '辊道输送线',
  );
  assert.equal(
    managedMod.extractOfficialModelNameFromPath(
      'Models\\Model-2048-%E5%A4%9A%E7%A9%BF%E8%B4%A7%E6%9E%B6-deadbeef\\model.glb',
    ),
    '多穿货架',
  );
  assert.equal(managedMod.isLikelyInstanceCodeName('1178'), true);
  assert.equal(managedMod.isLikelyInstanceCodeName('1排'), true);
  assert.equal(managedMod.isLikelyInstanceCodeName('WL1'), true);
  assert.equal(managedMod.isLikelyInstanceCodeName('DDJ2'), true);
  assert.equal(managedMod.isLikelyInstanceCodeName('辊道输送线'), false);
  assert.equal(managedMod.isLikelyInstanceCodeName('工位一体机'), false);

  // 实体被改名为 "1178"，但路径目录含官方名
  assert.equal(
    managedMod.resolveOfficialModelName({
      sourcePath: 'Models/Model-55-辊道输送线-9f8e7d6c/model.glb',
      entityName: '1178',
    }),
    '辊道输送线',
  );
  // 路径无标准前缀时，优先使用 parameterScriptMetadata.values.deviceName / fields
  assert.equal(
    managedMod.resolveOfficialModelName({
      sourcePath: 'Models/custom_mesh.glb',
      entityName: 'WL1',
      parameterScriptMetadata: [{ values: { deviceName: { value: '新能源货架' } } }],
    }),
    '新能源货架',
  );
  assert.equal(
    managedMod.resolveOfficialModelName({
      sourcePath: 'Models/custom_mesh.glb',
      entityName: '1排',
      parameterScriptMetadata: [{ fields: [{ key: 'deviceName', defaultValue: '多穿货架' }] }],
    }),
    '多穿货架',
  );

  // collectSceneFallbackModelAssets 与 buildCadRegionModelCatalog 均应产出官方中文名
  const renamedEnt = createModelEntityFixture({
    id: 'ent_renamed_roller',
    name: '1178',
    sourcePath: 'Models/Model-55-辊道输送线-9f8e7d6c/model.glb',
  });
  const base = sceneDocMod.createEmptySceneDocument('官方名采集测试');
  const scene: SceneDocument = {
    ...base,
    entityIds: [...base.entityIds, renamedEnt.id],
    entities: { ...base.entities, [renamedEnt.id]: renamedEnt },
  };
  const fallbackAssets = cadMod.collectSceneFallbackModelAssets(scene);
  assert.equal(fallbackAssets.length, 1);
  assert.equal(fallbackAssets[0].displayName, '辊道输送线');

  const catalog = pickerMod.buildCadRegionModelCatalog({ assets: fallbackAssets });
  assert.equal(catalog.items[0].displayName, '辊道输送线');
});

test('方向3：参数拟合中文标签优先纠正长宽反转并覆盖7类真实工业设备模板与边界保护', () => {
  // 1) 辊道输送线：width[长度] / depth[宽度] 英文键名与中文标签相反
  const rollerCfg: ModelParameterConfig = {
    parameters: [
      { key: 'width', label: '长度', type: 'number', defaultValue: 0.9, min: 0.3, max: 20, unit: 'm' },
      { key: 'depth', label: '宽度', type: 'number', defaultValue: 0.69, min: 0.3, max: 5, unit: 'm' },
      { key: 'cloneSpacing', label: '克隆间距', type: 'number', defaultValue: 0.2, min: 0.05, max: 2, unit: 'm' },
      { key: 'platformLength', label: '站台长度', type: 'number', defaultValue: 1.0, min: 0.3, max: 5, unit: 'm' },
    ],
  };
  const rollerRes = cadMod.fitModelParametersToCadFeature(
    rollerCfg,
    { width: 0.9, depth: 0.69, cloneSpacing: 0.2, platformLength: 1.0 },
    { lengthMeters: 4.5, depthMeters: 1.25 },
  );
  assert.equal(rollerRes.nextValues.width, 4.5, '中文标签为「长度」的 width 必须拟合 CAD 长边 4.5m');
  assert.equal(rollerRes.nextValues.depth, 1.25, '中文标签为「宽度」的 depth 必须拟合 CAD 短边 1.25m');
  assert.equal(rollerRes.nextValues.cloneSpacing, 0.2, '附属参数克隆间距不得被误改');
  assert.equal(rollerRes.nextValues.platformLength, 1.0, '附属参数站台长度不得被误改');

  // 2) 多穿货架：优先按当前/目标 slotLength 算 slotCountLength，并保护暂存台与密度
  const shuttleRackCfg: ModelParameterConfig = {
    parameters: [
      { key: 'slotLength', label: '货格长度', type: 'number', defaultValue: 1.2, min: 0.5, max: 3, unit: 'm' },
      { key: 'slotWidth', label: '货格宽度', type: 'number', defaultValue: 0.8, min: 0.4, max: 3, unit: 'm' },
      { key: 'aisleWidth', label: '过道宽度', type: 'number', defaultValue: 0.9, min: 0.5, max: 3, unit: 'm' },
      { key: 'slotCountLength', label: '长度方向货格个数', type: 'number', defaultValue: 10, min: 1, max: 80 },
      { key: 'slotCountHeight', label: '高度方向货格个数', type: 'number', defaultValue: 6, min: 1, max: 30 },
      { key: 'hideOppositeShelf', label: '隐藏对侧货架', type: 'boolean', defaultValue: false },
      { key: 'bufferStationLength', label: '暂存台长度', type: 'number', defaultValue: 1.5, min: 0.5, max: 5, unit: 'm' },
      { key: 'beamDensity', label: '货梁密度', type: 'number', defaultValue: 2, min: 1, max: 10 },
    ],
  };
  const shuttleRes = cadMod.fitModelParametersToCadFeature(
    shuttleRackCfg,
    { slotLength: 1.0, slotWidth: 0.8, aisleWidth: 0.9, slotCountLength: 10, slotCountHeight: 6, hideOppositeShelf: false, bufferStationLength: 1.5, beamDensity: 2 },
    { lengthMeters: 20, depthMeters: 4.0, layers: 8, slotLengthMeters: 1.0, slotWidthMeters: 1.2, aisleWidthMeters: 1.3, hideOppositeShelf: true },
  );
  assert.equal(shuttleRes.nextValues.slotCountLength, 20);
  assert.equal(shuttleRes.nextValues.slotCountHeight, 8);
  assert.equal(shuttleRes.nextValues.slotWidth, 1.2);
  assert.equal(shuttleRes.nextValues.aisleWidth, 1.3);
  assert.equal(shuttleRes.nextValues.hideOppositeShelf, true);
  assert.equal(shuttleRes.nextValues.bufferStationLength, 1.5);
  assert.equal(shuttleRes.nextValues.beamDensity, 2);

  // 3) 新能源货架
  const neRackCfg: ModelParameterConfig = {
    parameters: [
      { key: 'columnCount', label: '列数', type: 'number', defaultValue: 6, min: 1, max: 60, unit: '列' },
      { key: 'cellWidth', label: '列宽', type: 'number', defaultValue: 1.5, min: 0.5, max: 4, unit: 'm' },
      { key: 'cellDepth', label: '货格深度', type: 'number', defaultValue: 1.2, min: 0.5, max: 4, unit: 'm' },
      { key: 'showFireproofBoard', label: '防火板', type: 'boolean', defaultValue: false },
      { key: 'supportLegHeight', label: '支撑脚高度 (m)', type: 'number', defaultValue: 0.3, min: 0.1, max: 2, unit: 'm' },
    ],
  };
  const neRes = cadMod.fitModelParametersToCadFeature(
    neRackCfg,
    { columnCount: 6, cellWidth: 1.5, cellDepth: 1.2, showFireproofBoard: false, supportLegHeight: 0.3 },
    { lengthMeters: 15, depthMeters: 2.2, cellWidthMeters: 1.5, cellDepthMeters: 1.1, showFireproofBoard: true },
  );
  assert.equal(neRes.nextValues.columnCount, 10);
  assert.equal(neRes.nextValues.cellDepth, 1.1);
  assert.equal(neRes.nextValues.showFireproofBoard, true);
  assert.equal(neRes.nextValues.supportLegHeight, 0.3);

  // 4) RGV：轨道长度 trackLength 不得拉爆小车 carLength
  const rgvCfg: ModelParameterConfig = {
    parameters: [
      { key: 'trackLength', label: '轨道长度', type: 'number', defaultValue: 10, min: 2, max: 100, unit: 'm' },
      { key: 'carLength', label: '长度', type: 'number', defaultValue: 1.6, min: 0.5, max: 5, unit: 'm' },
      { key: 'carWidth', label: '宽度', type: 'number', defaultValue: 1.2, min: 0.5, max: 4, unit: 'm' },
      { key: 'showGuardStrip', label: '显示挡条', type: 'boolean', defaultValue: false },
    ],
  };
  const rgvRes = cadMod.fitModelParametersToCadFeature(
    rgvCfg,
    { trackLength: 10, carLength: 1.6, carWidth: 1.2, showGuardStrip: false },
    { lengthMeters: 24, depthMeters: 1.4, trackLengthMeters: 24, showGuardStrip: true },
  );
  assert.equal(rgvRes.nextValues.trackLength, 24);
  assert.equal(rgvRes.nextValues.carLength, 1.6, 'RGV 24m 轨道不得拉爆 carLength');
  assert.equal(rgvRes.nextValues.showGuardStrip, true);

  // 5) 围栏：无论 CAD 轮廓宽度为 0.2m 还是 0.8m，绝对保护护栏薄型材 width=0.138 与 gridGap
  const fenceCfg: ModelParameterConfig = {
    parameters: [
      { key: 'length', label: '长度', type: 'number', defaultValue: 1.8, min: 0.5, max: 50, unit: 'm' },
      { key: 'width', label: '宽度', type: 'number', defaultValue: 0.138, min: 0.05, max: 2, unit: 'm' },
      { key: 'height', label: '高度', type: 'number', defaultValue: 2.2, min: 0.5, max: 5, unit: 'm' },
      { key: 'gridGap', label: '网格间距', type: 'number', defaultValue: 0.1, min: 0.02, max: 1, unit: 'm' },
    ],
  };
  for (const depthMeters of [0.2, 0.8]) {
    const fenceRes = cadMod.fitModelParametersToCadFeature(
      fenceCfg,
      { length: 1.8, width: 0.138, height: 2.2, gridGap: 0.1 },
      { lengthMeters: 11.4, depthMeters },
    );
    assert.equal(fenceRes.nextValues.length, 11.4);
    assert.equal(fenceRes.nextValues.width, 0.138, `围栏薄宽不得被 depthMeters=${depthMeters} 改写`);
    assert.equal(fenceRes.nextValues.gridGap, 0.1);
  }

  // 6) 提升机：仅有 width + depth 无 length，按默认较大轴配 CAD 长边、较小轴配短边
  const liftCfg: ModelParameterConfig = {
    parameters: [
      { key: 'width', label: '宽度', type: 'number', defaultValue: 0.75, min: 0.4, max: 6, unit: 'm' },
      { key: 'depth', label: '深度', type: 'number', defaultValue: 1.2, min: 0.4, max: 6, unit: 'm' },
      { key: 'rollerDensity', label: '滚筒密度', type: 'number', defaultValue: 4, min: 1, max: 20 },
    ],
  };
  const liftRes = cadMod.fitModelParametersToCadFeature(
    liftCfg,
    { width: 0.75, depth: 1.2, rollerDensity: 4 },
    { lengthMeters: 3.1, depthMeters: 1.9 },
  );
  assert.equal(liftRes.nextValues.depth, 3.1);
  assert.equal(liftRes.nextValues.width, 1.9);
  assert.equal(liftRes.nextValues.rollerDensity, 4);

  // 7) 辊筒移载机与越界 clamp / 空配置边界
  const transferCfg: ModelParameterConfig = {
    parameters: [
      { key: 'length', label: '长度', type: 'number', defaultValue: 1.95, min: 0.5, max: 4.0, unit: 'm' },
      { key: 'width', label: '宽度', type: 'number', defaultValue: 0.69, min: 0.4, max: 3.0, unit: 'm' },
      { key: 'transferSpacing', label: '移栽间距', type: 'number', defaultValue: 0.25, min: 0.1, max: 1, unit: 'm' },
    ],
  };
  const transferRes = cadMod.fitModelParametersToCadFeature(
    transferCfg,
    { length: 1.95, width: 0.69, transferSpacing: 0.25 },
    { lengthMeters: 9.0, depthMeters: 1.4 },
  );
  assert.equal(transferRes.nextValues.length, 4.0, '超出 max 应按约束安全裁剪');
  assert.equal(transferRes.nextValues.width, 1.4);
  assert.equal(transferRes.nextValues.transferSpacing, 0.25);
  assert.ok(transferRes.warnings.length >= 1, '越界裁剪应产生警告');

  const emptyRes = cadMod.fitModelParametersToCadFeature(undefined, {}, { lengthMeters: 2, depthMeters: 1 });
  assert.equal(emptyRes.changes.length, 0);
});

// =============================================================================
// 方向 4：参考样板场景（.scene.json）校准学习 + 边界错误处理 + 框选区联动 + ToolRegistry + UI
// =============================================================================
function buildSyntheticReferenceScene(): SceneDocument {
  const base = sceneDocMod.createEmptySceneDocument('合成样板工厂');
  const ents: Entity[] = [];
  // 8 台核心机电设备在精确主地坪 Y = 1.5752m（围栏在 1.588m，验证 5mm 精分箱不被拉偏）
  for (let i = 0; i < 6; i += 1) {
    ents.push(
      createModelEntityFixture({
        id: `ref_roller_${i}`,
        name: `11${i}0`,
        sourcePath: 'Models/Model-201-辊道输送线-11aa22bb/model.glb',
        position: { x: i * 3, y: 1.5752, z: 0 },
        parameterConfig: {
          parameters: [
            { key: 'width', label: '长度', type: 'number', defaultValue: 1.0, min: 0.3, max: 20, unit: 'm' },
            { key: 'depth', label: '宽度', type: 'number', defaultValue: 0.8, min: 0.3, max: 5, unit: 'm' },
          ],
        },
        parameterValues: { width: 2.0, depth: 1.1 },
      }),
    );
  }
  // 7 段围栏在 Y = 1.588m（验证主地坪仍精准锁定核心工艺设备 1.5752m，而 1.588m 作为层级记录）
  for (let i = 0; i < 7; i += 1) {
    ents.push(
      createModelEntityFixture({
        id: `ref_fence_${i}`,
        name: `WL${i + 1}`,
        sourcePath: 'Models/Model-202-围栏-33cc44dd/model.glb',
        position: { x: i * 2, y: 1.588, z: -5 },
      }),
    );
  }
  // 3 台工位一体机（非单位缩放 0.01，落地标高 1.5752m）
  for (let i = 0; i < 3; i += 1) {
    ents.push(
      createModelEntityFixture({
        id: `ref_ws_${i}`,
        name: `工位一体机_${i + 1}`,
        sourcePath: 'Models/Model-203-工位一体机-55ee66ff/model.glb',
        position: { x: 10 + i * 2, y: 1.5752, z: 5 },
        scale: { x: 0.01, y: 0.01, z: 0.01 },
      }),
    );
  }
  // 1 台 LED（短英文官方名，验证词边界不误伤 LEDGER）
  ents.push(
    createModelEntityFixture({
      id: 'ref_led_1',
      name: 'LED1',
      sourcePath: 'Models/Model-204-LED-77aa88bb/model.glb',
      position: { x: 5, y: 4.5, z: 5 },
    }),
  );
  // 1 台双立柱堆垛机（modelForwardAxis 为空，+Z 端头基准）
  ents.push(
    createModelEntityFixture({
      id: 'ref_ddj_1',
      name: 'DDJ1',
      sourcePath: 'Models/Model-205-双立柱堆垛机-99cc00dd/EQ_双立柱单工堆垛机_修改.glb',
      position: { x: 0, y: 1.5752, z: 10 },
      parameterConfig: createStackerParamConfig(),
      parameterValues: { bodyLength: 24, bodyHeight: 14 },
      dataDrivenConfig: {
        device: { devType: 'stacker' },
        specializedMotion: { travel: { enabled: true } },
      },
    }),
  );

  return {
    ...base,
    entityIds: [...base.entityIds, ...ents.map((e) => e.id)],
    entities: {
      ...base.entities,
      ...Object.fromEntries(ents.map((e) => [e.id, e])),
    },
  };
}

test('方向4：parseSceneDocumentFromReferenceJson 兼容多种包裹格式并严格拦截非法输入', () => {
  const refScene = buildSyntheticReferenceScene();

  // 直接 SceneDocument
  const parsedDirect = cadMod.parseSceneDocumentFromReferenceJson(JSON.stringify(refScene));
  assert.equal(parsedDirect.name, '合成样板工厂');
  assert.equal(parsedDirect.entityIds.length, refScene.entityIds.length);

  // { version: 7, scene } 文件格式
  const parsedWrapped = cadMod.parseSceneDocumentFromReferenceJson(
    JSON.stringify({ version: 7, units: 'meter', scene: refScene }),
  );
  assert.equal(parsedWrapped.name, '合成样板工厂');

  // { document } 格式
  const parsedDocWrap = cadMod.parseSceneDocumentFromReferenceJson(
    JSON.stringify({ document: refScene }),
  );
  assert.equal(parsedDocWrap.name, '合成样板工厂');

  // 非法错误路径 + 空实体场景安全学习边界
  assert.throws(() => cadMod.parseSceneDocumentFromReferenceJson(''), /空|JSON/u);
  assert.throws(() => cadMod.parseSceneDocumentFromReferenceJson('{invalid'), /JSON/u);
  assert.throws(() => cadMod.parseSceneDocumentFromReferenceJson('{"hello":"world"}'), /entities|场景/u);
  const emptyDoc = cadMod.parseSceneDocumentFromReferenceJson('{"entities":{}}');
  assert.equal(emptyDoc.entityIds.length, 0);
  const emptyProfile = cadMod.learnCadReferenceSceneProfile(emptyDoc, { sourceLabel: 'empty.scene.json' });
  assert.equal(emptyProfile.modelTemplates.length, 0);
});

test('方向4：参考样板学习主地坪/0.01缩放/轴向/词边界，并贯穿 ToolRegistry、框选区摆放校准与 UI 卡片渲染', async () => {
  const refScene = buildSyntheticReferenceScene();
  const profile = cadMod.learnCadReferenceSceneProfile(refScene, {
    sourceLabel: '合成样板工厂.scene.json',
  });

  // 1) 验证参考样板学习成果
  assert.ok(
    Math.abs(profile.dominantGroundYMeters - 1.5752) < 0.005,
    `主地坪标高应精准学习为 1.5752m（不被围栏 1.588m 拉偏），实际=${profile.dominantGroundYMeters}`,
  );
  const wsTpl = profile.modelTemplates.find((t) => t.officialName === '工位一体机');
  assert.ok(wsTpl, '应学出「工位一体机」模型模板');
  assert.equal(wsTpl!.hasNonUnitScale, true);
  assert.deepEqual(wsTpl!.typicalScale, { x: 0.01, y: 0.01, z: 0.01 });

  const ddjTpl = profile.modelTemplates.find((t) => t.officialName === '双立柱堆垛机');
  assert.ok(ddjTpl);
  assert.equal(ddjTpl!.inferredForwardAxis, '+z');
  assert.equal(ddjTpl!.railOriginMode, 'start_end');

  // 英文短词边界防护：LED 不得误匹配 LEDGER
  assert.ok(cadMod.matchReferenceTextAnchor(profile, '现场 LED 看板'), '独立 LED 应匹配');
  assert.equal(cadMod.matchReferenceTextAnchor(profile, 'LEDGER_ROOM_1'), null, 'LEDGER 不得被 LED 误匹配');

  // 2) 验证外部状态 store 与 buildEditorSceneContextSummary 透传
  refStateMod.clearActiveCadReferenceSceneProfile();
  assert.equal(refStateMod.getActiveCadReferenceSceneProfile(), null);
  refStateMod.setActiveCadReferenceSceneProfile(profile);
  const ctxSummary = uiUtilsMod.buildEditorSceneContextSummary(refScene, [], null);
  assert.equal(ctxSummary.activeCadReferenceScene?.sceneName, '合成样板工厂');
  assert.equal(ctxSummary.activeCadReferenceScene?.dominantGroundYMeters, profile.dominantGroundYMeters);

  // 3) 验证工具定义拆离不破坏既有长度契约，且 ToolRegistry 端到端闭环（含 load/inspect/clear/报错）
  assert.equal(cadMod.CAD_AGENT_TOOL_DEFINITIONS.length, 10);
  assert.equal(cadMod.CAD_REFERENCE_SCENE_TOOL_DEFINITIONS.length, 2);

  const mockAdapter = {
    getSnapshot: () => ({
      scene: refScene,
      history: { undoStack: [], redoStack: [] },
      hierarchySelectionIds: [],
      runtimeMode: 'edit' as const,
      assets: cadMod.collectSceneFallbackModelAssets(refScene),
    }),
    commitSceneAndHistory: () => {},
  };

  // clear -> inspect (未关联)
  const clearRes = await registryMod.invokeEditorAgentRendererTool(
    { invocationId: 'inv_ref_clear', sessionId: 'ses_ref', toolName: 'inspect_cad_reference_scene', args: { clear: true } },
    mockAdapter as never,
  );
  assert.equal(clearRes.ok, true);
  assert.equal(refStateMod.getActiveCadReferenceSceneProfile(), null);

  const inspectEmpty = await registryMod.invokeEditorAgentRendererTool(
    { invocationId: 'inv_ref_empty', sessionId: 'ses_ref', toolName: 'inspect_cad_reference_scene', args: {} },
    mockAdapter as never,
  );
  assert.equal(inspectEmpty.ok, true);
  assert.match(inspectEmpty.summary, /尚未关联/u);

  // 缺失参数错误路径
  const invalidCall = await registryMod.invokeEditorAgentRendererTool(
    { invocationId: 'inv_ref_err', sessionId: 'ses_ref', toolName: 'load_cad_reference_scene', args: {} },
    mockAdapter as never,
  );
  assert.equal(invalidCall.ok, false);

  // 通过 sceneJson 加载（外层包裹 { version: 7, scene } 格式）
  const loadJsonRes = await registryMod.invokeEditorAgentRendererTool(
    {
      invocationId: 'inv_ref_json',
      sessionId: 'ses_ref',
      toolName: 'load_cad_reference_scene',
      args: {
        sceneJson: JSON.stringify({ version: 7, scene: refScene }),
        sourceLabel: '离线样板.scene.json',
      },
    },
    mockAdapter as never,
  );
  assert.equal(loadJsonRes.ok, true);
  assert.equal(refStateMod.getActiveCadReferenceSceneProfile()?.sourceLabel, '离线样板.scene.json');

  // useCurrentScene 加载 + inspect 详情
  const loadCurrentRes = await registryMod.invokeEditorAgentRendererTool(
    {
      invocationId: 'inv_ref_cur',
      sessionId: 'ses_ref',
      toolName: 'load_cad_reference_scene',
      args: { useCurrentScene: true },
    },
    mockAdapter as never,
  );
  assert.equal(loadCurrentRes.ok, true);
  assert.ok(refStateMod.getActiveCadReferenceSceneProfile());

  const inspectLoaded = await registryMod.invokeEditorAgentRendererTool(
    { invocationId: 'inv_ref_detail', sessionId: 'ses_ref', toolName: 'inspect_cad_reference_scene', args: { query: '工位一体机' } },
    mockAdapter as never,
  );
  assert.equal(inspectLoaded.ok, true);
  assert.match(inspectLoaded.summary, /合成样板工厂/u);

  // 4) 端到端验证：空白场景导入合成 DXF + 3D 视口 CAD 框选区域（regionBounds）+ 参考样板校准摆放
  const blocksBody = [
    '0\nBLOCK\n8\n0\n2\nSRM_BAY_BLOCK\n10\n0\n20\n0',
    makeRectLwpolyline('堆垛机', 0, 0, 20000, 1800),
    '0\nENDBLK',
  ].join('\n');
  const entitiesBody = [
    // 区域 A：工位一体机锚点（位于 x=10m, z=10m）
    makeTextEntity('文字', 10000, 10000, '工位一体机'),
    // 区域 B：双立柱堆垛机块（位于 x=40m, z=10m，长边沿 X 轴 20m）
    makeInsertEntity('堆垛机', 'SRM_BAY_BLOCK', 40000, 10000),
  ].join('\n');
  const dxfText = wrapDxf(blocksBody, entitiesBody);
  const parsedDxf = cadMod.parseRawDxfForCadAgent(dxfText, { includeAnnotations: true });
  const { scene: emptyWorkScene, cadEntityId } = createCadSceneWithParseResult(parsedDxf);
  const imported = cadMod.analyzeImportedCad(emptyWorkScene, {
    parseResultsByEntityId: { [cadEntityId]: parsedDxf },
  });
  const drawing = imported.primaryDrawing!;
  const libraryAssets: AssetEntry[] = cadMod.collectSceneFallbackModelAssets(refScene);

  const extractedAll = cadMod.extractCadEquipmentFeatures(drawing, { referenceProfile: profile });
  const wsFeature = extractedAll.features.find(
    (f) => f.sourceKind === 'annotation_anchor' && f.nearbyAnnotations.some((a) => /工位一体机/u.test(a)),
  );
  assert.ok(wsFeature, '应提取到「工位一体机」中文标注锚点');

  // 仅框选「工位一体机」周围 6m x 6m 局部区域（排除远处堆垛机）
  const regionPlan = cadMod.previewCadEquipmentPlacementPlan({
    scene: emptyWorkScene,
    drawing,
    availableLibraryAssets: libraryAssets,
    regionBounds: {
      minX: wsFeature.center.x - 3,
      maxX: wsFeature.center.x + 3,
      minZ: wsFeature.center.z - 3,
      maxZ: wsFeature.center.z + 3,
    },
    referenceProfile: profile,
  });
  assert.equal(regionPlan.frozenPlan?.placements.length, 1, '局部框选区域应仅计划区域内的 1 台工位一体机，不含远处堆垛机');
  const wsPlacement = regionPlan.frozenPlan?.placements.find(
    (p) => p.kind === 'model' && p.modelSpec.displayName === '工位一体机',
  );
  assert.ok(wsPlacement && wsPlacement.kind === 'model', '框选区域应匹配并计划摆放「工位一体机」真实模型');
  assert.ok(
    Math.abs(wsPlacement.position.y - 1.5752) < 0.005,
    `参考样板应将工位一体机落地标高校准为 1.5752m，实际=${wsPlacement.position.y}`,
  );
  assert.deepEqual(
    wsPlacement.scale,
    { x: 0.01, y: 0.01, z: 0.01 },
    '参考样板应将工位一体机缩放自动校准为 0.01',
  );
  assert.equal(regionPlan.card.referenceSceneName, '合成样板工厂');
  assert.ok((regionPlan.card.referenceSceneCalibratedCount ?? 0) >= 1);

  // 全图摆放同时检查双立柱堆垛机（长边沿世界 +X 轴，模型局部前进轴为 +Z，因此 yaw 必须精确为 +PI/2 且端头原点补偿半个轨长）
  const fullPlan = cadMod.previewCadEquipmentPlacementPlan({
    scene: emptyWorkScene,
    drawing,
    availableLibraryAssets: libraryAssets,
    referenceProfile: profile,
  });
  const srmFeature = extractedAll.features.find((f) => f.category === 'stacker');
  assert.ok(srmFeature, '应提取到双立柱堆垛机特征');
  const srmPlacement = fullPlan.frozenPlan?.placements.find(
    (p) => p.kind === 'model' && /堆垛机/u.test(p.modelSpec.displayName),
  );
  assert.ok(srmPlacement && srmPlacement.kind === 'model', '全图模式应匹配双立柱堆垛机');
  assert.ok(
    Math.abs(srmPlacement.rotation.y - Math.PI / 2) < 0.05,
    `局部+Z前进轴堆垛机沿世界+X轴轨道摆放时，yaw 必须精确为 +PI/2（不可反转为 -PI/2），实际 rotation.y=${srmPlacement.rotation.y}`,
  );
  // 校验端头基准偏移：轨道长 20m、中心在 srmFeature.center.x，沿 +X 延伸时端头原点应在 center.x - 10
  const expectedStartX = srmFeature.center.x - 10;
  assert.ok(
    Math.abs(srmPlacement.position.x - expectedStartX) < 0.1,
    `端头基准双立柱堆垛机原点应落于轨道起点端头 x≈${expectedStartX}（而非中心 ${srmFeature.center.x}），实际=${srmPlacement.position.x}`,
  );

  // 验证卡片 SSR 渲染包含参考样板徽标信息
  const cardHtml = renderToStaticMarkup(
    React.createElement(cardsMod.CadEquipmentPlacementPlanCard, {
      card: regionPlan.card,
    }),
  );
  assert.match(cardHtml, /合成样板工厂/u, '摆放方案卡片应渲染参考样板名称徽标');

  // 清理全局外部状态，避免污染同进程其他测试
  refStateMod.clearActiveCadReferenceSceneProfile();
});

// =============================================================================
// 回归专项：覆盖 Review 阶段暴露出的端头堆垛机闭环、mm 货格单位、无 entityIds 防崩溃、
// 卡片重算保留参考样板与主进程参考样板文件安全校验
// =============================================================================
test('回归1：双立柱堆垛机端头基准摆放→交接站台复核→静态贴合度审计全链路零偏移闭环（含显式 modelForwardAxis=+z）', () => {
  const refScene = buildSyntheticReferenceScene();
  const profile = cadMod.learnCadReferenceSceneProfile(refScene);
  const blocksBody = [
    '0\nBLOCK\n8\n0\n2\nSRM_BAY_20M\n10\n0\n20\n0',
    makeRectLwpolyline('堆垛机', 0, 0, 20000, 1600),
    '0\nENDBLK',
  ].join('\n');
  const dxfText = wrapDxf(blocksBody, makeInsertEntity('堆垛机', 'SRM_BAY_20M', 0, 0));
  const parsed = cadMod.parseRawDxfForCadAgent(dxfText);
  const { scene: emptyScene, cadEntityId } = createCadSceneWithParseResult(parsed);
  const drawing = cadMod.analyzeImportedCad(emptyScene, {
    parseResultsByEntityId: { [cadEntityId]: parsed },
  }).primaryDrawing!;
  const srmFeat = cadMod.extractCadEquipmentFeatures(drawing, { referenceProfile: profile }).features.find(
    (f) => f.category === 'stacker',
  )!;

  const plan = cadMod.previewCadEquipmentPlacementPlan({
    scene: emptyScene,
    drawing,
    availableLibraryAssets: cadMod.collectSceneFallbackModelAssets(refScene),
    referenceProfile: profile,
  });
  const applied = cadMod.applyCadEquipmentPlacementPlan(
    emptyScene,
    { undoStack: [], redoStack: [] },
    plan.frozenPlan!,
  );
  const placedStacker = applied.createdEntityIds
    .map((id) => applied.scene.entities[id])
    .find((e) => e && !e.isFolder && e.components.modelAsset && /堆垛机/u.test(e.name))!;
  assert.ok(placedStacker, '应成功写入双立柱堆垛机实体');

  // 在轨道两端各放一台交接站台链条机（起点端 x = center.x - 10，末端 x = center.x + 10）
  const startConv = createModelEntityFixture({
    id: 'ent_handoff_start',
    name: 'HO_START',
    sourcePath: 'Models/Model-102-链条机_链条-11112222/model.glb',
    position: { x: srmFeat.center.x - 10, y: 1.5752, z: srmFeat.center.z + 2.0 },
    rotation: { x: 0, y: Math.PI, z: 0 },
    parameterConfig: createChainConveyorParamConfig(),
    parameterValues: { length: 2, width: 1.2, showPlateA: false, showPlateB: true },
  });
  const endConv = createModelEntityFixture({
    id: 'ent_handoff_end',
    name: 'HO_END',
    sourcePath: 'Models/Model-102-链条机_链条-11112222/model.glb',
    position: { x: srmFeat.center.x + 10, y: 1.5752, z: srmFeat.center.z + 2.0 },
    rotation: { x: 0, y: Math.PI, z: 0 },
    parameterConfig: createChainConveyorParamConfig(),
    parameterValues: { length: 2, width: 1.2, showPlateA: true, showPlateB: true },
  });
  const auditScene: SceneDocument = {
    ...applied.scene,
    entityIds: [...applied.scene.entityIds, startConv.id, endConv.id],
    entities: {
      ...applied.scene.entities,
      [startConv.id]: startConv,
      [endConv.id]: endConv,
    },
  };

  // 若端头原点未补偿，起点端或末端站台必定漏检；补偿后两端交接站台均须精准检出
  const whAudit = cadMod.auditWarehouseCadScene({
    scene: auditScene,
    drawing,
    referenceProfile: profile,
  });
  assert.equal(whAudit.handoffStations.length, 2, '端头补偿摆放后，轨道起点端和末端两台交接站台必须全部检出');
  const byName = new Map(whAudit.handoffStations.map((h) => [h.entityName, h]));
  assert.equal(byName.get('HO_START')?.compliant, true);
  assert.equal(byName.get('HO_END')?.compliant, false);

  // 显式声明 modelForwardAxis='+z' 的标准双立柱堆垛机仍保持端头基准，不得回退为 center
  const explicitPlusZStacker: Entity = {
    ...placedStacker,
    components: {
      ...placedStacker.components,
      modelAsset: {
        ...placedStacker.components.modelAsset!,
        dataDrivenConfig: {
          ...placedStacker.components.modelAsset!.dataDrivenConfig,
          device: {
            ...(placedStacker.components.modelAsset!.dataDrivenConfig?.device ?? { devType: 'stacker' }),
            modelForwardAxis: '+z' as never,
          },
        } as never,
      },
    },
  };
  const explicitScene: SceneDocument = {
    ...auditScene,
    entities: { ...auditScene.entities, [placedStacker.id]: explicitPlusZStacker },
  };
  const explicitAudit = cadMod.auditWarehouseCadScene({
    scene: explicitScene,
    referenceProfile: profile,
  });
  assert.equal(explicitAudit.handoffStations.length, 2, '显式 modelForwardAxis=+z 的双立柱堆垛机仍须保持端头基准');

  // 静态贴合度审计（无 Babylon worldBounds）对端头基准堆垛机不应误报 10m 中心偏差或 90° 朝向偏差
  const alignAudit = cadMod.auditCadSceneAlignment({
    scene: applied.scene,
    drawing,
    referenceProfile: profile,
  });
  const stackerIssue = alignAudit.issues.find((i) => i.entityId === placedStacker.id);
  assert.ok(
    !stackerIssue || (stackerIssue.centerDeviationMeters < 0.1 && stackerIssue.yawDeviationDeg < 1),
    `端头基准双立柱堆垛机落位后静态对齐审计不应误报中心/朝向偏差，实际=${JSON.stringify(stackerIssue)}`,
  );
});

test('回归2：mm单位货格推算列数、英文/单字反转标签、围栏历史脏宽保护与带扩展名模型路径解析', () => {
  // 1) mm 单位 slotLength=1200mm 对应 1.2m，24m 货架应推出 20 列（而非误除 1200 得出 1 列）
  const mmShuttleCfg: ModelParameterConfig = {
    parameters: [
      { key: 'slotLength', label: '货格长度', type: 'number', defaultValue: 1200, min: 500, max: 3000, unit: 'mm' },
      { key: 'slotCountLength', label: '长度方向货格个数', type: 'number', defaultValue: 5, min: 1, max: 80 },
    ],
  };
  const mmRes = cadMod.fitModelParametersToCadFeature(
    mmShuttleCfg,
    { slotLength: 1200, slotCountLength: 5 },
    { lengthMeters: 24, depthMeters: 3.6 },
  );
  assert.equal(mmRes.nextValues.slotCountLength, 20, 'mm 单位货格长度 1200mm 必须先换算为 1.2m 再计算 24m 列数=20');

  // 2) 英文反转标签与中文单字标签
  const enReversedCfg: ModelParameterConfig = {
    parameters: [
      { key: 'width', label: 'Length', type: 'number', defaultValue: 1, min: 0.3, max: 20, unit: 'm' },
      { key: 'depth', label: 'Width', type: 'number', defaultValue: 0.8, min: 0.3, max: 5, unit: 'm' },
    ],
  };
  const enRes = cadMod.fitModelParametersToCadFeature(
    enReversedCfg,
    { width: 1, depth: 0.8 },
    { lengthMeters: 5.5, depthMeters: 1.4 },
  );
  assert.equal(enRes.nextValues.width, 5.5);
  assert.equal(enRes.nextValues.depth, 1.4);

  const shortZhCfg: ModelParameterConfig = {
    parameters: [
      { key: 'width', label: '长(m)', type: 'number', defaultValue: 1, min: 0.3, max: 20, unit: 'm' },
      { key: 'depth', label: '宽(m)', type: 'number', defaultValue: 0.8, min: 0.3, max: 5, unit: 'm' },
    ],
  };
  const shortZhRes = cadMod.fitModelParametersToCadFeature(
    shortZhCfg,
    { width: 1, depth: 0.8 },
    { lengthMeters: 6.2, depthMeters: 1.3 },
  );
  assert.equal(shortZhRes.nextValues.width, 6.2);
  assert.equal(shortZhRes.nextValues.depth, 1.3);

  // 3) 围栏历史脏值保护：即便旧场景里 width 曾被误改为 0.8，因 defaultValue=0.138 <= 0.35 仍受保护
  const fenceCfg: ModelParameterConfig = {
    parameters: [
      { key: 'length', label: '长度', type: 'number', defaultValue: 1.8, min: 0.5, max: 50, unit: 'm' },
      { key: 'width', label: '宽度', type: 'number', defaultValue: 0.138, min: 0.05, max: 2, unit: 'm' },
      { key: 'gridGap', label: '网格间距', type: 'number', defaultValue: 0.1, min: 0.02, max: 1, unit: 'm' },
    ],
  };
  const dirtyFenceRes = cadMod.fitModelParametersToCadFeature(
    fenceCfg,
    { length: 2.0, width: 0.8, gridGap: 0.1 },
    { lengthMeters: 9.5, depthMeters: 1.6 },
  );
  assert.equal(dirtyFenceRes.nextValues.length, 9.5);
  assert.equal(dirtyFenceRes.nextValues.width, 0.8, '围栏薄宽在默认<=0.35m时不得再被 CAD 轮廓宽度覆写为 1.6');

  // 4) 文件名形态带 .glb 扩展名的 Model-<id>-<name>-<hash>.glb 路径解析
  assert.equal(
    managedMod.extractOfficialModelNameFromPath('Assets/Models/Model-55-辊道输送线-a1b2c3d4.glb'),
    '辊道输送线',
  );
});

test('回归3：参考样板防崩溃（缺 entityIds/transform）、卡片原地重算不丢样板标高与缩放、朝向习惯应用及主进程文件安全校验', async () => {
  // 1) 无 entityIds 原始对象与缺失 transform 的损坏实体均不得崩溃
  const minimalProfile = cadMod.learnCadReferenceSceneProfile({ entities: {} });
  assert.equal(minimalProfile.modelTemplates.length, 0);

  const partialEntityProfile = cadMod.learnCadReferenceSceneProfile({
    entities: {
      broken_1: {
        id: 'broken_1',
        name: '电柜',
        components: {
          modelAsset: { sourcePath: 'Models/Model-99-电柜-11223344/cabinet.glb', sourceUrl: 'editor-asset://project/Models/Model-99-电柜-11223344/cabinet.glb' },
        },
      },
    },
  });
  assert.equal(partialEntityProfile.modelTemplates.length, 1);
  assert.equal(partialEntityProfile.modelTemplates[0].officialName, '电柜');

  // 2) 样板朝向习惯（电柜统一 90°）应自动校准无方向文字锚点，且卡片原地重算回传 elevationOffsetMeters: 0 不得丢标高/缩放/徽标
  const refScene = buildSyntheticReferenceScene();
  const cabinetEnt = createModelEntityFixture({
    id: 'ref_cab_1',
    name: '电柜1',
    sourcePath: 'Models/Model-206-电柜-12345678/cabinet.glb',
    position: { x: 20, y: 1.5752, z: 5 },
    rotation: { x: 0, y: Math.PI / 2, z: 0 },
  });
  const refSceneWithCab: SceneDocument = {
    ...refScene,
    entityIds: [...refScene.entityIds, cabinetEnt.id],
    entities: { ...refScene.entities, [cabinetEnt.id]: cabinetEnt },
  };
  const profile = cadMod.learnCadReferenceSceneProfile(refSceneWithCab);
  refStateMod.setActiveCadReferenceSceneProfile(profile);

  const dxfText = wrapDxf('', [makeTextEntity('文字', 10000, 10000, '工位一体机'), makeTextEntity('文字', 15000, 10000, '电柜')].join('\n'));
  const parsed = cadMod.parseRawDxfForCadAgent(dxfText);
  const { scene: workScene, cadEntityId } = createCadSceneWithParseResult(parsed);
  const assets = cadMod.collectSceneFallbackModelAssets(refSceneWithCab);

  // 模拟卡片原地重算（与 EditorAgentCards.tsx 完全一致地回传 elevationOffsetMeters: 0 且不显式传 referenceProfile）
  const recalcAdapter = {
    getSnapshot: () => ({
      scene: workScene,
      history: { undoStack: [], redoStack: [] },
      hierarchySelectionIds: [],
      runtimeMode: 'edit' as const,
      projectAssets: assets,
    }),
    loadCadParseResults: async () => ({ [cadEntityId]: parsed }),
    commitSceneAndHistory: () => {},
  };
  const recalcCard = await registryMod.recalculateCadEquipmentPlacementForCard(
    {
      cadEntityId,
      elevationOffsetMeters: 0,
      autoFitParameters: true,
    },
    recalcAdapter as never,
  );
  assert.ok(recalcCard, '卡片原地重算应成功返回更新后的摆放卡片');
  assert.equal(recalcCard!.referenceSceneName, '合成样板工厂', '重算卡片必须保留活跃参考样板名称');
  assert.ok((recalcCard!.referenceSceneCalibratedCount ?? 0) >= 2, '重算卡片必须继续应用参考样板校准');
  const frozenPlacements = (recalcCard!.frozenPlan as { placements: Array<{ kind: string; position: { y: number }; rotation: { y: number }; scale: { x: number }; modelSpec?: { displayName: string } }> }).placements;
  const recalcWs = frozenPlacements.find((p) => p.modelSpec?.displayName === '工位一体机');
  const recalcCab = frozenPlacements.find((p) => p.modelSpec?.displayName === '电柜');
  assert.ok(recalcWs && Math.abs(recalcWs.position.y - 1.5752) < 0.005, '卡片回传 elevationOffsetMeters=0 重算时不得丢失参考样板标高 1.5752m');
  assert.equal(recalcWs!.scale.x, 0.01, '卡片原地重算时不得丢失参考样板 0.01 缩放');
  assert.ok(
    recalcCab && Math.abs(recalcCab.rotation.y - Math.PI / 2) < 0.05,
    `无方向中文文字锚点「电柜」应采信参考样板主朝向 90°，实际=${recalcCab?.rotation.y}`,
  );

  // 3) 主进程参考样板文件安全校验器 readAndValidateReferenceSceneFile 全边界隔离单测
  const validPath = path.join(temporaryDir, 'valid.scene.json');
  await writeFile(validPath, JSON.stringify({ version: 7, scene: refSceneWithCab }), 'utf8');
  const validRes = readAndValidateReferenceSceneFile(validPath);
  assert.equal(validRes.errorMessage, null);
  assert.ok(validRes.content && validRes.fileName === 'valid.scene.json');

  const wrongExtPath = path.join(temporaryDir, 'bad.txt');
  await writeFile(wrongExtPath, '{}', 'utf8');
  assert.match(readAndValidateReferenceSceneFile(wrongExtPath).errorMessage ?? '', /\.scene\.json/u);

  const emptyPath = path.join(temporaryDir, 'empty.scene.json');
  await writeFile(emptyPath, '', 'utf8');
  assert.match(readAndValidateReferenceSceneFile(emptyPath).errorMessage ?? '', /为空|64MB/u);

  const hugePath = path.join(temporaryDir, 'huge.scene.json');
  await writeFile(hugePath, '', 'utf8');
  await truncate(hugePath, REFERENCE_SCENE_FILE_MAX_BYTES + 1);
  assert.match(readAndValidateReferenceSceneFile(hugePath).errorMessage ?? '', /64MB/u);

  const nulPath = path.join(temporaryDir, 'nul.scene.json');
  await writeFile(nulPath, '{"entities":{}\u0000}', 'utf8');
  assert.match(readAndValidateReferenceSceneFile(nulPath).errorMessage ?? '', /空字节/u);

  const badUtf8Path = path.join(temporaryDir, 'bad-utf8.scene.json');
  await writeFile(badUtf8Path, Buffer.from([0x7b, 0xff, 0xfe, 0x7d]));
  assert.match(readAndValidateReferenceSceneFile(badUtf8Path).errorMessage ?? '', /UTF-8/u);

  const arrEntitiesPath = path.join(temporaryDir, 'arr-entities.scene.json');
  await writeFile(arrEntitiesPath, '{"entities":[]}', 'utf8');
  assert.match(readAndValidateReferenceSceneFile(arrEntitiesPath).errorMessage ?? '', /entities/u);

  const badJsonPath = path.join(temporaryDir, 'broken.scene.json');
  await writeFile(badJsonPath, '{not-json', 'utf8');
  assert.match(readAndValidateReferenceSceneFile(badJsonPath).errorMessage ?? '', /失败/u);

  const dirJsonPath = path.join(temporaryDir, 'folder.scene.json');
  await mkdir(dirJsonPath, { recursive: true });
  assert.match(readAndValidateReferenceSceneFile(dirJsonPath).errorMessage ?? '', /有效文件/u);

  refStateMod.clearActiveCadReferenceSceneProfile();
});
