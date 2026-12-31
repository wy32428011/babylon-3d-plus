import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import test, { after } from 'node:test';
import { pathToFileURL } from 'node:url';
import { build } from 'vite';
import { AgentConfirmationService } from '../../electron/editor-agent/agentConfirmationService.ts';
import { AgentKnowledgeBase } from '../../electron/editor-agent/agentKnowledgeBase.ts';
import { createAgentLicenseService } from '../../electron/editor-agent/agentLicenseService.ts';
import type { AgentSafeStorageCipher } from '../../electron/editor-agent/agentLicenseStore.ts';
import { AgentLicenseVerifier } from '../../electron/editor-agent/agentLicenseVerifier.ts';
import { AgentModelConfigStore } from '../../electron/editor-agent/agentModelConfigStore.ts';
import { AgentOrchestratorService } from '../../electron/editor-agent/agentOrchestratorService.ts';
import { COMPILED_BUILTIN_DOC_CHUNKS } from '../../electron/editor-agent/builtinDocsKnowledgeChunks.ts';
import { EditorMachineFingerprint } from '../../electron/license/editorMachineFingerprint.ts';
import {
  EDITOR_AGENT_FEATURES,
  EDITOR_AGENT_LICENSE_PRODUCT_CODE,
  EDITOR_AGENT_LICENSE_SCHEMA_VERSION,
  EDITOR_AGENT_LICENSE_TOKEN_PREFIX,
  type EditorAgentStreamEvent,
} from '../../electron/shared/editorAgent.ts';
import { normalizeGisPlatformProjectGeoOverview } from '../../electron/shared/gisPlatformLayerContract.ts';
import { GIS_GEOJSON_MAX_BYTES } from '../../electron/shared/sceneGisContract.ts';
import type { Entity } from '../../src/editor/model/Entity.ts';

const cacheBaseDir = path.join(process.cwd(), 'node_modules', '.cache');
await mkdir(cacheBaseDir, { recursive: true });
const temporaryDir = await mkdtemp(path.join(cacheBaseDir, 'gis-agent-integration-test-'));
after(() => rm(temporaryDir, { recursive: true, force: true }));

const ssrEntries = [
  'src/editor/agent/gis/sceneGisCopilotEngine.ts',
  'src/editor/agent/publish/publishReadinessAuditor.ts',
  'src/editor/agent/twin/twinWiringEngine.ts',
  'src/editor/agent/cinematics/cinematicsPatrolEngine.ts',
  'src/editor/agent/diagnostics/sceneOptimizationAdvisor.ts',
  'src/editor/agent/toolRegistry.ts',
  'src/editor/agent/ui/agentUiUtils.ts',
  'src/editor/agent/ui/EditorAgentKnowledgeDialog.tsx',
  'src/editor/model/SceneDocument.ts',
  'src/editor/model/sceneOpeningAnimation.ts',
  'src/editor/commands/CommandHistory.ts',
  'electron/ipc/gisAssetStore.ts',
];

const helperEntryPath = path.join(temporaryDir, 'entry.tsx');
await writeFile(
  helperEntryPath,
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
    ssr: helperEntryPath,
    outDir: path.join(temporaryDir, 'out'),
    minify: false,
    rollupOptions: { output: { entryFileNames: 'bundle.mjs' } },
  },
}).catch(async (error) => {
  await rm(temporaryDir, { recursive: true, force: true });
  throw error;
});

const bundle = (await import(
  pathToFileURL(path.join(temporaryDir, 'out', 'bundle.mjs')).href
)) as {
  mod0: typeof import('../../src/editor/agent/gis/sceneGisCopilotEngine.ts');
  mod1: typeof import('../../src/editor/agent/publish/publishReadinessAuditor.ts');
  mod2: typeof import('../../src/editor/agent/twin/twinWiringEngine.ts');
  mod3: typeof import('../../src/editor/agent/cinematics/cinematicsPatrolEngine.ts');
  mod4: typeof import('../../src/editor/agent/diagnostics/sceneOptimizationAdvisor.ts');
  mod5: typeof import('../../src/editor/agent/toolRegistry.ts');
  mod6: typeof import('../../src/editor/agent/ui/agentUiUtils.ts');
  mod7: typeof import('../../src/editor/agent/ui/EditorAgentKnowledgeDialog.tsx');
  mod8: typeof import('../../src/editor/model/SceneDocument.ts');
  mod9: typeof import('../../src/editor/model/sceneOpeningAnimation.ts');
  mod10: typeof import('../../src/editor/commands/CommandHistory.ts');
  mod11: typeof import('../../electron/ipc/gisAssetStore.ts');
};

const {
  mod0: gisCopilotMod,
  mod1: publishMod,
  mod2: twinWiringMod,
  mod3: cinematicsMod,
  mod4: sceneOptMod,
  mod5: registryMod,
  mod6: uiUtilsMod,
  mod8: sceneDocMod,
  mod9: openingMod,
  mod10: historyMod,
  mod11: gisAssetStoreMod,
} = bundle;

const TEST_MACHINE = 'CDP-MC-V1-1122334455667788';

function createMockCipher(): AgentSafeStorageCipher {
  const keyByte = 0x3c;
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

function createActivatedLicenseEnv(
  dir: string,
  overrides: { features?: string[]; quotas?: Record<string, number> | null } = {},
) {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const licenseService = createAgentLicenseService({
    userDataDir: dir,
    safeStorage: createMockCipher(),
    verifier: new AgentLicenseVerifier({ publicKey }),
    machineFingerprint: EditorMachineFingerprint.fixedForTest(TEST_MACHINE),
    clock: () => new Date('2026-06-21T06:00:00.000Z'),
    envLicenseFilePath: null,
    installDir: null,
  });
  const payload = {
    schemaVersion: EDITOR_AGENT_LICENSE_SCHEMA_VERSION,
    licenseId: `lic_gis_${Math.random().toString(36).slice(2, 8)}`,
    productCode: EDITOR_AGENT_LICENSE_PRODUCT_CODE,
    customerName: 'GIS智能体集成测试园区',
    edition: 'AGENT_ENTERPRISE',
    features: overrides.features ?? [...EDITOR_AGENT_FEATURES],
    quotas: overrides.quotas === undefined ? null : overrides.quotas,
    machineBindingMode: 'UNBOUND',
    machineCode: null,
    machineCodes: [],
    issuedAt: '2026-01-01T00:00:00.000Z',
    notBefore: '2026-01-01T00:00:00.000Z',
    expiresAt: '2028-01-01T00:00:00.000Z',
    remark: 'GIS智能体测试证',
  };
  const payloadSeg = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const signingInput = Buffer.from(`${EDITOR_AGENT_LICENSE_TOKEN_PREFIX}.${payloadSeg}`, 'ascii');
  const sigSeg = crypto.sign(null, signingInput, privateKey).toString('base64url');
  const activated = licenseService.activate(
    `${EDITOR_AGENT_LICENSE_TOKEN_PREFIX}.${payloadSeg}.${sigSeg}`,
  );
  assert.equal(activated.ok, true);
  return { licenseService };
}

function makeSimpleModelEntity(input: {
  id: string;
  name: string;
  assetCode: string;
  deviceType?: string;
  position?: { x: number; y: number; z: number };
}): Entity {
  return {
    id: input.id,
    name: input.name,
    isFolder: false,
    visible: true,
    locked: false,
    parentId: null,
    childrenIds: [],
    components: {
      transform: {
        position: input.position ?? { x: 0, y: 0, z: 0 },
        rotation: { x: 0, y: 0, z: 0 },
        scale: { x: 1, y: 1, z: 1 },
      },
      modelAsset: {
        sourcePath: 'Assets/Models/Truck/truck.glb',
        sourceUrl: 'editor-asset://local/Assets/Models/Truck/truck.glb',
        assetCode: input.assetCode,
        ...(input.deviceType ? { deviceType: input.deviceType } : {}),
        lengthUnit: 'm',
        unitScaleToMeters: 1,
      },
    },
  };
}

test('1. 知识编译与 gis_spatial 知识域：gis-integration.md 全章节零截胡归入 gis_spatial 且上限扩容至 10 节', async () => {
  const gisDocChunks = COMPILED_BUILTIN_DOC_CHUNKS.filter(
    (c) => c.sourceDoc === 'docs/gis-integration.md',
  );
  assert.ok(
    gisDocChunks.length >= 8 && gisDocChunks.length <= 10,
    `gis-integration.md 应编译出 8~10 节知识切片（实际 ${gisDocChunks.length}）`,
  );
  for (const chunk of gisDocChunks) {
    assert.equal(
      chunk.category,
      'gis_spatial',
      `章节 ${chunk.title} 不得被 /米制/ 误截胡为 cad_units（实际 ${chunk.category}）`,
    );
  }

  // 验证非 GIS 文档（如 domain-guides.md 中的 register）未被误吸为 gis_spatial
  const domainGuideGisLeak = COMPILED_BUILTIN_DOC_CHUNKS.filter(
    (c) => c.sourceDoc === 'docs/domain-guides.md' && c.category === 'gis_spatial',
  );
  assert.equal(domainGuideGisLeak.length, 0);

  const dir = await mkdtemp(path.join(temporaryDir, 'kb-gis-'));
  const { licenseService } = createActivatedLicenseEnv(dir);
  const kb = new AgentKnowledgeBase(licenseService, { userDataDir: dir });
  const searchRes = kb.search({
    query: 'WGS-84 GCJ-02 3D Tiles 离线瓦片 publishedUrl 电子围栏',
    category: 'gis_spatial',
    topK: 5,
  });
  assert.ok(searchRes.hits.length >= 2);
  assert.ok(searchRes.hits.every((h) => h.category === 'gis_spatial'));
  assert.ok(searchRes.hits.some((h) => h.chunkId === 'kb-gis-spatial-redlines'));

  const dialogSrc = await readFile(
    path.resolve('src/editor/agent/ui/EditorAgentKnowledgeDialog.tsx'),
    'utf8',
  );
  assert.match(dialogSrc, /value:\s*'gis_spatial'/);
});

test('2. 场景上下文零漂移契约与中台 projectGeo 安全解析契约', () => {
  const legacyScene = sceneDocMod.createEmptySceneDocument();
  legacyScene.name = '旧版纯室内无GIS场景';
  const legacyCtx = uiUtilsMod.buildEditorSceneContextSummary(legacyScene);
  assert.equal(
    Object.prototype.hasOwnProperty.call(legacyCtx, 'gisSummary'),
    false,
    '无 GIS 且无室外 GPS 实体的旧场景必须保持零 gisSummary 字段',
  );

  // 添加一台开启 geo-wgs84 的普通卡车（尚未配置 sceneSettings.gis）时也应暴露 gisSummary 提醒配准
  const truck = makeSimpleModelEntity({
    id: 'ent_truck_01',
    name: '外场重卡_01',
    assetCode: 'TRUCK-001',
  });
  truck.components.telemetryBinding = {
    enabled: true,
    sourceId: 'mqtt',
    deviceType: 'vehicle',
    expectedIntervalMs: 500,
    staleAfterMs: 5000,
    coordinateMode: 'geo-wgs84',
    geoGeofenceAlarmEnabled: true,
  };
  legacyScene.entities[truck.id] = truck;
  legacyScene.entityIds.push(truck.id);

  const gpsOnlyCtx = uiUtilsMod.buildEditorSceneContextSummary(legacyScene);
  assert.ok(gpsOnlyCtx.gisSummary);
  assert.equal(gpsOnlyCtx.gisSummary.enabled, false);
  assert.equal(gpsOnlyCtx.gisSummary.geoTelemetryEntityCount, 1);
  assert.equal(gpsOnlyCtx.gisSummary.geofenceEnabledEntityCount, 1);

  // 中台 POST /api/v1/gis/public/projects/overview 解析校验（严格保持雪花 Long ID 字符串）
  const parsedGeo = normalizeGisPlatformProjectGeoOverview(
    {
      code: 0,
      data: [
        {
          projectId: '1891234567890123456',
          projectName: '智鼎二期智慧物流园',
          longitude: 120.215678,
          latitude: 30.208912,
          altitudeMeters: 8.4,
          crs: 'GCJ-02',
          address: '浙江省杭州市滨江区',
        },
      ],
    },
    '1891234567890123456',
  );
  assert.deepEqual(parsedGeo, {
    projectId: '1891234567890123456',
    projectName: '智鼎二期智慧物流园',
    longitude: 120.215678,
    latitude: 30.208912,
    altitudeMeters: 8.4,
    crs: 'GCJ02',
    address: '浙江省杭州市滨江区',
  });

  // 未录入坐标（longitude: null）或失败信封静默返回 null
  assert.equal(
    normalizeGisPlatformProjectGeoOverview({
      code: 0,
      data: [{ projectId: '1891234567890123456', longitude: null, latitude: null }],
    }),
    null,
  );
  assert.equal(
    normalizeGisPlatformProjectGeoOverview({ code: 500, message: '服务暂不可用' }),
    null,
  );
});

test('3. sceneGisCopilotEngine：三级回退挖洞包围盒、中台图层+projectGeo装配、配额守卫与单步 Ctrl+Z 全回滚', async () => {
  // 3.1 验证三级回退挖洞/压平包围盒优先级：environment -> CAD -> 静态厂房主体
  const baseScene = sceneDocMod.createEmptySceneDocument();

  // 第 3 级：仅含静态厂房地坪模型
  const hall = makeSimpleModelEntity({
    id: 'ent_hall',
    name: '一号主厂房外壳',
    assetCode: 'HALL-01',
    position: { x: 10, y: 0, z: -5 },
  });
  baseScene.entities[hall.id] = hall;
  baseScene.entityIds.push(hall.id);

  const fpLevel3 = gisCopilotMod.resolveSceneGisFootprintBounds({
    scene: baseScene,
    modelTelemetry: {
      entities: {
        ent_hall: {
          worldBounds: {
            min: { x: -30, y: 0, z: -20 },
            max: { x: 50, y: 14, z: 30 },
            size: { x: 80, y: 14, z: 50 },
            center: { x: 10, y: 7, z: 5 },
          },
        },
      },
    },
  });
  assert.equal(fpLevel3.source, 'static_building_models');
  assert.equal(fpLevel3.minX, -30.5);
  assert.equal(fpLevel3.maxX, 50.5);

  // 第 2 级：加入 CAD 参考图后优先于普通静态模型
  baseScene.entities.ent_cad = {
    id: 'ent_cad',
    name: '总平图.dxf',
    isFolder: false,
    visible: true,
    locked: false,
    parentId: null,
    childrenIds: [],
    components: {
      transform: {
        position: { x: 0, y: 0, z: 0 },
        rotation: { x: 0, y: 0, z: 0 },
        scale: { x: 1, y: 1, z: 1 },
      },
      cadReference: {
        sourcePath: 'Assets/Cad/plan.dxf',
        sourceUrl: 'editor-asset://local/Assets/Cad/plan.dxf',
        sourceFileSizeBytes: 1024,
        importMode: 'exact',
        sourceUnitCode: 4,
        sourceUnitName: 'mm',
        unitDetection: 'insunits',
        unitScaleToMeters: 0.001,
        originMode: 'center',
        lineColor: '#38bdf8',
        opacity: 0.85,
        layerStats: [],
        bounds: {
          min: { x: -60, y: 0, z: -40 },
          max: { x: 60, y: 0, z: 40 },
          size: { x: 120, y: 0, z: 80 },
          center: { x: 0, y: 0, z: 0 },
        },
        polylineCount: 12,
        pointCount: 48,
      },
    },
  };
  baseScene.entityIds.push('ent_cad');

  const fpLevel2 = gisCopilotMod.resolveSceneGisFootprintBounds({ scene: baseScene });
  assert.equal(fpLevel2.source, 'cad_footprint');
  assert.equal(fpLevel2.minX, -60.5);
  assert.equal(fpLevel2.maxX, 60.5);

  // 第 1 级：提供 environmentBounds 时最高优先
  const fpLevel1 = gisCopilotMod.resolveSceneGisFootprintBounds({
    scene: baseScene,
    environmentBounds: {
      minimum: { x: -100, y: 0.2, z: -80 },
      maximum: { x: 100, y: 18, z: 80 },
    },
  });
  assert.equal(fpLevel1.source, 'environment_bounds');
  assert.equal(fpLevel1.groundYMeters, 0.2);
  assert.equal(fpLevel1.minX, -100.5);

  // 3.2 L0 + L1 + L2 完整闭环（含离线底图回填 publishedUrlTemplate、TMS {-y}、光墙提取、配额拦截、预览态只读保护、单步 Ctrl+Z 全回滚）
  const cleanLegacyScene = sceneDocMod.createEmptySceneDocument();
  cleanLegacyScene.name = '待实景配准旧场景';
  assert.equal(cleanLegacyScene.sceneSettings.gis, undefined);
  const originalAzimuth = cleanLegacyScene.sceneSettings.lighting?.main.azimuthDegrees;

  let currentScene = cleanLegacyScene;
  let currentHistory = historyMod.createCommandHistory();
  let currentMode: 'edit' | 'preview' = 'preview';

  const sampleFenceGeoJson = JSON.stringify({
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        properties: { name: '东区危险品围栏' },
        geometry: {
          type: 'Polygon',
          coordinates: [
            [
              [120.215, 30.208],
              [120.216, 30.208],
              [120.216, 30.209],
              [120.215, 30.209],
              [120.215, 30.208],
            ],
          ],
        },
      },
      {
        type: 'Feature',
        properties: { name: '西区装卸区围栏' },
        geometry: {
          type: 'Polygon',
          coordinates: [
            [
              [120.213, 30.208],
              [120.214, 30.208],
              [120.214, 30.209],
              [120.213, 30.209],
              [120.213, 30.208],
            ],
          ],
        },
      },
    ],
  });

  const adapter: import('../../src/editor/agent/toolRegistry.ts').EditorAgentHostAdapter = {
    getSnapshot: () => ({
      scene: currentScene,
      sceneSessionId: 'ss_gis_atomic',
      history: currentHistory,
      hierarchySelectionIds: [],
      runtimeMode: currentMode,
      environmentBounds: {
        minimum: { x: -45, y: 0, z: -30 },
        maximum: { x: 45, y: 12, z: 30 },
      },
    }),
    commitSceneAndHistory: ({ scene, history }) => {
      currentScene = scene;
      currentHistory = history;
    },
    loadPlatformGisCatalog: async () => ({
      baseUrl: 'http://127.0.0.1:8000',
      projectId: '1890000000000000099',
      projectGeo: {
        projectId: '1890000000000000099',
        projectName: '杭州钱塘智造基地',
        longitude: 120.2155,
        latitude: 30.2085,
        altitudeMeters: 6,
        crs: 'GCJ02',
      },
      layers: [
        {
          id: '19001',
          projectId: '1890000000000000099',
          name: '钱塘离线MBTiles影像',
          layerType: 'MBTILES',
          crs: 'GCJ02',
          minZoom: 12,
          maxZoom: 19,
          tileFormat: 'webp',
          tmsFlipY: true,
          publicUrl: '/api/v1/gis/layers/19001/tiles/{z}/{x}/{y}.webp',
        },
        {
          id: '19002',
          projectId: '1890000000000000099',
          name: '钱塘园区倾斜摄影3DTiles',
          layerType: 'TILESET_3D',
          crs: 'WGS84',
          minZoom: null,
          maxZoom: null,
          tileFormat: null,
          tmsFlipY: false,
          publicUrl: '/api/v1/gis/layers/19002/3dtiles/tileset.json',
        },
      ],
    }),
  };

  // L0 只读盘点
  const inspectRes = await registryMod.invokeEditorAgentRendererTool(
    {
      invocationId: 'inv_gis_l0',
      sessionId: 'ses_gis',
      toolName: 'inspect_scene_gis_and_platform_layers',
      args: {},
    },
    adapter,
  );
  assert.equal(inspectRes.ok, true);

  // L1 预览方案生成
  const previewRes = await registryMod.invokeEditorAgentRendererTool(
    {
      invocationId: 'inv_gis_l1',
      sessionId: 'ses_gis',
      toolName: 'preview_scene_gis_setup_plan',
      args: {
        inlineGeoJson: sampleFenceGeoJson,
        extractFencesFromGeoJson: true,
        solarDateTimeIso: '2026-06-21T06:00:00.000Z',
        pointsToConvert: [{ label: '园区南门', longitude: 120.2155, latitude: 30.2085, crs: 'GCJ02' }],
      },
    },
    adapter,
  );
  assert.equal(previewRes.ok, true);
  assert.equal(previewRes.uiCards?.[0]?.cardType, 'gis_setup_preview');
  assert.ok(previewRes.pendingConfirmation);
  assert.equal(previewRes.pendingConfirmation.entityImpactCount, 2);

  // 校验 maxEntitiesPerConfirm 配额拦截（如配额限制单次最多 1 个实体，提取 2 个光墙围栏时应被拦截）
  const quotaDir = await mkdtemp(path.join(temporaryDir, 'quota-gis-'));
  const { licenseService: strictQuotaLic } = createActivatedLicenseEnv(quotaDir, {
    quotas: { maxEntitiesPerConfirm: 1 },
  });
  const strictConfirmSvc = new AgentConfirmationService({ licenseService: strictQuotaLic });
  strictConfirmSvc.registerToolRequiredFeatures('apply_scene_gis_setup_plan', [
    'agent.tools.write',
    'agent.twin.wiring',
  ]);
  const quotaDenied = strictConfirmSvc.issue({
    sessionId: 'ses_gis',
    ...previewRes.pendingConfirmation,
  });
  assert.equal(quotaDenied.ok, false);
  assert.match(quotaDenied.errorMessage ?? '', /EDITOR_AGENT_LICENSE_QUOTA_EXCEEDED/);

  // 正常配额下签发一次性 confirmToken
  const okDir = await mkdtemp(path.join(temporaryDir, 'ok-gis-'));
  const { licenseService } = createActivatedLicenseEnv(okDir, {
    quotas: { maxEntitiesPerConfirm: 10 },
  });
  const confirmSvc = new AgentConfirmationService({ licenseService });
  confirmSvc.registerToolRequiredFeatures('apply_scene_gis_setup_plan', [
    'agent.tools.write',
    'agent.twin.wiring',
  ]);
  const issued = confirmSvc.issue({
    sessionId: 'ses_gis',
    ...previewRes.pendingConfirmation,
  });
  assert.equal(issued.ok, true);
  assert.ok(issued.card);

  // 当前处于 preview 运行预览模式：precheck 必须拦截且绝不消耗 confirmToken！
  const precheckInPreview = registryMod.precheckConfirmedEditorAgentL2Tool(
    {
      confirmationId: issued.card.confirmationId,
      toolName: issued.card.toolName,
      sceneSessionId: 'ss_gis_atomic',
    },
    adapter,
  );
  assert.equal(precheckInPreview.ok, false);

  // 切回 edit 编辑态，核销一次性 confirmToken 并执行 L2 写入
  currentMode = 'edit';
  const precheckInEdit = registryMod.precheckConfirmedEditorAgentL2Tool(
    {
      confirmationId: issued.card.confirmationId,
      toolName: issued.card.toolName,
      sceneSessionId: 'ss_gis_atomic',
    },
    adapter,
  );
  assert.equal(precheckInEdit.ok, true);

  const consumed = confirmSvc.consume(issued.card.confirmToken);
  assert.equal(consumed.ok, true);
  assert.ok(consumed.frozenArgs);

  // 重放同一 confirmToken 必须拒绝
  const replay = confirmSvc.consume(issued.card.confirmToken);
  assert.equal(replay.ok, false);

  const execOutcome = await registryMod.executeConfirmedEditorAgentL2Tool(
    {
      toolName: 'apply_scene_gis_setup_plan',
      frozenArgs: consumed.frozenArgs,
      confirmationId: issued.card.confirmationId,
    },
    adapter,
  );
  assert.equal(execOutcome.ok, true);
  assert.equal(execOutcome.undoAvailable, true);
  assert.equal(execOutcome.affectedEntityIds?.length, 2);

  // 验证单条复合原子 Command：锚点、TMS {-y} 底图、3D Tiles 压平、挖洞、太阳角、2 个光墙实体一次到位，且撤销栈仅 1 步！
  assert.equal(currentHistory.undoStack.length, 1);
  assert.equal(currentScene.sceneSettings.gis?.enabled, true);
  assert.equal(currentScene.sceneSettings.gis?.anchor.longitude, 120.2155);
  assert.equal(currentScene.sceneSettings.gis?.anchor.crs, 'GCJ02');
  assert.equal(
    currentScene.sceneSettings.gis?.basemap.urlTemplate,
    '/api/v1/gis/layers/19001/tiles/{z}/{x}/{-y}.webp',
    'tmsFlipY=true 必须自动将 {y} 转为 {-y}',
  );
  assert.equal(currentScene.sceneSettings.gis?.basemap.cutoutPolygons?.length, 1);
  assert.equal(currentScene.sceneSettings.gis?.tilesetLayers.length, 1);
  assert.equal(currentScene.sceneSettings.gis?.tilesetLayers[0].flattenPolygons?.length, 1);
  assert.equal(currentScene.entityIds.length, 2);
  const createdIds = [...currentScene.entityIds];

  // 一次 Ctrl+Z（undoCommand）完整回滚：旧场景恢复 gis === undefined 零残留、主光角度还原、光墙实体全清
  const undone = historyMod.undoCommand(currentScene, currentHistory);
  assert.equal(undone.scene.sceneSettings.gis, undefined);
  assert.equal(Object.prototype.hasOwnProperty.call(undone.scene.sceneSettings, 'gis'), false);
  assert.equal(undone.scene.sceneSettings.lighting?.main.azimuthDegrees, originalAzimuth);
  assert.equal(undone.scene.entityIds.length, 0);

  // 一次 Ctrl+Y（redoCommand）确定性重做：光墙实体 ID 与首次完全一致不漂移
  const redone = historyMod.redoCommand(undone.scene, undone.history);
  assert.equal(redone.scene.sceneSettings.gis?.enabled, true);
  assert.deepEqual(redone.scene.entityIds, createdIds);

  // 3.3 本地离线底图与本地 3D Tiles 从中台托管图层自动回填 publishedUrlTemplate / publishedUrl
  const offlineLocalScene = sceneDocMod.createEmptySceneDocument();
  offlineLocalScene.sceneSettings.gis = {
    version: 1,
    enabled: true,
    anchor: {
      longitude: 120.2155,
      latitude: 30.2085,
      altitudeMeters: 6,
      northYawDegrees: 0,
      crs: 'GCJ02',
    },
    basemap: {
      visible: true,
      providerKind: 'offline-local-xyz',
      urlTemplate: '',
      localRootUrl: 'editor-asset://local/D:/OfflineTiles',
      crs: 'GCJ02',
      minZoom: 12,
      maxZoom: 18,
      tileSize: 256,
      elevationOffsetMeters: -0.05,
      opacity: 1,
      radiusMeters: 5000,
      fadeEdgeRatio: 0.25,
    },
    tilesetLayers: [
      {
        id: 'local_ts_1',
        name: '钱塘园区倾斜摄影3DTiles',
        visible: true,
        sourceKind: 'local-file',
        url: 'editor-asset://local/D:/Oblique/tileset.json',
        sourceUpAxis: 'z-up',
        geoAlignMode: 'auto-anchor',
        offsetMeters: { x: 0, y: 0, z: 0 },
        yawDegrees: 0,
        scale: 1,
        maxScreenSpaceError: 16,
        maxCacheMiB: 256,
      },
    ],
    vectorLayers: [],
  };
  const backfilledPreview = gisCopilotMod.previewSceneGisSetupPlan({
    scene: offlineLocalScene,
    platformCatalog: await adapter.loadPlatformGisCatalog!(),
  });
  assert.equal(
    backfilledPreview.frozenPlan?.nextGisConfig.basemap.providerKind,
    'offline-local-xyz',
    '回填 publishedUrlTemplate 时应保留桌面本地离线目录极速预览模式',
  );
  assert.equal(
    backfilledPreview.frozenPlan?.nextGisConfig.basemap.publishedUrlTemplate,
    '/api/v1/gis/layers/19001/tiles/{z}/{x}/{-y}.webp',
  );
  assert.equal(
    backfilledPreview.frozenPlan?.nextGisConfig.tilesetLayers[0].publishedUrl,
    '/api/v1/gis/layers/19002/3dtiles/tileset.json',
  );
});

test('4. 四大既有引擎升级与 4 项存量冲突修复（烘焙黑残影拦截、gis_publish 守门、批量室外 GPS、gis-fly-in 开场、4000m 豁免与瓦片预算收敛）', () => {
  // 4.1 publishReadinessAuditor：室外 GPS 普通车辆误标 static 烘焙黑影拦截 + gis_publish 全项守门 + URL 凭据脱敏
  const pubScene = sceneDocMod.createEmptySceneDocument();
  const gpsTruck = makeSimpleModelEntity({
    id: 'truck_static_bug',
    name: '园区重卡_01',
    assetCode: 'TRUCK_01',
  });
  gpsTruck.components.lighting = { mobility: 'static' };
  gpsTruck.components.telemetryBinding = {
    enabled: true,
    sourceId: 'mqtt',
    deviceType: 'generic_vehicle',
    expectedIntervalMs: 500,
    staleAfterMs: 5000,
    coordinateMode: 'geo-wgs84',
    geoGeofenceAlarmEnabled: true,
  };
  pubScene.entities[gpsTruck.id] = gpsTruck;
  pubScene.entityIds.push(gpsTruck.id);

  // 情况 A：有 GPS 车辆但尚未开启场景 GIS -> 必须检出烘焙 static 错标阻断 + gis_publish 未启用 GIS 阻断
  const auditWithoutGis = publishMod.auditBakeAndPublishReadiness({ scene: pubScene });
  assert.ok(auditWithoutGis.dynamicMisclassifiedAsStaticIds.includes('truck_static_bug'));
  const gisCheckNoGis = auditWithoutGis.card.checks.find((c) => c.domain === 'gis_publish');
  assert.equal(gisCheckNoGis?.status, 'blocker');
  assert.match(gisCheckNoGis?.detail ?? '', /尚未启用场景级 GIS/);

  // 情况 B：开启 GIS，测试内嵌 user:pass@ 阻断与一键脱敏、超 16MiB 本地 GeoJSON 阻断
  pubScene.sceneSettings.gis = {
    version: 1,
    enabled: true,
    anchor: {
      longitude: 121.4737,
      latitude: 31.2304,
      altitudeMeters: 0,
      northYawDegrees: 0,
      crs: 'WGS84',
    },
    basemap: {
      visible: true,
      providerKind: 'online-xyz',
      urlTemplate: 'https://gisuser:secret123@tiles.example.com/{z}/{x}/{y}.png',
      crs: 'WGS84',
      minZoom: 1,
      maxZoom: 18,
      tileSize: 256,
      elevationOffsetMeters: -0.05,
      opacity: 1,
      radiusMeters: 5000,
      fadeEdgeRatio: 0.25,
    },
    tilesetLayers: [],
    vectorLayers: [
      {
        id: 'vec_huge',
        name: '超大园区路网',
        visible: true,
        sourceKind: 'local-file',
        sourceUrl: 'editor-asset://local/Assets/Gis/Import-1/huge.geojson',
        crs: 'WGS84',
        elevationOffsetMeters: 0,
        style: {
          pointColor: '#38bdf8',
          pointSizeMeters: 2,
          showPointLabel: false,
          lineColor: '#22d3ee',
          lineWidthMeters: 1.5,
          lineElevationMeters: 0.1,
          polygonMode: 'flat',
          polygonColor: '#3b82f6',
          polygonOpacity: 0.5,
          defaultExtrudeHeightMeters: 8,
        },
      },
    ],
  };

  const auditCredAndHuge = publishMod.auditBakeAndPublishReadiness({
    scene: pubScene,
    localGeoJsonFileStats: {
      'editor-asset://local/Assets/Gis/Import-1/huge.geojson': {
        exists: true,
        sizeBytes: GIS_GEOJSON_MAX_BYTES + 1024,
      },
    },
  });
  assert.ok(auditCredAndHuge.credentialLeakTargets.includes('scene:gis.basemap.urlTemplate'));
  assert.equal(
    auditCredAndHuge.card.checks.find((c) => c.domain === 'gis_publish')?.status,
    'blocker',
  );

  // 执行一键修复（修复 static -> dynamic + 剥离 GIS URL 明文账号密码）并验证单步 Ctrl+Z
  const fixApplied = publishMod.applyBakeAndPublishFixes(pubScene, historyMod.createCommandHistory(), {
    fixKind: 'fix_all_publish_blockers',
  });
  assert.equal(fixApplied.ok, true);
  assert.equal(
    fixApplied.scene.entities.truck_static_bug.components.lighting?.mobility,
    'dynamic',
  );
  assert.equal(
    fixApplied.scene.sceneSettings.gis?.basemap.urlTemplate,
    'https://tiles.example.com/{z}/{x}/{y}.png',
  );
  const undonePubFix = historyMod.undoCommand(fixApplied.scene, fixApplied.history);
  assert.equal(
    undonePubFix.scene.entities.truck_static_bug.components.lighting?.mobility,
    'static',
  );
  assert.match(
    undonePubFix.scene.sceneSettings.gis?.basemap.urlTemplate ?? '',
    /gisuser:secret123@/,
  );

  // 情况 C：离线瓦片缺 publishedUrlTemplate、天地图占位符、开围栏告警但无可见围栏面 -> warn
  const warnScene = structuredClone(fixApplied.scene);
  warnScene.sceneSettings.gis!.basemap.providerKind = 'offline-local-xyz';
  warnScene.sceneSettings.gis!.basemap.localRootUrl = 'editor-asset://local/D:/Tiles';
  warnScene.sceneSettings.gis!.basemap.publishedUrlTemplate = undefined;
  warnScene.sceneSettings.gis!.basemap.urlTemplate =
    'https://t0.tianditu.gov.cn/img_w/wmts?tk=YOUR_TIANDITU_TOKEN';
  warnScene.sceneSettings.gis!.vectorLayers = [];
  const auditWarn = publishMod.auditBakeAndPublishReadiness({ scene: warnScene });
  const gisWarnChk = auditWarn.card.checks.find((c) => c.domain === 'gis_publish');
  assert.equal(gisWarnChk?.status, 'warn');
  assert.match(gisWarnChk?.detail ?? '', /publishedUrlTemplate/);
  assert.match(gisWarnChk?.detail ?? '', /YOUR_TIANDITU_TOKEN/);
  assert.match(gisWarnChk?.detail ?? '', /电子围栏告警/);

  // 4.2 twinWiringEngine：批量为普通室外车辆与产生器配置 GPS 遥测及电子围栏 + 单步 Ctrl+Z
  const wiringScene = sceneDocMod.createEmptySceneDocument();
  const forklift = makeSimpleModelEntity({
    id: 'ent_forklift_out',
    name: '外场平衡重叉车',
    assetCode: 'FK-01',
  });
  wiringScene.entities[forklift.id] = forklift;
  wiringScene.entityIds.push(forklift.id);
  wiringScene.entities.spawner_truck = {
    id: 'spawner_truck',
    name: '园区干线卡车产生器',
    isFolder: false,
    visible: true,
    locked: false,
    parentId: null,
    childrenIds: [],
    components: {
      transform: {
        position: { x: 0, y: 0, z: 0 },
        rotation: { x: 0, y: 0, z: 0 },
        scale: { x: 1, y: 1, z: 1 },
      },
      deviceSpawner: {
        spawnerCode: 'SP-TRUCK',
        templateEntityId: forklift.id,
        timeoutSeconds: 30,
        templateRules: [],
      },
    },
  };
  wiringScene.entityIds.push('spawner_truck');

  const wiringPreview = twinWiringMod.previewTwinWiringPlan({
    scene: wiringScene,
    enableAlarmManager: false,
    bindScreenClickEvents: false,
    gpsCoordinateMode: 'geo-gcj02',
    gpsFields: { longitude: 'gpsLng', latitude: 'gpsLat', heading: 'courseDeg' },
    gpsModelForwardAxis: 'z',
    enableGpsTrack: true,
    enableGeofenceAlarm: true,
    promptHint: '为外场叉车和卡车产生器批量配置北斗 GCJ02 经纬度遥测与电子围栏告警',
  });
  assert.equal(wiringPreview.card.valid, true);
  assert.ok(wiringPreview.card.warnings.some((w) => w.includes('GPS 轨迹一键试跑器')));

  const wiringApplied = twinWiringMod.applyTwinWiringPlan(
    wiringScene,
    historyMod.createCommandHistory(),
    wiringPreview.frozenPlan,
  );
  assert.equal(wiringApplied.ok, true);
  assert.equal(
    wiringApplied.scene.entities.ent_forklift_out.components.telemetryBinding?.coordinateMode,
    'geo-gcj02',
  );
  assert.equal(
    wiringApplied.scene.entities.ent_forklift_out.components.telemetryBinding?.geoFields?.longitude,
    'gpsLng',
  );
  assert.equal(
    wiringApplied.scene.entities.ent_forklift_out.components.telemetryBinding
      ?.geoGeofenceAlarmEnabled,
    true,
  );
  assert.equal(
    wiringApplied.scene.entities.spawner_truck.components.deviceSpawner?.coordinateMode,
    'geo-gcj02',
  );
  const wiringUndone = historyMod.undoCommand(wiringApplied.scene, wiringApplied.history);
  assert.equal(
    wiringUndone.scene.entities.ent_forklift_out.components.telemetryBinding,
    undefined,
  );
  assert.equal(
    wiringUndone.scene.entities.spawner_truck.components.deviceSpawner?.coordinateMode,
    undefined,
  );

  // 4.3 cinematicsPatrolEngine：无 package 场景开启地理开场直接生成可运行的 template: 'gis-fly-in'
  const cineScene = sceneDocMod.createEmptySceneDocument();
  cineScene.name = '华东智慧港';
  cineScene.sceneSettings.gis = {
    ...pubScene.sceneSettings.gis!,
    anchor: {
      longitude: 121.8,
      latitude: 30.9,
      altitudeMeters: 3,
      northYawDegrees: 0,
      crs: 'GCJ02',
    },
  };
  const cinePreview = cinematicsMod.previewCinematicsAndPatrolPlan({
    scene: cineScene,
    enableOpeningAnimation: true,
    promptHint: '生成自动巡检并开启地球飞入地理飞行下钻开场动画',
  });
  assert.equal(cinePreview.frozenPlan.nextOpeningAnimation?.template, 'gis-fly-in');
  assert.equal(cinePreview.frozenPlan.nextOpeningAnimation?.gisFlyIn?.crs, 'GCJ02');
  const runnableOpening = openingMod.resolveRunnableOpeningSettings(
    cinePreview.frozenPlan.nextOpeningAnimation,
  );
  assert.equal(
    runnableOpening.enabled,
    true,
    '无 .zip 包场景生成的 gis-fly-in 开场必须 100% 可直接播放，绝不落入被禁用的 reference-huishan',
  );

  // 4.4 sceneOptimizationAdvisor：GPS 动态实体计入、启用 GIS 豁免 4000m 视距误报、瓦片流式预算收敛
  const optScene = sceneDocMod.createEmptySceneDocument();
  optScene.sceneSettings.camera.viewDistance = 12_000;
  optScene.entities.gps_van = wiringApplied.scene.entities.ent_forklift_out;
  optScene.entityIds.push('gps_van');
  optScene.sceneSettings.gis = {
    ...pubScene.sceneSettings.gis!,
    basemap: {
      ...pubScene.sceneSettings.gis!.basemap,
      radiusMeters: 28_000,
    },
    tilesetLayers: [
      {
        id: 'ts_heavy',
        name: '高精度厂区倾斜摄影',
        visible: true,
        sourceKind: 'url',
        url: 'https://example.com/tileset.json',
        sourceUpAxis: 'z-up',
        geoAlignMode: 'auto-anchor',
        offsetMeters: { x: 0, y: 0, z: 0 },
        yawDegrees: 0,
        scale: 1,
        maxScreenSpaceError: 4,
        maxCacheMiB: 1024,
      },
    ],
    vectorLayers: [],
  };

  const optAudit = sceneOptMod.auditSceneOptimization({
    scene: optScene,
    runtimeTelemetry: {
      fps: 48,
      drawCalls: 420,
      gis: {
        enabled: true,
        basemap: { visible: true, cachedBytes: 40 * 1024 * 1024, failedTileCount: 5 },
        tilesets: {
          layerCount: 1,
          visibleLayerCount: 1,
          cachedBytes: 960 * 1024 * 1024,
          failedTileCount: 3,
        },
      },
    },
  });
  assert.equal(optAudit.card.metrics.dynamicEntities, 1, '室外 GPS 实体必须计入 dynamicEntities');
  assert.equal(
    optAudit.card.findings.some((f) => f.id === 'postprocess_and_clip_plane'),
    false,
    'gis.enabled === true 时必须豁免室内 4000m/10000m viewDistance 裁剪误报',
  );
  assert.ok(optAudit.card.findings.some((f) => f.id === 'gis_streaming_budget_overrun'));
  assert.ok(optAudit.card.findings.some((f) => f.id === 'gis_failed_tiles_accumulation'));
  assert.ok(
    optAudit.card.inEditorActions.some(
      (a) => a.args.actionKind === 'tune_gis_streaming_budget',
    ),
  );

  const tunedGis = sceneOptMod.applySceneOptimizationAction(
    optScene,
    historyMod.createCommandHistory(),
    {
      actionKind: 'tune_gis_streaming_budget',
      targetMaxScreenSpaceError: 16,
      targetMaxCacheMiB: 384,
      targetBasemapRadiusMeters: 15_000,
    },
  );
  assert.equal(tunedGis.preview.valid, true);
  assert.equal(tunedGis.scene.sceneSettings.gis?.tilesetLayers[0].maxScreenSpaceError, 16);
  assert.equal(tunedGis.scene.sceneSettings.gis?.tilesetLayers[0].maxCacheMiB, 384);
  assert.equal(tunedGis.scene.sceneSettings.gis?.basemap.radiusMeters, 15_000);
  const undoneTune = historyMod.undoCommand(tunedGis.scene, tunedGis.history);
  assert.equal(undoneTune.scene.sceneSettings.gis?.tilesetLayers[0].maxScreenSpaceError, 4);
  assert.equal(undoneTune.scene.sceneSettings.gis?.basemap.radiusMeters, 28_000);
});

test('5. AgentOrchestratorService 双进程编排：GIS 意图域裁剪与离线确定性对话回退自动签发 L2 确认卡', async () => {
  const dir = await mkdtemp(path.join(temporaryDir, 'orch-gis-'));
  const { licenseService } = createActivatedLicenseEnv(dir);
  const modelConfigStore = new AgentModelConfigStore({
    userDataDir: dir,
    safeStorage: createMockCipher(),
  });
  const knowledgeBase = new AgentKnowledgeBase(licenseService, {
    userDataDir: dir,
    modelConfigStore,
  });
  const confirmationService = new AgentConfirmationService({ licenseService });

  const events: EditorAgentStreamEvent[] = [];
  let doneResolve: (() => void) | null = null;
  const waitDone = () =>
    new Promise<void>((resolve) => {
      doneResolve = resolve;
    });

  const scene = sceneDocMod.createEmptySceneDocument();
  const adapter: import('../../src/editor/agent/toolRegistry.ts').EditorAgentHostAdapter = {
    getSnapshot: () => ({
      scene,
      sceneSessionId: 'ss_orch_gis',
      history: historyMod.createCommandHistory(),
      hierarchySelectionIds: [],
      runtimeMode: 'edit',
      environmentBounds: {
        minimum: { x: -20, y: 0, z: -15 },
        maximum: { x: 20, y: 8, z: 15 },
      },
    }),
    commitSceneAndHistory: () => undefined,
    loadPlatformGisCatalog: async () => ({
      baseUrl: 'http://127.0.0.1:8000',
      projectId: '188999',
      layers: [],
      projectGeo: {
        projectId: '188999',
        projectName: '离线回退测试园区',
        longitude: 114.0579,
        latitude: 22.5431,
        altitudeMeters: 15,
        crs: 'WGS84',
      },
    }),
  };

  const orchestrator = new AgentOrchestratorService({
    userDataDir: dir,
    licenseService,
    modelConfigStore,
    knowledgeBase,
    confirmationService,
    onStreamEvent: (evt) => {
      events.push(evt);
      if (evt.type === 'done' || evt.type === 'error') {
        doneResolve?.();
      }
    },
    dispatchRendererToolInvoke: (req) => {
      void registryMod.invokeEditorAgentRendererTool(req, adapter).then((res) => {
        orchestrator.handleRendererToolResponse(res);
      });
      return true;
    },
  });

  orchestrator.registerRendererTools([...registryMod.EDITOR_AGENT_RENDERER_TOOL_DEFINITIONS]);

  // 验证动态工具裁剪：GIS 指令优先暴露 GIS L0/L1 工具且严禁暴露 L2 写工具给外部 LLM
  const exposedForGis = orchestrator.getLlmExposedTools(
    '帮我配准当前园区的 GIS 地理锚点、加载倾斜摄影 3D Tiles 并按厂房地基自动挖洞',
  );
  assert.ok(exposedForGis.some((t) => t.name === 'inspect_scene_gis_and_platform_layers'));
  assert.ok(exposedForGis.some((t) => t.name === 'preview_scene_gis_setup_plan'));
  assert.equal(
    exposedForGis.some((t) => t.riskTier === 'L2'),
    false,
    '严禁向外部大模型暴露任何 L2 直接写工具',
  );

  // 验证未配置外部 LLM 网关时的本地离线确定性对话回退：直接产出 gis_setup_preview 卡片 + 绑定 confirmToken 的 action_confirmation 卡片
  const donePromise = waitDone();
  const sendRes = orchestrator.sendChatStream({
    prompt: '请配准场景 GIS 实景底图、同步中台锚点并按厂房地基挖洞与计算真实太阳角',
    sceneContext: uiUtilsMod.buildEditorSceneContextSummary(scene, [], {
      sceneSessionId: 'ss_orch_gis',
      runtimeMode: 'edit',
    }),
  });
  assert.equal(sendRes.ok, true);
  await donePromise;

  const sessionDetail = orchestrator.getSession(sendRes.sessionId);
  const lastAssistant = sessionDetail?.messages.at(-1);
  assert.ok(lastAssistant?.uiCards);
  const gisPreviewCard = lastAssistant.uiCards.find((c) => c.cardType === 'gis_setup_preview');
  const confirmCard = lastAssistant.uiCards.find((c) => c.cardType === 'action_confirmation');
  assert.ok(gisPreviewCard && gisPreviewCard.cardType === 'gis_setup_preview');
  assert.ok(confirmCard && confirmCard.cardType === 'action_confirmation');
  assert.equal(gisPreviewCard.confirmToken, confirmCard.confirmToken);
  assert.equal(gisPreviewCard.anchor.longitude, 114.0579);

  orchestrator.dispose();
});

test('6. 离线确定性路由防截胡 + 生产默认宿主异步拉取 url/local-file GeoJSON 提取光墙 + 本地 GeoJSON 缺失/超限发布审计', async () => {
  // 6.1 离线确定性路由矩阵：验证手册原句含“墙”不被 CAD 截胡、GIS+GPS 产生器不冲突、独立 Cycles 烘焙排查直达守门员、兜底文案含 GIS 实景配准
  const dir = await mkdtemp(path.join(temporaryDir, 'orch-routing-'));
  const { licenseService } = createActivatedLicenseEnv(dir);
  const modelConfigStore = new AgentModelConfigStore({
    userDataDir: dir,
    safeStorage: createMockCipher(),
  });
  const knowledgeBase = new AgentKnowledgeBase(licenseService, {
    userDataDir: dir,
    modelConfigStore,
  });
  const confirmationService = new AgentConfirmationService({ licenseService });

  const invokedTools: string[] = [];
  let doneResolve: (() => void) | null = null;
  const waitTurnDone = () =>
    new Promise<void>((resolve) => {
      doneResolve = resolve;
    });

  const orchestrator = new AgentOrchestratorService({
    userDataDir: dir,
    licenseService,
    modelConfigStore,
    knowledgeBase,
    confirmationService,
    onStreamEvent: (evt) => {
      if (evt.type === 'done' || evt.type === 'error') {
        doneResolve?.();
      }
    },
    dispatchRendererToolInvoke: (req) => {
      invokedTools.push(req.toolName);
      orchestrator.handleRendererToolResponse({
        invocationId: req.invocationId,
        ok: true,
        summary: `mock:${req.toolName}`,
      });
      return true;
    },
  });
  orchestrator.registerRendererTools([...registryMod.EDITOR_AGENT_RENDERER_TOOL_DEFINITIONS]);

  const runPrompt = async (prompt: string) => {
    invokedTools.length = 0;
    const p = waitTurnDone();
    const res = orchestrator.sendChatStream({ prompt });
    assert.equal(res.ok, true);
    await p;
    const detail = orchestrator.getSession(res.sessionId);
    return {
      tools: [...invokedTools],
      reply: detail?.messages.at(-1)?.content ?? '',
    };
  };

  // (a) 用户手册原句（含“光墙围栏”）及含“围墙/外墙”的 GIS 指令：必须走 preview_scene_gis_setup_plan，绝不误走 generate_cad_environment_plan
  const fenceTurn = await runPrompt('从当前园区红线 GeoJSON 图层提取生成独立可编辑的光墙围栏实体');
  assert.deepEqual(fenceTurn.tools, ['preview_scene_gis_setup_plan']);

  const outerWallCutoutTurn = await runPrompt('按厂房外墙生成 GIS 地基挖洞与压平');
  assert.deepEqual(outerWallCutoutTurn.tools, ['preview_scene_gis_setup_plan']);

  // 补充反例：不带英文 GIS/GeoJSON 字样的“底图挖洞”、“厂区外墙红线”、“转为独立光墙围栏实体”、“用天地图配准”均不得被 CAD 或发布审计截胡
  const basemapCutoutNoGisWordTurn = await runPrompt('按厂房外墙轮廓生成底图挖洞');
  assert.deepEqual(basemapCutoutNoGisWordTurn.tools, ['preview_scene_gis_setup_plan']);

  const convertFenceManualWordTurn = await runPrompt(
    '把当前园区红线图层转为独立可编辑的光墙围栏实体',
  );
  assert.deepEqual(convertFenceManualWordTurn.tools, ['preview_scene_gis_setup_plan']);

  const outerWallRedlineTurn = await runPrompt('按厂区外墙红线生成光墙围栏');
  assert.deepEqual(outerWallRedlineTurn.tools, ['preview_scene_gis_setup_plan']);

  const tiandituSetupTurn = await runPrompt('用天地图影像配准当前园区底图并同步真实太阳角');
  assert.deepEqual(tiandituSetupTurn.tools, ['preview_scene_gis_setup_plan']);

  const tiandituAuditTurn = await runPrompt(
    '排查天地图底图 YOUR_TIANDITU_TOKEN 占位符与离线瓦片漏填发布地址隐患',
  );
  assert.deepEqual(tiandituAuditTurn.tools, ['audit_bake_and_publish_readiness']);

  // (b) 纯 CAD 建墙指令：保持路由到 generate_cad_environment_plan
  const cadTurn = await runPrompt('从图纸提取墙、门洞、立柱与安全光墙完成车间搭建');
  assert.deepEqual(cadTurn.tools, ['generate_cad_environment_plan']);

  // (c) GIS 场景下室外 GPS 卡车与叉车产生器装配：必须走 preview_twin_wiring_plan
  const gpsWiringTurn = await runPrompt(
    '在 GIS 场景中把室外卡车和叉车产生器配置为 WGS-84 室外 GPS 驱动，开启轨迹尾迹和电子围栏越界告警',
  );
  assert.deepEqual(gpsWiringTurn.tools, ['preview_twin_wiring_plan']);

  // (d) 只读盘点场景 GIS 与室外 GPS 产生器状态：必须走 inspect_scene_gis_and_platform_layers
  const gisInspectTurn = await runPrompt('盘点当前场景 GIS 锚点、中台图层与室外 GPS 产生器状态');
  assert.deepEqual(gisInspectTurn.tools, ['inspect_scene_gis_and_platform_layers']);

  // (e) 不含“发布”字样的独立 Cycles 烘焙排雷指令：必须走 audit_bake_and_publish_readiness 而非 audit_scene_optimization
  const cyclesBakeAuditTurn = await runPrompt(
    '执行 Cycles 烘焙前体检，排查室外 GPS 车辆 mobility 动静错标黑影隐患',
  );
  assert.deepEqual(cyclesBakeAuditTurn.tools, ['audit_bake_and_publish_readiness']);

  // (f) 无知识命中时的兜底帮助文案必须包含 **GIS 实景配准**
  const helpTurn = await runPrompt('zzzz_unmatched_offline_fallback_token_98765');
  assert.equal(helpTurn.tools.length, 0);
  assert.match(helpTurn.reply, /\*\*GIS 实景配准\*\*/);

  orchestrator.dispose();

  // 6.2 生产默认宿主 createDefaultEditorAgentHostAdapter()：异步拉取 url（中台托管）与 local-file GeoJSON 提取光墙围栏，以及超大/404 边界防御
  const polygonGeoJsonText = JSON.stringify({
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        properties: { name: '平台托管红线围栏' },
        geometry: {
          type: 'Polygon',
          coordinates: [
            [
              [120.215, 30.208],
              [120.216, 30.208],
              [120.216, 30.209],
              [120.215, 30.209],
              [120.215, 30.208],
            ],
          ],
        },
      },
    ],
  });
  const localPolygonGeoJsonText = JSON.stringify({
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        properties: { name: '本地文件红线围栏' },
        geometry: {
          type: 'Polygon',
          coordinates: [
            [
              [120.217, 30.208],
              [120.218, 30.208],
              [120.218, 30.209],
              [120.217, 30.209],
              [120.217, 30.208],
            ],
          ],
        },
      },
    ],
  });

  const previousFetch = globalThis.fetch;
  const previousWindow = (globalThis as { window?: unknown }).window;
  const fetchedUrls: string[] = [];

  try {
    let ipcStatMap: Record<string, { exists: boolean; sizeBytes?: number }> | null = null;
    (globalThis as { window?: unknown }).window = {
      editorApi: {
        listPlatformGisLayers: async () => ({
          baseUrl: 'http://127.0.0.1:8000',
          projectId: '1890000000000000777',
          layers: [
            {
              id: '19088',
              projectId: '1890000000000000777',
              name: '园区托管红线GeoJSON',
              layerType: 'GEOJSON',
              crs: 'GCJ02',
              minZoom: null,
              maxZoom: null,
              tileFormat: null,
              tmsFlipY: false,
              publicUrl: '/api/v1/gis/layers/19088/geojson',
            },
          ],
          projectGeo: {
            projectId: '1890000000000000777',
            projectName: '默认宿主测试园',
            longitude: 120.2155,
            latitude: 30.2085,
            altitudeMeters: 5,
            crs: 'GCJ02',
          },
        }),
        statGisLocalGeoJsonFiles: async ({ urls }: { urls: string[] }) => {
          if (!ipcStatMap) throw new Error('simulate fallback to fetch');
          const stats: Record<string, { exists: boolean; sizeBytes?: number }> = {};
          for (const u of urls) {
            stats[u] = ipcStatMap[u] ?? { exists: false };
          }
          return { stats };
        },
      },
    };

    globalThis.fetch = (async (input: string | URL | Request) => {
      const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      fetchedUrls.push(urlStr);
      if (urlStr === 'http://127.0.0.1:8000/api/v1/gis/layers/19088/geojson') {
        return new Response(polygonGeoJsonText, {
          status: 200,
          headers: { 'content-type': 'application/geo+json; charset=utf-8' },
        });
      }
      if (
        urlStr.includes('redline.geojson') &&
        (urlStr.startsWith('editor-asset://local/') || urlStr.startsWith('/__editor_asset__/'))
      ) {
        return new Response(localPolygonGeoJsonText, {
          status: 200,
          headers: {
            'content-type': 'application/geo+json; charset=utf-8',
            'content-length': String(Buffer.byteLength(localPolygonGeoJsonText, 'utf8')),
          },
        });
      }
      if (urlStr.includes('oversized.geojson')) {
        return new Response('{"type":"FeatureCollection","features":[]}', {
          status: 200,
          headers: { 'content-length': String(GIS_GEOJSON_MAX_BYTES + 4096) },
        });
      }
      return new Response('Not Found', { status: 404 });
    }) as typeof fetch;

    const defaultAdapter = registryMod.createDefaultEditorAgentHostAdapter();
    const hostScene = sceneDocMod.createEmptySceneDocument();
    hostScene.sceneSettings.gis = {
      version: 1,
      enabled: true,
      anchor: {
        longitude: 120.2155,
        latitude: 30.2085,
        altitudeMeters: 5,
        northYawDegrees: 0,
        crs: 'GCJ02',
      },
      basemap: {
        visible: true,
        providerKind: 'online-xyz',
        urlTemplate: 'https://tiles.example.com/{z}/{x}/{y}.png',
        crs: 'GCJ02',
        minZoom: 1,
        maxZoom: 18,
        tileSize: 256,
        elevationOffsetMeters: -0.05,
        opacity: 1,
        radiusMeters: 3000,
        fadeEdgeRatio: 0.25,
      },
      tilesetLayers: [],
      vectorLayers: [
        {
          id: 'vec_local_1',
          name: '本地园区红线',
          visible: true,
          sourceKind: 'local-file',
          sourceUrl: 'editor-asset://local/Assets/Gis/Import-99/redline.geojson',
          crs: 'GCJ02',
          elevationOffsetMeters: 0,
          style: {
            pointColor: '#38bdf8',
            pointSizeMeters: 2,
            showPointLabel: false,
            lineColor: '#22d3ee',
            lineWidthMeters: 1.5,
            lineElevationMeters: 0.1,
            polygonMode: 'light-wall-fence',
            polygonColor: '#22d3ee',
            polygonOpacity: 0.75,
            defaultExtrudeHeightMeters: 6,
          },
        },
        {
          id: 'vec_oversized_1',
          name: '超限GeoJSON图层',
          visible: true,
          sourceKind: 'url',
          sourceUrl: 'https://tiles.example.com/oversized.geojson',
          crs: 'GCJ02',
          elevationOffsetMeters: 0,
          style: {
            pointColor: '#38bdf8',
            pointSizeMeters: 2,
            showPointLabel: false,
            lineColor: '#22d3ee',
            lineWidthMeters: 1.5,
            lineElevationMeters: 0.1,
            polygonMode: 'flat',
            polygonColor: '#22d3ee',
            polygonOpacity: 0.5,
            defaultExtrudeHeightMeters: 6,
          },
        },
      ],
    };

    const prodHostAdapter: import('../../src/editor/agent/toolRegistry.ts').EditorAgentHostAdapter = {
      ...defaultAdapter,
      getSnapshot: () => ({
        scene: hostScene,
        sceneSessionId: 'ss_prod_host',
        history: historyMod.createCommandHistory(),
        hierarchySelectionIds: [],
        runtimeMode: 'edit',
        projectRoot: null,
      }),
    };

    const prodPreviewRes = await registryMod.invokeEditorAgentRendererTool(
      {
        invocationId: 'inv_prod_fence_extract',
        sessionId: 'ses_prod',
        toolName: 'preview_scene_gis_setup_plan',
        args: {
          autoAttachPlatformLayers: true,
          promptHint: '从当前园区红线 GeoJSON 图层提取生成独立可编辑的光墙围栏实体',
        },
      },
      prodHostAdapter,
    );
    assert.equal(prodPreviewRes.ok, true);
    const prodPreviewCard = prodPreviewRes.uiCards?.[0];
    assert.equal(prodPreviewCard?.cardType, 'gis_setup_preview');
    assert.equal(
      prodPreviewCard.metrics.extractedFenceCount,
      2,
      '生产默认宿主必须异步拉取中台 url 与本地 local-file GeoJSON 并成功提取 2 个光墙围栏（超限图层安全跳过）',
    );
    assert.ok(
      fetchedUrls.includes('http://127.0.0.1:8000/api/v1/gis/layers/19088/geojson'),
      '中台站内相对路径必须自动拼接中台 baseUrl 拉取',
    );

    // 验证用户手册 4.4 节“转为独立光墙围栏实体”动词 + autoAttachPlatformLayers: false 时绝不额外请求未选用的中台目录 GeoJSON
    fetchedUrls.length = 0;
    const localOnlyConvertRes = await registryMod.invokeEditorAgentRendererTool(
      {
        invocationId: 'inv_prod_local_only_convert',
        sessionId: 'ses_prod',
        toolName: 'preview_scene_gis_setup_plan',
        args: {
          autoAttachPlatformLayers: false,
          promptHint: '把当前园区红线图层转为独立可编辑的光墙围栏实体',
        },
      },
      prodHostAdapter,
    );
    assert.equal(localOnlyConvertRes.ok, true);
    const localOnlyCard = localOnlyConvertRes.uiCards?.[0];
    assert.equal(localOnlyCard?.cardType, 'gis_setup_preview');
    assert.equal(localOnlyCard.metrics.extractedFenceCount, 1);
    assert.equal(
      fetchedUrls.includes('http://127.0.0.1:8000/api/v1/gis/layers/19088/geojson'),
      false,
      'autoAttachPlatformLayers=false 时不得请求未装配的中台 GeoJSON 图层',
    );

    // 验证真实磁盘文件系统（非 mock IPC）：通过 gisAssetStore 的 statLocalGeoJsonAssetUrls / readLocalGeoJsonAssetTexts 驱动宿主提取与发布审计
    const realProjectDir = await mkdtemp(path.join(temporaryDir, 'real-proj-gis-'));
    const realGisDir = path.join(realProjectDir, 'Assets', 'Gis', 'Import-disk');
    await mkdir(realGisDir, { recursive: true });
    await writeFile(path.join(realGisDir, 'redline.geojson'), localPolygonGeoJsonText, 'utf8');
    (
      (globalThis as { window?: { editorApi?: Record<string, unknown> } }).window!.editorApi!
    ).readGisGeoJsonTexts = async ({ urls }: { urls: string[] }) => ({
      texts: await gisAssetStoreMod.readLocalGeoJsonAssetTexts(urls, {
        projectRoot: realProjectDir,
      }),
    });
    (
      (globalThis as { window?: { editorApi?: Record<string, unknown> } }).window!.editorApi!
    ).statGisLocalGeoJsonFiles = async ({ urls }: { urls: string[] }) => ({
      stats: await gisAssetStoreMod.statLocalGeoJsonAssetUrls(urls, {
        projectRoot: realProjectDir,
      }),
    });

    hostScene.sceneSettings.gis.vectorLayers = [
      {
        ...hostScene.sceneSettings.gis.vectorLayers[0],
        id: 'vec_real_disk_rel',
        name: '真实磁盘项目相对红线',
        sourceKind: 'local-file',
        sourceUrl: 'editor-asset://local/Assets/Gis/Import-disk/redline.geojson',
      },
    ];
    fetchedUrls.length = 0;
    const realDiskExtractRes = await registryMod.invokeEditorAgentRendererTool(
      {
        invocationId: 'inv_real_disk_extract',
        sessionId: 'ses_prod',
        toolName: 'preview_scene_gis_setup_plan',
        args: {
          autoAttachPlatformLayers: false,
          promptHint: '从当前园区红线图层提取独立光墙围栏实体',
        },
      },
      prodHostAdapter,
    );
    assert.equal(realDiskExtractRes.ok, true);
    assert.equal(
      realDiskExtractRes.uiCards?.[0]?.cardType === 'gis_setup_preview'
        ? realDiskExtractRes.uiCards[0].metrics.extractedFenceCount
        : 0,
      1,
      '真实磁盘受控读取必须成功解析非 process.cwd() 下的工程相对 editor-asset://local/Assets/... 并提取光墙',
    );
    assert.equal(fetchedUrls.length, 0, '受控 IPC 已命中本地 GeoJSON 时无需重复走浏览器 fetch');

    const realDiskAuditPass = await registryMod.invokeEditorAgentRendererTool(
      {
        invocationId: 'inv_real_disk_audit_pass',
        sessionId: 'ses_prod',
        toolName: 'audit_bake_and_publish_readiness',
        args: {},
      },
      {
        ...prodHostAdapter,
        getSnapshot: () => ({
          ...prodHostAdapter.getSnapshot(),
          projectRoot: realProjectDir,
        }),
      },
    );
    assert.equal(
      realDiskAuditPass.uiCards?.[0]?.cardType === 'publish_readiness_report'
        ? realDiskAuditPass.uiCards[0].checks.find((c) => c.domain === 'gis_publish')?.status
        : null,
      'pass',
    );

    // 恢复后续测试用的受控 ipcStatMap 钩子
    delete (
      (globalThis as { window?: { editorApi?: Record<string, unknown> } }).window!.editorApi!
    ).readGisGeoJsonTexts;
    (
      (globalThis as { window?: { editorApi?: Record<string, unknown> } }).window!.editorApi!
    ).statGisLocalGeoJsonFiles = async ({ urls }: { urls: string[] }) => {
      if (!ipcStatMap) throw new Error('simulate fallback to fetch');
      const stats: Record<string, { exists: boolean; sizeBytes?: number }> = {};
      for (const u of urls) {
        stats[u] = ipcStatMap[u] ?? { exists: false };
      }
      return { stats };
    };

    // 6.3 生产默认宿主 PUBLISH_READINESS_TOOL_NAMES.audit：主进程 IPC 探测本地 GeoJSON 缺失与 >16MiB 阻断，以及 fetch 回退探测
    hostScene.sceneSettings.gis.vectorLayers = [
      {
        ...hostScene.sceneSettings.gis.vectorLayers[0],
        id: 'vec_missing_local',
        name: '已丢失的本地红线',
        sourceKind: 'local-file',
        sourceUrl: 'editor-asset://local/Assets/Gis/Import-99/missing.geojson',
      },
    ];

    // 路径 A：通过受控 IPC statGisLocalGeoJsonFiles 检测缺失文件
    ipcStatMap = {
      'editor-asset://local/Assets/Gis/Import-99/missing.geojson': { exists: false },
    };
    const auditMissingRes = await registryMod.invokeEditorAgentRendererTool(
      {
        invocationId: 'inv_prod_audit_missing',
        sessionId: 'ses_prod',
        toolName: 'audit_bake_and_publish_readiness',
        args: {},
      },
      prodHostAdapter,
    );
    const missingCard = auditMissingRes.uiCards?.[0];
    assert.equal(missingCard?.cardType, 'publish_readiness_report');
    assert.equal(missingCard.readyToPublish, false);
    assert.equal(
      missingCard.checks.find((c) => c.domain === 'gis_publish')?.status,
      'blocker',
    );

    // 路径 B：通过受控 IPC 检测 > 16 MiB 超大本地 .geojson
    hostScene.sceneSettings.gis.vectorLayers[0] = {
      ...hostScene.sceneSettings.gis.vectorLayers[0],
      sourceUrl: 'editor-asset://local/Assets/Gis/Import-99/oversized.geojson',
    };
    ipcStatMap = {
      'editor-asset://local/Assets/Gis/Import-99/oversized.geojson': {
        exists: true,
        sizeBytes: GIS_GEOJSON_MAX_BYTES + 1024 * 1024,
      },
    };
    const auditHugeIpcRes = await registryMod.invokeEditorAgentRendererTool(
      {
        invocationId: 'inv_prod_audit_huge_ipc',
        sessionId: 'ses_prod',
        toolName: 'audit_bake_and_publish_readiness',
        args: {},
      },
      prodHostAdapter,
    );
    const hugeIpcCard = auditHugeIpcRes.uiCards?.[0];
    assert.equal(hugeIpcCard?.cardType, 'publish_readiness_report');
    assert.equal(hugeIpcCard.readyToPublish, false);
    assert.match(
      hugeIpcCard.checks.find((c) => c.domain === 'gis_publish')?.detail ?? '',
      /超过 16 MiB/,
    );

    // 路径 C：IPC 不可用时自动降级到受控 fetch Content-Length 探测（正常文件 pass，超大文件 blocker）
    ipcStatMap = null;
    const auditHugeFetchFallbackRes = await registryMod.invokeEditorAgentRendererTool(
      {
        invocationId: 'inv_prod_audit_huge_fetch',
        sessionId: 'ses_prod',
        toolName: 'audit_bake_and_publish_readiness',
        args: {},
      },
      prodHostAdapter,
    );
    const hugeFetchCard = auditHugeFetchFallbackRes.uiCards?.[0];
    assert.equal(hugeFetchCard?.cardType, 'publish_readiness_report');
    assert.equal(hugeFetchCard.readyToPublish, false);

    hostScene.sceneSettings.gis.vectorLayers[0] = {
      ...hostScene.sceneSettings.gis.vectorLayers[0],
      sourceUrl: 'editor-asset://local/Assets/Gis/Import-99/redline.geojson',
    };
    const auditValidLocalRes = await registryMod.invokeEditorAgentRendererTool(
      {
        invocationId: 'inv_prod_audit_valid',
        sessionId: 'ses_prod',
        toolName: 'audit_bake_and_publish_readiness',
        args: {},
      },
      prodHostAdapter,
    );
    const validLocalCard = auditValidLocalRes.uiCards?.[0];
    assert.equal(validLocalCard?.cardType, 'publish_readiness_report');
    assert.equal(
      validLocalCard.checks.find((c) => c.domain === 'gis_publish')?.status,
      'pass',
    );
  } finally {
    globalThis.fetch = previousFetch;
    if (previousWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = previousWindow;
    }
  }
});
