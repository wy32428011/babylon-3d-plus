import assert from 'node:assert/strict';
import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import { pathToFileURL } from 'node:url';
import { build } from 'vite';
import { NullEngine } from '@babylonjs/core/Engines/nullEngine.js';
import { Scene } from '@babylonjs/core/scene.js';
import { AgentConfirmationService } from '../../electron/editor-agent/agentConfirmationService.ts';
import { createAgentLicenseService } from '../../electron/editor-agent/agentLicenseService.ts';
import type { AgentSafeStorageCipher } from '../../electron/editor-agent/agentLicenseStore.ts';
import { AgentLicenseVerifier } from '../../electron/editor-agent/agentLicenseVerifier.ts';
import { EditorMachineFingerprint } from '../../electron/license/editorMachineFingerprint.ts';
import {
  EDITOR_AGENT_FEATURES,
  EDITOR_AGENT_LICENSE_PRODUCT_CODE,
  EDITOR_AGENT_LICENSE_TOKEN_PREFIX,
} from '../../electron/shared/editorAgent.ts';
import type { AssetEntry } from '../../src/editor/assets/AssetDatabase.ts';
import type { CadReferenceParseResult } from '../../src/editor/cad/cadReferenceCore.ts';
import type { Entity } from '../../src/editor/model/Entity.ts';
import type { SceneDocument } from '../../src/editor/model/SceneDocument.ts';
import { CadPlacementRegionHighlightRuntime } from '../../src/runtime/babylon/overlays/CadPlacementRegionHighlightRuntime.ts';
import { CadRegionSelectionRuntime } from '../../src/runtime/babylon/overlays/CadRegionSelectionRuntime.ts';

// 轻量 Vite SSR 预打包，兼容 node --experimental-strip-types 与渲染进程无扩展名模块解析。
const temporaryDir = await mkdtemp(path.join(os.tmpdir(), 'cad-scene-construction-test-'));
after(() => rm(temporaryDir, { recursive: true, force: true }));

const ssrEntries = [
  'src/editor/agent/cad/index.ts',
  'src/editor/agent/parametric/index.ts',
  'src/editor/commands/CommandHistory.ts',
  'src/editor/model/SceneDocument.ts',
  'src/editor/model/builtInSlotBinding.ts',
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
const cadMod = bundle.mod0 as typeof import('../../src/editor/agent/cad/index.ts');
const paramMod = bundle.mod1 as typeof import('../../src/editor/agent/parametric/index.ts');
const historyMod = bundle.mod2 as typeof import('../../src/editor/commands/CommandHistory.ts');
const sceneDocMod = bundle.mod3 as typeof import('../../src/editor/model/SceneDocument.ts');
const builtInSlotMod = bundle.mod4 as typeof import('../../src/editor/model/builtInSlotBinding.ts');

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

function makeRotatedRect(
  cx: number,
  cz: number,
  lengthM: number,
  depthM: number,
  angleRad: number,
): Array<[number, number]> {
  const hl = lengthM / 2;
  const hd = depthM / 2;
  const cos = Math.cos(angleRad);
  const sin = Math.sin(angleRad);
  const corners: Array<[number, number]> = [
    [-hl, -hd],
    [hl, -hd],
    [hl, hd],
    [-hl, hd],
    [-hl, -hd],
  ];
  return corners.map(([lx, lz]) => [cx + lx * cos - lz * sin, cz + lx * sin + lz * cos]);
}

function createInstanceMatrix(tx: number, tz: number, rotRad = 0, sx = 1, sz = 1): number[] {
  const cos = Math.cos(rotRad);
  const sin = Math.sin(rotRad);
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

function createCadSceneWithDrawing(): {
  scene: SceneDocument;
  cadEntityId: string;
  drawing: NonNullable<ReturnType<typeof cadMod.analyzeImportedCad>['primaryDrawing']>;
} {
  const scene = sceneDocMod.createEmptySceneDocument();
  scene.id = 'scene_cad3_test';
  scene.name = 'CAD 3.0 场景构建测试';

  const cadEntityId = 'entity_cad_main';
  const cadEntity: Entity = {
    id: cadEntityId,
    name: '智能立体库一期平面图',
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
        sourcePath: 'C:/Drawings/asrs_phase1.dxf',
        sourceUrl: 'editor-asset://local/asrs_phase1.dxf',
        sourceUnitCode: 4,
        sourceUnitName: 'millimeter',
        unitDetection: 'insunits',
        unitScaleToMeters: 0.001,
        lineColor: '#35d6ff',
        opacity: 0.65,
        layerStats: [
          { name: 'A-WALL', entityCount: 1, polylineCount: 1, pointCount: 5 },
          { name: 'EQ-RACK', entityCount: 2, polylineCount: 2, pointCount: 10 },
          { name: 'EQ-CONVEYOR', entityCount: 1, polylineCount: 1, pointCount: 5 },
          { name: 'EQ-CUSTOM', entityCount: 1, polylineCount: 1, pointCount: 5 },
          { name: 'ZONE_AREA', entityCount: 1, polylineCount: 1, pointCount: 5 },
        ],
        bounds: {
          min: { x: -20, y: 0, z: -15 },
          max: { x: 20, y: 0, z: 15 },
          size: { x: 40, y: 0, z: 30 },
          center: { x: 0, y: 0, z: 0 },
        },
        polylineCount: 6,
        pointCount: 30,
      },
    },
  };

  scene.entityIds.push(cadEntityId);
  scene.entities[cadEntityId] = cadEntity;

  const wallGeo = packPolylines([[[-20, -15], [20, -15], [20, 15], [-20, 15], [-20, -15]]]);
  // 2 排水平高位货架：12m × 1.2m，分别位于 (-6, 0) 与 (-6, 5)
  const rackGeo = packPolylines([
    makeRotatedRect(-6, 0, 12, 1.2, 0),
    makeRotatedRect(-6, 5, 12, 1.2, 0),
  ]);
  // 1 段斜放 30° 的未建块输送机轮廓：8m × 1.0m，位于 (8, -4)
  const convAngleRad = Math.PI / 6;
  const convGeo = packPolylines([makeRotatedRect(8, -4, 8, 1.0, convAngleRad)]);
  // 1 个未匹配模型库的特殊设备（测试 A1 默认 skip）
  const customGeo = packPolylines([makeRotatedRect(14, 9, 2.2, 1.8, 0)]);
  // 功能分区：立库区覆盖 x∈[-16, 4], z∈[-4, 10]
  const zoneGeo = packPolylines([[[-16, -4], [4, -4], [4, 10], [-16, 10], [-16, -4]]]);

  // 2 台堆垛机 BLOCK 实例（透传原始 DXF blockName = 'EQ_SRM_STACKER'）
  const srmGeo = packPolylines([makeRotatedRect(0, 0, 3.6, 1.6, 0)]);

  const parseResult: CadReferenceParseResult = {
    sourceUnitCode: 4,
    sourceUnitName: 'millimeter',
    unitDetection: 'insunits',
    unitScaleToMeters: 0.001,
    polylineCount: 6,
    pointCount: 30,
    budgetLimited: false,
    bounds: {
      min: { x: -20, y: 0, z: -15 },
      max: { x: 20, y: 0, z: 15 },
      size: { x: 40, y: 0, z: 30 },
      center: { x: 0, y: 0, z: 0 },
    },
    layerStats: cadEntity.components.cadReference!.layerStats,
    layers: [
      {
        name: 'A-WALL',
        ...wallGeo,
        entityCount: 1,
        polylineCount: 1,
      },
      {
        name: 'EQ-RACK',
        ...rackGeo,
        entityCount: 2,
        polylineCount: 2,
      },
      {
        name: 'EQ-CONVEYOR',
        ...convGeo,
        entityCount: 1,
        polylineCount: 1,
      },
      {
        name: 'EQ-CUSTOM',
        ...customGeo,
        entityCount: 1,
        polylineCount: 1,
      },
      {
        name: 'ZONE_AREA',
        ...zoneGeo,
        entityCount: 1,
        polylineCount: 1,
      },
      {
        name: 'EQ-SRM',
        blockName: 'EQ_SRM_STACKER',
        ...srmGeo,
        entityCount: 2,
        polylineCount: 1,
        instanceCount: 2,
        instanceMatrices: Float32Array.from([
          ...createInstanceMatrix(-6, 2.5, 0),
          ...createInstanceMatrix(2, 2.5, 0),
        ]),
      },
    ],
    annotations: [
      {
        layerName: 'ZONE_AREA',
        text: '立库存储区',
        x: -6,
        y: 3,
        height: 0.8,
        rotationRadians: 0,
        horizontalAlignment: 'left',
        verticalAlignment: 'baseline',
      },
      {
        layerName: 'EQ-RACK',
        text: 'RACK-A01 L=12500 W=1200 H=8500 6层 10列',
        x: -6,
        y: 0.2,
        height: 0.4,
        rotationRadians: 0,
        horizontalAlignment: 'left',
        verticalAlignment: 'baseline',
      },
      {
        layerName: 'EQ-RACK',
        text: 'RACK-A02 5层',
        x: -6,
        y: 5.2,
        height: 0.4,
        rotationRadians: 0,
        horizontalAlignment: 'left',
        verticalAlignment: 'baseline',
      },
      {
        layerName: 'EQ-SRM',
        text: 'SRM-01',
        x: -5.8,
        y: 2.5,
        height: 0.4,
        rotationRadians: 0,
        horizontalAlignment: 'left',
        verticalAlignment: 'baseline',
      },
      {
        layerName: 'EQ-SRM',
        text: 'SRM-02',
        x: 2.1,
        y: 2.5,
        height: 0.4,
        rotationRadians: 0,
        horizontalAlignment: 'left',
        verticalAlignment: 'baseline',
      },
      {
        layerName: 'EQ-CONVEYOR',
        text: 'CV-102 L=8000 W=1000',
        x: 8,
        y: -3.8,
        height: 0.4,
        rotationRadians: 0,
        horizontalAlignment: 'left',
        verticalAlignment: 'baseline',
      },
      {
        layerName: 'EQ-CUSTOM',
        text: 'MYSTERY-X9',
        x: 14,
        y: 9.1,
        height: 0.4,
        rotationRadians: 0,
        horizontalAlignment: 'left',
        verticalAlignment: 'baseline',
      },
    ],
  };

  const analysisReport = cadMod.analyzeImportedCad(scene, {
    cadEntityId,
    parseResult,
  });
  const drawing = analysisReport.primaryDrawing!;

  return { scene, cadEntityId, drawing };
}

function createLibraryAssetFixtures(): AssetEntry[] {
  return [
    {
      name: '高位重型货架（带内置货格）',
      path: 'Assets/Models/rack_heavy/model.glb',
      sourceUrl: 'editor-asset://local/Assets/Models/rack_heavy/model.glb',
      kind: 'model',
      deviceType: 'rack',
      defaultAssetCodePrefix: 'RACK',
      lengthUnit: 'm',
      unitScaleToMeters: 1,
      parameterConfig: {
        version: 1,
        parameters: [
          {
            key: 'enableBuiltInSlots',
            label: '启用内置货格',
            type: 'boolean',
            defaultValue: true,
          },
          {
            key: 'length',
            label: '货架总长度',
            type: 'number',
            defaultValue: 6,
            min: 1,
            max: 30,
            step: 0.1,
            unit: 'm',
          },
          {
            key: 'depth',
            label: '货架进深',
            type: 'number',
            defaultValue: 1.0,
            min: 0.5,
            max: 3.0,
            step: 0.1,
            unit: 'm',
          },
          {
            key: 'height',
            label: '货架总高度',
            type: 'number',
            defaultValue: 5.0,
            min: 2.0,
            max: 20.0,
            step: 0.1,
            unit: 'm',
          },
          {
            key: 'columns',
            label: '货格列数',
            type: 'number',
            defaultValue: 5,
            min: 1,
            max: 40,
            step: 1,
            unit: '列',
          },
          {
            key: 'layers',
            label: '货架层数',
            type: 'number',
            defaultValue: 4,
            min: 1,
            max: 16,
            step: 1,
            unit: '层',
          },
        ],
      },
      builtInSlotBindingConfig: {
        enabledParam: 'enableBuiltInSlots',
        dimensionMapping: {
          columns: 'columns',
          layers: 'layers',
        },
      },
    } as AssetEntry,
    {
      name: '巷道堆垛机 SRM',
      path: 'Assets/Models/stacker_srm/model.glb',
      sourceUrl: 'editor-asset://local/Assets/Models/stacker_srm/model.glb',
      kind: 'model',
      deviceType: 'stacker',
      defaultAssetCodePrefix: 'SRM',
      lengthUnit: 'm',
      unitScaleToMeters: 1,
      dataDrivenConfig: {
        device: {
          device: 'SRM堆垛机',
          devType: 'stacker',
          defaultAssetCode: 'SRM',
          modelForwardAxis: 'x',
        },
      },
    } as AssetEntry,
    {
      name: '滚筒输送机 CV',
      path: 'Assets/Models/conveyor_roller/model.glb',
      sourceUrl: 'editor-asset://local/Assets/Models/conveyor_roller/model.glb',
      kind: 'model',
      deviceType: 'conveyor',
      defaultAssetCodePrefix: 'CV',
      lengthUnit: 'mm',
      unitScaleToMeters: 0.001,
      dataDrivenConfig: {
        device: {
          device: '滚筒输送机',
          devType: 'conveyor',
          defaultAssetCode: 'CV',
        },
      },
      parameterConfig: {
        version: 1,
        parameters: [
          {
            key: 'conveyorLength',
            label: '线体长度',
            type: 'number',
            defaultValue: 2000,
            min: 500,
            max: 20000,
            step: 50,
            unit: 'mm',
          },
          {
            key: 'conveyorWidth',
            label: '线体宽度',
            type: 'number',
            defaultValue: 800,
            min: 400,
            max: 2400,
            step: 50,
            unit: 'mm',
          },
        ],
      },
    } as AssetEntry,
  ];
}

function createMockCipher(): AgentSafeStorageCipher {
  const keyByte = 0x5a;
  return {
    isEncryptionAvailable: () => true,
    encryptString: (plainText: string) => {
      const buf = Buffer.from(plainText, 'utf8');
      for (let i = 0; i < buf.length; i += 1) buf[i] ^= keyByte;
      return buf;
    },
    decryptString: (encrypted: Buffer) => {
      const buf = Buffer.from(encrypted);
      for (let i = 0; i < buf.length; i += 1) buf[i] ^= keyByte;
      return buf.toString('utf8');
    },
  };
}

function signTestAgentLicense(
  privateKey: KeyObject,
  overrides: Record<string, unknown> = {},
): string {
  const payload = {
    schemaVersion: 2,
    productCode: EDITOR_AGENT_LICENSE_PRODUCT_CODE,
    licenseId: 'LIC-CAD3-TEST',
    customerName: 'CAD3 测试工厂',
    edition: 'AGENT_ENTERPRISE',
    features: [...EDITOR_AGENT_FEATURES],
    quotas: null,
    machineBindingMode: 'UNBOUND',
    machineCode: null,
    machineCodes: [],
    issuedAt: '2026-01-01T00:00:00.000Z',
    notBefore: '2026-01-01T00:00:00.000Z',
    expiresAt: '2028-01-01T00:00:00.000Z',
    remark: 'CAD3 测试证',
    ...overrides,
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const signingInput = Buffer.from(`${EDITOR_AGENT_LICENSE_TOKEN_PREFIX}.${payloadB64}`, 'ascii');
  const sigB64 = sign(null, signingInput, privateKey).toString('base64url');
  return `${EDITOR_AGENT_LICENSE_TOKEN_PREFIX}.${payloadB64}.${sigB64}`;
}

test('DXF 块名透传与设备特征深度提取：支持 BLOCK 归组、旋转矩形 OBB 朝向、设备编号及尺寸/层列标注解析', () => {
  // 1. 原始 DXF 文本提取：验证 INSERT 块名透传 + TEXT/MTEXT 标注提取
  const rawDxf = [
    '0', 'SECTION', '2', 'HEADER',
    '9', '$INSUNITS', '70', '4',
    '0', 'ENDSEC',
    '0', 'SECTION', '2', 'BLOCKS',
    '0', 'BLOCK', '2', 'EQ_STACKER_A', '10', '0', '20', '0',
    '0', 'LWPOLYLINE', '8', 'EQ-SRM', '70', '1',
    '10', '-1500', '20', '-750', '10', '1500', '20', '-750',
    '10', '1500', '20', '750', '10', '-1500', '20', '750',
    '0', 'ENDBLK',
    '0', 'ENDSEC',
    '0', 'SECTION', '2', 'ENTITIES',
    '0', 'INSERT', '8', 'EQ-SRM', '2', 'EQ_STACKER_A', '10', '5000', '20', '3000',
    '0', 'TEXT', '8', 'EQ-SRM', '10', '5100', '20', '3100', '40', '300', '1', 'SRM-01 L=3200 W=1500',
    '0', 'ENDSEC', '0', 'EOF',
  ].join('\n');

  const parsedRaw = cadMod.parseRawDxfForCadAgent(rawDxf, { unitScaleToMeters: 0.001 });
  const blockLayer = parsedRaw.layers.find((l) => l.blockName === 'EQ_STACKER_A');
  assert.ok(blockLayer, 'parseRawDxfForCadAgent 必须保留 DXF 原始 BLOCK 块名 EQ_STACKER_A');
  assert.equal(blockLayer.instanceCount, 1);
  assert.ok(parsedRaw.annotations && parsedRaw.annotations.length === 1);
  assert.match(parsedRaw.annotations[0].text, /SRM-01/);

  // 2. 从完整分析图纸深度提取设备组、OBB 朝向、设备编号与尺寸标注
  const { drawing } = createCadSceneWithDrawing();
  const report = cadMod.extractCadEquipmentFeatures(drawing);

  assert.ok(report.totalFeatures >= 6, `应至少提取 6 个设备特征，实际为 ${report.totalFeatures}`);
  const srmGroup = report.groups.find((g) => g.category === 'stacker');
  assert.ok(srmGroup, '必须通过透传的 blockName=EQ_SRM_STACKER 识别堆垛机组');
  assert.equal(srmGroup.blockName, 'EQ_SRM_STACKER');
  assert.equal(srmGroup.features.length, 2);
  assert.ok(
    srmGroup.features.some((f) => f.extractedAssetCode === 'SRM-01'),
    '应就近关联 TEXT 标注中的设备编号 SRM-01',
  );

  // 验证货架组提取出 L=12500 / W=1200 / H=8500 / 6层 / 10列 与功能分区归属
  const rackFeatures = report.features.filter((f) => f.category === 'rack');
  assert.equal(rackFeatures.length, 2);
  const rackA01 = rackFeatures.find((f) => f.extractedAssetCode === 'RACK-A01');
  assert.ok(rackA01, '应提取 RACK-A01 编号');
  assert.equal(rackA01.extractedDimensions?.lengthMeters, 12.5);
  assert.equal(rackA01.extractedDimensions?.widthMeters, 1.2);
  assert.equal(rackA01.extractedDimensions?.heightMeters, 8.5);
  assert.equal(rackA01.extractedDimensions?.layers, 6);
  assert.equal(rackA01.extractedDimensions?.columns, 10);
  assert.equal(rackA01.zoneName, '立库存储区');

  // 验证 30° 旋转输送机 OBB 长宽恢复精度（允许 0.05m 与 2° 误差）
  const convFeature = report.features.find((f) => f.category === 'conveyor');
  assert.ok(convFeature, '应提取未建块旋转输送机 OBB');
  assert.equal(convFeature.extractedAssetCode, 'CV-102');
  assert.ok(Math.abs(convFeature.lengthMeters - 8.0) < 0.05);
  assert.ok(Math.abs(convFeature.depthMeters - 1.0) < 0.05);
});

test('模型 ↔ CAD 双向高精度对齐：偏心原点 worldBounds 补偿、A2 参数化优先与非参数化默认不缩放、CAD 反向对齐及单步撤销重做', () => {
  const { scene, cadEntityId, drawing } = createCadSceneWithDrawing();
  const assets = createLibraryAssetFixtures();
  const rackAsset = assets[0];

  // 1) 参数化货架实体（带偏心原点：transform.position 与 worldBounds.center 相差 (+1.5, 0.4, -0.5)，且初始离地 0.8m，长度仅 6m）
  const paramRackEntity = sceneDocMod.createModelEntity(
    rackAsset.path,
    rackAsset.sourceUrl,
    '待对齐货架_A01',
    { lengthUnit: 'm', unitScaleToMeters: 1 },
    { x: -4.2, y: 0.8, z: 0.6 },
    rackAsset.parameterConfig,
    undefined,
    undefined,
    undefined,
    rackAsset.defaultAssetCodePrefix,
    undefined,
    undefined,
    rackAsset.builtInSlotBindingConfig,
  );
  paramRackEntity.id = 'ent_param_rack_1';
  scene.entityIds.push(paramRackEntity.id);
  scene.entities[paramRackEntity.id] = paramRackEntity;

  // 2) 非参数化固定尺寸堆垛机实体（尺寸与 CAD 轮廓差超过 30%，验证 A2 默认不动 scale 仅告警）
  const staticSrmEntity: Entity = {
    id: 'ent_static_srm_1',
    name: '静态堆垛机_01',
    isFolder: false,
    visible: true,
    locked: false,
    parentId: null,
    childrenIds: [],
    components: {
      transform: {
        position: { x: -5.0, y: 0.5, z: 3.1 },
        rotation: { x: 0, y: 0.4, z: 0 },
        scale: { x: 1, y: 1, z: 1 },
      },
      modelAsset: {
        sourcePath: 'Assets/Models/stacker_static/model.glb',
        sourceUrl: 'editor-asset://local/stacker_static.glb',
        assetCode: 'SRM-STATIC',
        deviceType: 'stacker',
        lengthUnit: 'm',
        unitScaleToMeters: 1,
      },
    },
  };
  scene.entityIds.push(staticSrmEntity.id);
  scene.entities[staticSrmEntity.id] = staticSrmEntity;

  // 注入 Babylon 视口实时世界包围盒：模拟偏心 Pivot（paramRack 的 Pivot 偏离几何中心，且底面浮空在 y=1.2m）
  const runtimeTelemetry = {
    collectedAt: new Date().toISOString(),
    entities: {
      [paramRackEntity.id]: {
        worldBounds: {
          min: { x: -5.7, y: 1.2, z: -0.5 },
          max: { x: 0.3, y: 6.2, z: 0.7 },
          center: { x: -2.7, y: 3.7, z: 0.1 },
          size: { x: 6.0, y: 5.0, z: 1.2 },
        },
      },
      [staticSrmEntity.id]: {
        worldBounds: {
          min: { x: -6.0, y: 0.5, z: 2.6 },
          max: { x: -4.0, y: 4.5, z: 3.6 },
          center: { x: -5.0, y: 2.5, z: 3.1 },
          size: { x: 2.0, y: 4.0, z: 1.0 },
        },
      },
    },
  };

  // L0 对齐偏差核验
  const audit = cadMod.auditCadSceneAlignment({ scene, drawing, runtimeTelemetry });
  assert.equal(audit.auditedModels, 2);
  assert.ok(audit.misalignedModels >= 2, '初始两台设备均应检出明显对齐偏差');

  // L1 预览对齐（默认遵循 A2：fitParametricOnAlign=true, applyScaleToMatchCad=false）
  const preview = cadMod.previewAlignModelsToCad({
    scene,
    drawing,
    mode: 'snap_models_to_cad_features',
    runtimeTelemetry,
  });
  assert.equal(preview.card.cardType, 'cad_alignment_preview');
  assert.ok(preview.frozenPlan && preview.frozenPlan.items.length === 2);

  // 验证 A2：非参数化堆垛机默认 scale 严格保持 1:1:1，同时给出尺寸差异提示
  const srmPlanItem = preview.frozenPlan.items.find((i) => i.entityId === staticSrmEntity.id);
  const srmPreviewCardItem = preview.card.items.find((i) => i.entityId === staticSrmEntity.id);
  assert.ok(srmPlanItem && srmPreviewCardItem);
  assert.deepEqual(srmPlanItem.nextScale, { x: 1, y: 1, z: 1 });
  assert.ok(srmPreviewCardItem.sizeMismatchWarning, '非参数化尺寸差 >15% 必须高亮尺寸提示');

  // 当显式勾选 applyScaleToMatchCad=true 时，允许对非参数化堆垛机缩放贴齐 CAD
  const previewWithScale = cadMod.previewAlignModelsToCad({
    scene,
    drawing,
    mode: 'snap_models_to_cad_features',
    applyScaleToMatchCad: true,
    runtimeTelemetry,
  });
  const srmScaledItem = previewWithScale.frozenPlan!.items.find(
    (i) => i.entityId === staticSrmEntity.id,
  );
  assert.ok(srmScaledItem && Math.abs(srmScaledItem.nextScale.x - 1) > 0.1, '显式开启后应允许缩放');

  // 验证 L2 原子执行：偏心原点补偿 + 参数化自动拟合 + 内置货格派生副作用 + Ctrl+Z/Ctrl+Y
  let history = historyMod.createCommandHistory();
  const beforeCount = scene.entityIds.length;
  const execRes = cadMod.applyCadModelAlignmentPlan(scene, history, preview.frozenPlan);
  assert.equal(execRes.executionCard.ok, true);
  assert.equal(execRes.executionCard.undoAvailable, true);
  history = execRes.history;
  const alignedScene = execRes.scene;

  const alignedRack = alignedScene.entities[paramRackEntity.id];
  // 原 Pivot(-4.2, 0.8, 0.6) 与原底面 y=1.2 差 0.4m -> 贴齐地面 y=0 后，Pivot.y 应补偿为 -0.4m（零浮空）
  assert.ok(
    Math.abs(alignedRack.components.transform.position.y - -0.4) < 0.02,
    `偏心底面补偿后 position.y 应约为 -0.4m，实际为 ${alignedRack.components.transform.position.y}`,
  );
  // 参数化货架自动拟合 RACK-A01 标注（L=12.5m, 6层, 10列）
  assert.equal(alignedRack.components.modelAsset?.parameterValues?.length, 12.5);
  assert.equal(alignedRack.components.modelAsset?.parameterValues?.layers, 6);
  assert.equal(alignedRack.components.modelAsset?.parameterValues?.columns, 10);
  // 同步触发内置货格派生：场景中应已生成对应宿主货格实体且列/层同步为 10/6
  const builtInSlots = builtInSlotMod.findBuiltInSlotEntities(alignedScene, paramRackEntity.id);
  assert.ok(builtInSlots.length >= 1, '对齐联动调参后必须触发内置货格派生');
  assert.equal(builtInSlots[0].components.locator?.columns, 10);
  assert.equal(builtInSlots[0].components.locator?.layers, 6);

  // 单步 Ctrl+Z 撤销：位置、参数与派生货格必须完整回退
  const undone = historyMod.undoCommand(alignedScene, history);
  assert.equal(undone.scene.entityIds.length, beforeCount);
  assert.equal(undone.scene.entities[paramRackEntity.id].components.transform.position.y, 0.8);
  assert.equal(undone.scene.entities[paramRackEntity.id].components.modelAsset?.parameterValues?.length, 6);

  // 单步 Ctrl+Y 重做：完整恢复对齐与货格
  const redone = historyMod.redoCommand(undone.scene, undone.history);
  assert.equal(redone.scene.entities[paramRackEntity.id].components.modelAsset?.parameterValues?.length, 12.5);
  assert.ok(builtInSlotMod.findBuiltInSlotEntities(redone.scene, paramRackEntity.id).length >= 1);

  // 3) 反向模式 align_cad_to_model：把 CAD 参考图反向对齐已有主厂房模型
  const shellModel: Entity = {
    id: 'ent_factory_shell',
    name: '一号厂房主体建筑',
    isFolder: false,
    visible: true,
    locked: false,
    parentId: null,
    childrenIds: [],
    components: {
      transform: {
        position: { x: 15, y: 0, z: -8 },
        rotation: { x: 0, y: 0, z: 0 },
        scale: { x: 1, y: 1, z: 1 },
      },
      modelAsset: {
        sourcePath: 'Assets/Models/factory_shell/model.glb',
        sourceUrl: 'editor-asset://local/factory_shell.glb',
        lengthUnit: 'm',
        unitScaleToMeters: 1,
      },
    },
  };
  const reverseScene = structuredClone(scene);
  reverseScene.entityIds.push(shellModel.id);
  reverseScene.entities[shellModel.id] = shellModel;

  const reversePreview = cadMod.previewAlignModelsToCad({
    scene: reverseScene,
    drawing,
    mode: 'align_cad_to_model',
    targetEntityIds: [shellModel.id],
    runtimeTelemetry: {
      collectedAt: new Date().toISOString(),
      entities: {
        [shellModel.id]: {
          worldBounds: {
            min: { x: -5, y: 0, z: -23 },
            max: { x: 35, y: 12, z: 7 },
            center: { x: 15, y: 6, z: -8 },
            size: { x: 40, y: 12, z: 30 },
          },
        },
      },
    },
  });
  assert.ok(reversePreview.frozenPlan && reversePreview.frozenPlan.items.length === 1);
  assert.equal(reversePreview.frozenPlan.items[0].entityId, cadEntityId);
  assert.equal(reversePreview.frozenPlan.items[0].targetKind, 'cad_to_model');
  assert.ok(Math.abs(reversePreview.frozenPlan.items[0].nextPosition.x - 15) < 0.05);
  assert.ok(Math.abs(reversePreview.frozenPlan.items[0].nextPosition.z - -8) < 0.05);
});

test('按 CAD 图纸摆放真实模型设备：全源自动推荐模型、空间区域划分与高亮载荷、卡片手动替换、createModelEntity 完整孪生元数据及恒定 ID 撤销重做', () => {
  const { scene, drawing } = createCadSceneWithDrawing();
  const libraryAssets = createLibraryAssetFixtures();

  // 在第二排货架 (-6, 5) 放一台已有模型，验证增量防重叠自动跳过该点
  const existingModel: Entity = {
    id: 'ent_existing_rack_at_row2',
    name: '已有货架_A02',
    isFolder: false,
    visible: true,
    locked: false,
    parentId: null,
    childrenIds: [],
    components: {
      transform: {
        position: { x: -6, y: 0, z: 5 },
        rotation: { x: 0, y: 0, z: 0 },
        scale: { x: 1, y: 1, z: 1 },
      },
      modelAsset: {
        sourcePath: libraryAssets[0].path,
        sourceUrl: libraryAssets[0].sourceUrl,
        assetCode: 'SRM-01', // 故意占用 SRM-01，验证自动去重分配不冲突编码
        lengthUnit: 'm',
        unitScaleToMeters: 1,
      },
    },
  };
  scene.entityIds.push(existingModel.id);
  scene.entities[existingModel.id] = existingModel;

  // 1. 默认 L1 预览：所有识别出的设备组（含命名笼统的 EQ-CUSTOM）均自动选出最佳推荐模型，且划分明确空间区域与高亮几何
  const preview = cadMod.previewCadEquipmentPlacementPlan({
    scene,
    drawing,
    availableLibraryAssets: libraryAssets,
    autoFitParameters: true,
    skipExistingWithinMeters: 0.5,
  });

  assert.equal(preview.card.cardType, 'cad_equipment_placement_plan');
  assert.ok(preview.frozenPlan, '应生成可冻结摆放方案');
  assert.ok(preview.card.regions && preview.card.regions.length >= 2, '应划分出明确的空间区域导览列表');
  assert.ok(
    preview.card.regions.some((r) => r.regionName === '立库存储区'),
    '应包含 CAD 标注识别出的立库存储区',
  );
  for (const reg of preview.card.regions) {
    assert.ok(reg.highlightPayload.spots.length >= 1, `区域 ${reg.regionName} 必须包含待高亮的 3D 设备轮廓点位`);
    assert.ok(reg.highlightPayload.bounds.widthMeters > 0);
  }

  const customGroup = preview.card.groups.find((g) => g.layerName === 'EQ-CUSTOM');
  assert.ok(customGroup, '应识别 EQ-CUSTOM 通用设备组');
  assert.equal(customGroup.placementMode, 'model_asset', '非空模型库下应自动预选最佳推荐模型');
  assert.ok(customGroup.selectedAssetPath, '应自动选出推荐模型路径');
  assert.ok(customGroup.recommendedAssets.length >= 2, '应提供多个按匹配度排序的推荐候选供一键替换');
  assert.ok(customGroup.regionLabel && customGroup.regionLabel.includes('图纸东北区'), `应明确标出方位区域，实际为 ${customGroup.regionLabel}`);
  assert.ok(customGroup.highlightPayload && customGroup.highlightPayload.spots.length === 1);

  // 1b. 验证离线单场景兜底：当项目模型库传空 [] 时，仍能自动从当前场景已有实体提炼候选模型并自动推荐；纯空场景 + 空库时安全降级 skip
  const fallbackFromScene = cadMod.previewCadEquipmentPlacementPlan({
    scene,
    drawing,
    availableLibraryAssets: [],
  });
  assert.ok(fallbackFromScene.card.counts.matchedGroups >= 1, '空资产库但场景已有模型时应自动提取场景模型推荐');

  const emptyScene = structuredClone(scene);
  delete emptyScene.entities[existingModel.id];
  emptyScene.entityIds = emptyScene.entityIds.filter((id) => id !== existingModel.id);
  const trulyEmptyPreview = cadMod.previewCadEquipmentPlacementPlan({
    scene: emptyScene,
    drawing,
    availableLibraryAssets: [],
  });
  assert.equal(trulyEmptyPreview.card.counts.matchedGroups, 0);

  // 确认 (-6, 5) 已有货架点位被增量跳过
  assert.equal(preview.frozenPlan.skippedExistingCount, 1);

  // 2. 用户在预览卡片手动将 EQ-CUSTOM 从首推模型替换为第 2 候选模型（验证 manual 置信度标记），随后也可切换为 3D 占位体块
  const alternateAssetPath = customGroup.recommendedAssets[1]!.assetPath;
  const previewManualReplaced = cadMod.previewCadEquipmentPlacementPlan({
    scene,
    drawing,
    availableLibraryAssets: libraryAssets,
    autoFitParameters: true,
    skipExistingWithinMeters: 0.5,
    groupOverrides: {
      [customGroup.groupKey]: {
        placementMode: 'model_asset',
        assetPath: alternateAssetPath,
      },
    },
  });
  const replacedCustomGroup = previewManualReplaced.card.groups.find(
    (g) => g.groupKey === customGroup.groupKey,
  );
  assert.ok(replacedCustomGroup);
  assert.equal(replacedCustomGroup.selectedAssetPath, alternateAssetPath);
  assert.equal(replacedCustomGroup.recommendationConfidence, 'manual');

  const previewWithPlaceholder = cadMod.previewCadEquipmentPlacementPlan({
    scene,
    drawing,
    availableLibraryAssets: libraryAssets,
    autoFitParameters: true,
    skipExistingWithinMeters: 0.5,
    groupOverrides: {
      [customGroup.groupKey]: {
        placementMode: 'placeholder',
        assetPath: null,
      },
    },
  });
  assert.equal(previewWithPlaceholder.card.counts.totalPlannedPlaceholders, 1);
  assert.ok(previewWithPlaceholder.frozenPlan);

  // 3. L2 原子落地执行：校验 createModelEntity 孪生字段完整保留 + 内置货格创建 + 输送机 mm 换算拟合 + assetCode 去重
  const initialIds = [...scene.entityIds];
  let history = historyMod.createCommandHistory();
  const exec = cadMod.applyCadEquipmentPlacementPlan(
    scene,
    history,
    previewWithPlaceholder.frozenPlan,
  );
  assert.equal(exec.executionCard.ok, true);
  assert.equal(exec.executionCard.undoAvailable, true);
  history = exec.history;
  const builtScene = exec.scene;

  const createdModels = builtScene.entityIds
    .filter((id) => !initialIds.includes(id))
    .map((id) => builtScene.entities[id])
    .filter((e) => !e.isFolder && Boolean(e.components.modelAsset));

  // 1 台未重叠货架 + 2 台堆垛机 + 1 台输送机 = 4 台真实模型
  assert.equal(createdModels.length, 4);

  // 验证堆垛机通过 createModelEntity 保留了 dataDrivenConfig 与自动初始化的 telemetryBinding，且 assetCode 不与已占用 SRM-01 冲突
  const placedStackers = createdModels.filter(
    (e) => e.components.modelAsset?.deviceType === 'stacker',
  );
  assert.equal(placedStackers.length, 2);
  for (const srm of placedStackers) {
    assert.equal(srm.components.modelAsset?.dataDrivenConfig?.device.devType, 'stacker');
    assert.equal(srm.components.telemetryBinding?.deviceType, 'stacker');
    assert.notEqual(srm.components.modelAsset?.assetCode, 'SRM-01', '禁止与场景已有 SRM-01 冲突');
  }

  // 验证货架落地即完成 CAD 标注自动拟合 (L=12.5m, 6层, 10列) 并自动创建内置货格
  const placedRack = createdModels.find((e) => e.components.modelAsset?.deviceType === 'rack');
  assert.ok(placedRack);
  assert.equal(placedRack.components.modelAsset?.assetCode, 'RACK-A01');
  assert.equal(placedRack.components.modelAsset?.parameterValues?.length, 12.5);
  assert.equal(placedRack.components.modelAsset?.parameterValues?.layers, 6);
  const rackSlots = builtInSlotMod.findBuiltInSlotEntities(builtScene, placedRack.id);
  assert.ok(rackSlots.length >= 1, '按 CAD 摆放带内置货格货架必须自动派生货格实体');

  // 验证输送机（参数单位 mm）按 CAD 标注 L=8000mm / W=1000mm 自动换算拟合
  const placedConv = createdModels.find((e) => e.components.modelAsset?.deviceType === 'conveyor');
  assert.ok(placedConv);
  assert.equal(placedConv.components.modelAsset?.assetCode, 'CV-102');
  assert.equal(placedConv.components.modelAsset?.parameterValues?.conveyorLength, 8000);
  assert.equal(placedConv.components.modelAsset?.parameterValues?.conveyorWidth, 1000);

  // 4. Ctrl+Z 撤销完整清空 + Ctrl+Y 重做实体 ID 100% 恒定
  const builtIdsSnapshot = [...builtScene.entityIds];
  const undone = historyMod.undoCommand(builtScene, history);
  assert.deepEqual(undone.scene.entityIds, initialIds);
  const redone = historyMod.redoCommand(undone.scene, undone.history);
  assert.deepEqual(redone.scene.entityIds, builtIdsSnapshot);
});

test('按 CAD 轮廓与标注为场景已有模型拟合参数：校验 cadBasisText 溯源、mm 换算与单步撤销', () => {
  const { scene, drawing } = createCadSceneWithDrawing();
  const convAsset = createLibraryAssetFixtures()[2];

  const convEntity = sceneDocMod.createModelEntity(
    convAsset.path,
    convAsset.sourceUrl,
    '现有输送线_CV102',
    { lengthUnit: 'mm', unitScaleToMeters: 0.001 },
    { x: 8.1, y: 0, z: -3.9 },
    convAsset.parameterConfig,
  );
  convEntity.id = 'ent_existing_conv_1';
  scene.entityIds.push(convEntity.id);
  scene.entities[convEntity.id] = convEntity;

  const fitPreview = cadMod.previewFitSceneModelsToCad({
    scene,
    drawing,
    entityIds: [convEntity.id],
  });
  assert.equal(fitPreview.card.cardType, 'parametric_adjustment_preview');
  assert.equal(fitPreview.card.valid, true);
  assert.ok(fitPreview.frozenBatch && fitPreview.frozenBatch.mutations.length === 2);

  const lenChange = fitPreview.card.changes.find((c) => c.parameterKey === 'conveyorLength');
  assert.ok(lenChange);
  assert.equal(lenChange.oldValue, 2000);
  assert.equal(lenChange.newValue, 8000);
  assert.ok(lenChange.cadBasisText && lenChange.cadBasisText.includes('CV-102'));

  // 交由统一参数执行器 applyParametricAdjustments 原子落地并验证 Ctrl+Z 回滚
  let history = historyMod.createCommandHistory();
  const applied = paramMod.applyParametricAdjustments({
    scene,
    history,
    frozenBatch: fitPreview.frozenBatch,
  });
  assert.equal(applied.ok, true);
  assert.equal(
    applied.scene.entities[convEntity.id].components.modelAsset?.parameterValues?.conveyorLength,
    8000,
  );
  history = applied.history;

  const undone = historyMod.undoCommand(applied.scene, history);
  assert.equal(
    undone.scene.entities[convEntity.id].components.modelAsset?.parameterValues?.conveyorLength,
    2000,
  );
});

test('主进程 AgentConfirmationService 对 CAD 3.0 新增 L2 工具的权威功能码与 maxEntitiesPerConfirm 配额硬拦截', async () => {
  const dir = await mkdtemp(path.join(temporaryDir, 'cad3-confirm-'));
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');

  const licenseService = createAgentLicenseService({
    userDataDir: dir,
    safeStorage: createMockCipher(),
    verifier: new AgentLicenseVerifier({ publicKey }),
    machineFingerprint: EditorMachineFingerprint.fixedForTest('CDP-MC-V1-CAD3TEST00000001'),
    clock: () => new Date('2026-06-01T00:00:00.000Z'),
    envLicenseFilePath: null,
    installDir: null,
  });

  // 1. 仅授权 agent.chat + agent.tools.write（无 agent.cad.build）：调用 apply_align_models_to_cad 即使伪造空 requiredFeatures 也必被拒绝
  const noCadToken = signTestAgentLicense(privateKey, {
    features: ['agent.chat', 'agent.tools.write'],
    quotas: { maxEntitiesPerConfirm: 50 },
  });
  assert.equal(licenseService.activate(noCadToken).ok, true);

  const confirmSvc = new AgentConfirmationService({ licenseService });
  const deniedAlign = confirmSvc.issue({
    sessionId: 'ses_cad3',
    toolName: 'apply_align_models_to_cad',
    title: '越权尝试对齐',
    summary: '伪造空功能码',
    requiredFeatures: [],
    frozenArgs: { plan: { items: [{ entityId: 'e1' }] } },
  });
  assert.equal(deniedAlign.ok, false);
  assert.match(deniedAlign.errorMessage ?? '', /agent\.cad\.build|权限|功能/);

  // 2. 拥有全功能但 maxEntitiesPerConfirm = 3：摆放 5 台设备必须触发配额硬拦截
  const quotaToken = signTestAgentLicense(privateKey, {
    features: [...EDITOR_AGENT_FEATURES],
    quotas: { maxEntitiesPerConfirm: 3 },
  });
  assert.equal(licenseService.activate(quotaToken).ok, true);

  const deniedByQuota = confirmSvc.issue({
    sessionId: 'ses_cad3',
    toolName: 'apply_cad_equipment_placement',
    title: '超配额摆放 5 台设备',
    summary: '应被 maxEntitiesPerConfirm=3 拦截',
    requiredFeatures: ['agent.tools.write', 'agent.cad.build'],
    frozenArgs: {
      plan: {
        placements: [{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }, { id: 5 }],
      },
    },
  });
  assert.equal(deniedByQuota.ok, false);
  assert.equal(deniedByQuota.errorCode, 'EDITOR_AGENT_LICENSE_QUOTA_EXCEEDED');

  // 3. 配额内（2 台设备）正常签发并单次核销成功
  const okIssued = confirmSvc.issue({
    sessionId: 'ses_cad3',
    toolName: 'apply_cad_equipment_placement',
    title: '配额内摆放 2 台设备',
    summary: '应正常签发',
    requiredFeatures: ['agent.tools.write', 'agent.cad.build'],
    frozenArgs: {
      plan: {
        placements: [{ id: 1 }, { id: 2 }],
      },
    },
  });
  assert.equal(okIssued.ok, true);
  assert.ok(okIssued.card?.confirmToken);
  const consumed = confirmSvc.consume(okIssued.card!.confirmToken);
  assert.equal(consumed.ok, true);
});

test('Babylon NullEngine 3D 视口区域高亮覆盖层：绘制地垫/围栏/设备 OBB 朝向线框、editorOverlay 隔离及无残留释放', () => {
  const { scene, drawing } = createCadSceneWithDrawing();
  const preview = cadMod.previewCadEquipmentPlacementPlan({
    scene,
    drawing,
    availableLibraryAssets: createLibraryAssetFixtures(),
  });
  const targetRegion = preview.card.regions?.[0];
  assert.ok(targetRegion, '应存在可高亮的空间区域');

  const engine = new NullEngine();
  const bjsScene = new Scene(engine);
  try {
    const highlightRuntime = new CadPlacementRegionHighlightRuntime(bjsScene);
    highlightRuntime.show(targetRegion.highlightPayload);
    assert.equal(
      highlightRuntime.getActiveHighlightKey(),
      targetRegion.highlightPayload.highlightKey,
    );

    const overlayMeshes = bjsScene.meshes.filter(
      (m) =>
        (m.metadata as { cadAgentRegionHighlight?: boolean } | null)?.cadAgentRegionHighlight ===
        true,
    );
    assert.ok(
      overlayMeshes.length >= 3,
      `应至少创建区域地垫、立体围栏与设备 OBB 轮廓线框 3 个覆盖层网格，实际为 ${overlayMeshes.length}`,
    );
    for (const mesh of overlayMeshes) {
      const meta = mesh.metadata as Record<string, unknown>;
      assert.equal(meta.editorOverlay, true, '必须标记 editorOverlay=true 排除阴影、烘焙与面数统计');
      assert.equal(mesh.isPickable, false);
      assert.equal(mesh.checkCollisions, false);
      assert.equal(mesh.receiveShadows, false);
    }

    // 清除与销毁后必须 0 网格残留
    highlightRuntime.dispose();
    assert.equal(highlightRuntime.getActiveHighlightKey(), null);
    const remaining = bjsScene.meshes.filter(
      (m) =>
        (m.metadata as { cadAgentRegionHighlight?: boolean } | null)?.cadAgentRegionHighlight ===
        true,
    );
    assert.equal(remaining.length, 0, 'dispose 后必须彻底清除所有高亮网格零残留');
  } finally {
    bjsScene.dispose();
    engine.dispose();
  }
});

test('CAD 框选区域裁剪与定向摆放：OBB 区域过滤、Liang-Barsky 输送线截短去超长标注、连续分区域摆放独立撤销与空区域诊断', () => {
  const { scene, drawing } = createCadSceneWithDrawing();
  const libraryAssets = createLibraryAssetFixtures();

  // 1. 纯几何裁剪函数测试：Liang-Barsky 线段裁剪与 OBB 重叠比例判定
  const clippedCross = cadMod.clipSegmentToRegionBoundsXZ(
    { x: -20, z: 0 },
    { x: 20, z: 0 },
    { minX: -5, maxX: 5, minZ: -2, maxZ: 2 },
  );
  assert.ok(clippedCross);
  assert.ok(Math.abs(clippedCross[0].x - -5.05) < 0.1 && Math.abs(clippedCross[1].x - 5.05) < 0.1);
  assert.equal(
    cadMod.clipSegmentToRegionBoundsXZ(
      { x: -20, z: 10 },
      { x: 20, z: 10 },
      { minX: -5, maxX: 5, minZ: -2, maxZ: 2 },
    ),
    null,
    '完全在选框外的线段必须返回 null',
  );

  // 中心点略在框外但 >= 40% 面积落入框内 => 命中；仅擦边 < 40% => 不误捞
  assert.equal(
    cadMod.isEquipmentFeatureInsideRegionBounds(
      { center: { x: 5.5, z: 0 }, lengthMeters: 4, depthMeters: 1, rotationY: 0 },
      { minX: 0, maxX: 4.5, minZ: -2, maxZ: 2 },
    ),
    false,
    '仅擦边不足 40%（25%）且中心在框外时不得误捞',
  );
  assert.equal(
    cadMod.isEquipmentFeatureInsideRegionBounds(
      { center: { x: 4.2, z: 0 }, lengthMeters: 4, depthMeters: 1, rotationY: 0 },
      { minX: 0, maxX: 4.0, minZ: -2, maxZ: 2 },
    ),
    true,
    '超过 40% 重叠面积（45%）落入框内时应视为命中',
  );

  // 真实旋转 OBB 精确交集面积回归（45° 斜放 16m × 1.2m 狭长设备，沿 (cos45°, -sin45°) 走向）：
  // 1) 框住东南半段实体 [0.2, 6.0] × [-6.0, -0.2] 覆盖近 48% 真实面积（旧 AABB 近似会误算为 22.7% 返回 false）=> 必须命中
  assert.equal(
    cadMod.isEquipmentFeatureInsideRegionBounds(
      { center: { x: 0, z: 0 }, lengthMeters: 16, depthMeters: 1.2, rotationY: Math.PI / 4 },
      { minX: 0.2, maxX: 6.0, minZ: -6.0, maxZ: -0.2 },
    ),
    true,
    '45° 斜放狭长设备有近半实体落入框选区时必须按真实旋转 OBB 命中',
  );
  // 2) 框在东北空白象限 [0.2, 6.0] × [0.2, 6.0] 与真实斜放设备零相交 => 必须拒绝
  assert.equal(
    cadMod.isEquipmentFeatureInsideRegionBounds(
      { center: { x: 0, z: 0 }, lengthMeters: 16, depthMeters: 1.2, rotationY: Math.PI / 4 },
      { minX: 0.2, maxX: 6.0, minZ: 0.2, maxZ: 6.0 },
    ),
    false,
    '与 45° 斜放设备实体零相交的空白象限不得因外接 AABB 被误抓',
  );
  // 3) 框在设备北侧 [-6.0, 6.0] × [1.5, 6.5] 虽覆盖外接 AABB > 40%，但真实重叠仅 ~32% => 必须拒绝
  assert.equal(
    cadMod.isEquipmentFeatureInsideRegionBounds(
      { center: { x: 0, z: 0 }, lengthMeters: 16, depthMeters: 1.2, rotationY: Math.PI / 4 },
      { minX: -6.0, maxX: 6.0, minZ: 1.5, maxZ: 6.5 },
    ),
    false,
    '真实 OBB 重叠不足 40% 时即使外接 AABB 重叠超 40% 也不得误抓',
  );

  // 框外设备绝不得抢占 usedCodeSet 导致框内设备丢失编号（回归验证）：
  const sharedCodeDrawing = structuredClone(drawing);
  sharedCodeDrawing.annotations.push({
    text: 'EQ-99',
    layerName: 'EQ_CUSTOM',
    x: 0,
    z: 0,
    heightMeters: 0.6,
  });
  sharedCodeDrawing.layers.push({
    layerName: 'EQ_SHARED_CODE_TEST',
    classification: {
      role: 'equipment_block',
      confidence: 0.9,
      matchedBy: 'layer_name_rule',
      reason: '测试层',
    },
    metrics: {
      entityCount: 2,
      polylineCount: 0,
      closedPolylineCount: 0,
      rectLikeCount: 0,
      circleLikeCount: 0,
      instanceCount: 2,
      annotationCount: 0,
      totalLengthMeters: 0,
      maxPolylineLengthMeters: 0,
      avgPolylineLengthMeters: 0,
      gridRegularityScore: 0,
    },
    polylines: [],
    instances: [
      // 排在前面但位于框选区域之外（x=-1.6）
      {
        blockName: 'TEST_DEVICE',
        centerX: -1.6,
        centerZ: 0,
        widthMeters: 1.2,
        depthMeters: 1.2,
        rotationY: 0,
      },
      // 排在后面且位于框选区域之内（x=+1.6）
      {
        blockName: 'TEST_DEVICE',
        centerX: 1.6,
        centerZ: 0,
        widthMeters: 1.2,
        depthMeters: 1.2,
        rotationY: 0,
      },
    ],
  });
  const sharedCodeExtracted = cadMod.extractCadEquipmentFeatures(sharedCodeDrawing, {
    layerFilter: ['EQ_SHARED_CODE_TEST'],
    regionBounds: {
      minX: 0.2,
      maxX: 4,
      minZ: -2,
      maxZ: 2,
      groundYMeters: 0,
      widthMeters: 3.8,
      depthMeters: 4,
      centerX: 2.1,
      centerZ: 0,
    },
  });
  assert.equal(sharedCodeExtracted.features.length, 1);
  assert.equal(
    sharedCodeExtracted.features[0].extractedAssetCode,
    'EQ-99',
    '框外被过滤的设备不得抢占 usedCodeSet，框内设备必须成功认领编号 EQ-99',
  );

  // 2. 框选区域 A：仅框住左侧立库货架与一台堆垛机 (x∈[-13, -1], z∈[-2, 7])
  const regionA = {
    cadEntityId: drawing.cadEntityId,
    drawingName: drawing.drawingName,
    minX: -13,
    maxX: -1,
    minZ: -2,
    maxZ: 7,
    groundYMeters: 0,
    widthMeters: 12,
    depthMeters: 9,
    centerX: -7,
    centerZ: 2.5,
    label: '立库西半区',
  };
  const previewA = cadMod.previewCadEquipmentPlacementPlan({
    scene,
    drawing,
    availableLibraryAssets: libraryAssets,
    regionBounds: regionA,
    autoFitParameters: true,
  });
  assert.ok(previewA.frozenPlan, '框选区域 A 应产出冻结方案');
  assert.equal(previewA.card.options.regionBounds?.minX, -13);
  assert.equal(previewA.card.options.regionBounds?.maxX, -1);
  assert.match(previewA.card.title, /框选区域/);
  assert.match(previewA.card.summary, /框选 CAD 区域/);
  // 区域 A 仅包含 2 排货架 (-6,0)/(-6,5) + 1 台堆垛机 (-6,2.5) = 3 台模型，不含右侧堆垛机 (2,2.5)、输送机 (8,-4) 和自定义设备 (14,9)
  assert.equal(previewA.frozenPlan.placements.length, 3);
  assert.equal(
    previewA.frozenPlan.placements.every(
      (p) => p.position.x >= -13.1 && p.position.x <= -0.9 && p.position.z >= -2.1 && p.position.z <= 7.1,
    ),
    true,
    '区域 A 摆放出的全部模型坐标必须严格位于框选区域内',
  );
  const confirmItemsA = cadMod.buildCadEquipmentPlacementConfirmationPreviewItems(previewA.frozenPlan);
  assert.ok(
    confirmItemsA.some((item) => item.label === '框选范围' && item.value.includes('12.0m × 9.0m')),
    'L2 确认单预览必须展示框选范围',
  );

  // 3. 框选区域 B：仅框住右下角斜放输送机 (x∈[3, 13], z∈[-8, 0])
  const regionB = {
    cadEntityId: drawing.cadEntityId,
    drawingName: drawing.drawingName,
    minX: 3,
    maxX: 13,
    minZ: -8,
    maxZ: 0,
    groundYMeters: 0,
    widthMeters: 10,
    depthMeters: 8,
    centerX: 8,
    centerZ: -4,
    label: '输送线区域',
  };
  const previewB = cadMod.previewCadEquipmentPlacementPlan({
    scene,
    drawing,
    availableLibraryAssets: libraryAssets,
    regionBounds: regionB,
    autoFitParameters: true,
  });
  assert.ok(previewB.frozenPlan);
  assert.notEqual(previewA.card.planId, previewB.card.planId, '不同框选区域必须生成独立 planId');
  assert.notEqual(
    previewA.frozenPlan.rootFolderId,
    previewB.frozenPlan.rootFolderId,
    '不同框选区域必须生成独立 rootFolderId',
  );
  assert.equal(previewB.frozenPlan.placements.length, 1);
  assert.equal(previewB.frozenPlan.placements[0].category, 'conveyor');

  // 4. 连续分区域落地摆放 A -> B，并验证两次独立 Ctrl+Z 撤销与 Ctrl+Y 恒定 ID 重做
  let history = historyMod.createCommandHistory();
  const baseIds = [...scene.entityIds];
  const execA = cadMod.applyCadEquipmentPlacementPlan(scene, history, previewA.frozenPlan);
  assert.equal(execA.executionCard.ok, true);
  history = execA.history;
  const afterAIds = [...execA.scene.entityIds];

  // 在已落地 A 的场景上继续摆放 B
  const previewBOnA = cadMod.previewCadEquipmentPlacementPlan({
    scene: execA.scene,
    drawing,
    availableLibraryAssets: libraryAssets,
    regionBounds: regionB,
    autoFitParameters: true,
  });
  assert.ok(previewBOnA.frozenPlan);
  const execB = cadMod.applyCadEquipmentPlacementPlan(execA.scene, history, previewBOnA.frozenPlan);
  assert.equal(execB.executionCard.ok, true);
  history = execB.history;
  const afterBIds = [...execB.scene.entityIds];
  assert.ok(afterBIds.length > afterAIds.length);

  // 第一次 Ctrl+Z 仅撤销区域 B，区域 A 完好保留
  const undoB = historyMod.undoCommand(execB.scene, history);
  assert.deepEqual(undoB.scene.entityIds, afterAIds);
  // 第二次 Ctrl+Z 撤销区域 A，回到空场景基线
  const undoA = historyMod.undoCommand(undoB.scene, undoB.history);
  assert.deepEqual(undoA.scene.entityIds, baseIds);
  // Ctrl+Y 依次恢复 A、B，实体 ID 100% 恒定
  const redoA = historyMod.redoCommand(undoA.scene, undoA.history);
  assert.deepEqual(redoA.scene.entityIds, afterAIds);
  const redoB = historyMod.redoCommand(redoA.scene, redoA.history);
  assert.deepEqual(redoB.scene.entityIds, afterBIds);

  // 5. 框选空白区域：必须 0 待建项并产出带框外统计的明确提示
  const emptyRegionPreview = cadMod.previewCadEquipmentPlacementPlan({
    scene,
    drawing,
    availableLibraryAssets: libraryAssets,
    regionBounds: {
      minX: -19,
      maxX: -15,
      minZ: -14,
      maxZ: -10,
      groundYMeters: 0,
      widthMeters: 4,
      depthMeters: 4,
      centerX: -17,
      centerZ: -12,
    },
  });
  assert.equal(emptyRegionPreview.frozenPlan, null);
  assert.equal(emptyRegionPreview.card.counts.totalGroups, 0);
  assert.ok(
    emptyRegionPreview.card.warnings.some((w) => /区域外存在 \d+ 处图纸设备/.test(w)),
    '框选空白区必须提示区域外存在设备并建议调整选框',
  );

  // 6. 穿越框选区的开放长输送线（30m，旁有 L=30000 W=1000 标注）：裁剪后必须按截短的 10m 拟合而非 30m！
  const longConvDrawing = structuredClone(drawing);
  longConvDrawing.layers.push({
    layerName: 'CONV_OPEN_PATH',
    classification: {
      role: 'conveyor_path',
      confidence: 0.95,
      matchedBy: 'layer_name_rule',
      reason: '输送路径层',
    },
    metrics: {
      entityCount: 1,
      polylineCount: 1,
      closedPolylineCount: 0,
      rectLikeCount: 0,
      circleLikeCount: 0,
      instanceCount: 0,
      annotationCount: 0,
      totalLengthMeters: 30,
      maxPolylineLengthMeters: 30,
      avgPolylineLengthMeters: 30,
      gridRegularityScore: 0,
    },
    polylines: [
      {
        points: [
          { x: -15, z: -12 },
          { x: 15, z: -12 },
        ],
        closed: false,
        isCircleLike: false,
        isRectangleLike: false,
        lengthMeters: 30,
        minX: -15,
        maxX: 15,
        minZ: -12,
        maxZ: -12,
        widthMeters: 30,
        depthMeters: 0,
        centerX: 0,
        centerZ: -12,
      },
    ],
    instances: [],
    annotations: [],
  });
  longConvDrawing.annotations.push({
    text: 'CV-LONG L=30000 W=1000',
    layerName: 'CONV_OPEN_PATH',
    x: 1,
    z: -11.8,
    heightMeters: 0.4,
    rotationY: 0,
  });

  const clippedConvPreview = cadMod.previewCadEquipmentPlacementPlan({
    scene,
    drawing: longConvDrawing,
    availableLibraryAssets: libraryAssets,
    regionBounds: {
      minX: -4,
      maxX: 6,
      minZ: -14,
      maxZ: -10,
      groundYMeters: 0,
      widthMeters: 10,
      depthMeters: 4,
      centerX: 1,
      centerZ: -12,
    },
    autoFitParameters: true,
  });
  assert.ok(clippedConvPreview.frozenPlan && clippedConvPreview.frozenPlan.placements.length === 1);
  const clippedConvItem = clippedConvPreview.frozenPlan.placements[0];
  assert.equal(clippedConvItem.kind, 'model');
  // 截短长度约 10.1m（含 0.05m 边界容差），绝不能被整线标注 30000mm 覆写
  const fittedLenMm = Number(clippedConvItem.modelSpec.parameterValues?.conveyorLength);
  assert.ok(
    fittedLenMm >= 9900 && fittedLenMm <= 10200,
    `截短后输送机长度应约 10000mm（非原整线 30000mm），实际为 ${fittedLenMm}mm`,
  );
  assert.equal(
    clippedConvItem.modelSpec.parameterValues?.conveyorWidth,
    1000,
    '截短后仍应保留横截面宽度标注 W=1000mm',
  );
});

test('Babylon NullEngine 3D 视口 CAD 框选覆盖层（CadRegionSelectionRuntime）：拖拽零重建、锁定态切换、editorOverlay 隔离及 dispose 零残留', () => {
  const engine = new NullEngine();
  const bjsScene = new Scene(engine);
  try {
    const selectionRuntime = new CadRegionSelectionRuntime(bjsScene);
    assert.equal(selectionRuntime.isVisible(), false);

    // 1. 拖拽阶段高频连续更新：必须复用相同基础 Mesh（零重建）
    selectionRuntime.update(
      {
        minX: -5,
        maxX: 3,
        minZ: -2,
        maxZ: 4,
        groundYMeters: 6,
        widthMeters: 8,
        depthMeters: 6,
        centerX: -1,
        centerZ: 1,
      },
      'dragging',
    );
    assert.equal(selectionRuntime.isVisible(), true);
    assert.equal(selectionRuntime.getMode(), 'dragging');

    const meshesAfterDrag1 = bjsScene.meshes.filter(
      (m) =>
        (m.metadata as { cadAgentRegionSelection?: boolean } | null)?.cadAgentRegionSelection ===
        true,
    );
    assert.equal(meshesAfterDrag1.length, 2, '拖拽阶段应创建 2 个基础复用网格（地垫 + 立体围栏）');

    selectionRuntime.update(
      {
        minX: -8,
        maxX: 6,
        minZ: -4,
        maxZ: 6,
        groundYMeters: 6,
        widthMeters: 14,
        depthMeters: 10,
        centerX: -1,
        centerZ: 1,
      },
      'dragging',
    );
    const meshesAfterDrag2 = bjsScene.meshes.filter(
      (m) =>
        (m.metadata as { cadAgentRegionSelection?: boolean } | null)?.cadAgentRegionSelection ===
        true,
    );
    assert.equal(meshesAfterDrag2.length, 2, '连续拖拽更新不得重复新建网格');
    assert.strictEqual(meshesAfterDrag2[0], meshesAfterDrag1[0], '地垫网格实例必须原地复用');
    assert.strictEqual(meshesAfterDrag2[1], meshesAfterDrag1[1], '围栏网格实例必须原地复用');

    // 2. 切换至锁定态：验证所有 Mesh 严格隔离且标高位于 y=6m 以上
    selectionRuntime.update(
      {
        minX: -8,
        maxX: 6,
        minZ: -4,
        maxZ: 6,
        groundYMeters: 6,
        widthMeters: 14,
        depthMeters: 10,
        centerX: -1,
        centerZ: 1,
      },
      'selected',
    );
    assert.equal(selectionRuntime.getMode(), 'selected');
    const overlayRootNode = bjsScene.transformNodes.find(
      (n) => n.name === '__cadAgentRegionSelectionRoot',
    );
    assert.ok(overlayRootNode, '应存在选区覆盖层 TransformNode 根节点');
    assert.equal(overlayRootNode.doNotSerialize, true, '选区覆盖层根节点同样必须标记 doNotSerialize=true');
    for (const mesh of meshesAfterDrag2) {
      const meta = mesh.metadata as Record<string, unknown>;
      assert.equal(meta.editorOverlay, true);
      assert.equal(mesh.isPickable, false);
      assert.equal(mesh.checkCollisions, false);
      assert.equal(mesh.receiveShadows, false);
      assert.equal(mesh.doNotSerialize, true);
      assert.ok(mesh.position.y > 6, '二楼 CAD (Y=6m) 的框选覆盖层应位于 6m 标高之上');
    }

    // 3. clear & dispose 后 0 残留
    selectionRuntime.dispose();
    assert.equal(selectionRuntime.isVisible(), false);
    assert.equal(selectionRuntime.getMode(), null);
    const remaining = bjsScene.meshes.filter(
      (m) =>
        (m.metadata as { cadAgentRegionSelection?: boolean } | null)?.cadAgentRegionSelection ===
        true,
    );
    assert.equal(remaining.length, 0, 'dispose 后必须彻底清除所有框选覆盖层网格零残留');
  } finally {
    bjsScene.dispose();
    engine.dispose();
  }
});

test('CAD 框选后指定模型放入场景：preferredAssetPath 全局绑定、单组覆盖优先、3D 占位模式、空白框选区中心兜底定位与单步可撤销', () => {
  const { scene, drawing } = createCadSceneWithDrawing();
  const libraryAssets = createLibraryAssetFixtures();
  const rackAsset = libraryAssets.find((a) => a.deviceType === 'rack')!;
  const stackerAsset = libraryAssets.find((a) => a.deviceType === 'stacker')!;
  const conveyorAsset = libraryAssets.find((a) => a.deviceType === 'conveyor')!;
  assert.ok(rackAsset && stackerAsset && conveyorAsset);

  const regionA = {
    cadEntityId: drawing.cadEntityId,
    drawingName: drawing.drawingName,
    minX: -13,
    maxX: -1,
    minZ: -2,
    maxZ: 7,
    groundYMeters: 0,
    widthMeters: 12,
    depthMeters: 9,
    centerX: -7,
    centerZ: 2.5,
    label: '立库西半区',
  };

  // 1. 有设备框选区 + 用户明确指定 conveyorAsset + 朝向偏置 90°
  const autoPreview = cadMod.previewCadEquipmentPlacementPlan({
    scene,
    drawing,
    availableLibraryAssets: libraryAssets,
    regionBounds: regionA,
  });
  const preferredPreview = cadMod.previewCadEquipmentPlacementPlan({
    scene,
    drawing,
    availableLibraryAssets: libraryAssets,
    regionBounds: regionA,
    preferredPlacementMode: 'model_asset',
    preferredAssetPath: conveyorAsset.path,
    preferredRotationOffsetDeg: 90,
  });
  assert.ok(preferredPreview.frozenPlan);
  assert.notEqual(
    preferredPreview.card.planId,
    autoPreview.card.planId,
    '指定不同模型应产出独立 planId',
  );
  assert.equal(preferredPreview.frozenPlan.placements.length, 3);
  assert.equal(
    preferredPreview.frozenPlan.placements.every(
      (p) => p.kind === 'model' && p.modelSpec.sourcePath === conveyorAsset.path,
    ),
    true,
    '未单独覆写时所有组应绑定到用户指定的模型',
  );
  assert.equal(preferredPreview.card.options.preferredAssetPath, conveyorAsset.path);
  assert.ok(preferredPreview.card.options.preferredAssetName);
  assert.equal(preferredPreview.card.options.preferredRotationOffsetDeg, 90);
  assert.equal(
    preferredPreview.card.groups.every(
      (g) => g.recommendationConfidence === 'manual' && g.rotationOffsetDeg === 90,
    ),
    true,
  );
  const confirmItemsPreferred = cadMod.buildCadEquipmentPlacementConfirmationPreviewItems(
    preferredPreview.frozenPlan,
  );
  assert.ok(
    confirmItemsPreferred.some(
      (item) =>
        item.label === '指定模型' &&
        item.value === preferredPreview.card.options.preferredAssetName,
    ),
    '确认单预览项必须展示用户指定的模型名称',
  );

  // 2. 单组 groupOverrides 优先级必须高于 preferredAssetPath；全组均被 override 时确认单不得残留旧指定模型名
  const allOverridden: Record<
    string,
    { placementMode: 'model_asset'; assetPath: string; rotationOffsetDeg: number }
  > = {};
  for (const grp of preferredPreview.card.groups) {
    allOverridden[grp.groupKey] = {
      placementMode: 'model_asset',
      assetPath: rackAsset.path,
      rotationOffsetDeg: 0,
    };
  }
  const overriddenPreview = cadMod.previewCadEquipmentPlacementPlan({
    scene,
    drawing,
    availableLibraryAssets: libraryAssets,
    regionBounds: regionA,
    preferredPlacementMode: 'model_asset',
    preferredAssetPath: conveyorAsset.path,
    groupOverrides: allOverridden,
  });
  assert.ok(overriddenPreview.frozenPlan);
  assert.equal(
    overriddenPreview.frozenPlan.placements.every(
      (p) => p.kind === 'model' && p.modelSpec.sourcePath === rackAsset.path,
    ),
    true,
  );
  assert.equal(
    overriddenPreview.frozenPlan.preferredAssetName,
    undefined,
    '全部组均被手动替换为其他模型后，frozenPlan 不得错误保留旧指定模型名',
  );
  assert.equal(
    overriddenPreview.card.options.preferredAssetName,
    undefined,
    '全部组均被手动替换为其他模型后，card.options 不得残留旧指定模型名',
  );
  assert.doesNotMatch(
    overriddenPreview.card.summary,
    new RegExp(preferredPreview.card.options.preferredAssetName!),
    '全部组替换后卡片摘要不得谎称仍按旧模型摆放',
  );

  // 3. 用户显式选择 3D 占位体块模式
  const placeholderPreview = cadMod.previewCadEquipmentPlacementPlan({
    scene,
    drawing,
    availableLibraryAssets: libraryAssets,
    regionBounds: regionA,
    preferredPlacementMode: 'placeholder',
  });
  assert.ok(placeholderPreview.frozenPlan);
  assert.equal(placeholderPreview.card.counts.totalPlannedPlaceholders, 3);
  assert.equal(placeholderPreview.card.counts.totalPlannedModels, 0);
  assert.equal(
    placeholderPreview.frozenPlan.placements.every((p) => p.kind === 'placeholder'),
    true,
  );

  // 4. 空白框选区（无任何 CAD 设备块/闭合轮廓）：指定具体模型或占位体块时必须在选框中心兜底定位并支持单步撤销
  const emptyRegion = {
    cadEntityId: drawing.cadEntityId,
    drawingName: drawing.drawingName,
    minX: -19,
    maxX: -15,
    minZ: -14,
    maxZ: -8, // 4m x 6m（纵向更长，验证自动沿 Z 轴对齐 π/2）
    groundYMeters: 0,
    widthMeters: 4,
    depthMeters: 6,
    centerX: -17,
    centerZ: -11,
    label: '西南空地选区',
  };
  const emptyAuto = cadMod.previewCadEquipmentPlacementPlan({
    scene,
    drawing,
    availableLibraryAssets: libraryAssets,
    regionBounds: emptyRegion,
  });
  assert.equal(emptyAuto.frozenPlan, null, '未指定模型时空白区域应保持 0 项并提示调整选框');

  const emptyWithModel = cadMod.previewCadEquipmentPlacementPlan({
    scene,
    drawing,
    availableLibraryAssets: libraryAssets,
    regionBounds: emptyRegion,
    preferredPlacementMode: 'model_asset',
    preferredAssetPath: rackAsset.path,
  });
  assert.ok(emptyWithModel.frozenPlan);
  assert.equal(emptyWithModel.frozenPlan.placements.length, 1);
  const centerPlaced = emptyWithModel.frozenPlan.placements[0];
  assert.equal(centerPlaced.kind, 'model');
  assert.equal(centerPlaced.modelSpec.sourcePath, rackAsset.path);
  assert.equal(centerPlaced.position.x, -17);
  assert.equal(centerPlaced.position.z, -11);
  assert.ok(
    Math.abs(centerPlaced.rotation.y - Math.PI / 2) < 0.02,
    `纵向空白选区 (4m×6m) 主轴应沿 Z 轴 (π/2)，实际为 ${centerPlaced.rotation.y}`,
  );
  assert.ok(
    emptyWithModel.card.warnings.some((w) => w.includes('在框选区域中心')),
    '空白选区兜底放入必须给出清晰的中心定位说明',
  );

  // 原子写入空白选区指定模型并验证 Ctrl+Z / Ctrl+Y 完整可逆且实体 ID 恒定
  const baseIds = [...scene.entityIds];
  let history = historyMod.createCommandHistory();
  const applied = cadMod.applyCadEquipmentPlacementPlan(
    scene,
    history,
    emptyWithModel.frozenPlan,
  );
  assert.equal(applied.executionCard.ok, true);
  history = applied.history;
  const afterIds = [...applied.scene.entityIds];
  assert.ok(afterIds.length > baseIds.length);
  const undone = historyMod.undoCommand(applied.scene, history);
  assert.deepEqual(undone.scene.entityIds, baseIds);
  const redone = historyMod.redoCommand(undone.scene, undone.history);
  assert.deepEqual(redone.scene.entityIds, afterIds);

  // 空白框选区覆写闭环：先指定货架 -> 卡片替换为输送机 -> 切跳过 -> 再换回堆垛机，合成组不丢失且不残留旧模型名
  const blankGroupKey = emptyWithModel.card.groups[0].groupKey;
  const blankReplaced = cadMod.previewCadEquipmentPlacementPlan({
    scene,
    drawing,
    availableLibraryAssets: libraryAssets,
    regionBounds: emptyRegion,
    preferredPlacementMode: 'model_asset',
    preferredAssetPath: rackAsset.path,
    groupOverrides: {
      [blankGroupKey]: {
        placementMode: 'model_asset',
        assetPath: conveyorAsset.path,
        rotationOffsetDeg: 90,
        autoFitParameters: true,
      },
    },
  });
  assert.equal(blankReplaced.card.groups.length, 1);
  assert.equal(blankReplaced.card.options.preferredAssetName, undefined);
  assert.equal(blankReplaced.frozenPlan?.preferredAssetName, undefined);
  assert.doesNotMatch(blankReplaced.card.summary, /高位货架/);
  assert.ok(
    blankReplaced.card.warnings.some((w) => w.includes(conveyorAsset.displayName ?? conveyorAsset.name)),
    '空白区替换模型后提示文案应反映替换后的实际模型名',
  );

  // 继续在无 preferredAssetPath 情况下将合成组切为跳过，再改回堆垛机，确认合成组绝不丢失
  const blankSkipped = cadMod.previewCadEquipmentPlacementPlan({
    scene,
    drawing,
    availableLibraryAssets: libraryAssets,
    regionBounds: emptyRegion,
    groupOverrides: {
      [blankGroupKey]: {
        placementMode: 'skip',
        assetPath: null,
        rotationOffsetDeg: 0,
        autoFitParameters: true,
      },
    },
  });
  assert.equal(blankSkipped.card.groups.length, 1, '合成组切为跳过后仍应保留供用户再次改回');
  assert.equal(blankSkipped.frozenPlan, null);

  const blankRebound = cadMod.previewCadEquipmentPlacementPlan({
    scene,
    drawing,
    availableLibraryAssets: libraryAssets,
    regionBounds: emptyRegion,
    groupOverrides: {
      [blankGroupKey]: {
        placementMode: 'model_asset',
        assetPath: stackerAsset.path,
        rotationOffsetDeg: 0,
        autoFitParameters: true,
      },
    },
  });
  assert.equal(blankRebound.card.groups.length, 1);
  assert.equal(blankRebound.frozenPlan?.placements[0]?.kind, 'model');
  assert.equal(blankRebound.frozenPlan?.placements[0]?.modelSpec.sourcePath, stackerAsset.path);

  // 空白框选区先选 3D 占位体块 -> 覆写替换为真实模型后，不得再残留 placeholder 模式或矛盾摘要
  const emptyWithPlaceholder = cadMod.previewCadEquipmentPlacementPlan({
    scene,
    drawing,
    availableLibraryAssets: libraryAssets,
    regionBounds: emptyRegion,
    preferredPlacementMode: 'placeholder',
  });
  assert.ok(emptyWithPlaceholder.frozenPlan);
  assert.equal(emptyWithPlaceholder.frozenPlan.placements.length, 1);
  assert.equal(emptyWithPlaceholder.frozenPlan.placements[0].kind, 'placeholder');
  assert.equal(emptyWithPlaceholder.frozenPlan.placements[0].position.x, -17);
  assert.equal(emptyWithPlaceholder.frozenPlan.placements[0].position.z, -11);

  const phGroupKey = emptyWithPlaceholder.card.groups[0].groupKey;
  const phReplacedByModel = cadMod.previewCadEquipmentPlacementPlan({
    scene,
    drawing,
    availableLibraryAssets: libraryAssets,
    regionBounds: emptyRegion,
    preferredPlacementMode: 'placeholder',
    groupOverrides: {
      [phGroupKey]: {
        placementMode: 'model_asset',
        assetPath: conveyorAsset.path,
        rotationOffsetDeg: 0,
        autoFitParameters: true,
      },
    },
  });
  assert.equal(phReplacedByModel.card.options.preferredPlacementMode, undefined);
  assert.doesNotMatch(phReplacedByModel.card.summary, /3D 占位体块模式/);
  assert.equal(phReplacedByModel.card.counts.totalPlannedModels, 1);
  assert.equal(phReplacedByModel.card.counts.totalPlannedPlaceholders, 0);

  // 空白框选区中心附近 0.5m 已存在模型时应准确告知已跳过，不得误报已定位生成放置方案
  const duplicateBlankPreview = cadMod.previewCadEquipmentPlacementPlan({
    scene: applied.scene,
    drawing,
    availableLibraryAssets: libraryAssets,
    regionBounds: emptyRegion,
    preferredPlacementMode: 'model_asset',
    preferredAssetPath: conveyorAsset.path,
  });
  assert.equal(duplicateBlankPreview.frozenPlan, null);
  assert.equal(duplicateBlankPreview.card.counts.totalSkippedExisting, 1);
  assert.ok(
    duplicateBlankPreview.card.warnings.some((w) => w.includes('已存在其他模型设备')),
    '空白区中心已存在模型被跳过时应提示重复叠放原因',
  );

  // 5. 无效 preferredAssetPath 优雅告警并回退至自动推荐
  const invalidPreferred = cadMod.previewCadEquipmentPlacementPlan({
    scene,
    drawing,
    availableLibraryAssets: libraryAssets,
    regionBounds: regionA,
    preferredAssetPath: 'Assets/Models/not_exists/ghost.glb',
  });
  assert.ok(
    invalidPreferred.card.warnings.some((w) => w.includes('当前不在可用模型库中')),
    '无效模型路径必须告警并安全回退',
  );
  assert.ok(invalidPreferred.frozenPlan && invalidPreferred.frozenPlan.placements.length === 3);
});
