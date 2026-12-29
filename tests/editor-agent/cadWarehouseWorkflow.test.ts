import assert from 'node:assert/strict';
import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import test, { after } from 'node:test';
import { pathToFileURL } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { build } from 'vite';
import { AgentConfirmationService } from '../../electron/editor-agent/agentConfirmationService.ts';
import { AgentKnowledgeBase } from '../../electron/editor-agent/agentKnowledgeBase.ts';
import { createAgentLicenseService } from '../../electron/editor-agent/agentLicenseService.ts';
import type { AgentSafeStorageCipher } from '../../electron/editor-agent/agentLicenseStore.ts';
import { AgentLicenseVerifier } from '../../electron/editor-agent/agentLicenseVerifier.ts';
import { AgentModelConfigStore } from '../../electron/editor-agent/agentModelConfigStore.ts';
import { AgentOrchestratorService } from '../../electron/editor-agent/agentOrchestratorService.ts';
import { EditorMachineFingerprint } from '../../electron/license/editorMachineFingerprint.ts';
import {
  EDITOR_AGENT_FEATURES,
  EDITOR_AGENT_LICENSE_PRODUCT_CODE,
  EDITOR_AGENT_LICENSE_TOKEN_PREFIX,
  EditorAgentLicenseError,
  type EditorAgentFeatureCode,
  type EditorAgentRendererToolInvokeRequest,
  type EditorAgentRendererToolInvokeResponse,
  type EditorAgentStreamEvent,
} from '../../electron/shared/editorAgent.ts';
import type { AssetEntry } from '../../src/editor/assets/AssetDatabase.ts';
import type { Entity } from '../../src/editor/model/Entity.ts';
import type { SceneDocument } from '../../src/editor/model/SceneDocument.ts';

const cacheBaseDir = path.join(process.cwd(), 'node_modules', '.cache');
await mkdir(cacheBaseDir, { recursive: true });
const temporaryDir = await mkdtemp(path.join(cacheBaseDir, 'cad-warehouse-workflow-test-'));
after(() => rm(temporaryDir, { recursive: true, force: true }));

const ssrEntries = [
  'src/editor/agent/cad/index.ts',
  'src/editor/agent/publish/publishReadinessAuditor.ts',
  'src/editor/agent/toolRegistry.ts',
  'src/editor/agent/ui/cards/EditorAgentCards.tsx',
  'src/editor/commands/CommandHistory.ts',
  'src/editor/model/SceneDocument.ts',
  'src/editor/agent/ui/agentUiUtils.ts',
  'src/editor/agent/ui/EditorAgentDrawer.tsx',
  'src/editor/agent/store/agentLicenseLiteStore.ts',
  'src/editor/agent/ui/MarkdownBlocks.tsx',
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
  mod1: typeof import('../../src/editor/agent/publish/publishReadinessAuditor.ts');
  mod2: typeof import('../../src/editor/agent/toolRegistry.ts');
  mod3: typeof import('../../src/editor/agent/ui/cards/EditorAgentCards.tsx');
  mod4: typeof import('../../src/editor/commands/CommandHistory.ts');
  mod5: typeof import('../../src/editor/model/SceneDocument.ts');
  mod6: typeof import('../../src/editor/agent/ui/agentUiUtils.ts');
  mod7: typeof import('../../src/editor/agent/ui/EditorAgentDrawer.tsx');
  mod8: typeof import('../../src/editor/agent/store/agentLicenseLiteStore.ts');
  mod9: typeof import('../../src/editor/agent/ui/MarkdownBlocks.tsx');
};

const cadMod = loaded.mod0;
const publishMod = loaded.mod1;
const registryMod = loaded.mod2;
const cardsMod = loaded.mod3;
const historyMod = loaded.mod4;
const sceneDocMod = loaded.mod5;
const uiUtilsMod = loaded.mod6;
const drawerMod = loaded.mod7;
const licenseLiteStoreMod = loaded.mod8;
const markdownMod = loaded.mod9;

function createMockSafeStorage(): AgentSafeStorageCipher {
  return {
    isEncryptionAvailable: () => true,
    encryptString: (text) => Buffer.from(`enc:${text}`, 'utf8'),
    decryptString: (buf) => buf.toString('utf8').replace(/^enc:/, ''),
  };
}

function createSignedLicense(
  privateKey: KeyObject,
  features: readonly EditorAgentFeatureCode[] = EDITOR_AGENT_FEATURES,
): string {
  const payload = {
    schemaVersion: 2,
    productCode: EDITOR_AGENT_LICENSE_PRODUCT_CODE,
    licenseId: 'LIC-WH-CAD-TEST',
    customerName: '立库智能体测试厂',
    edition: 'AGENT_ENTERPRISE',
    features: [...features],
    quotas: null,
    machineBindingMode: 'UNBOUND',
    machineCode: null,
    machineCodes: [],
    issuedAt: '2026-01-01T00:00:00.000Z',
    notBefore: '2026-01-01T00:00:00.000Z',
    expiresAt: '2028-01-01T00:00:00.000Z',
    remark: '立库 CAD 测试证',
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const signingInput = Buffer.from(`${EDITOR_AGENT_LICENSE_TOKEN_PREFIX}.${payloadB64}`, 'ascii');
  const sigB64 = sign(null, signingInput, privateKey).toString('base64url');
  return `${EDITOR_AGENT_LICENSE_TOKEN_PREFIX}.${payloadB64}.${sigB64}`;
}

function createLicenseRuntime(
  subDir: string,
  features: readonly EditorAgentFeatureCode[] = EDITOR_AGENT_FEATURES,
) {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const verifier = new AgentLicenseVerifier({ publicKey });
  const licenseService = createAgentLicenseService({
    userDataDir: subDir,
    verifier,
    machineFingerprint: EditorMachineFingerprint.fixedForTest('CDP-MC-V1-WHTEST0000000001'),
    safeStorage: createMockSafeStorage(),
    clock: () => new Date('2026-06-01T00:00:00.000Z'),
    envLicenseFilePath: null,
    installDir: null,
  });
  const act = licenseService.activate(createSignedLicense(privateKey, features));
  assert.equal(act.ok, true, `测试激活智能体授权必须成功: ${act.errorMessage ?? ''}`);
  return { licenseService, privateKey };
}

function dxfRect(layer: string, x1: number, y1: number, x2: number, y2: number): string[] {
  return [
    '0', 'LWPOLYLINE', '8', layer, '70', '1',
    '10', String(x1), '20', String(y1),
    '10', String(x2), '20', String(y1),
    '10', String(x2), '20', String(y2),
    '10', String(x1), '20', String(y2),
  ];
}

function dxfLine(layer: string, x1: number, y1: number, x2: number, y2: number): string[] {
  return [
    '0', 'LINE', '8', layer,
    '10', String(x1), '20', String(y1),
    '11', String(x2), '21', String(y2),
  ];
}

function dxfCrossedBay(layer: string, cx: number, cy: number, w: number, d: number): string[] {
  const x1 = cx - w / 2;
  const x2 = cx + w / 2;
  const y1 = cy - d / 2;
  const y2 = cy + d / 2;
  return [
    ...dxfRect(layer, x1, y1, x2, y2),
    ...dxfLine(layer, x1, y1, x2, y2),
    ...dxfLine(layer, x2, y1, x1, y2),
  ];
}

/** 构造标准 7 顶点单向流向箭头（中心 (cx, cy)，方向 dirDeg 度）。 */
function dxfFlowArrow7(layer: string, cx: number, cy: number, dirDeg: number, scaleMm = 500): string[] {
  const rad = (dirDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  // 局部坐标：尾部 (-0.5, ±0.12)，杆身 (0.05, ±0.12)，箭翼 (0.05, ±0.32)，箭尖 (0.55, 0)
  const local: Array<[number, number]> = [
    [-0.5, -0.12],
    [0.05, -0.12],
    [0.05, -0.32],
    [0.55, 0],
    [0.05, 0.32],
    [0.05, 0.12],
    [-0.5, 0.12],
  ];
  const out = ['0', 'LWPOLYLINE', '8', layer, '70', '1'];
  for (const [lx, ly] of local) {
    const wx = cx + (lx * cos - ly * sin) * scaleMm;
    const wy = cy + (lx * sin + ly * cos) * scaleMm;
    out.push('10', String(Math.round(wx)), '20', String(Math.round(wy)));
  }
  return out;
}

function dxfText(layer: string, x: number, y: number, text: string): string[] {
  return ['0', 'MTEXT', '8', layer, '10', String(x), '20', String(y), '40', '280', '1', text];
}

/**
 * 构造一份完整逼真的 ZENDING 毫米制立库 DXF 图纸：
 * - 背靠背双深横梁式货架（北排 y=3100, 南排 y=1700，每排 4 跨 × 2400mm × 1200mm，间距 200mm，含叉号对角线与 52mm 立柱帽）
 * - 巷道中心（y=0）：0 层长导轨线段 x=-6000..10000（长度 16m）+ 堆垛机底架机罩轮廓
 * - 对侧单排横梁式货架（y=-2200，4 跨 × 2400mm × 1200mm，与双深南排形成 2.7m 宽巷道）
 * - 堆垛机西端交接链条机（编号 1001，x=-7500, y=0，配对平行双轨 1800×1100mm + 朝 +X 的 7 顶点单向流向箭头）
 * - 远离堆垛机的普通链条输送段（编号 2008，x=-14000, y=-6000，配对平行双轨 2200×1100mm + 双向相反箭头对）
 * - 未匹配证据项：图例文字、孤立 4 位编号 3099、未知块 CUSTOM_WRAPPER_BLK
 */
function buildRealisticWarehouseDxf(): string {
  const entities: string[] = [];

  // 1. 背靠背双深叉号货架（北排 y=3100，南排 y=1700，背靠背净间隙 = 3100-600 - (1700+600) = 200mm = 0.2m）
  for (let i = 0; i < 4; i += 1) {
    const cx = -2400 + i * 2452;
    entities.push(...dxfCrossedBay('货架', cx, 3100, 2400, 1200));
    entities.push(...dxfCrossedBay('货架', cx, 1700, 2400, 1200));
    // 立柱帽 52x52mm
    entities.push(...dxfRect('货架', cx - 1226, 1074, cx - 1174, 1126));
  }

  // 2. 巷道南侧单排叉号货架（y=-2100，与南排 y=1700 之间净巷道 = 1700-600 - (-2100+600) = 2600mm = 2.6m）
  for (let i = 0; i < 4; i += 1) {
    const cx = -2400 + i * 2452;
    entities.push(...dxfCrossedBay('货架', cx, -2100, 2400, 1200));
  }

  // 3. 巷道中心（y=-200）0 层长导轨（16m）+ 堆垛机底架机罩轮廓
  entities.push(...dxfLine('0', -6000, -200, 10000, -200));
  entities.push(...dxfRect('0', -1000, -900, 2200, 500));
  entities.push(...dxfText('0', 800, -200, 'SRM-01'));

  // 4. 堆垛机西端上下架交接链条机（x=-7800, y=-200，距轨道起点 x=-6000 仅 1.8m）+ 朝 +X 单向 7 顶点箭头 + 编号 1001
  entities.push(...dxfLine('链条机', -8700, -750, -6900, -750));
  entities.push(...dxfLine('链条机', -8700, 350, -6900, 350));
  entities.push(...dxfFlowArrow7('链条机', -7800, -200, 0, 600));
  entities.push(...dxfText('链条机', -7800, 600, '1001'));

  // 5. 远离堆垛机的普通链条输送段（x=-16000, y=-7500）+ 双向箭头对 + 编号 2008
  entities.push(...dxfLine('链条机', -17100, -8050, -14900, -8050));
  entities.push(...dxfLine('链条机', -17100, -6950, -14900, -6950));
  entities.push(...dxfFlowArrow7('链条机', -16400, -7500, 0, 500));
  entities.push(...dxfFlowArrow7('链条机', -15600, -7500, 180, 500));
  entities.push(...dxfText('链条机', -16000, -6600, '2008'));

  // 6. 未匹配证据项：图例说明 + 孤立 4 位编号 3099 + 未知 INSERT 块
  entities.push(...dxfText('TEXT', 14000, 6000, '图例：红色线段为堆垛机地轨'));
  entities.push(...dxfText('TEXT', 14000, -6000, '3099'));
  entities.push('0', 'INSERT', '8', 'AUX', '2', 'CUSTOM_WRAPPER_BLK', '10', '14500', '20', '2000');

  return [
    '0', 'SECTION', '2', 'HEADER',
    '9', '$INSUNITS', '70', '4',
    '0', 'ENDSEC',
    '0', 'SECTION', '2', 'BLOCKS',
    '0', 'BLOCK', '2', 'CUSTOM_WRAPPER_BLK', '10', '0', '20', '0',
    ...dxfRect('AUX', -600, -600, 600, 600),
    '0', 'ENDBLK',
    '0', 'ENDSEC',
    '0', 'SECTION', '2', 'ENTITIES',
    ...entities,
    '0', 'ENDSEC',
    '0', 'EOF',
  ].join('\n');
}

function createWarehouseLibraryAssets(): AssetEntry[] {
  return [
    {
      id: 'asset_beam_rack',
      name: '横梁式货架.glb',
      displayName: '横梁式货架',
      path: 'Assets/Models/Model-2080101021352960002-横梁式货架/newshelf.glb',
      sourceUrl: 'editor-asset://project/Assets/Models/Model-2080101021352960002-横梁式货架/newshelf.glb',
      kind: 'model',
      libraryKind: 'model',
      assetRevision: 'rev-2026-05',
      deviceType: 'rack',
      defaultAssetCode: 'RACK',
      lengthUnit: 'm',
      unitScaleToMeters: 1,
      parameterConfig: {
        schemaVersion: 1,
        parameters: [
          { key: 'layerCount', label: '层数', type: 'number', defaultValue: 4, min: 1, max: 20, step: 1 },
          { key: 'columnCount', label: '列数', type: 'number', defaultValue: 1, min: 1, max: 100, step: 1 },
          { key: 'cellWidth', label: '列宽', type: 'number', defaultValue: 0.801, min: 0.1, max: 10, step: 0.01, unit: 'm' },
          { key: 'cellDepth', label: '货格深度', type: 'number', defaultValue: 1.183, min: 0.1, max: 10, step: 0.01, unit: 'm' },
          { key: 'doubleDeepEnabled', label: '对侧货架', type: 'boolean', defaultValue: false },
          { key: 'deepSlotGap', label: '对侧货架间隔 (m)', type: 'number', defaultValue: 0.2, min: 0, max: 5, step: 0.05, unit: 'm' },
        ],
      },
    },
    {
      id: 'asset_double_stacker',
      name: '双立柱堆垛机.glb',
      displayName: '双立柱堆垛机',
      path: 'Assets/Models/Model-2080101858762530818-双立柱堆垛机/stacker.glb',
      sourceUrl: 'editor-asset://project/Assets/Models/Model-2080101858762530818-双立柱堆垛机/stacker.glb',
      kind: 'model',
      libraryKind: 'model',
      assetRevision: 'rev-2026-05',
      deviceType: 'stacker',
      defaultAssetCode: 'SRM',
      lengthUnit: 'm',
      unitScaleToMeters: 1,
      parameterConfig: {
        schemaVersion: 1,
        parameters: [
          { key: 'bodyLength', label: '主体长度 (m)', type: 'number', defaultValue: 23.012, min: 0.1, max: 150, step: 0.1, unit: 'm' },
          { key: 'bodyHeight', label: '主体高度 (m)', type: 'number', defaultValue: 7.837, min: 0.1, max: 100, step: 0.1, unit: 'm' },
          { key: 'platformLength', label: '货箱深度 (m)', type: 'number', defaultValue: 1.279, min: 0.1, max: 10, step: 0.01, unit: 'm' },
          { key: 'platformwidth', label: '货箱宽度 (m)', type: 'number', defaultValue: 1.0, min: 0.1, max: 10, step: 0.01, unit: 'm' },
          { key: 'platformHeight', label: '货箱高度 (m)', type: 'number', defaultValue: 1.2, min: 0.1, max: 10, step: 0.01, unit: 'm' },
        ],
      },
    },
    // 故意放一个位于项目外绝对路径的旧版链条机，验证引擎优先选择项目受控目录 + 新修订版本
    {
      id: 'asset_chain_external_old',
      name: '链条机_链条.glb',
      displayName: '链条机_链条',
      path: 'C:/TempDelivery/链条机_链条/chain.glb',
      sourceUrl: 'editor-asset://local/C%3A%2FTempDelivery%2Fchain.glb',
      kind: 'model',
      libraryKind: 'model',
      deviceType: 'conveyor',
      defaultAssetCode: 'CV',
      lengthUnit: 'm',
      unitScaleToMeters: 1,
      parameterConfig: {
        schemaVersion: 1,
        parameters: [
          { key: 'length', label: '长度', type: 'number', defaultValue: 1.828, min: 0.1, max: 100, step: 0.001, unit: 'm' },
          { key: 'width', label: '宽度', type: 'number', defaultValue: 1.062, min: 0.1, max: 100, step: 0.001, unit: 'm' },
        ],
      },
    },
    {
      id: 'asset_chain_managed_latest',
      name: '链条机_链条.glb',
      displayName: '链条机_链条',
      path: 'Assets/Models/Model-2080103499360346113-链条机_链条/chain.glb',
      sourceUrl: 'editor-asset://project/Assets/Models/Model-2080103499360346113-链条机_链条/chain.glb',
      kind: 'model',
      libraryKind: 'model',
      assetRevision: 'rev-2026-06',
      deviceType: 'conveyor',
      defaultAssetCode: 'CV',
      lengthUnit: 'm',
      unitScaleToMeters: 1,
      parameterConfig: {
        schemaVersion: 1,
        parameters: [
          { key: 'length', label: '长度', type: 'number', defaultValue: 1.828, min: 0.1, max: 100, step: 0.001, unit: 'm' },
          { key: 'width', label: '宽度', type: 'number', defaultValue: 1.062, min: 0.1, max: 100, step: 0.001, unit: 'm' },
          { key: 'heightA', label: '高度A', type: 'number', defaultValue: 0.83, min: 0.1, max: 10, step: 0.01, unit: 'm' },
          { key: 'heightB', label: '高度B', type: 'number', defaultValue: 0.83, min: 0.1, max: 10, step: 0.01, unit: 'm' },
          { key: 'showPlateA', label: '显示挡板A', type: 'boolean', defaultValue: true },
          { key: 'showPlateB', label: '显示挡板B', type: 'boolean', defaultValue: true },
        ],
      },
    },
  ];
}

function createSceneWithWarehouseCad(rawDxf: string): {
  scene: SceneDocument;
  cadEntityId: string;
  drawing: ReturnType<typeof cadMod.analyzeImportedCad>['primaryDrawing'];
} {
  const parsed = cadMod.parseRawDxfForCadAgent(rawDxf);
  const cadEntityId = 'ent_cad_warehouse_01';
  const cadEntity: Entity = {
    id: cadEntityId,
    name: '一号智能立库平面图',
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
        sourcePath: 'Assets/CAD/warehouse.dxf',
        sourceUrl: 'editor-asset://project/Assets/CAD/warehouse.dxf',
        sourceFileSizeBytes: rawDxf.length,
        importMode: 'exact',
        sourceUnitCode: parsed.sourceUnitCode,
        sourceUnitName: parsed.sourceUnitName,
        unitDetection: parsed.unitDetection,
        unitScaleToMeters: parsed.unitScaleToMeters,
        originMode: 'center',
        agvMapOrigin: parsed.agvMapOrigin,
        lineColor: '#35d6ff',
        opacity: 0.6,
        layerStats: parsed.layerStats,
        bounds: parsed.bounds,
        polylineCount: parsed.polylineCount,
        pointCount: parsed.pointCount,
      },
    },
  };
  const scene: SceneDocument = {
    id: 'scene_warehouse_cad_test',
    name: '立库 CAD 测试场景',
    entityIds: [cadEntityId],
    entities: { [cadEntityId]: cadEntity },
    selectedEntityId: cadEntityId,
    mqttConfig: { enabled: false, ip: '', address: '', port: '', clientId: '' },
    fetchConfig: { enabled: false, url: '', method: 'GET', intervalSeconds: 5 },
    sceneSettings: {},
  };
  const report = cadMod.analyzeImportedCad(scene, {
    cadEntityId,
    parseResultsByEntityId: { [cadEntityId]: parsed },
  });
  return { scene, cadEntityId, drawing: report.primaryDrawing };
}

test('原始 DXF 嵌套 INSERT 递归展开、循环自引用防护与 agvMapOrigin 导出', () => {
  const nestedDxf = [
    '0', 'SECTION', '2', 'HEADER',
    '9', '$INSUNITS', '70', '4',
    '0', 'ENDSEC',
    '0', 'SECTION', '2', 'BLOCKS',
    '0', 'BLOCK', '2', 'LEAF_CONVEYOR', '10', '0', '20', '0',
    ...dxfRect('0', -500, -250, 500, 250),
    '0', 'ENDBLK',
    '0', 'BLOCK', '2', 'ASSEMBLY_CELL', '10', '0', '20', '0',
    '0', 'INSERT', '8', '0', '2', 'LEAF_CONVEYOR', '10', '1000', '20', '0', '50', '90',
    '0', 'ENDBLK',
    // 故意制造互递归块循环（CYCLE_A -> CYCLE_B -> CYCLE_A）验证不会死循环
    '0', 'BLOCK', '2', 'CYCLE_A', '10', '0', '20', '0',
    '0', 'INSERT', '8', '0', '2', 'CYCLE_B', '10', '0', '20', '0',
    '0', 'ENDBLK',
    '0', 'BLOCK', '2', 'CYCLE_B', '10', '0', '20', '0',
    '0', 'INSERT', '8', '0', '2', 'CYCLE_A', '10', '0', '20', '0',
    '0', 'ENDBLK',
    '0', 'ENDSEC',
    '0', 'SECTION', '2', 'ENTITIES',
    '0', 'INSERT', '8', 'CONV', '2', 'ASSEMBLY_CELL', '10', '4000', '20', '2000',
    '0', 'INSERT', '8', 'CONV', '2', 'CYCLE_A', '10', '0', '20', '0',
    '0', 'ENDSEC',
    '0', 'EOF',
  ].join('\n');

  const parsed = cadMod.parseRawDxfForCadAgent(nestedDxf);
  const leafLayer = parsed.layers.find((l) => l.blockName === 'LEAF_CONVEYOR');
  assert.ok(leafLayer, '必须递归展开嵌套 INSERT 并保留叶块 LEAF_CONVEYOR');
  assert.equal(leafLayer.instanceCount, 1);
  assert.equal(leafLayer.name, 'CONV', '子级 0 层 INSERT 应继承父级插入图层 CONV');
  assert.ok(parsed.agvMapOrigin, '应导出原始 DXF 中心米制坐标 agvMapOrigin');
  assert.ok(Math.abs(parsed.agvMapOrigin.x - 5.0) < 0.01);
  assert.ok(Math.abs(parsed.agvMapOrigin.y - 2.0) < 0.01);
});

test('CAD 祖先链变换、水平面与切变/镜像检测、以及 Babylon 左手系偏航角精确公式', () => {
  // 1. 验证 Babylon 左手系 R_y(x,z) = (x cosψ + z sinψ, -x sinψ + z cosψ)
  const testDirs: Array<[number, number, number]> = [
    [1, 0, 0],
    [0, 1, -Math.PI / 2],
    [0, -1, Math.PI / 2],
    [-1, 0, Math.PI],
    [Math.SQRT1_2, Math.SQRT1_2, -Math.PI / 4],
  ];
  for (const [dx, dz, expectedYaw] of testDirs) {
    const yaw = cadMod.computeBabylonYawFromCadDirection(dx, dz, 0);
    // 把局部 +X=(1,0) 按 Babylon R_y(yaw) 旋转后必须等于 (dx, dz)
    const rx = Math.cos(yaw);
    const rz = -Math.sin(yaw);
    assert.ok(Math.hypot(rx - dx, rz - dz) < 1e-3, `方向 (${dx},${dz}) 解算偏航 ${yaw} 不满足 R_y 旋转`);
    const angleDiff = Math.abs(Math.atan2(Math.sin(yaw - expectedYaw), Math.cos(yaw - expectedYaw)));
    assert.ok(angleDiff < 1e-3);
  }

  // 2. 验证祖先链 Transform、文件夹意外 Transform 告警、倾斜与镜像/非均匀缩放检测
  const rawDxf = [
    '0', 'SECTION', '2', 'HEADER', '9', '$INSUNITS', '70', '4', '0', 'ENDSEC',
    '0', 'SECTION', '2', 'ENTITIES',
    ...dxfRect('0', 0, 0, 4000, 2000),
    '0', 'ENDSEC', '0', 'EOF',
  ].join('\n');
  const parsed = cadMod.parseRawDxfForCadAgent(rawDxf);

  const folderAncestor: Entity = {
    id: 'folder_cad',
    name: 'CAD文件夹',
    isFolder: true,
    visible: true,
    locked: false,
    parentId: null,
    childrenIds: ['parent_rig'],
    components: {
      transform: {
        position: { x: 3, y: 0, z: 0 },
        rotation: { x: 0, y: 0, z: 0 },
        scale: { x: 1, y: 1, z: 1 },
      },
    },
  };
  const nonFolderParent: Entity = {
    id: 'parent_rig',
    name: '参考基底节点',
    isFolder: false,
    visible: true,
    locked: false,
    parentId: 'folder_cad',
    childrenIds: ['cad_child'],
    components: {
      transform: {
        position: { x: 10, y: 0.5, z: -4 },
        rotation: { x: 0.1, y: 0, z: 0 }, // 倾斜 ~5.7°
        scale: { x: -1, y: 1, z: 1.5 }, // 负镜像 + 非均匀缩放
      },
    },
  };
  const cadChild: Entity = {
    id: 'cad_child',
    name: '倾斜镜像图纸',
    isFolder: false,
    visible: true,
    locked: true,
    parentId: 'parent_rig',
    childrenIds: [],
    components: {
      transform: {
        position: { x: 2, y: 0, z: 0 },
        rotation: { x: 0, y: 0, z: 0 },
        scale: { x: 1, y: 1, z: 1 },
      },
      cadReference: {
        sourcePath: 'Assets/CAD/test.dxf',
        sourceUrl: 'editor-asset://project/Assets/CAD/test.dxf',
        sourceFileSizeBytes: rawDxf.length,
        importMode: 'exact',
        sourceUnitCode: 4,
        sourceUnitName: 'millimeter',
        unitDetection: 'insunits',
        unitScaleToMeters: 0.001,
        originMode: 'center',
        lineColor: '#35d6ff',
        opacity: 0.6,
        layerStats: parsed.layerStats,
        bounds: parsed.bounds,
        polylineCount: parsed.polylineCount,
        pointCount: parsed.pointCount,
      },
    },
  };
  const scene: SceneDocument = {
    id: 'scene_cal_test',
    name: '校准测试',
    entityIds: ['folder_cad', 'parent_rig', 'cad_child'],
    entities: { folder_cad: folderAncestor, parent_rig: nonFolderParent, cad_child: cadChild },
    selectedEntityId: 'cad_child',
    mqttConfig: { enabled: false, ip: '', address: '', port: '', clientId: '' },
    fetchConfig: { enabled: false, url: '', method: 'GET', intervalSeconds: 5 },
    sceneSettings: {},
  };

  const report = cadMod.analyzeImportedCad(scene, {
    parseResultsByEntityId: { cad_child: parsed },
    cadCenterOverride: { x: 2000, y: 1000 },
  });
  const drawing = report.primaryDrawing!;
  assert.ok(drawing.calibration);
  assert.equal(drawing.calibration.ancestorChainCount, 1);
  assert.equal(drawing.calibration.isHorizontal, false, '应检出非水平倾斜');
  assert.equal(drawing.calibration.hasShearOrMirror, true, '应检出负缩放镜像与非均匀切变');
  assert.equal(drawing.calibration.cadOriginMeters?.x, 2);
  assert.equal(drawing.calibration.cadOriginMeters?.y, 1);
  assert.ok(drawing.calibration.diagnostics.some((d) => d.includes('祖先文件夹')));
  assert.ok(drawing.calibration.diagnostics.some((d) => d.includes('非水平倾斜')));
  assert.ok(drawing.calibration.diagnostics.some((d) => d.includes('负缩放镜像')));
});

test('立库三大件几何识别（叉号双深货架排、无块巷道导轨堆垛机、双轨链条机+7顶点箭头+4位编号+交接站台）与未匹配证据项', () => {
  // 先测 4 位数字编号提取器边界（保留 1001/2008 等站台编号，禁止误把尺寸或日期/年份当编号）
  assert.equal(cadMod.extractWarehouseDeviceCode(['1001']), '1001');
  assert.equal(cadMod.extractWarehouseDeviceCode(['2008']), '2008');
  assert.equal(cadMod.extractWarehouseDeviceCode(['2025年']), null);
  assert.equal(cadMod.extractWarehouseDeviceCode(['2025-05-01']), null);
  assert.equal(cadMod.extractWarehouseDeviceCode(['L=1200']), null);
  assert.equal(cadMod.extractWarehouseDeviceCode(['1200mm']), null);
  assert.equal(cadMod.extractWarehouseDeviceCode(['SRM-01']), 'SRM-01');

  const rawDxf = buildRealisticWarehouseDxf();
  const { drawing } = createSceneWithWarehouseCad(rawDxf);
  assert.ok(drawing);

  const wh = cadMod.recognizeWarehouseCadLayout(drawing);
  // 1. 货架排：1 排背靠背双深 + 1 排单排，均 4 跨
  assert.equal(wh.rackRows.length, 2, `应识别 2 排横梁式货架，实际 ${wh.rackRows.length}`);
  const doubleRow = wh.rackRows.find((r) => r.doubleDeepEnabled);
  const singleRow = wh.rackRows.find((r) => !r.doubleDeepEnabled);
  assert.ok(doubleRow, '必须识别背靠背对称双深横梁式货架排');
  assert.ok(singleRow, '必须识别巷道对侧单排横梁式货架');
  assert.equal(doubleRow.columnCount, 4);
  assert.equal(singleRow.columnCount, 4);
  assert.ok(Math.abs(doubleRow.cellWidthMeters - 2.4) < 0.08, `单跨净宽应接近 2.4m，实际 ${doubleRow.cellWidthMeters}`);
  assert.ok(Math.abs(doubleRow.deepSlotGapMeters - 0.2) < 0.08, `双深间隔应接近 0.2m，实际 ${doubleRow.deepSlotGapMeters}`);

  // 2. 双立柱堆垛机：从货架巷道 0 层 16m 导轨与机罩自动识别
  assert.equal(wh.stackers.length, 1, '应识别 1 台巷道双立柱堆垛机');
  assert.ok(Math.abs(wh.stackers[0].railLengthMeters - 16.0) < 0.1, `导轨有效长度应为 16m，实际 ${wh.stackers[0].railLengthMeters}`);
  assert.equal(wh.stackers[0].extractedAssetCode, 'SRM-01');

  // 3. 链条机与 7 顶点箭头 + 交接站台拓扑判定
  assert.equal(wh.chainConveyors.length, 2, '应识别 2 台链条机');
  const handoffChain = wh.chainConveyors.find((c) => c.extractedAssetCode === '1001');
  const normalChain = wh.chainConveyors.find((c) => c.extractedAssetCode === '2008');
  assert.ok(handoffChain, '应通过 4 位数字编号识别交接链条机 1001');
  assert.ok(normalChain, '应通过 4 位数字编号识别普通输送链条机 2008');
  assert.equal(handoffChain.flowDirection, 'unidirectional');
  assert.ok(Math.abs(handoffChain.rotationY) < 0.05, '朝 +X 的 7 顶点流向箭头应锁定偏航角为 0');
  assert.equal(handoffChain.isStackerHandoffStation, true, '靠近堆垛机轨道西端的 1001 必须判为上下架交接站台');
  assert.equal(handoffChain.requiresBaffleDisable, true);
  assert.equal(normalChain.flowDirection, 'bidirectional', '反向箭头对必须判为双向链条机');
  assert.equal(normalChain.isStackerHandoffStation, false, '远离堆垛机的普通链条机 2008 不得误判为交接站台');
  assert.equal(normalChain.requiresBaffleDisable, false);

  // 4. 未匹配证据项（unresolved）：图例、孤立编号 3099、未匹配块 CUSTOM_WRAPPER_BLK
  assert.ok(wh.unresolved.some((u) => u.kind === 'legend_or_note'), '应保留图例文字证据');
  assert.ok(wh.unresolved.some((u) => u.kind === 'orphan_device_code' && u.label.includes('3099')), '应保留孤立 4 位编号 3099');
  assert.ok(wh.unresolved.some((u) => u.kind === 'unmatched_block' && u.label.includes('CUSTOM_WRAPPER_BLK')), '应保留未匹配块证据');
});

test('立库真实参数精准拟合、交接站台自动关闭显示挡板A/B、受控模型库优先选型与卡片 SSR 零健康分', () => {
  const rawDxf = buildRealisticWarehouseDxf();
  const { scene, drawing } = createSceneWithWarehouseCad(rawDxf);
  assert.ok(drawing);
  const assets = createWarehouseLibraryAssets();

  const preview = cadMod.previewCadEquipmentPlacementPlan({
    scene,
    drawing,
    availableLibraryAssets: assets,
    autoFitParameters: true,
  });

  assert.ok(preview.frozenPlan, '应生成冻结立库设备摆放计划');
  assert.ok(preview.card.warehouseSummary, '卡片必须包含立库专项识别摘要');
  assert.equal(preview.card.warehouseSummary.rackRowCount, 2);
  assert.equal(preview.card.warehouseSummary.doubleDeepRackRowCount, 1);
  assert.equal(preview.card.warehouseSummary.stackerCount, 1);
  assert.equal(preview.card.warehouseSummary.handoffStationCount, 1);
  assert.equal(preview.card.warehouseSummary.autoClosedBaffleCount, 1);
  assert.ok(preview.card.unresolvedEvidence && preview.card.unresolvedEvidence.length >= 3);

  // 验证链条机组优先选用受控项目目录 + 较新修订版本，而非 C:/TempDelivery 外部旧包
  const chainGroups = preview.card.groups.filter((g) => g.category === 'conveyor');
  assert.ok(chainGroups.length >= 2);
  for (const cg of chainGroups) {
    assert.ok(
      cg.selectedAssetPath?.startsWith('Assets/Models/'),
      `链条机组应优先选项目受控模型，实际为 ${cg.selectedAssetPath}`,
    );
    assert.equal(cg.selectedAssetRevision, 'rev-2026-06');
  }

  // 验证卡片 SSR 渲染包含交接站台徽标与未匹配证据区，且不含任何虚假健康分
  const cardHtml = renderToStaticMarkup(
    React.createElement(cardsMod.EditorAgentCardRenderer, { card: preview.card }),
  );
  assert.match(cardHtml, /data-cad-warehouse-summary="true"/);
  assert.match(cardHtml, /data-cad-unresolved-evidence="true"/);
  assert.match(cardHtml, /已预设关挡板A\/B/);
  assert.doesNotMatch(cardHtml, /健康分|health\s*score/i);

  // 落地执行并校验真实参数拟合结果 + Ctrl+Z / Ctrl+Y 恒定 ID 撤销重做
  const initialIds = [...scene.entityIds];
  let history = historyMod.createCommandHistory();
  const exec = cadMod.applyCadEquipmentPlacementPlan(scene, history, preview.frozenPlan);
  history = exec.history;
  const builtScene = exec.scene;

  const createdModels = builtScene.entityIds
    .filter((id) => !initialIds.includes(id))
    .map((id) => builtScene.entities[id])
    .filter((e) => !e.isFolder && Boolean(e.components.modelAsset));

  const builtRacks = createdModels.filter((e) => e.components.modelAsset?.deviceType === 'rack');
  assert.equal(builtRacks.length, 2);
  const builtDoubleRack = builtRacks.find((r) => r.components.modelAsset?.parameterValues?.doubleDeepEnabled === true);
  assert.ok(builtDoubleRack, '横梁式双深货架必须自动设置 doubleDeepEnabled=true');
  assert.equal(builtDoubleRack.components.modelAsset?.parameterValues?.columnCount, 4);
  assert.ok(
    Math.abs(Number(builtDoubleRack.components.modelAsset?.parameterValues?.cellWidth) - 2.4) < 0.08,
    '横梁式货架必须拟合真实参数 cellWidth',
  );

  const builtStacker = createdModels.find((e) => e.components.modelAsset?.deviceType === 'stacker');
  assert.ok(builtStacker, '应摆放双立柱堆垛机');
  assert.ok(Math.abs(Number(builtStacker.components.modelAsset?.parameterValues?.bodyLength) - 16) < 0.15);
  assert.equal(
    builtStacker.components.modelAsset?.parameterValues?.platformLength,
    1.279,
    '堆垛机整轨长度绝不可误覆盖货箱深度 platformLength',
  );
  assert.equal(
    builtStacker.components.modelAsset?.parameterValues?.platformwidth,
    1.0,
    '堆垛机整机尺寸绝不可误覆盖货箱宽度 platformwidth',
  );

  const builtHandoffChain = createdModels.find((e) => e.components.modelAsset?.assetCode === '1001');
  const builtNormalChain = createdModels.find((e) => e.components.modelAsset?.assetCode === '2008');
  assert.ok(builtHandoffChain && builtNormalChain);
  assert.equal(builtHandoffChain.components.modelAsset?.parameterValues?.showPlateA, false, '交接站台 1001 必须自动关闭显示挡板A');
  assert.equal(builtHandoffChain.components.modelAsset?.parameterValues?.showPlateB, false, '交接站台 1001 必须自动关闭显示挡板B');
  assert.equal(builtNormalChain.components.modelAsset?.parameterValues?.showPlateA, true, '普通输送段 2008 不得误关显示挡板A');
  assert.equal(builtNormalChain.components.modelAsset?.parameterValues?.showPlateB, true, '普通输送段 2008 不得误关显示挡板B');

  const idsAfterBuild = [...builtScene.entityIds];
  const undone = historyMod.undoCommand(builtScene, history);
  assert.deepEqual(undone.scene.entityIds, initialIds);
  const redone = historyMod.redoCommand(undone.scene, undone.history);
  assert.deepEqual(redone.scene.entityIds, idsAfterBuild);
});

test('立库 CAD 场景复核（audit_warehouse_cad_scene）+ 一键关闭交接站台挡板（preview_fix_handoff_baffles）全链路闭环', async () => {
  const assets = createWarehouseLibraryAssets();
  const stackerAsset = assets[1];
  const chainAsset = assets[3];

  const stackerEnt = sceneDocMod.createModelEntity(
    stackerAsset.path,
    stackerAsset.sourceUrl,
    '双立柱堆垛机_SRM01',
    { lengthUnit: 'm', unitScaleToMeters: 1 },
    { x: 0, y: 0, z: 0 },
    stackerAsset.parameterConfig,
  );
  stackerEnt.id = 'ent_srm_01';
  stackerEnt.components.modelAsset!.assetCode = 'SRM-01';
  stackerEnt.components.modelAsset!.deviceType = 'stacker';
  stackerEnt.components.modelAsset!.parameterValues = {
    ...(stackerEnt.components.modelAsset!.parameterValues ?? {}),
    bodyLength: 16,
  };

  // 交接站台链条机位于轨道端头 x = -9.5m（距轨道起点 x=-8m 仅 1.5m），但挡板 A/B 仍误开为 true
  const handoffChainEnt = sceneDocMod.createModelEntity(
    chainAsset.path,
    chainAsset.sourceUrl,
    '链条机_1001',
    { lengthUnit: 'm', unitScaleToMeters: 1 },
    { x: -9.5, y: 0, z: 0 },
    chainAsset.parameterConfig,
  );
  handoffChainEnt.id = 'ent_chain_1001';
  handoffChainEnt.components.modelAsset!.assetCode = '1001';
  handoffChainEnt.components.modelAsset!.parameterValues = {
    ...(handoffChainEnt.components.modelAsset!.parameterValues ?? {}),
    showPlateA: true,
    showPlateB: true,
  };

  // 普通远程输送段 x = -22m, z = -10m，挡板默认 true 应被保留
  const normalChainEnt = sceneDocMod.createModelEntity(
    chainAsset.path,
    chainAsset.sourceUrl,
    '链条机_2008',
    { lengthUnit: 'm', unitScaleToMeters: 1 },
    { x: -22, y: 0, z: -10 },
    chainAsset.parameterConfig,
  );
  normalChainEnt.id = 'ent_chain_2008';
  normalChainEnt.components.modelAsset!.assetCode = '2008';

  // 额外放置问题交互实体：缺少普通 click 兜底的 click-cell 绑定 + 悬空 chartMarker + 外部路径 modelGenerator
  const clickBindingEnt: Entity = {
    id: 'ent_click_bind_1',
    name: '货架点击事件绑定',
    isFolder: false,
    visible: true,
    locked: false,
    parentId: null,
    childrenIds: [],
    components: {
      transform: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
      clickEventBinding: {
        deviceSlots: [],
        events: [{ id: 'ev1', eventType: 'click-cell', effects: ['highlight'] }],
      },
    },
  };
  const danglingMarkerEnt: Entity = {
    id: 'ent_marker_1',
    name: '立库状态立标',
    isFolder: false,
    visible: true,
    locked: false,
    parentId: null,
    childrenIds: [],
    components: {
      transform: { position: { x: 0, y: 3, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
      chartMarker: {
        clickEvents: [{ type: 'left-click', actions: [{ type: 'focus', targetEntityId: 'ent_deleted_rack' }] }],
      },
    },
  };
  const badGeneratorEnt: Entity = {
    id: 'ent_gen_1',
    name: '货物模型生成器',
    isFolder: false,
    visible: true,
    locked: false,
    parentId: null,
    childrenIds: [],
    components: {
      transform: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
      modelGenerator: {
        defaultTarget: null,
        rules: [
          {
            id: 'r_empty',
            attributeName: 'loadState',
            attributeValue: 'empty',
            target: {
              kind: 'model',
              assetId: 'ext_pallet',
              displayName: '空托盘',
              modelAsset: {
                sourcePath: 'D:/Deliverables/empty_pallet.glb',
                sourceUrl: 'editor-asset://local/D%3A%2FDeliverables%2Fempty_pallet.glb',
                lengthUnit: 'm',
                unitScaleToMeters: 1,
              },
            },
          },
        ],
      },
    },
  };

  let liveScene: SceneDocument = {
    id: 'scene_wh_audit',
    name: '立库复核场景',
    entityIds: [
      stackerEnt.id,
      handoffChainEnt.id,
      normalChainEnt.id,
      clickBindingEnt.id,
      danglingMarkerEnt.id,
      badGeneratorEnt.id,
    ],
    entities: {
      [stackerEnt.id]: stackerEnt,
      [handoffChainEnt.id]: handoffChainEnt,
      [normalChainEnt.id]: normalChainEnt,
      [clickBindingEnt.id]: clickBindingEnt,
      [danglingMarkerEnt.id]: danglingMarkerEnt,
      [badGeneratorEnt.id]: badGeneratorEnt,
    },
    selectedEntityId: null,
    mqttConfig: { enabled: false, ip: '', address: '', port: '', clientId: '' },
    fetchConfig: { enabled: false, url: '', method: 'GET', intervalSeconds: 5 },
    sceneSettings: {},
  };
  let liveHistory = historyMod.createCommandHistory();

  const adapter: import('../../src/editor/agent/toolRegistry.ts').EditorAgentHostAdapter = {
    getSnapshot: () => ({
      scene: liveScene,
      history: liveHistory,
      sceneSessionId: 'sess_wh_1',
      runtimeMode: 'edit',
      hierarchySelectionIds: [],
      projectAssets: assets,
      sceneModelStatistics: null,
    }),
    commitSceneAndHistory: (commit) => {
      liveScene = commit.scene;
      liveHistory = commit.history;
    },
    loadLibraryAssets: async () => assets,
  };

  // 确认工具注册表包含 2 个立库专项工具
  assert.ok(
    registryMod.EDITOR_AGENT_RENDERER_TOOL_DEFINITIONS.some((t) => t.name === 'audit_warehouse_cad_scene'),
  );
  assert.ok(
    registryMod.EDITOR_AGENT_RENDERER_TOOL_DEFINITIONS.some((t) => t.name === 'preview_fix_handoff_baffles'),
  );

  // 1. 执行 L0 立库复核
  const auditRes = await registryMod.invokeEditorAgentRendererTool(
    { invocationId: 'inv_audit_1', toolName: 'audit_warehouse_cad_scene', args: {} },
    adapter,
  );
  assert.equal(auditRes.ok, true);
  const auditData = auditRes.data as import('../../src/editor/agent/cad/cadWarehouseAudit.ts').WarehouseCadSceneAuditReport;
  assert.deepEqual(auditData.nonCompliantHandoffEntityIds, ['ent_chain_1001']);
  assert.ok(auditData.checks.some((c) => c.id === 'wh_chk_handoff_baffle' && c.severity === 'blocker'));
  assert.ok(auditData.checks.some((c) => c.id === 'wh_chk_rack_slot_click' && c.severity === 'warn'));
  assert.ok(auditData.checks.some((c) => c.id === 'wh_chk_chart_marker_ref' && c.severity === 'warn'));
  assert.ok(auditData.checks.some((c) => c.id === 'wh_chk_generator_target' && c.severity === 'warn'));
  assert.ok(auditData.pendingManualVerifications.length >= 4, '必须诚实输出待运行预览实测项清单');

  // 2. 执行 L1 预览关闭交接站台挡板 + 权威 confirmToken L2 确认写入 + Ctrl+Z 撤销
  const fixPreviewRes = await registryMod.invokeEditorAgentRendererTool(
    { invocationId: 'inv_fix_1', toolName: 'preview_fix_handoff_baffles', args: {} },
    adapter,
  );
  assert.equal(fixPreviewRes.ok, true);
  assert.ok(fixPreviewRes.pendingConfirmation);
  assert.equal(fixPreviewRes.pendingConfirmation.toolName, 'apply_parametric_adjustments');
  // 零副作用检查：确认前挡板仍为 true
  assert.equal(liveScene.entities.ent_chain_1001.components.modelAsset?.parameterValues?.showPlateA, true);

  const licDir = await mkdtemp(path.join(temporaryDir, 'confirm-'));
  const { licenseService } = createLicenseRuntime(licDir);
  const confirmationService = new AgentConfirmationService({ licenseService });
  const issued = confirmationService.issue({
    ...fixPreviewRes.pendingConfirmation,
    sessionId: 'sess_wh_chat_1',
  });
  assert.equal(issued.ok, true);
  const consumed = confirmationService.consume(issued.confirmation!.confirmToken);
  assert.equal(consumed.ok, true);

  const execRes = await registryMod.executeConfirmedEditorAgentL2Tool(
    {
      confirmationId: consumed.confirmation!.confirmationId,
      toolName: consumed.confirmation!.toolName,
      frozenArgs: consumed.frozenArgs!,
    },
    adapter,
  );
  assert.equal(execRes.ok, true);
  assert.equal(liveScene.entities.ent_chain_1001.components.modelAsset?.parameterValues?.showPlateA, false);
  assert.equal(liveScene.entities.ent_chain_1001.components.modelAsset?.parameterValues?.showPlateB, false);
  assert.equal(liveScene.entities.ent_chain_2008.components.modelAsset?.parameterValues?.showPlateA, true, '普通输送段不得被误改');

  // 再次复核：挡板阻断项变为 pass
  const auditAfter = await registryMod.invokeEditorAgentRendererTool(
    { invocationId: 'inv_audit_2', toolName: 'audit_warehouse_cad_scene', args: {} },
    adapter,
  );
  const auditAfterData = auditAfter.data as import('../../src/editor/agent/cad/cadWarehouseAudit.ts').WarehouseCadSceneAuditReport;
  assert.equal(auditAfterData.nonCompliantHandoffEntityIds.length, 0);
  assert.ok(auditAfterData.checks.some((c) => c.id === 'wh_chk_handoff_baffle_ok' && c.severity === 'pass'));

  // Ctrl+Z 撤销恢复原状态
  const undone = historyMod.undoCommand(liveScene, liveHistory);
  assert.equal(undone.scene.entities.ent_chain_1001.components.modelAsset?.parameterValues?.showPlateA, true);
});

test('数据中台发布资源 digital-twin-publish:recoverModels 五步风险诊断（外部盘符模型、共享实体、脚本/绑定/生成器）', () => {
  const sharedExternalPath = 'C:/Users/Engineer/Deliverables/custom_stacker/model.glb';
  const srmA: Entity = {
    id: 'ent_ext_1',
    name: '定制堆垛机_01',
    isFolder: false,
    visible: true,
    locked: false,
    parentId: null,
    childrenIds: [],
    components: {
      transform: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
      modelAsset: {
        assetCode: 'SRM-EXT-01',
        sourcePath: sharedExternalPath,
        sourceUrl: 'editor-asset://local/C%3A%2FUsers%2FEngineer%2FDeliverables%2Fcustom_stacker%2Fmodel.glb',
        lengthUnit: 'm',
        unitScaleToMeters: 1,
        scriptAssets: [
          {
            name: 'custom.model.ts',
            path: 'C:/Users/Engineer/Deliverables/custom_stacker/custom.model.ts',
            sourceUrl: 'editor-asset://local/C%3A%2FUsers%2FEngineer%2FDeliverables%2Fcustom_stacker%2Fcustom.model.ts',
          },
        ],
      },
    },
  };
  const srmB: Entity = structuredClone(srmA);
  srmB.id = 'ent_ext_2';
  srmB.name = '定制堆垛机_02';
  srmB.components.modelAsset!.assetCode = 'SRM-EXT-02';

  const scene: SceneDocument = {
    id: 'scene_recover_test',
    name: '发布资源排障场景',
    entityIds: [srmA.id, srmB.id],
    entities: { [srmA.id]: srmA, [srmB.id]: srmB },
    selectedEntityId: null,
    mqttConfig: { enabled: false, ip: '', address: '', port: '', clientId: '' },
    fetchConfig: { enabled: false, url: '', method: 'GET', intervalSeconds: 5 },
    sceneSettings: {},
  };

  const res = publishMod.auditBakeAndPublishReadiness({ scene });
  const recoverChk = res.card.checks.find((c) => c.id === 'chk_recover_models_risk');
  assert.ok(recoverChk, '必须检出项目外绝对路径导致的 recoverModels 风险');
  assert.equal(recoverChk.status, 'warn');
  assert.match(recoverChk.detail, /共享实体 2 个/);
  assert.match(recoverChk.detail, /导入模型文件夹/);
  assert.match(recoverChk.detail, /Assets\/Models/);
});

test('立库 CAD 权威知识库检索召回与编排器离线路由（交接站台复核 / 关闭挡板）', async () => {
  const dir = await mkdtemp(path.join(temporaryDir, 'kb-orch-'));
  const { licenseService } = createLicenseRuntime(dir);
  const modelConfigStore = new AgentModelConfigStore({ userDataDir: dir });
  const kb = new AgentKnowledgeBase(licenseService, { userDataDir: dir, modelConfigStore });

  // 1. 校验三类核心文档知识均能被高相关检索召回
  const baffleHits = kb.searchIfLicensed({ query: '堆垛机交接站台 链条机 显示挡板A 显示挡板B', topK: 4 });
  assert.ok(
    baffleHits.some((h) => h.content.includes('showPlateA') || h.content.includes('显示挡板A')),
    '知识库必须召回堆垛机交接站台挡板 A/B 规则',
  );

  const recoverHits = kb.searchIfLicensed({ query: 'digital-twin-publish:recoverModels 缺少可用场景模型 导入模型文件夹', topK: 4 });
  assert.ok(
    recoverHits.some((h) => h.content.includes('recoverModels') && h.content.includes('Assets/Models')),
    '知识库必须召回 recoverModels 五步复核规范',
  );

  const poiHits = kb.searchIfLicensed({ query: '横梁式货架 启用内置货格 点击单元 click-cell 按键 Shift+拖轴', topK: 4 });
  assert.ok(
    poiHits.some((h) => h.content.includes('点击单元') && h.content.includes('启用内置货格')),
    '知识库必须召回 POI 货格点击与编辑器按键规范',
  );

  // 2. 校验无外置大模型时 Orchestrator 本地直连路由到立库复核与交接站台挡板修复工具
  const confirmationService = new AgentConfirmationService({ licenseService });
  const invokedTools: string[] = [];
  const streamWaiters: Array<() => void> = [];
  const orchestrator: AgentOrchestratorService = new AgentOrchestratorService({
    userDataDir: dir,
    licenseService,
    modelConfigStore,
    knowledgeBase: kb,
    confirmationService,
    onStreamEvent: (ev) => {
      if (ev.type === 'done' || ev.type === 'error') {
        const next = streamWaiters.shift();
        if (next) next();
      }
    },
    dispatchRendererToolInvoke: (req: EditorAgentRendererToolInvokeRequest) => {
      invokedTools.push(req.toolName);
      queueMicrotask(() => {
        const resp: EditorAgentRendererToolInvokeResponse = {
          invocationId: req.invocationId,
          ok: true,
          summary: `mock ok: ${req.toolName}`,
          data: {},
        };
        orchestrator.handleRendererToolResponse(resp);
      });
      return true;
    },
  });
  orchestrator.registerRendererTools(registryMod.EDITOR_AGENT_RENDERER_TOOL_DEFINITIONS);

  const waitNextStream = () =>
    new Promise<void>((resolve) => {
      streamWaiters.push(resolve);
    });

  const p1 = waitNextStream();
  orchestrator.sendChatStream({ prompt: '请帮我复核当前立库场景和交接站台' });
  await p1;

  const p2 = waitNextStream();
  orchestrator.sendChatStream({ prompt: '请帮我关闭堆垛机交接站台链条机的挡板A和挡板B' });
  await p2;

  assert.ok(invokedTools.includes('audit_warehouse_cad_scene'), '应本地路由至 audit_warehouse_cad_scene');
  assert.ok(invokedTools.includes('preview_fix_handoff_baffles'), '应本地路由至 preview_fix_handoff_baffles');

  // 3. 验证立库 CAD 构建意图与 recoverModels 排障离线路由，以及纯知识问答不误触发挡板修改预览
  const p3 = waitNextStream();
  orchestrator.sendChatStream({ prompt: '请根据这张 CAD 图纸构建立库场景（货架、堆垛机和链条机）' });
  await p3;

  const p4 = waitNextStream();
  orchestrator.sendChatStream({ prompt: '发布报 digital-twin-publish:recoverModels 缺少可用场景模型怎么办' });
  await p4;

  const beforeQuestionCount = invokedTools.filter((t) => t === 'preview_fix_handoff_baffles').length;
  const p5 = waitNextStream();
  orchestrator.sendChatStream({ prompt: '为什么堆垛机交接站台挡板规范要求关闭？' });
  await p5;
  const afterQuestionCount = invokedTools.filter((t) => t === 'preview_fix_handoff_baffles').length;

  assert.ok(
    invokedTools.includes('preview_cad_equipment_placement'),
    '根据 CAD 构建立库场景应优先路由至 preview_cad_equipment_placement 而非空厂房环境',
  );
  assert.ok(
    invokedTools.includes('audit_bake_and_publish_readiness'),
    'recoverModels 排障提问应离线路由至 audit_bake_and_publish_readiness',
  );
  assert.equal(
    afterQuestionCount,
    beforeQuestionCount,
    '纯规范问答不得误触发 preview_fix_handoff_baffles 写预览',
  );
});

test('工业 DXF 复杂变体：MTEXT 格式控制码、分段共线导轨拼接、INSERT 块内叉号货格/双轨链条机/流向箭头、斜交布局与防错合防串台', () => {
  // 1. 构造含 AutoCAD 格式化 MTEXT + 块封装叉号货格 + 块封装双轨链条机 + SOLID 三角箭头 + 分段 2.5m 共线导轨的复杂立库 DXF
  const rotDeg = 30;
  const rad = (rotDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const rotPt = (lx: number, ly: number): [number, number] => [
    Math.round(lx * cos - ly * sin),
    Math.round(lx * sin + ly * cos),
  ];
  const rotLine = (layer: string, x1: number, y1: number, x2: number, y2: number): string[] => {
    const [wx1, wy1] = rotPt(x1, y1);
    const [wx2, wy2] = rotPt(x2, y2);
    return dxfLine(layer, wx1, wy1, wx2, wy2);
  };

  const complexEntities: string[] = [];
  // 1a. 用 INSERT 块插入旋转 30° 的 4 跨背靠背双深叉号货架（北排 ly=2000, 南排 ly=600, 间距 200mm）与对侧单排（ly=-2600）
  for (let i = 0; i < 4; i += 1) {
    const lx = -3600 + i * 2452;
    for (const ly of [2000, 600, -2600]) {
      const [wx, wy] = rotPt(lx, ly);
      complexEntities.push(
        '0', 'INSERT', '8', '货架', '2', 'BAY_CROSSED_BLK',
        '10', String(wx), '20', String(wy), '50', String(rotDeg),
      );
    }
  }
  // 1b. 巷道中心（ly=-1000）用 6 段每段 2500mm（< 4.5m）共线短线拼接出 15m 堆垛机导轨
  for (let s = 0; s < 6; s += 1) {
    const x1 = -7500 + s * 2500;
    const x2 = x1 + 2500;
    complexEntities.push(...rotLine('0', x1, -1000, x2, -1000));
  }
  const [srmTxtX, srmTxtY] = rotPt(0, -1000);
  complexEntities.push(...dxfText('0', srmTxtX, srmTxtY, '{\\fSimSun|b0|i0|c134|p2;\\C1;SRM-02}'));

  // 1c. 轨道西端（lx=-9200, ly=-1000）以 INSERT 块插入双轨链条机 + 带 AutoCAD 格式化控制码的 4 位编号 1002
  const [hX, hY] = rotPt(-9200, -1000);
  complexEntities.push(
    '0', 'INSERT', '8', '链条机', '2', 'CHAIN_DUAL_RAIL_BLK',
    '10', String(hX), '20', String(hY), '50', String(rotDeg),
  );
  complexEntities.push(...dxfText('链条机', hX, hY + 300, '{\\A1;\\fArial|b0|i0;1002}'));

  const complexDxf = [
    '0', 'SECTION', '2', 'HEADER', '9', '$INSUNITS', '70', '4', '0', 'ENDSEC',
    '0', 'SECTION', '2', 'BLOCKS',
    '0', 'BLOCK', '2', 'BAY_CROSSED_BLK', '10', '0', '20', '0',
    ...dxfCrossedBay('0', 0, 0, 2400, 1200),
    '0', 'ENDBLK',
    '0', 'BLOCK', '2', 'CHAIN_DUAL_RAIL_BLK', '10', '0', '20', '0',
    ...dxfLine('0', -900, -550, 900, -550),
    ...dxfLine('0', -900, 550, 900, 550),
    ...dxfFlowArrow7('0', 0, 0, 0, 500),
    '0', 'ENDBLK',
    '0', 'ENDSEC',
    '0', 'SECTION', '2', 'ENTITIES',
    ...complexEntities,
    '0', 'ENDSEC', '0', 'EOF',
  ].join('\n');

  const { drawing: complexDrawing } = createSceneWithWarehouseCad(complexDxf);
  assert.ok(complexDrawing);
  const whComplex = cadMod.recognizeWarehouseCadLayout(complexDrawing);
  assert.equal(whComplex.rackRows.length, 2, '块封装且旋转 30° 的叉号货格必须识别为 1 排双深 + 1 排单排');
  assert.equal(whComplex.rackRows.filter((r) => r.doubleDeepEnabled).length, 1);
  assert.equal(whComplex.stackers.length, 1, '6 段 2.5m 共线短线拼接的导轨必须合并识别为 1 台 15m 堆垛机');
  assert.ok(Math.abs(whComplex.stackers[0].railLengthMeters - 15.0) < 0.2);
  assert.equal(whComplex.stackers[0].extractedAssetCode, 'SRM-02', '带 \\fSimSun;\\C1; 格式控制码的 MTEXT 必须解码出 SRM-02');
  assert.equal(whComplex.chainConveyors.length, 1, '块封装双轨链条机必须被识别');
  assert.equal(whComplex.chainConveyors[0].extractedAssetCode, '1002', '带 \\A1;\\fArial; 格式控制码的 4 位编号 1002 必须准确提取');
  assert.equal(whComplex.chainConveyors[0].isStackerHandoffStation, true);
  assert.equal(whComplex.chainConveyors[0].flowDirection, 'unidirectional');
  // 确认提取器不会把已被合并进货架排的叉号货格块重复输出成单个块实例
  const extractedComplex = cadMod.extractCadEquipmentFeatures(complexDrawing);
  assert.equal(
    extractedComplex.features.filter((f) => f.category === 'rack').length,
    2,
    '被合并进货架排的叉号货格块不得再重复输出单个碎片块实例',
  );

  // 2. 验证严防：8 跨长排与 2 跨短排不得错合并为双深；紧凑相邻反向单向链条机与 90° 垂直箭头不得串台/偏转；SOLID 三角箭头可识别
  const guardEntities: string[] = [];
  for (let i = 0; i < 8; i += 1) {
    guardEntities.push(...dxfCrossedBay('货架', i * 2452, 0, 2400, 1200));
  }
  for (let i = 3; i < 5; i += 1) {
    guardEntities.push(...dxfCrossedBay('货架', i * 2452, 1400, 2400, 1200));
  }
  // 两台紧凑平行链条机（中心距仅 1.9m，台 A 朝 +X、台 B 朝 -X，中间另放一个 90° 垂直 SOLID 箭头）
  guardEntities.push(...dxfLine('链条机', 0, -5550, 1800, -5550));
  guardEntities.push(...dxfLine('链条机', 0, -4450, 1800, -4450));
  guardEntities.push(...dxfFlowArrow7('链条机', 900, -5000, 0, 500));
  guardEntities.push(...dxfText('链条机', 900, -4200, '4001'));

  guardEntities.push(...dxfLine('链条机', 2000, -5550, 3800, -5550));
  guardEntities.push(...dxfLine('链条机', 2000, -4450, 3800, -4450));
  // 使用 DXF SOLID 三角箭头指向 -X
  guardEntities.push(
    '0', 'SOLID', '8', '链条机',
    '10', '3100', '20', '-5200',
    '11', '3100', '21', '-4800',
    '12', '2600', '22', '-5000',
    '13', '2600', '23', '-5000',
  );
  guardEntities.push(...dxfText('链条机', 2900, -4200, '4002'));
  // 干扰用 90° 垂直箭头（紧挨台 A 上方）
  guardEntities.push(...dxfFlowArrow7('链条机', 900, -3950, 90, 450));

  const guardDxf = [
    '0', 'SECTION', '2', 'HEADER', '9', '$INSUNITS', '70', '4', '0', 'ENDSEC',
    '0', 'SECTION', '2', 'ENTITIES',
    ...guardEntities,
    '0', 'ENDSEC', '0', 'EOF',
  ].join('\n');
  const { drawing: guardDrawing } = createSceneWithWarehouseCad(guardDxf);
  const whGuard = cadMod.recognizeWarehouseCadLayout(guardDrawing!);
  assert.equal(whGuard.rackRows.length, 2, '8 跨长排与 2 跨短排不得强行合并丢跨');
  assert.equal(whGuard.rackRows.every((r) => !r.doubleDeepEnabled), true);
  assert.equal(whGuard.chainConveyors.length, 2);
  const c4001 = whGuard.chainConveyors.find((c) => c.extractedAssetCode === '4001');
  const c4002 = whGuard.chainConveyors.find((c) => c.extractedAssetCode === '4002');
  assert.ok(c4001 && c4002);
  assert.equal(c4001.flowDirection, 'unidirectional', '紧密相邻反向链条机不得互相吞吃箭头误判为双向');
  assert.ok(Math.abs(c4001.rotationY) < 0.05, '垂直干扰箭头不得把链条机 4001 转偏 90°');
  assert.equal(c4002.flowDirection, 'unidirectional', 'SOLID 实心三角箭头应正确识别为单向');
  assert.ok(Math.abs(Math.abs(c4002.rotationY) - Math.PI) < 0.08, '指向 -X 的 SOLID 三角箭头应锁定偏航角 ±π');
});

test('受控模型选型防 100 分截断与自然数修订排序、场景模板脚本保留、移位重号告警、祖先文件夹锁定与 +Z 轴/mm 堆垛机复核', async () => {
  const rawDxf = buildRealisticWarehouseDxf();
  const { scene, drawing } = createSceneWithWarehouseCad(rawDxf);
  assert.ok(drawing);

  // 1. 构造高分外部路径（带更大版本号）与受控路径 rev-2 / rev-10，验证绝不被 100 分截断抹平，且 rev-10 > rev-2
  const baseAssets = createWarehouseLibraryAssets();
  const managedChain = baseAssets.find((a) => a.id === 'asset_chain_managed_latest')!;
  const competitiveAssets: AssetEntry[] = [
    ...baseAssets.filter((a) => a.id !== 'asset_chain_external_old' && a.id !== 'asset_chain_managed_latest'),
    {
      ...managedChain,
      id: 'asset_chain_ext_highrev',
      path: 'C:/TempDelivery/链条机_链条/chain.glb',
      sourceUrl: 'editor-asset://local/C%3A%2FTempDelivery%2Fchain.glb',
      assetRevision: 'rev-99',
    },
    {
      ...managedChain,
      id: 'asset_chain_managed_r2',
      path: 'Assets/Models/Model-2080103499360346113-链条机_链条/chain_r2.glb',
      sourceUrl: 'editor-asset://project/Assets/Models/Model-2080103499360346113-链条机_链条/chain_r2.glb',
      assetRevision: 'rev-2',
    },
    {
      ...managedChain,
      id: 'asset_chain_managed_r10',
      path: 'Assets/Models/Model-2080103499360346113-链条机_链条/chain_r10.glb',
      sourceUrl: 'editor-asset://project/Assets/Models/Model-2080103499360346113-链条机_链条/chain_r10.glb',
      assetRevision: 'rev-10',
    },
  ];
  const preview = cadMod.previewCadEquipmentPlacementPlan({
    scene,
    drawing,
    availableLibraryAssets: competitiveAssets,
    autoFitParameters: false,
  });
  const chainGroup = preview.card.groups.find((g) => g.category === 'conveyor');
  assert.ok(chainGroup);
  assert.equal(
    chainGroup.selectedAssetPath,
    'Assets/Models/Model-2080103499360346113-链条机_链条/chain_r10.glb',
    '受控路径必须压过满分的外部盘符模型，且自然数修订 rev-10 必须优先于 rev-2',
  );
  assert.ok(
    preview.card.warnings.some((w) => w.includes('交接站台挡板警示')),
    '关闭 autoFitParameters 时必须警示交接站台挡板尚未自动关闭',
  );

  // 2. 验证从场景已有模型提取兜底模板时完整保留 scriptAssets 与移位重号提醒
  const existingShiftedChain = sceneDocMod.createModelEntity(
    managedChain.path,
    managedChain.sourceUrl,
    '链条机_1001',
    { lengthUnit: 'm', unitScaleToMeters: 1 },
    { x: -10.0, y: 0, z: 3.0 }, // 相对 CAD 位置被移位 > 0.5m
    managedChain.parameterConfig,
    [{ name: 'chain.model.ts', path: 'Assets/Models/chain/chain.model.ts', sourceUrl: 'editor-asset://project/Assets/Models/chain/chain.model.ts' }],
  );
  existingShiftedChain.id = 'ent_existing_1001';
  existingShiftedChain.components.modelAsset!.assetCode = '1001';
  const sceneWithTemplate: SceneDocument = {
    ...scene,
    entityIds: [...scene.entityIds, existingShiftedChain.id],
    entities: { ...scene.entities, [existingShiftedChain.id]: existingShiftedChain },
  };
  const fallbackTemplates = cadMod.collectSceneFallbackModelAssets(sceneWithTemplate);
  assert.equal(
    fallbackTemplates.find((a) => a.path === managedChain.path)?.scriptAssets?.length,
    1,
    '从场景已有模型采集兜底模板时必须保留 scriptAssets',
  );
  const previewWithShift = cadMod.previewCadEquipmentPlacementPlan({
    scene: sceneWithTemplate,
    drawing,
    availableLibraryAssets: baseAssets,
    autoFitParameters: true,
  });
  assert.ok(
    previewWithShift.card.warnings.some((w) => w.includes('续改重号提醒') && w.includes('1001')),
    '场景已存在同编号移位实体时必须发出续改重号提醒',
  );

  // 3. 验证祖先文件夹锁定保护 + modelForwardAxis='+z' + mm 单位 bodyLength + 原生结构一致性 + 零缩放检测
  const lockedFolder: Entity = {
    id: 'folder_locked_handoff',
    name: '已锁定交接区',
    isFolder: true,
    visible: true,
    locked: true,
    parentId: null,
    childrenIds: ['ent_z_handoff_chain'],
    components: {
      transform: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
    },
  };
  const zStacker: Entity = {
    id: 'ent_z_srm',
    name: 'Z轴堆垛机_01',
    isFolder: false,
    visible: true,
    locked: false,
    parentId: null,
    childrenIds: [],
    components: {
      transform: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
      modelAsset: {
        assetCode: 'SRM-Z1',
        deviceType: 'stacker',
        sourcePath: 'Assets/Models/srm/srm.glb',
        sourceUrl: 'editor-asset://local/Assets%2FModels%2Fsrm%2Fsrm.glb',
        lengthUnit: 'm',
        unitScaleToMeters: 1,
        dataDrivenConfig: {
          schemaVersion: 1,
          device: { devType: 'stacker', modelForwardAxis: 'z' },
          telemetry: {},
          motions: [],
        } as unknown as NonNullable<Entity['components']['modelAsset']>['dataDrivenConfig'],
        parameterConfig: {
          schemaVersion: 1,
          parameters: [
            { key: 'bodyLength', label: '导轨长度', type: 'number', defaultValue: 16000, min: 1000, max: 100000, step: 100, unit: 'mm' },
          ],
        },
        parameterValues: { bodyLength: 16000 },
      },
    },
  };
  // 放在 +Z 端头 z=9.5m（距 16m 轨道末端 z=8m 仅 1.5m），且位于 lockedFolder 下（自身 locked=false）
  const zHandoffChain = sceneDocMod.createModelEntity(
    managedChain.path,
    managedChain.sourceUrl,
    '链条机_Z端交接',
    { lengthUnit: 'm', unitScaleToMeters: 1 },
    { x: 0, y: 0, z: 9.5 },
    managedChain.parameterConfig,
  );
  zHandoffChain.id = 'ent_z_handoff_chain';
  zHandoffChain.parentId = lockedFolder.id;
  zHandoffChain.locked = false;
  zHandoffChain.components.modelAsset!.assetCode = '5001';

  // 放在 +X 侧面 x=9.5m, z=0（若是错误的 +X 假设会误判它为交接站台；正确尊重 +Z 轴则它是普通侧向输送段）
  const sideNormalChain = sceneDocMod.createModelEntity(
    managedChain.path,
    managedChain.sourceUrl,
    '链条机_侧向普通段',
    { lengthUnit: 'm', unitScaleToMeters: 1 },
    { x: 9.5, y: 0, z: 0 },
    managedChain.parameterConfig,
  );
  sideNormalChain.id = 'ent_side_normal_chain';
  sideNormalChain.components.modelAsset!.assetCode = '5002';

  // 故意加一个孤儿节点（parentId 指向不存在的父节点）测试 scene_integrity 检出
  const brokenParentNode: Entity = {
    id: 'ent_broken_parent',
    name: '断父链接节点',
    isFolder: false,
    visible: true,
    locked: false,
    parentId: 'folder_missing_ghost',
    childrenIds: [],
    components: {
      transform: { position: { x: 20, y: 0, z: 20 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
    },
  };

  const lockAuditScene: SceneDocument = {
    id: 'scene_lock_z_axis',
    name: '锁定与Z轴复核场景',
    entityIds: [lockedFolder.id, zStacker.id, zHandoffChain.id, sideNormalChain.id, brokenParentNode.id],
    entities: {
      [lockedFolder.id]: lockedFolder,
      [zStacker.id]: zStacker,
      [zHandoffChain.id]: zHandoffChain,
      [sideNormalChain.id]: sideNormalChain,
      [brokenParentNode.id]: brokenParentNode,
    },
    selectedEntityId: null,
    mqttConfig: { enabled: false, ip: '', address: '', port: '', clientId: '' },
    fetchConfig: { enabled: false, url: '', method: 'GET', intervalSeconds: 5 },
    sceneSettings: {},
  };

  const zAudit = cadMod.auditWarehouseCadScene({ scene: lockAuditScene });
  assert.deepEqual(
    zAudit.nonCompliantHandoffEntityIds,
    ['ent_z_handoff_chain'],
    '必须尊重 modelForwardAxis=+z 与 mm 单位 bodyLength=16000，仅将 +Z 端头判为交接站台而不误判 +X 侧向普通段',
  );
  assert.ok(
    zAudit.checks.some((c) => c.id === 'wh_chk_scene_integrity' && c.severity === 'warn'),
    '必须检出 parentId 指向不存在父节点的原生场景链接不一致',
  );

  const lockedFixPreview = cadMod.previewFixHandoffBaffles({ scene: lockAuditScene });
  assert.equal(lockedFixPreview.frozenBatch, null, '祖先文件夹锁定时绝不可生成修改批次');
  assert.ok(
    lockedFixPreview.card.warnings.some((w) => w.includes('锁定状态')),
    '跳过祖先文件夹锁定的交接站台时必须给出明确提示',
  );

  // 4. 验证零缩放退化检出（scale.x = 0 不被 || 1 静默吞掉）
  const zeroScaleCadScene: SceneDocument = structuredClone(scene);
  const cadId = zeroScaleCadScene.entityIds[0];
  zeroScaleCadScene.entities[cadId].components.transform.scale.x = 0;
  const zeroReport = cadMod.analyzeImportedCad(zeroScaleCadScene, {
    parseResultsByEntityId: { [cadId]: cadMod.parseRawDxfForCadAgent(rawDxf) },
  });
  assert.equal(zeroReport.primaryDrawing?.calibration?.hasShearOrMirror, true);
  assert.ok(
    zeroReport.primaryDrawing?.calibration?.diagnostics.some((d) => d.includes('零缩放退化')),
    'scale.x=0 必须被检出为零缩放退化而非静默按 1 处理',
  );
});

test('桌面端合法受控绝对路径不误报/不扣分 vs 项目外交付目录绝对路径准确检出（统一三处口径）', () => {
  const shaA = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
  const shaB = 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210';

  const managedAbsolutePaths = [
    'D:\\Projects\\Warehouse\\Assets\\Models\\Rack\\rack.glb',
    'D:\\Projects\\Warehouse\\Assets\\Compositions\\lib-01\\rev-01\\scene.glb',
    'D:\\Projects\\Warehouse\\Assets\\Environments\\Env-100\\model.glb',
    'D:\\Projects\\Warehouse\\Assets\\Skyboxes\\DataPlatform\\Skybox-1\\skybox.hdr',
    'D:\\Workspace\\SharedResources\\Assets\\Models\\ComboModels\\Combo-88\\scene.glb',
    `D:\\Workspace\\SharedResources\\.babylon-editor\\scene-model-versions\\${shaA}\\${shaB}\\Assets\\Models\\Model-1\\scene.glb`,
    `D:\\Workspace\\SharedResources\\.babylon-editor\\data-platform-cache\\environments\\${shaA}\\1001\\2\\model.glb`,
    `D:\\Workspace\\Platforms\\${shaA}\\Projects\\proj-100\\Assets\\Models\\Rack\\rack.glb`,
    'C:\\Program Files\\ZENDING 3D EDITOR\\resources\\builtin-model-packages\\rack\\rack.glb',
    'C:\\Users\\Vincent\\Desktop\\数字孪生\\立库工程\\Assets\\Models\\Chain\\chain.glb',
    '/Users/dev/Warehouse/Assets/Models/Model-123/scene.glb',
    'editor-asset://local/D%3A%2FProjects%2FWarehouse%2FAssets%2FModels%2FRack%2Frack.glb',
  ];

  for (const p of managedAbsolutePaths) {
    assert.equal(cadMod.isProjectManagedAssetPath(p), true, `合法受控绝对路径必须判为受控: ${p}`);
    assert.equal(cadMod.isExternalUnmanagedAssetPath(p), false, `合法受控绝对路径不得误报为外部路径: ${p}`);
  }

  const externalUnmanagedPaths = [
    'C:\\Users\\Engineer\\Desktop\\custom_stacker\\model.glb',
    'C:/TempDelivery/链条机_链条/chain.glb',
    'D:\\Deliverables\\empty_pallet.glb',
    '/tmp/warehouse/rack.glb',
    '\\\\fileserver\\share\\Assets\\Models\\Rack\\rack.glb',
    'file:///D:/Projects/Warehouse/Assets/Models/Rack/rack.glb',
    'editor-asset://local/C%3A%2FTempDelivery%2Fmodel.glb',
  ];

  for (const p of externalUnmanagedPaths) {
    assert.equal(cadMod.isProjectManagedAssetPath(p), false, `项目外外部路径不得判为受控: ${p}`);
    assert.equal(cadMod.isExternalUnmanagedAssetPath(p), true, `项目外外部路径必须准确检出: ${p}`);
  }

  // 路径穿越段即使含 Assets/Models 也绝不可判为受控
  const traversalPath = 'D:\\Projects\\Warehouse\\Assets\\Models\\..\\..\\Desktop\\evil.glb';
  assert.equal(cadMod.isProjectManagedAssetPath(traversalPath), false);
  assert.equal(cadMod.isExternalUnmanagedAssetPath(traversalPath), false);

  // 1. 发布守门员：真实 Windows 受控绝对路径（主模型、脚本、点击绑定、模型生成器）均不得误报 recoverModels
  const managedWinModelPath = 'D:\\Projects\\Warehouse\\Assets\\Models\\Model-2080101021352960002-横梁式货架\\newshelf.glb';
  const managedWinScriptPath = 'D:\\Projects\\Warehouse\\Assets\\Models\\Model-2080101021352960002-横梁式货架\\rack.model.ts';
  const managedSharedModelPath = `D:\\Workspace\\SharedResources\\.babylon-editor\\scene-model-versions\\${shaA}\\${shaB}\\Assets\\Models\\Model-2\\pallet.glb`;

  const managedRackEnt: Entity = {
    id: 'ent_win_managed_rack',
    name: '横梁式货架_01',
    isFolder: false,
    visible: true,
    locked: false,
    parentId: null,
    childrenIds: [],
    components: {
      transform: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
      modelAsset: {
        assetCode: 'RACK-001',
        sourcePath: managedWinModelPath,
        sourceUrl: `editor-asset://local/${encodeURIComponent(managedWinModelPath)}`,
        lengthUnit: 'm',
        unitScaleToMeters: 1,
        scriptAssets: [
          {
            name: 'rack.model.ts',
            path: managedWinScriptPath,
            sourceUrl: `editor-asset://local/${encodeURIComponent(managedWinScriptPath)}`,
          },
        ],
      },
      clickEventBinding: {
        deviceSlots: [
          {
            slotId: 'slot_1',
            deviceType: {
              assetId: 'asset_rack',
              displayName: '横梁式货架',
              sourcePath: managedWinModelPath,
              sourceUrl: `editor-asset://local/${encodeURIComponent(managedWinModelPath)}`,
            },
          },
        ],
        events: [{ id: 'ev1', eventType: 'click', effects: ['highlight'] }],
      },
      modelGenerator: {
        defaultTarget: {
          kind: 'model',
          assetId: 'asset_pallet',
          displayName: '托盘',
          modelAsset: {
            sourcePath: managedSharedModelPath,
            sourceUrl: `editor-asset://local/${encodeURIComponent(managedSharedModelPath)}`,
            lengthUnit: 'm',
            unitScaleToMeters: 1,
          },
        },
        rules: [],
      },
    },
  };
  const managedScene: SceneDocument = {
    id: 'scene_win_managed_paths',
    name: '桌面受控绝对路径场景',
    entityIds: [managedRackEnt.id],
    entities: { [managedRackEnt.id]: managedRackEnt },
    selectedEntityId: null,
    mqttConfig: { enabled: false, ip: '', address: '', port: '', clientId: '' },
    fetchConfig: { enabled: false, url: '', method: 'GET', intervalSeconds: 5 },
    sceneSettings: {},
  };

  const managedPub = publishMod.auditBakeAndPublishReadiness({ scene: managedScene });
  assert.equal(
    managedPub.card.checks.some((c) => c.id === 'chk_recover_models_risk'),
    false,
    '真实桌面工程合法受控绝对路径绝不可误报 chk_recover_models_risk',
  );
  assert.ok(
    managedPub.card.checks.some((c) => c.id === 'chk_resource_links_ok' && c.status === 'pass'),
    '全部受控绝对路径应通过 chk_resource_links_ok',
  );

  // 2. 立库 CAD 复核：受控绝对路径模型生成器不触发 wh_chk_generator_target
  const managedWhAudit = cadMod.auditWarehouseCadScene({ scene: managedScene });
  assert.ok(
    managedWhAudit.checks.some((c) => c.id === 'wh_chk_generator_target_ok' && c.severity === 'pass'),
    '受控绝对路径模型生成器不应误报 wh_chk_generator_target',
  );

  // 3. 设备摆放模型选型：Windows 受控绝对路径不扣分、不附加外部路径警告，且压过外部交付目录模型
  const rawDxf = buildRealisticWarehouseDxf();
  const { scene, drawing } = createSceneWithWarehouseCad(rawDxf);
  const baseAssets = createWarehouseLibraryAssets();
  const managedChain = baseAssets.find((a) => a.id === 'asset_chain_managed_latest')!;
  const winManagedChainPath = 'D:\\Projects\\Warehouse\\Assets\\Models\\Model-2080103499360346113-链条机_链条\\chain.glb';
  const extDesktopChainPath = 'C:\\Users\\Engineer\\Desktop\\TempDelivery\\链条机_链条\\chain.glb';

  const mixedAssets: AssetEntry[] = [
    ...baseAssets.filter((a) => a.id !== 'asset_chain_external_old' && a.id !== 'asset_chain_managed_latest'),
    {
      ...managedChain,
      id: 'asset_chain_win_managed',
      path: winManagedChainPath,
      sourceUrl: `editor-asset://local/${encodeURIComponent(winManagedChainPath)}`,
      assetRevision: 'rev-2026-08',
    },
    {
      ...managedChain,
      id: 'asset_chain_ext_desktop',
      path: extDesktopChainPath,
      sourceUrl: `editor-asset://local/${encodeURIComponent(extDesktopChainPath)}`,
      assetRevision: 'rev-2099-99',
    },
  ];
  const winPreview = cadMod.previewCadEquipmentPlacementPlan({
    scene,
    drawing: drawing!,
    availableLibraryAssets: mixedAssets,
    autoFitParameters: true,
  });
  const winChainGroup = winPreview.card.groups.find((g) => g.category === 'conveyor');
  assert.ok(winChainGroup);
  assert.equal(
    winChainGroup.selectedAssetPath,
    winManagedChainPath,
    'Windows 合法受控绝对路径必须优先于外部桌面交付路径，不被误扣分',
  );
  const topRec = winChainGroup.recommendedAssets[0];
  assert.ok(topRec && !topRec.matchReason.includes('非项目受控目录'));
});

test('发布守门员在同时存在断链实体与项目外路径风险时独立报告两项告警（互不覆盖且不输出 pass）', () => {
  const brokenEntity: Entity = {
    id: 'ent_broken_link',
    name: '断链设备_01',
    isFolder: false,
    visible: true,
    locked: false,
    parentId: null,
    childrenIds: [],
    components: {
      transform: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
      modelAsset: {
        assetCode: 'DEV-BROKEN-01',
        sourcePath: 'Assets/Models/missing/model.glb',
        sourceUrl: '',
        lengthUnit: 'm',
        unitScaleToMeters: 1,
      },
    },
  };
  const externalEntity: Entity = {
    id: 'ent_external_path',
    name: '项目外交付模型_01',
    isFolder: false,
    visible: true,
    locked: false,
    parentId: null,
    childrenIds: [],
    components: {
      transform: { position: { x: 3, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
      modelAsset: {
        assetCode: 'DEV-EXT-01',
        sourcePath: 'D:\\Deliverables\\custom_conveyor\\model.glb',
        sourceUrl: 'editor-asset://local/D%3A%2FDeliverables%2Fcustom_conveyor%2Fmodel.glb',
        lengthUnit: 'm',
        unitScaleToMeters: 1,
      },
    },
  };
  const scene: SceneDocument = {
    id: 'scene_both_link_and_recover',
    name: '断链叠加外部路径场景',
    entityIds: [brokenEntity.id, externalEntity.id],
    entities: { [brokenEntity.id]: brokenEntity, [externalEntity.id]: externalEntity },
    selectedEntityId: null,
    mqttConfig: { enabled: false, ip: '', address: '', port: '', clientId: '' },
    fetchConfig: { enabled: false, url: '', method: 'GET', intervalSeconds: 5 },
    sceneSettings: {},
  };

  const audited = publishMod.auditBakeAndPublishReadiness({ scene });
  const brokenChk = audited.card.checks.find((c) => c.id === 'chk_resource_links');
  const recoverChk = audited.card.checks.find((c) => c.id === 'chk_recover_models_risk');
  const okChk = audited.card.checks.find((c) => c.id === 'chk_resource_links_ok');

  assert.ok(brokenChk && brokenChk.status === 'blocker', '必须独立报告 chk_resource_links 阻断项');
  assert.ok(recoverChk && recoverChk.status === 'warn', '存在断链时不得吞掉 chk_recover_models_risk 风险告警');
  assert.equal(okChk, undefined, '存在任一资源问题时绝不得输出 chk_resource_links_ok');
  assert.deepEqual(brokenChk.entityIds, ['ent_broken_link']);
  assert.deepEqual(recoverChk.entityIds, ['ent_external_path']);
  assert.equal(audited.card.readyToPublish, false);
});

test('本地确定性模式立库复核明细呈现、ui_card/抽屉快捷入口与权限功能码严格一致', async () => {
  const rawDxf = buildRealisticWarehouseDxf();
  const { scene: baseCadScene } = createSceneWithWarehouseCad(rawDxf);
  const assets = createWarehouseLibraryAssets();
  const stackerAsset = assets[1];
  const chainAsset = assets[3];

  const srmEnt = sceneDocMod.createModelEntity(
    stackerAsset.path,
    stackerAsset.sourceUrl,
    '双立柱堆垛机_SRM01',
    { lengthUnit: 'm', unitScaleToMeters: 1 },
    { x: 0, y: 0, z: 0 },
    stackerAsset.parameterConfig,
  );
  srmEnt.id = 'ent_srm_detail';
  srmEnt.components.modelAsset!.assetCode = 'SRM-01';
  srmEnt.components.modelAsset!.deviceType = 'stacker';
  srmEnt.components.modelAsset!.parameterValues = {
    ...(srmEnt.components.modelAsset!.parameterValues ?? {}),
    bodyLength: 16,
  };

  const badHandoff = sceneDocMod.createModelEntity(
    chainAsset.path,
    chainAsset.sourceUrl,
    '链条机_1001',
    { lengthUnit: 'm', unitScaleToMeters: 1 },
    { x: -9.5, y: 0, z: 0 },
    chainAsset.parameterConfig,
  );
  badHandoff.id = 'ent_handoff_detail';
  badHandoff.components.modelAsset!.assetCode = '1001';
  badHandoff.components.modelAsset!.parameterValues = {
    ...(badHandoff.components.modelAsset!.parameterValues ?? {}),
    showPlateA: true,
    showPlateB: true,
  };

  let liveScene: SceneDocument = {
    ...baseCadScene,
    entityIds: [...baseCadScene.entityIds, srmEnt.id, badHandoff.id],
    entities: {
      ...baseCadScene.entities,
      [srmEnt.id]: srmEnt,
      [badHandoff.id]: badHandoff,
    },
  };
  let liveHistory = historyMod.createCommandHistory();
  const parsedMap = {
    [baseCadScene.entityIds[0]]: cadMod.parseRawDxfForCadAgent(rawDxf),
  };

  const adapter: import('../../src/editor/agent/toolRegistry.ts').EditorAgentHostAdapter = {
    getSnapshot: () => ({
      scene: liveScene,
      history: liveHistory,
      sceneSessionId: 'sess_detail_1',
      runtimeMode: 'edit',
      hierarchySelectionIds: [],
      projectAssets: assets,
      sceneModelStatistics: null,
    }),
    commitSceneAndHistory: (commit) => {
      liveScene = commit.scene;
      liveHistory = commit.history;
    },
    loadLibraryAssets: async () => assets,
    loadCadParseResults: async () => parsedMap,
  };

  // 1. 接入真实渲染工具的本地确定性模式：自然语言与快捷工作流均必须呈现完整复核明细与卡片
  const dir = await mkdtemp(path.join(temporaryDir, 'wh-detail-orch-'));
  const { licenseService } = createLicenseRuntime(dir);
  const modelConfigStore = new AgentModelConfigStore({ userDataDir: dir });
  const kb = new AgentKnowledgeBase(licenseService, { userDataDir: dir, modelConfigStore });
  const confirmationService = new AgentConfirmationService({ licenseService });
  const streamEvents: EditorAgentStreamEvent[] = [];
  const streamWaiters: Array<() => void> = [];
  const orchestrator: AgentOrchestratorService = new AgentOrchestratorService({
    userDataDir: dir,
    licenseService,
    modelConfigStore,
    knowledgeBase: kb,
    confirmationService,
    onStreamEvent: (ev) => {
      streamEvents.push(ev);
      if (ev.type === 'done' || ev.type === 'error') {
        const next = streamWaiters.shift();
        if (next) next();
      }
    },
    dispatchRendererToolInvoke: (req: EditorAgentRendererToolInvokeRequest) => {
      void registryMod.invokeEditorAgentRendererTool(req, adapter).then((resp) => {
        orchestrator.handleRendererToolResponse(resp);
      });
      return true;
    },
  });
  orchestrator.registerRendererTools(registryMod.EDITOR_AGENT_RENDERER_TOOL_DEFINITIONS);

  const waitDone = () => new Promise<void>((resolve) => streamWaiters.push(resolve));

  const pChat = waitDone();
  const chatRes = orchestrator.sendChatStream({ prompt: '请复核当前立库场景和交接站台' });
  await pChat;

  const chatSession = orchestrator.getSession(chatRes.sessionId);
  assert.ok(chatSession);
  const chatAssistant = chatSession.messages[chatSession.messages.length - 1];
  assert.match(chatAssistant.content, /链条机_1001/, '本地确定性回复必须包含实际不合规交接站台实体名');
  assert.match(chatAssistant.content, /显示挡板A/, '本地确定性回复必须包含未关闭挡板明细');
  assert.match(chatAssistant.content, /静态复核检查项/, '本地确定性回复必须展示检查项列表');
  assert.match(chatAssistant.content, /未匹配 CAD 证据项/, '本地确定性回复必须展示未匹配 CAD 证据');
  assert.match(chatAssistant.content, /待人工\/运行预览实测清单/, '本地确定性回复必须展示待实测清单');
  assert.doesNotMatch(chatAssistant.content, /健康分|health\s*score/i, '严禁编造健康分');
  const chatCard = chatAssistant.uiCards?.find((c) => c.cardType === 'warehouse_cad_audit_report');
  assert.ok(chatCard, 'audit_warehouse_cad_scene 必须返回 warehouse_cad_audit_report 业务卡片');

  // 2. 快捷工作流 cad_warehouse_audit 与 cad_fix_handoff_baffles 全链路执行
  const pWfAudit = waitDone();
  const wfAuditRes = orchestrator.runCopilotWorkflow({ workflowId: 'cad_warehouse_audit' });
  assert.equal(wfAuditRes.ok, true);
  await pWfAudit;
  const wfAuditSession = orchestrator.getSession(wfAuditRes.sessionId);
  const wfAuditMsg = wfAuditSession?.messages[wfAuditSession.messages.length - 1];
  assert.ok(wfAuditMsg);
  assert.match(wfAuditMsg.content, /链条机_1001/);
  assert.ok(wfAuditMsg.uiCards?.some((c) => c.cardType === 'warehouse_cad_audit_report'));

  const pWfBaffle = waitDone();
  const wfBaffleRes = orchestrator.runCopilotWorkflow({ workflowId: 'cad_fix_handoff_baffles' });
  assert.equal(wfBaffleRes.ok, true);
  await pWfBaffle;
  const wfBaffleSession = orchestrator.getSession(wfBaffleRes.sessionId);
  const wfBaffleMsg = wfBaffleSession?.messages[wfBaffleSession.messages.length - 1];
  assert.ok(wfBaffleMsg);
  assert.ok(wfBaffleMsg.uiCards?.some((c) => c.cardType === 'parametric_adjustment_preview'));
  assert.ok(wfBaffleMsg.uiCards?.some((c) => c.cardType === 'action_confirmation'));

  // 3. 离线回退 runLocalFallbackCopilotWorkflow 同样输出完整明细与卡片
  const localAudit = await registryMod.runLocalFallbackCopilotWorkflow(
    { workflowId: 'cad_warehouse_audit', sessionId: 'local_sess_1' },
    adapter,
  );
  assert.match(localAudit.content, /链条机_1001/);
  assert.match(localAudit.content, /待人工\/运行预览实测清单/);
  assert.equal(localAudit.uiCards[0]?.cardType, 'warehouse_cad_audit_report');

  const localFix = await registryMod.runLocalFallbackCopilotWorkflow(
    { workflowId: 'cad_fix_handoff_baffles', sessionId: 'local_sess_1' },
    adapter,
  );
  assert.equal(localFix.uiCards[0]?.cardType, 'parametric_adjustment_preview');
  assert.equal(localFix.pendingConfirmation?.toolName, 'apply_parametric_adjustments');

  // 4. 权限功能码严格一致校验：仅含 agent.chat + agent.cad.build（无 agent.parametric）时，复核放行、关挡板精确拒绝
  const subDir = await mkdtemp(path.join(temporaryDir, 'wh-subset-lic-'));
  const { licenseService: cadOnlyLicense } = createLicenseRuntime(subDir, [
    'agent.chat',
    'agent.cad.build',
  ]);
  const cadOnlyOrch = new AgentOrchestratorService({
    userDataDir: subDir,
    licenseService: cadOnlyLicense,
    modelConfigStore: new AgentModelConfigStore({ userDataDir: subDir }),
    knowledgeBase: new AgentKnowledgeBase(cadOnlyLicense, { userDataDir: subDir }),
    confirmationService: new AgentConfirmationService({ licenseService: cadOnlyLicense }),
  });
  const allowedAuditWf = cadOnlyOrch.runCopilotWorkflow({ workflowId: 'cad_warehouse_audit' });
  assert.equal(allowedAuditWf.ok, true);
  assert.throws(
    () => cadOnlyOrch.runCopilotWorkflow({ workflowId: 'cad_fix_handoff_baffles' }),
    (err: unknown) =>
      err instanceof EditorAgentLicenseError &&
      err.code === 'EDITOR_AGENT_LICENSE_FEATURE_DENIED',
    '缺少 agent.parametric 授权时必须拒绝执行 cad_fix_handoff_baffles',
  );

  const auditAction = uiUtilsMod.QUICK_COPILOT_ACTIONS.find((a) => a.workflowId === 'cad_warehouse_audit');
  const baffleAction = uiUtilsMod.QUICK_COPILOT_ACTIONS.find((a) => a.workflowId === 'cad_fix_handoff_baffles');
  assert.ok(auditAction && baffleAction, 'QUICK_COPILOT_ACTIONS 必须包含立库复核与关闭交接站台挡板入口');
  assert.equal(
    uiUtilsMod.hasQuickCopilotActionFeatures(cadOnlyLicense.getStatus(), auditAction),
    true,
  );
  assert.equal(
    uiUtilsMod.hasQuickCopilotActionFeatures(cadOnlyLicense.getStatus(), baffleAction),
    false,
    'UI 快捷入口权限判定必须与后端工作流权限码严格一致',
  );

  // 5. SSR 渲染校验：WarehouseCadAuditReportCard 与 EditorAgentDrawer 一键入口清晰可见且无虚假健康分
  const auditCardHtml = renderToStaticMarkup(
    React.createElement(cardsMod.EditorAgentCardRenderer, { card: chatCard }),
  );
  assert.match(auditCardHtml, /data-agent-card="warehouse_cad_audit_report"/);
  assert.match(auditCardHtml, /data-warehouse-audit-handoffs="true"/);
  assert.match(auditCardHtml, /data-warehouse-audit-fix-baffles-btn="true"/);
  assert.match(auditCardHtml, /data-warehouse-audit-unresolved="true"/);
  assert.match(auditCardHtml, /data-warehouse-audit-manual-checks="true"/);
  assert.match(auditCardHtml, /链条机_1001/);
  assert.doesNotMatch(auditCardHtml, /健康分|health\s*score/i);

  licenseLiteStoreMod.useAgentLicenseLiteStore.getState().setLicenseStatus(licenseService.getStatus());
  const drawerHtml = renderToStaticMarkup(React.createElement(drawerMod.EditorAgentDrawer, {}));
  assert.match(drawerHtml, /data-workflow-id="cad_warehouse_audit"/);
  assert.match(drawerHtml, /data-workflow-id="cad_fix_handoff_baffles"/);

  // 6. 知识库 0.4.39 按键与智能体 CAD 框选能力对齐召回
  const hotkeyHits = kb.searchIfLicensed({
    query: '0.4.39 框选CAD区域摆模型 Ctrl+Shift+A 左键拉框',
    topK: 4,
  });
  assert.ok(
    hotkeyHits.some(
      (h) => h.content.includes('Ctrl+Shift+A') && h.content.includes('框选CAD区域摆模型'),
    ),
    '知识库必须准确召回 0.4.39 的 Ctrl+Shift+A 与智能体 CAD 框选摆模型能力说明',
  );
});

test('受控路径深度攻防：驱动器相对路径、畸形 editor-asset://、编码穿越/sourceUrl 漏报拦截、跨项目 projectRoot 校验及无确认单文案/路由回归', async () => {
  const shaA = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

  // 1. 新增仓库受控目录锚点放行（OpeningPackages / OpeningAssets / inspection-model-versions / scene-model-sync）
  const extraManagedPaths = [
    'D:\\Projects\\Warehouse\\Assets\\OpeningPackages\\pkg-1\\manifest.json',
    'D:\\Projects\\Warehouse\\Assets\\OpeningAssets\\logo.png',
    `D:\\Workspace\\SharedResources\\.babylon-editor\\inspection-model-versions\\${shaA}\\1001\\v1\\model.glb`,
    `D:\\Workspace\\SharedResources\\.babylon-editor\\scene-model-sync\\${shaA}\\cache.glb`,
    'editor-asset://local/D%3A%5CProjects%5CWarehouse%5CAssets%5CModels%5C%E8%B4%A7%E6%9E%B6%20%231%5Crack%201.glb?rev=2026#v1',
  ];
  for (const p of extraManagedPaths) {
    assert.equal(cadMod.isProjectManagedAssetPath(p), true, `受控目录/合法编码 URL 必须放行: ${p}`);
    assert.equal(cadMod.isExternalUnmanagedAssetPath(p), false, `受控路径不得误报外部: ${p}`);
  }

  // 2. Windows 驱动器相对路径、宽泛假冒 SharedResources/Platforms、末尾单点段与畸形 editor-asset:// 精确拦截
  assert.equal(cadMod.classifyManagedAssetPath('C:Assets\\Models\\rack.glb'), 'external_unmanaged');
  assert.equal(cadMod.classifyManagedAssetPath('d:temp\\rack.glb'), 'external_unmanaged');
  assert.equal(cadMod.isExternalUnmanagedAssetPath('C:Assets\\Models\\rack.glb'), true);
  assert.equal(
    cadMod.classifyManagedAssetPath('D:\\Deliverables\\SharedResources\\TempTrash\\evil.glb'),
    'external_unmanaged',
  );
  assert.equal(
    cadMod.classifyManagedAssetPath('D:\\Deliverables\\Platforms\\not-a-sha\\Projects\\1\\evil.glb'),
    'external_unmanaged',
  );
  assert.equal(
    cadMod.classifyManagedAssetPath('D:\\Projects\\Warehouse\\Assets\\Models\\.'),
    'unsafe',
  );
  assert.equal(
    cadMod.classifyManagedAssetPath('editor-asset://project/C:/TempDelivery/evil.glb'),
    'unsafe',
  );
  assert.equal(
    cadMod.classifyManagedAssetPath('editor-asset://project//etc/passwd'),
    'unsafe',
  );
  assert.equal(
    cadMod.classifyManagedAssetPath('editor-asset://user:pass@local/D:/Projects/Warehouse/Assets/Models/rack.glb'),
    'unsafe',
  );
  assert.equal(
    cadMod.classifyManagedAssetPath('editor-asset://local:8080/D:/Projects/Warehouse/Assets/Models/rack.glb'),
    'unsafe',
  );
  assert.equal(
    cadMod.classifyManagedAssetPath('editor-asset://local/editor-asset%3A%2F%2Fproject%2FAssets%2FModels%2Frack.glb'),
    'unsafe',
  );

  // 3. projectRoot 跨项目边界精确校验：普通本地工程 + 中台 Platforms 隔离工程
  const projectA = 'D:\\Projects\\WarehouseA';
  assert.equal(
    cadMod.isProjectManagedAssetPath('D:\\Projects\\WarehouseA\\Assets\\Models\\Rack\\rack.glb', {
      projectRoot: projectA,
    }),
    true,
  );
  assert.equal(
    cadMod.isProjectManagedAssetPath('D:\\Workspace\\SharedResources\\Assets\\Models\\Combo\\scene.glb', {
      projectRoot: projectA,
    }),
    true,
  );
  assert.equal(
    cadMod.isProjectManagedAssetPath('C:\\Program Files\\ZENDING 3D EDITOR\\resources\\builtin-model-packages\\rack\\rack.glb', {
      projectRoot: projectA,
    }),
    true,
  );
  assert.equal(
    cadMod.isExternalUnmanagedAssetPath('D:\\Projects\\WarehouseB\\Assets\\Models\\Rack\\rack.glb', {
      projectRoot: projectA,
    }),
    true,
    '打开 WarehouseA 时，另一工程 WarehouseB 下的 Assets/Models 必须检出为跨项目非受控路径',
  );
  assert.equal(
    cadMod.isExternalUnmanagedAssetPath('C:\\Users\\Engineer\\Desktop\\TempDelivery\\Assets\\Models\\custom.glb', {
      projectRoot: projectA,
    }),
    true,
    '打开 WarehouseA 时，桌面交付目录人为构造的 Assets/Models 必须检出为非受控路径',
  );

  const isolatedProj100 = `D:\\Workspace\\Platforms\\${shaA}\\Projects\\100`;
  assert.equal(
    cadMod.isProjectManagedAssetPath(`D:\\Workspace\\Platforms\\${shaA}\\Projects\\100\\Assets\\Models\\a.glb`, {
      projectRoot: isolatedProj100,
    }),
    true,
  );
  assert.equal(
    cadMod.isProjectManagedAssetPath('D:\\Workspace\\Assets\\Models\\legacy.glb', {
      projectRoot: isolatedProj100,
    }),
    true,
    '中台隔离工程应兼容同工作区旧版 Assets 子树',
  );
  assert.equal(
    cadMod.isExternalUnmanagedAssetPath(`D:\\Workspace\\Platforms\\${shaA}\\Projects\\999\\Assets\\Models\\other.glb`, {
      projectRoot: isolatedProj100,
    }),
    true,
    '中台隔离工程 Projects/100 必须拦截跨项目 Projects/999 资源路径',
  );

  // 4. publishReadinessAuditor & cadWarehouseAudit：拦截 URL 编码 ".."、控制字符、外部 sourceUrl 与空/越界生成器目标
  const encodedTraversalEnt: Entity = {
    id: 'ent_enc_traversal',
    name: '编码穿越模型',
    isFolder: false,
    visible: true,
    locked: false,
    parentId: null,
    childrenIds: [],
    components: {
      transform: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
      modelAsset: {
        assetCode: 'ENC-001',
        sourcePath: 'editor-asset://local/D%3A%2FProjects%2F..%2FDesktop%2Fevil.glb',
        sourceUrl: 'editor-asset://local/D%3A%2FProjects%2F..%2FDesktop%2Fevil.glb',
        lengthUnit: 'm',
        unitScaleToMeters: 1,
      },
    },
  };
  const externalUrlOnlyEnt: Entity = {
    id: 'ent_ext_url_only',
    name: '外部URL模型',
    isFolder: false,
    visible: true,
    locked: false,
    parentId: null,
    childrenIds: [],
    components: {
      transform: { position: { x: 2, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
      modelAsset: {
        assetCode: 'EXTURL-001',
        sourcePath: 'Assets/Models/Rack/rack.glb',
        sourceUrl: 'editor-asset://local/C%3A%2FTempDelivery%2Frack.glb',
        lengthUnit: 'm',
        unitScaleToMeters: 1,
      },
      modelGenerator: {
        defaultTarget: {
          kind: 'model',
          assetId: 'bad_gen_traversal',
          displayName: '越界托盘',
          modelAsset: {
            sourcePath: 'Assets/Models/../../Desktop/evil_pallet.glb',
            sourceUrl: 'editor-asset://local/D%3A%2FProjects%2FWarehouseA%2FAssets%2FModels%2Fpallet.glb',
            lengthUnit: 'm',
            unitScaleToMeters: 1,
          },
        },
        rules: [],
      },
    },
  };
  const crossProjectEnt: Entity = {
    id: 'ent_cross_proj',
    name: '跨项目模型',
    isFolder: false,
    visible: true,
    locked: false,
    parentId: null,
    childrenIds: [],
    components: {
      transform: { position: { x: 4, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
      modelAsset: {
        assetCode: 'XPROJ-001',
        sourcePath: 'D:\\Projects\\WarehouseB\\Assets\\Models\\Rack\\rack.glb',
        sourceUrl: `editor-asset://local/${encodeURIComponent('D:\\Projects\\WarehouseB\\Assets\\Models\\Rack\\rack.glb')}`,
        lengthUnit: 'm',
        unitScaleToMeters: 1,
      },
    },
  };
  const securityScene: SceneDocument = {
    id: 'scene_sec_edge',
    name: '路径边界安全测试场景',
    entityIds: [encodedTraversalEnt.id, externalUrlOnlyEnt.id, crossProjectEnt.id],
    entities: {
      [encodedTraversalEnt.id]: encodedTraversalEnt,
      [externalUrlOnlyEnt.id]: externalUrlOnlyEnt,
      [crossProjectEnt.id]: crossProjectEnt,
    },
    selectedEntityId: null,
    mqttConfig: { enabled: false, ip: '', address: '', port: '', clientId: '' },
    fetchConfig: { enabled: false, url: '', method: 'GET', intervalSeconds: 5 },
    sceneSettings: {},
  };

  const secPub = publishMod.auditBakeAndPublishReadiness({
    scene: securityScene,
    projectRoot: projectA,
  });
  const secBroken = secPub.card.checks.find((c) => c.id === 'chk_resource_links');
  const secRecover = secPub.card.checks.find((c) => c.id === 'chk_recover_models_risk');
  assert.ok(secBroken && secBroken.status === 'blocker', 'URL 编码 ".." 与越界生成器必须报 blocker');
  assert.ok(secBroken.entityIds?.includes('ent_enc_traversal'));
  assert.ok(secBroken.entityIds?.includes('ent_ext_url_only'));
  assert.ok(secRecover && secRecover.status === 'warn', '外部 sourceUrl 与跨项目路径必须独立报 recoverModels 风险');
  assert.ok(secRecover.entityIds?.includes('ent_ext_url_only'));
  assert.ok(secRecover.entityIds?.includes('ent_cross_proj'));

  const secWh = cadMod.auditWarehouseCadScene({ scene: securityScene, projectRoot: projectA });
  assert.ok(
    secWh.checks.some((c) => c.id === 'wh_chk_generator_target' && c.severity === 'warn'),
    '立库复核必须拦截包含 ".." 越界路径的 modelGenerator 目标，绝不可误判 pass',
  );

  // 5. 本地自然语言只读检查防误触发修改预览 + 无待修项/无写权限时不输出误导确认提示
  const routeDir = await mkdtemp(path.join(temporaryDir, 'route-guard-'));
  const { licenseService: fullLic } = createLicenseRuntime(routeDir);
  const fullConf = new AgentConfirmationService({ licenseService: fullLic });
  const invokedTools: string[] = [];
  const waiters: Array<() => void> = [];
  const routeOrch: AgentOrchestratorService = new AgentOrchestratorService({
    userDataDir: routeDir,
    licenseService: fullLic,
    modelConfigStore: new AgentModelConfigStore({ userDataDir: routeDir }),
    knowledgeBase: new AgentKnowledgeBase(fullLic, { userDataDir: routeDir }),
    confirmationService: fullConf,
    onStreamEvent: (ev) => {
      if (ev.type === 'done' || ev.type === 'error') {
        waiters.shift()?.();
      }
    },
    dispatchRendererToolInvoke: (req) => {
      invokedTools.push(req.toolName);
      queueMicrotask(() => {
        if (req.toolName === 'preview_fix_handoff_baffles') {
          routeOrch.handleRendererToolResponse({
            invocationId: req.invocationId,
            ok: true,
            summary: '所有堆垛机交接站台两侧挡板均已符合关闭规范，无需修改。',
            data: { valid: false, changeCount: 0 },
            pendingConfirmation: null,
          });
        } else {
          routeOrch.handleRendererToolResponse({
            invocationId: req.invocationId,
            ok: true,
            summary: 'mock audit ok',
            data: { summary: 'mock audit ok', checks: [], handoffStations: [] },
          });
        }
      });
      return true;
    },
  });
  routeOrch.registerRendererTools(registryMod.EDITOR_AGENT_RENDERER_TOOL_DEFINITIONS);

  const waitRoute = () => new Promise<void>((resolve) => waiters.push(resolve));

  const pr1 = waitRoute();
  routeOrch.sendChatStream({ prompt: '请帮我检查一下交接站台挡板有没有关' });
  await pr1;
  assert.equal(
    invokedTools[invokedTools.length - 1],
    'audit_warehouse_cad_scene',
    '“检查一下交接站台挡板有没有关”属于只读检查，必须调用 audit_warehouse_cad_scene 而非 preview_fix_handoff_baffles',
  );

  const pr2 = waitRoute();
  const noChangeWf = routeOrch.runCopilotWorkflow({ workflowId: 'cad_fix_handoff_baffles' });
  await pr2;
  const noChangeSession = routeOrch.getSession(noChangeWf.sessionId);
  const noChangeMsg = noChangeSession?.messages[noChangeSession.messages.length - 1];
  assert.ok(noChangeMsg);
  assert.doesNotMatch(
    noChangeMsg.content,
    /核对上方预览卡片后确认即可单步执行/,
    '无待修改项（未签发确认单）时绝不可误导用户点击确认',
  );

  // 缺少 agent.tools.write 权限时：预览有效但无确认单，应明确提示需开通 agent.tools.write
  const roDir = await mkdtemp(path.join(temporaryDir, 'ro-write-guard-'));
  const { licenseService: roLic } = createLicenseRuntime(roDir, [
    'agent.chat',
    'agent.cad.build',
    'agent.parametric',
  ]);
  const roWaiters: Array<() => void> = [];
  const roOrch: AgentOrchestratorService = new AgentOrchestratorService({
    userDataDir: roDir,
    licenseService: roLic,
    modelConfigStore: new AgentModelConfigStore({ userDataDir: roDir }),
    knowledgeBase: new AgentKnowledgeBase(roLic, { userDataDir: roDir }),
    confirmationService: new AgentConfirmationService({ licenseService: roLic }),
    onStreamEvent: (ev) => {
      if (ev.type === 'done' || ev.type === 'error') {
        roWaiters.shift()?.();
      }
    },
    dispatchRendererToolInvoke: (req) => {
      queueMicrotask(() => {
        roOrch.handleRendererToolResponse({
          invocationId: req.invocationId,
          ok: true,
          summary: '将关闭 1 台交接站台共 2 项挡板开关。',
          data: { valid: true, changeCount: 2 },
          pendingConfirmation: {
            sceneSessionId: 's1',
            entityImpactCount: 2,
            toolName: 'apply_parametric_adjustments',
            title: '确认关闭挡板',
            summary: '关闭挡板',
            requiredFeatures: ['agent.tools.write', 'agent.parametric'],
            frozenArgs: {},
          },
        });
      });
      return true;
    },
  });
  roOrch.registerRendererTools(registryMod.EDITOR_AGENT_RENDERER_TOOL_DEFINITIONS);
  const pr3 = new Promise<void>((resolve) => roWaiters.push(resolve));
  const roWf = roOrch.runCopilotWorkflow({ workflowId: 'cad_fix_handoff_baffles' });
  await pr3;
  const roMsg = roOrch.getSession(roWf.sessionId)?.messages.at(-1);
  assert.ok(roMsg);
  assert.match(roMsg.content, /agent\.tools\.write/, '缺少写权限未签发确认单时应诚实提示缺少 agent.tools.write');
  assert.doesNotMatch(roMsg.content, /核对上方预览卡片后确认即可单步执行/);

  // 6. MarkdownBlocks 引用块渲染 + WarehouseCadAuditReportCard 超过 8 台不合规站台溢漏提示
  const mdHtml = renderToStaticMarkup(
    React.createElement(markdownMod.MarkdownBlocks, {
      content: '### 结论\n> 可直接点击**「关闭交接站台挡板 A/B」**执行 `showPlateA` 关闭。',
    }),
  );
  assert.match(mdHtml, /<blockquote[\s>]/, 'MarkdownBlocks 必须将 > 渲染为 blockquote 而非裸露 > 字符');
  assert.doesNotMatch(mdHtml, />&gt;\s*可直接点击/);

  const tenStations = Array.from({ length: 10 }, (_, idx) => ({
    entityId: `ent_handoff_${idx + 1}`,
    entityName: `链条机_${1001 + idx}`,
    assetCode: `${1001 + idx}`,
    nearStackerEntityId: 'ent_srm_1',
    nearStackerName: '堆垛机_01',
    reason: '轨道端头交接区',
    openBaffleLabels: ['显示挡板A', '显示挡板B'],
    compliant: false,
  }));
  const largeCardHtml = renderToStaticMarkup(
    React.createElement(cardsMod.EditorAgentCardRenderer, {
      card: {
        cardType: 'warehouse_cad_audit_report',
        reportId: 'wh_large_10',
        title: '立库 CAD 场景建模与交接站台综合复核报告',
        summary: '检出 10 台不合规交接站台',
        sceneName: '大型立库',
        cadDrawingName: 'warehouse.dxf',
        metrics: {
          blockerCount: 1,
          warningCount: 0,
          passedCount: 4,
          handoffTotalCount: 10,
          handoffNonCompliantCount: 10,
          unresolvedEvidenceCount: 0,
          pendingManualCount: 4,
        },
        handoffStations: tenStations,
        nonCompliantHandoffEntityIds: tenStations.map((s) => s.entityId),
        checks: [],
        unresolvedEvidence: [],
        pendingManualVerifications: [],
      },
    }),
  );
  assert.match(largeCardHtml, /另有 2 台未关闭挡板的堆垛机交接站台/, '超出 8 台时必须明确提示剩余数量');
});

test('默认适配器在 CAD 设备提取与摆放预览中合并单次 listProjectAssets 快照并兼容外部覆写', async () => {
  const rawDxf = buildRealisticWarehouseDxf();
  const { scene: cadScene } = createSceneWithWarehouseCad(rawDxf);
  const cadEntityId = cadScene.entityIds[0];
  const parsedMap = {
    [cadEntityId]: cadMod.parseRawDxfForCadAgent(rawDxf),
  };
  const projectA = 'C:/Workspace/WarehouseProjA';
  const projectB = 'C:/Workspace/WarehouseProjB';
  const baseAssets = createWarehouseLibraryAssets();
  const managedAbsAssetA: AssetEntry = {
    ...baseAssets[1],
    id: 'asset_srm_abs_a',
    path: `${projectA}/Assets/Models/双立柱堆垛机/model.glb`,
    sourceUrl: 'editor-asset://local/C%3A%2FWorkspace%2FWarehouseProjA%2FAssets%2FModels%2Fsrm.glb',
  };
  const managedAbsAssetB: AssetEntry = {
    ...baseAssets[1],
    id: 'asset_srm_abs_b',
    path: `${projectB}/Assets/Models/双立柱堆垛机/model.glb`,
    sourceUrl: 'editor-asset://local/C%3A%2FWorkspace%2FWarehouseProjB%2FAssets%2FModels%2Fsrm.glb',
  };

  let activeProjectRoot = projectA;
  let activeAssets: AssetEntry[] = [managedAbsAssetB, managedAbsAssetA];
  let shouldThrow = false;
  let ipcCallCount = 0;

  const globalWithWindow = globalThis as unknown as {
    window?: {
      editorApi?: {
        listProjectAssets?: () => Promise<{
          projectRoot?: string;
          assets?: AssetEntry[];
          localAssets?: AssetEntry[];
        }>;
      };
    };
  };
  const prevWindowDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'window');

  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    writable: true,
    value: {
      editorApi: {
        listProjectAssets: async () => {
          ipcCallCount += 1;
          if (shouldThrow) {
            throw new Error('simulated IPC failure');
          }
          return {
            projectRoot: activeProjectRoot,
            assets: activeAssets,
            localAssets: [],
          };
        },
      },
    },
  });

  try {
    const history = historyMod.createCommandHistory();
    const defaultAdapter = registryMod.createDefaultEditorAgentHostAdapter();
    const baseSnapshot = () => ({
      scene: cadScene,
      history,
      sceneSessionId: 'sess_ipc_merge',
      runtimeMode: 'edit' as const,
      hierarchySelectionIds: [],
      sceneModelStatistics: null,
    });
    const hostAdapter: import('../../src/editor/agent/toolRegistry.ts').EditorAgentHostAdapter = {
      ...defaultAdapter,
      getSnapshot: baseSnapshot,
      loadCadParseResults: async () => parsedMap,
    };

    // 1. inspect_cad_equipment_features：单次调用只触发 1 次 listProjectAssets()
    ipcCallCount = 0;
    const inspectRes = await registryMod.invokeEditorAgentRendererTool(
      { invocationId: 'inv_ipc_1', toolName: 'inspect_cad_equipment_features', args: {} },
      hostAdapter,
    );
    assert.equal(inspectRes.ok, true);
    assert.equal(
      ipcCallCount,
      1,
      'inspect_cad_equipment_features 同次调用必须将资产列表与工程根合并为单次 listProjectAssets() IPC',
    );
    const inspectData = inspectRes.data as {
      groups: Array<{
        category: string;
        recommendedModels: Array<{ assetPath: string; matchScore: number }>;
      }>;
    };
    const srmInspectGroup = inspectData.groups.find((g) => g.category === 'stacker');
    assert.ok(srmInspectGroup, '应识别出堆垛机设备组');
    assert.equal(
      srmInspectGroup.recommendedModels[0]?.assetPath,
      managedAbsAssetA.path,
      '单次快照返回的 projectRoot=projectA 必须使 projectA 受控路径模型排在跨工程 projectB 模型之前',
    );

    // 2. 切换工程后再次调用 preview_cad_equipment_placement：不复用陈旧缓存且同样仅 1 次 IPC
    activeProjectRoot = projectB;
    ipcCallCount = 0;
    const previewRes = await registryMod.invokeEditorAgentRendererTool(
      { invocationId: 'inv_ipc_2', toolName: 'preview_cad_equipment_placement', args: {} },
      hostAdapter,
    );
    assert.equal(previewRes.ok, true);
    assert.equal(
      ipcCallCount,
      1,
      'preview_cad_equipment_placement 同次调用必须合并为单次 listProjectAssets() IPC',
    );
    const previewCard = previewRes.uiCards?.[0] as
      | import('../../electron/shared/editorAgent.ts').CadEquipmentPlacementPlanCardPayload
      | undefined;
    assert.ok(previewCard && previewCard.cardType === 'cad_equipment_placement_plan');
    const srmPreviewGroupB = previewCard.groups.find((g) => g.category === 'stacker');
    assert.ok(srmPreviewGroupB);
    assert.equal(
      srmPreviewGroupB.selectedAssetPath,
      managedAbsAssetB.path,
      '切换到 projectB 后必须读取最新快照，自动优先选中 projectB 内的受控模型而非旧工程 projectA',
    );

    // 3. recalculateCadEquipmentPlacementForCard：同样合并为单次 IPC
    ipcCallCount = 0;
    const recalcCard = await registryMod.recalculateCadEquipmentPlacementForCard({}, hostAdapter);
    assert.ok(recalcCard);
    assert.equal(
      ipcCallCount,
      1,
      'recalculateCadEquipmentPlacementForCard 同次调用也必须合并为单次 listProjectAssets() IPC',
    );

    // 4. 直接并发调用默认适配器的 loadLibraryAssets + loadProjectRoot 也必须共享单次 in-flight IPC
    ipcCallCount = 0;
    const [concurrentAssets, concurrentRoot] = await Promise.all([
      defaultAdapter.loadLibraryAssets!(),
      defaultAdapter.loadProjectRoot!(),
    ]);
    assert.equal(ipcCallCount, 1, '默认适配器并发单项读取必须复用单次 in-flight IPC');
    assert.equal(concurrentAssets.length, 2);
    assert.equal(concurrentRoot, projectB);

    // 5. 兼容外部测试局部覆写 loadLibraryAssets：不得被默认快照绕过
    activeProjectRoot = projectA;
    ipcCallCount = 0;
    let customAssetsCalls = 0;
    const overrideAssetsAdapter: import('../../src/editor/agent/toolRegistry.ts').EditorAgentHostAdapter =
      {
        ...hostAdapter,
        loadLibraryAssets: async () => {
          customAssetsCalls += 1;
          return [baseAssets[0]];
        },
      };
    const ovAssetsRes = await registryMod.invokeEditorAgentRendererTool(
      { invocationId: 'inv_ipc_3', toolName: 'inspect_cad_equipment_features', args: {} },
      overrideAssetsAdapter,
    );
    assert.equal(ovAssetsRes.ok, true);
    assert.equal(customAssetsCalls, 1, '外部覆写的 loadLibraryAssets 必须被调用');
    assert.equal(ipcCallCount, 1, '仅未覆写的 projectRoot 走默认快照 1 次 IPC');

    // 6. 兼容外部测试局部覆写 loadProjectRoot：不得被默认快照绕过
    ipcCallCount = 0;
    let customRootCalls = 0;
    const overrideRootAdapter: import('../../src/editor/agent/toolRegistry.ts').EditorAgentHostAdapter =
      {
        ...hostAdapter,
        loadProjectRoot: async () => {
          customRootCalls += 1;
          return projectB;
        },
      };
    const ovRootRes = await registryMod.invokeEditorAgentRendererTool(
      { invocationId: 'inv_ipc_4', toolName: 'preview_cad_equipment_placement', args: {} },
      overrideRootAdapter,
    );
    assert.equal(ovRootRes.ok, true);
    assert.equal(customRootCalls, 1, '外部覆写的 loadProjectRoot 必须被调用');
    assert.equal(ipcCallCount, 1, '仅未覆写的 libraryAssets 走默认快照 1 次 IPC');
    const ovRootCard = ovRootRes.uiCards?.[0] as
      | import('../../electron/shared/editorAgent.ts').CadEquipmentPlacementPlanCardPayload
      | undefined;
    assert.equal(
      ovRootCard?.groups.find((g) => g.category === 'stacker')?.selectedAssetPath,
      managedAbsAssetB.path,
      '覆写的 loadProjectRoot=projectB 返回值必须生效，覆盖默认快照里的 projectA',
    );

    // 7. 外部同时覆写 loadLibraryAssets 与 loadProjectRoot：0 次 listProjectAssets IPC
    ipcCallCount = 0;
    customAssetsCalls = 0;
    customRootCalls = 0;
    const overrideBothAdapter: import('../../src/editor/agent/toolRegistry.ts').EditorAgentHostAdapter =
      {
        ...hostAdapter,
        loadLibraryAssets: async () => {
          customAssetsCalls += 1;
          return baseAssets;
        },
        loadProjectRoot: async () => {
          customRootCalls += 1;
          return projectA;
        },
      };
    const ovBothRes = await registryMod.invokeEditorAgentRendererTool(
      { invocationId: 'inv_ipc_5', toolName: 'preview_cad_equipment_placement', args: {} },
      overrideBothAdapter,
    );
    assert.equal(ovBothRes.ok, true);
    assert.equal(customAssetsCalls, 1);
    assert.equal(customRootCalls, 1);
    assert.equal(ipcCallCount, 0, '同时覆写两个加载器时不得触发默认 listProjectAssets() IPC');

    // 8. 外部显式置空 loadLibraryAssets/loadProjectRoot 为 undefined：不得回退偷调默认快照
    ipcCallCount = 0;
    const clearedLoadersAdapter: import('../../src/editor/agent/toolRegistry.ts').EditorAgentHostAdapter =
      {
        ...hostAdapter,
        loadLibraryAssets: undefined,
        loadProjectRoot: undefined,
      };
    const clearedRes = await registryMod.invokeEditorAgentRendererTool(
      { invocationId: 'inv_ipc_6', toolName: 'inspect_cad_equipment_features', args: {} },
      clearedLoadersAdapter,
    );
    assert.equal(clearedRes.ok, true);
    assert.equal(ipcCallCount, 0, '显式置空加载器时不得绕过回退到默认 listProjectAssets()');

    // 9. snapshot 已同时提供 projectAssets 与 projectRoot：0 次 IPC
    ipcCallCount = 0;
    const preloadedAdapter: import('../../src/editor/agent/toolRegistry.ts').EditorAgentHostAdapter =
      {
        ...hostAdapter,
        getSnapshot: () => ({
          ...baseSnapshot(),
          projectAssets: baseAssets,
          projectRoot: projectA,
        }),
      };
    const preloadedRes = await registryMod.invokeEditorAgentRendererTool(
      { invocationId: 'inv_ipc_7', toolName: 'preview_cad_equipment_placement', args: {} },
      preloadedAdapter,
    );
    assert.equal(preloadedRes.ok, true);
    assert.equal(ipcCallCount, 0, 'snapshot 已有完整资产与工程根时不应触发任何 IPC');

    // 10. listProjectAssets 异常时安全降级且不锁死后续调用
    shouldThrow = true;
    ipcCallCount = 0;
    const failRes = await registryMod.invokeEditorAgentRendererTool(
      { invocationId: 'inv_ipc_8', toolName: 'inspect_cad_equipment_features', args: {} },
      hostAdapter,
    );
    assert.equal(failRes.ok, true, 'listProjectAssets 抛错时工具必须安全降级而非崩溃');
    assert.equal(ipcCallCount, 1);

    shouldThrow = false;
    activeAssets = [managedAbsAssetA];
    ipcCallCount = 0;
    const recoverRes = await registryMod.invokeEditorAgentRendererTool(
      { invocationId: 'inv_ipc_9', toolName: 'inspect_cad_equipment_features', args: {} },
      hostAdapter,
    );
    assert.equal(recoverRes.ok, true);
    assert.equal(ipcCallCount, 1, '异常恢复后下一次调用必须正常触发新的单次 IPC');

    // 11. 基于默认适配器覆写 loadProjectAssetsSnapshot：所有工具必须走覆写快照且 0 次默认 IPC
    activeProjectRoot = projectA;
    activeAssets = [managedAbsAssetA];
    ipcCallCount = 0;
    let customSnapshotCalls = 0;
    const overrideSnapshotAdapter: import('../../src/editor/agent/toolRegistry.ts').EditorAgentHostAdapter =
      {
        ...hostAdapter,
        loadProjectAssetsSnapshot: async () => {
          customSnapshotCalls += 1;
          return {
            projectRoot: projectB,
            assets: [managedAbsAssetA, managedAbsAssetB],
          };
        },
      };
    const ovSnapPreview = await registryMod.invokeEditorAgentRendererTool(
      { invocationId: 'inv_ipc_10', toolName: 'preview_cad_equipment_placement', args: {} },
      overrideSnapshotAdapter,
    );
    assert.equal(ovSnapPreview.ok, true);
    assert.equal(customSnapshotCalls, 1, '覆写的 loadProjectAssetsSnapshot 必须被调用 1 次');
    assert.equal(ipcCallCount, 0, '覆写 loadProjectAssetsSnapshot 时不得回退触发默认 IPC');
    const ovSnapCard = ovSnapPreview.uiCards?.[0] as
      | import('../../electron/shared/editorAgent.ts').CadEquipmentPlacementPlanCardPayload
      | undefined;
    assert.equal(
      ovSnapCard?.groups.find((g) => g.category === 'stacker')?.selectedAssetPath,
      managedAbsAssetB.path,
      '覆写 loadProjectAssetsSnapshot 返回的 projectRoot=projectB 必须生效',
    );

    customSnapshotCalls = 0;
    ipcCallCount = 0;
    const ovSnapAudit = await registryMod.invokeEditorAgentRendererTool(
      { invocationId: 'inv_ipc_11', toolName: 'audit_warehouse_cad_scene', args: {} },
      overrideSnapshotAdapter,
    );
    assert.equal(ovSnapAudit.ok, true);
    assert.equal(
      customSnapshotCalls,
      1,
      'audit_warehouse_cad_scene 也必须优先调用覆写的 loadProjectAssetsSnapshot',
    );
    assert.equal(ipcCallCount, 0, 'audit_warehouse_cad_scene 不得绕过覆写快照触发默认 IPC');

    customSnapshotCalls = 0;
    ipcCallCount = 0;
    const ovSnapEnv = await registryMod.invokeEditorAgentRendererTool(
      { invocationId: 'inv_ipc_12', toolName: 'generate_cad_environment_plan', args: {} },
      overrideSnapshotAdapter,
    );
    assert.equal(ovSnapEnv.ok, true);
    assert.equal(
      customSnapshotCalls,
      1,
      'generate_cad_environment_plan 必须支持覆写的 loadProjectAssetsSnapshot',
    );
    assert.equal(ipcCallCount, 0, 'generate_cad_environment_plan 不得绕过覆写快照触发默认 IPC');

    customSnapshotCalls = 0;
    ipcCallCount = 0;
    const ovSnapEnvCard = await registryMod.recalculateCadEnvironmentPlanForCard(
      {},
      overrideSnapshotAdapter,
    );
    assert.ok(ovSnapEnvCard);
    assert.equal(
      customSnapshotCalls,
      1,
      'recalculateCadEnvironmentPlanForCard 必须支持覆写的 loadProjectAssetsSnapshot',
    );
    assert.equal(ipcCallCount, 0);

    customSnapshotCalls = 0;
    ipcCallCount = 0;
    const ovSnapPublish = await registryMod.invokeEditorAgentRendererTool(
      { invocationId: 'inv_ipc_12b', toolName: 'audit_bake_and_publish_readiness', args: {} },
      overrideSnapshotAdapter,
    );
    assert.equal(ovSnapPublish.ok, true);
    assert.equal(
      customSnapshotCalls,
      1,
      'audit_bake_and_publish_readiness 必须优先调用覆写的 loadProjectAssetsSnapshot',
    );
    assert.equal(ipcCallCount, 0);

    customSnapshotCalls = 0;
    ipcCallCount = 0;
    const ovSnapTwin = await registryMod.invokeEditorAgentRendererTool(
      { invocationId: 'inv_ipc_12c', toolName: 'preview_twin_wiring_plan', args: {} },
      overrideSnapshotAdapter,
    );
    assert.equal(ovSnapTwin.invocationId, 'inv_ipc_12c');
    assert.equal(
      customSnapshotCalls,
      1,
      'preview_twin_wiring_plan 必须优先调用覆写的 loadProjectAssetsSnapshot',
    );
    assert.equal(ipcCallCount, 0);

    // 11b. 覆写 loadProjectAssetsSnapshot 的同时叠加更细粒度的 loadLibraryAssets 覆写：细粒度优先
    customSnapshotCalls = 0;
    customAssetsCalls = 0;
    ipcCallCount = 0;
    const hybridSnapAndAssetsAdapter: import('../../src/editor/agent/toolRegistry.ts').EditorAgentHostAdapter =
      {
        ...overrideSnapshotAdapter,
        loadLibraryAssets: async () => {
          customAssetsCalls += 1;
          return [managedAbsAssetB];
        },
      };
    const hybridRes = await registryMod.invokeEditorAgentRendererTool(
      { invocationId: 'inv_ipc_12d', toolName: 'preview_cad_equipment_placement', args: {} },
      hybridSnapAndAssetsAdapter,
    );
    assert.equal(hybridRes.ok, true);
    assert.equal(customAssetsCalls, 1, '细粒度自定义 loadLibraryAssets 必须优先于自定义快照资产');
    assert.equal(customSnapshotCalls, 1, '未单独覆写的 projectRoot 仍从自定义快照获取');
    assert.equal(ipcCallCount, 0);

    // 12. 显式置空 loadProjectRoot 时，audit_warehouse_cad_scene 与发布审计同样不得偷调默认快照 IPC
    ipcCallCount = 0;
    const clearedRootAudit = await registryMod.invokeEditorAgentRendererTool(
      { invocationId: 'inv_ipc_13', toolName: 'audit_warehouse_cad_scene', args: {} },
      clearedLoadersAdapter,
    );
    assert.equal(clearedRootAudit.ok, true);
    assert.equal(
      ipcCallCount,
      0,
      '显式置空 loadProjectRoot 后，audit_warehouse_cad_scene 不得回退偷调默认 listProjectAssets()',
    );

    ipcCallCount = 0;
    const clearedRootPublish = await registryMod.invokeEditorAgentRendererTool(
      { invocationId: 'inv_ipc_13b', toolName: 'audit_bake_and_publish_readiness', args: {} },
      clearedLoadersAdapter,
    );
    assert.equal(clearedRootPublish.ok, true);
    assert.equal(
      ipcCallCount,
      0,
      '显式置空 loadProjectRoot 后，audit_bake_and_publish_readiness 不得回退偷调默认 listProjectAssets()',
    );

    // 13. 极简自定义适配器仅提供 loadProjectAssetsSnapshot（未提供 loadLibraryAssets/loadProjectRoot）
    let minimalSnapCalls = 0;
    ipcCallCount = 0;
    const minimalSnapshotOnlyAdapter: import('../../src/editor/agent/toolRegistry.ts').EditorAgentHostAdapter =
      {
        getSnapshot: baseSnapshot,
        commitSceneAndHistory: () => {},
        loadCadParseResults: async () => parsedMap,
        loadProjectAssetsSnapshot: async () => {
          minimalSnapCalls += 1;
          return {
            projectRoot: projectB,
            assets: [managedAbsAssetB],
          };
        },
      };
    const minimalEnvRes = await registryMod.invokeEditorAgentRendererTool(
      { invocationId: 'inv_ipc_14', toolName: 'generate_cad_environment_plan', args: {} },
      minimalSnapshotOnlyAdapter,
    );
    assert.equal(minimalEnvRes.ok, true);
    assert.equal(
      minimalSnapCalls,
      1,
      '仅提供 loadProjectAssetsSnapshot 的极简适配器在 generate_cad_environment_plan 中必须生效',
    );
    assert.equal(ipcCallCount, 0);

    // 14. 并发调用默认适配器时返回独立数组拷贝防串扰，且 Windows 反斜杠/正斜杠重复路径自动去重
    const winSlashDupAsset: AssetEntry = {
      ...managedAbsAssetA,
      id: 'asset_srm_win_dup',
      path: `${projectA}\\Assets\\Models\\双立柱堆垛机\\model.glb`,
    };
    activeAssets = [managedAbsAssetA, winSlashDupAsset];
    ipcCallCount = 0;
    const [isolatedAssetsA, isolatedSnapB] = await Promise.all([
      defaultAdapter.loadLibraryAssets!(),
      defaultAdapter.loadProjectAssetsSnapshot!(),
    ]);
    assert.equal(ipcCallCount, 1, '并发读取默认适配器必须共享单次 in-flight IPC');
    assert.equal(
      isolatedAssetsA.length,
      1,
      '同路径正反斜杠差异（\\ 与 /）必须在快照合并时自动去重为 1 条资产',
    );
    assert.equal(isolatedSnapB.assets.length, 1);
    isolatedAssetsA.pop();
    assert.equal(
      isolatedSnapB.assets.length,
      1,
      '并发调用方原地修改返回数组时，不得污染另一并发调用方收到的 assets 拷贝',
    );

    // 15. 外部 spy 包装默认 loadLibraryAssets + loadProjectRoot 并回委派给默认适配器：双 spy 触发且底层仍 1 次 IPC
    ipcCallCount = 0;
    let spyAssetsCalls = 0;
    let spyRootCalls = 0;
    const spiedDefaultAdapter: import('../../src/editor/agent/toolRegistry.ts').EditorAgentHostAdapter =
      {
        ...hostAdapter,
        loadLibraryAssets: async () => {
          spyAssetsCalls += 1;
          return defaultAdapter.loadLibraryAssets!();
        },
        loadProjectRoot: async () => {
          spyRootCalls += 1;
          return defaultAdapter.loadProjectRoot!();
        },
      };
    const spiedRes = await registryMod.invokeEditorAgentRendererTool(
      { invocationId: 'inv_ipc_15', toolName: 'inspect_cad_equipment_features', args: {} },
      spiedDefaultAdapter,
    );
    assert.equal(spiedRes.ok, true);
    assert.equal(spyAssetsCalls, 1);
    assert.equal(spyRootCalls, 1);
    assert.equal(
      ipcCallCount,
      1,
      '外部 spy 包装并委派回默认适配器时，并发调用仍应共享单次底层 listProjectAssets() IPC',
    );
  } finally {
    if (prevWindowDescriptor) {
      Object.defineProperty(globalThis, 'window', prevWindowDescriptor);
    } else {
      delete globalWithWindow.window;
    }
  }
});
