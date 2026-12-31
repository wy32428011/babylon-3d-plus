import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import test, { after } from 'node:test';
import { pathToFileURL } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { build } from 'vite';
import type {
  ActionConfirmationCardPayload,
  EditorAgentApi,
  EditorAgentLicenseStatus,
  EditorAgentLicenseStatusSnapshot,
  EditorAgentUiCard,
} from '../../electron/shared/editorAgent.ts';
import type { CadReferenceParseResult } from '../../src/editor/cad/cadReferenceCore.ts';

const cacheBaseDir = path.join(process.cwd(), 'node_modules', '.cache');
await mkdir(cacheBaseDir, { recursive: true });
const temporaryDir = await mkdtemp(path.join(cacheBaseDir, 'agent-ui-registry-test-'));
after(() => rm(temporaryDir, { recursive: true, force: true }));

const ssrEntries = [
  'src/editor/agent/store/agentLicenseLiteStore.ts',
  'src/editor/agent/store/editorAgentStore.ts',
  'src/editor/agent/ui/agentUiUtils.ts',
  'src/editor/agent/ui/cards/EditorAgentCards.tsx',
  'src/editor/agent/ui/EditorAgentHost.tsx',
  'src/editor/agent/toolRegistry.ts',
  'src/editor/model/SceneDocument.ts',
  'src/editor/commands/CommandHistory.ts',
  'src/editor/agent/ViewportDiagnosticBridge.ts',
  'src/editor/agent/cadRegionSelectionState.ts',
  'src/editor/panels/scene-view/CadRegionSelectionHud.tsx',
  'src/editor/agent/cadRegionModelPicker.ts',
  'src/editor/agent/ui/CadRegionModelPickerDialog.tsx',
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
  mod0: typeof import('../../src/editor/agent/store/agentLicenseLiteStore.ts');
  mod1: typeof import('../../src/editor/agent/store/editorAgentStore.ts');
  mod2: typeof import('../../src/editor/agent/ui/agentUiUtils.ts');
  mod3: typeof import('../../src/editor/agent/ui/cards/EditorAgentCards.tsx');
  mod4: typeof import('../../src/editor/agent/ui/EditorAgentHost.tsx');
  mod5: typeof import('../../src/editor/agent/toolRegistry.ts');
  mod6: typeof import('../../src/editor/model/SceneDocument.ts');
  mod7: typeof import('../../src/editor/commands/CommandHistory.ts');
  mod8: typeof import('../../src/editor/agent/ViewportDiagnosticBridge.ts');
  mod9: typeof import('../../src/editor/agent/cadRegionSelectionState.ts');
  mod10: typeof import('../../src/editor/panels/scene-view/CadRegionSelectionHud.tsx');
  mod11: typeof import('../../src/editor/agent/cadRegionModelPicker.ts');
  mod12: typeof import('../../src/editor/agent/ui/CadRegionModelPickerDialog.tsx');
};

const {
  mod0: liteStoreMod,
  mod1: agentStoreMod,
  mod2: uiUtilsMod,
  mod3: cardsMod,
  mod4: hostMod,
  mod5: registryMod,
  mod6: sceneDocMod,
  mod7: historyMod,
  mod8: viewportBridgeMod,
  mod9: cadRegionSelMod,
  mod10: cadRegionHudMod,
  mod11: cadRegionPickerMod,
  mod12: cadRegionPickerDialogMod,
} = bundle;

function makeLicenseSnapshot(
  status: EditorAgentLicenseStatus,
  overrides: Partial<EditorAgentLicenseStatusSnapshot> = {},
): EditorAgentLicenseStatusSnapshot {
  const licensed = status === 'ACTIVE' || status === 'EXPIRING_SOON';
  return {
    licensed,
    status,
    errorCode: licensed ? null : 'EDITOR_AGENT_LICENSE_REQUIRED',
    message: licensed ? '智能体授权正常' : '智能体授权未激活',
    machineCode: 'CDP-MC-V1-89ABCDEF01234567',
    publicKeyFingerprint: 'sha256:0123456789abcdef',
    publicKeySource: 'BUILTIN',
    source: licensed ? 'LOCAL_STORE' : 'NONE',
    licenseId: licensed ? 'lic_agent_001' : null,
    productCode: licensed ? 'zending-3d-editor-agent' : null,
    customerName: licensed ? '智鼎测试工厂' : null,
    edition: licensed ? 'AGENT_PRO' : null,
    features: licensed
      ? [
          'agent.chat',
          'agent.tools.write',
          'agent.cad.build',
          'agent.optimize',
          'agent.parametric',
          'agent.knowledge',
        ]
      : [],
    quotas: null,
    machineBindingMode: licensed ? 'BOUND' : null,
    boundMachineCode: licensed ? 'CDP-MC-V1-89ABCDEF01234567' : null,
    boundMachineCodes: licensed ? ['CDP-MC-V1-89ABCDEF01234567'] : [],
    issuedAt: '2026-01-01T00:00:00.000Z',
    notBefore: '2026-01-01T00:00:00.000Z',
    expiresAt: '2027-01-01T00:00:00.000Z',
    remainingDays: status === 'EXPIRING_SOON' ? 12 : 365,
    expiringSoon: status === 'EXPIRING_SOON',
    remark: null,
    activatedAt: licensed ? '2026-01-01T00:00:00.000Z' : null,
    checkedAt: '2026-06-01T00:00:00.000Z',
    ...overrides,
  };
}

test('未授权全态彻底隐身与激活后免重启实时解锁悬浮球及对话面板', () => {
  const inactiveStatuses: EditorAgentLicenseStatus[] = [
    'UNLICENSED',
    'EXPIRED',
    'NOT_YET_VALID',
    'MACHINE_MISMATCH',
    'CLOCK_ROLLBACK',
    'INVALID_SIGNATURE',
  ];

  const syncSsrSnapshot = () => {
    Object.assign(
      liteStoreMod.useAgentLicenseLiteStore.getInitialState(),
      liteStoreMod.useAgentLicenseLiteStore.getState(),
    );
  };

  for (const status of inactiveStatuses) {
    const snap = makeLicenseSnapshot(status);
    liteStoreMod.useAgentLicenseLiteStore.getState().setLicenseStatus(snap);
    liteStoreMod.useAgentLicenseLiteStore.getState().setDrawerOpen(true);
    syncSsrSnapshot();

    const visibility = liteStoreMod.resolveAgentEntryVisibility(
      liteStoreMod.useAgentLicenseLiteStore.getState().licenseStatus,
      liteStoreMod.useAgentLicenseLiteStore.getState().drawerOpen,
    );
    assert.equal(visibility.licensed, false, `${status} 必须判定为未授权`);
    assert.equal(visibility.showFloatingOrb, false);
    assert.equal(visibility.showDrawer, false);
    assert.equal(visibility.enableShortcut, false);
    assert.equal(liteStoreMod.useAgentLicenseLiteStore.getState().drawerOpen, false);

    const hostHtml = renderToStaticMarkup(React.createElement(hostMod.EditorAgentHost));
    assert.equal(hostHtml, '', `${status} 状态下智能体宿主必须输出零 DOM`);
  }

  // 模拟用户在 EditorAgentLicenseDialog 中激活有效授权 -> 免重启立即挂载悬浮球
  const activeSnap = makeLicenseSnapshot('ACTIVE');
  liteStoreMod.useAgentLicenseLiteStore.getState().setLicenseStatus(activeSnap);
  syncSsrSnapshot();
  const orbHtml = renderToStaticMarkup(React.createElement(hostMod.EditorAgentHost));
  assert.match(orbHtml, /data-editor-agent-orb="true"/);

  // 点击悬浮球打开面板 -> 悬浮球礼让收起，渲染包含 4 大快捷工作流的对话抽屉
  liteStoreMod.useAgentLicenseLiteStore.getState().setDrawerOpen(true);
  syncSsrSnapshot();
  const drawerHtml = renderToStaticMarkup(React.createElement(hostMod.EditorAgentHost));
  assert.match(drawerHtml, /data-editor-agent-panel="true"/);
  assert.match(drawerHtml, /data-workflow-id="cad_env_build"/);
  assert.match(drawerHtml, /data-workflow-id="model_optimize"/);
  assert.match(drawerHtml, /data-workflow-id="scene_optimize"/);
  assert.match(drawerHtml, /data-workflow-id="parametric_adjust"/);

  // 顶栏「智能体授权」按钮元数据：临期 <=30 天高亮提醒，停用后自动收起抽屉
  const expiringMeta = liteStoreMod.getAgentLicenseToolbarMeta(
    makeLicenseSnapshot('EXPIRING_SOON', { remainingDays: 9, expiringSoon: true }),
  );
  assert.equal(expiringMeta.licensed, true);
  assert.equal(expiringMeta.expiringSoon, true);
  assert.match(expiringMeta.label, /9/);

  liteStoreMod.useAgentLicenseLiteStore
    .getState()
    .setLicenseStatus(makeLicenseSnapshot('UNLICENSED'));
  assert.equal(liteStoreMod.useAgentLicenseLiteStore.getState().drawerOpen, false);
});

test('流式事件归约器与全部 6 类结构化 ui_card 卡片安全渲染（零虚假健康分）', () => {
  let slice: import('../../src/editor/agent/store/editorAgentStore.ts').AgentStreamReductionSlice = {
    activeSessionId: 'ses_1',
    messages: [],
    activeStreamId: null,
    streaming: false,
    runningStageLabel: null,
    unreadCount: 0,
    lastError: null,
  };

  slice = {
    ...slice,
    ...agentStoreMod.reduceAgentStreamEvent(
      slice,
      {
        type: 'delta',
        streamId: 'stm_1',
        sessionId: 'ses_1',
        messageId: 'msg_1',
        delta: '正在为您分析 **CAD** 与 `SceneDocument`…',
      },
      false,
    ),
  };
  assert.equal(slice.streaming, true);
  assert.equal(slice.messages.length, 1);

  slice = {
    ...slice,
    ...agentStoreMod.reduceAgentStreamEvent(
      slice,
      {
        type: 'tool_call_start',
        streamId: 'stm_1',
        sessionId: 'ses_1',
        messageId: 'msg_1',
        callId: 'call_1',
        toolName: 'generate_cad_environment_plan',
        riskTier: 'L1',
      },
      false,
    ),
  };
  assert.equal(slice.messages[0].toolCalls?.[0]?.status, 'running');

  slice = {
    ...slice,
    ...agentStoreMod.reduceAgentStreamEvent(
      slice,
      {
        type: 'tool_call_result',
        streamId: 'stm_1',
        sessionId: 'ses_1',
        messageId: 'msg_1',
        callId: 'call_1',
        toolName: 'generate_cad_environment_plan',
        ok: true,
        summary: '已生成米制方案',
      },
      false,
    ),
  };
  assert.equal(slice.messages[0].toolCalls?.[0]?.status, 'completed');

  const sampleCards: EditorAgentUiCard[] = [
    {
      cardType: 'cad_env_plan',
      planId: 'plan_01',
      title: 'CAD 环境搭建方案：一号立体库',
      summary: '源单位 mm -> m，预计创建 18 个实体',
      drawingName: '一号立体库',
      sourceUnitName: '毫米 (mm)',
      unitScaleToMeters: 0.001,
      boundsMeters: { width: 48, depth: 32, height: 8 },
      options: { wallHeightMeters: 8, wallThicknessMeters: 0.24, generateFloor: true },
      counts: {
        floors: 1,
        walls: 4,
        columns: 6,
        racks: 4,
        conveyors: 2,
        zones: 1,
        totalEntities: 18,
      },
      items: [
        {
          id: 'it_1',
          category: 'wall',
          label: '外围墙体',
          layerName: 'A-WALL',
          count: 4,
          dimensionsMeters: '48m × 8m × 0.24m',
        },
      ],
      warnings: [],
    },
    {
      cardType: 'model_optimization_report',
      reportId: 'mrep_01',
      title: '模型资源与实例化诊断',
      summary: '共审计 12 个模型实体',
      scope: 'scene',
      auditedModelCount: 12,
      metrics: {
        totalTriangles: 240000,
        duplicateAssetGroups: 2,
        thinInstanceCandidates: 8,
        unitScaleAnomalies: 1,
        estimatedDrawCallReduction: 7,
      },
      findings: [
        {
          id: 'f_1',
          severity: 'high',
          category: 'instancing',
          targetEntityIds: ['e_1'],
          targetLabel: '重型货架_01',
          detail: '重复静态资产可合批',
          recommendation: '执行 ThinInstance 合批归一',
          actionKind: 'in_editor_safe',
        },
      ],
      inEditorActions: [],
      pipelineRecommendations: ['建议对 4K 未压缩贴图转码 KTX2'],
    },
    {
      cardType: 'scene_optimization_report',
      reportId: 'srep_01',
      title: '场景光影与批次审计',
      summary: '动态光源 5 盏，投射阴影 3 盏',
      metrics: {
        totalEntities: 42,
        modelEntities: 25,
        dynamicLights: 5,
        shadowCastingLights: 3,
        totalShadowMapBudgetPx: 12582912,
      },
      findings: [],
      hybridLightingGuidance: ['静态厂房结构建议由 Blender/Cycles 烘焙间接光'],
      inEditorActions: [],
    },
    {
      cardType: 'parametric_adjustment_preview',
      previewId: 'pprev_01',
      title: '参数化调整预览',
      summary: '共 1 项米制参数变更',
      targetSystem: 'scene_entity',
      valid: true,
      changes: [
        {
          entityId: 'rack_1',
          entityName: '高位货架_A1',
          parameterKey: 'height',
          parameterLabel: '货架总高',
          parameterType: 'number',
          unit: 'm',
          oldValue: 3.6,
          newValue: 4.5,
          convertedFromUnit: '4500mm',
          valid: true,
        },
      ],
      warnings: [],
    },
    {
      cardType: 'action_confirmation',
      confirmationId: 'cfm_01',
      confirmToken: 'cdp_act_token_01',
      toolName: 'apply_parametric_adjustments',
      title: '确认修改高位货架参数',
      summary: '将货架总高由 3.6m 调整为 4.5m',
      riskTier: 'L2',
      requiredFeatures: ['agent.tools.write', 'agent.parametric'],
      previewItems: [{ label: '货架总高', value: '3.6 → 4.5 m' }],
      undoHint: '按 Ctrl+Z 可一步完整撤销',
      status: 'PENDING',
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 600_000).toISOString(),
    },
    {
      cardType: 'execution_result',
      executionId: 'exec_01',
      confirmationId: 'cfm_01',
      toolName: 'apply_parametric_adjustments',
      title: '参数调整已生效',
      ok: true,
      summary: '已成功更新 1 项参数',
      affectedEntityIds: ['rack_1'],
      undoAvailable: true,
      undoHint: '按 Ctrl+Z 可单步撤销',
      executedAt: new Date().toISOString(),
    },
  ];

  liteStoreMod.useAgentLicenseLiteStore.getState().setLicenseStatus(makeLicenseSnapshot('ACTIVE'));
  for (const card of sampleCards) {
    const html = renderToStaticMarkup(
      React.createElement(cardsMod.EditorAgentCardRenderer, { card }),
    );
    assert.match(html, new RegExp(`data-agent-card="${card.cardType}"`));
    assert.doesNotMatch(html, /健康分|health\s*score/i);
  }
});

test('OpenAI 兼容模型网关校验：支持内网 http:// 与公网 https://，拦截跨源站凭据外泄', () => {
  assert.equal(
    uiUtilsMod.validateAgentModelConfigDraft({
      enabled: true,
      baseUrl: 'http://192.168.10.25:8000/v1',
      modelName: 'Qwen2.5-72B-Instruct',
      authType: 'NONE',
      apiKeyDraft: '',
    }),
    null,
  );

  assert.equal(
    uiUtilsMod.validateAgentModelConfigDraft({
      enabled: true,
      baseUrl: 'https://api.example.com/v1',
      modelName: 'deepseek-chat',
      authType: 'BEARER',
      apiKeyDraft: '',
      existingBaseUrl: 'https://api.example.com/v1',
      hasExistingApiKey: true,
    }),
    null,
  );

  // 修改主机或端口但未重填 API Key 时必须拦截，防止把旧密钥发给第三方地址
  const crossOriginErr = uiUtilsMod.validateAgentModelConfigDraft({
    enabled: true,
    baseUrl: 'http://evil-host.local:8000/v1',
    modelName: 'deepseek-chat',
    authType: 'BEARER',
    apiKeyDraft: '',
    existingBaseUrl: 'https://api.example.com/v1',
    hasExistingApiKey: true,
  });
  assert.ok(crossOriginErr && crossOriginErr.includes('重新输入 API Key'));

  // 禁止内嵌 user:pass@host
  const embeddedCredErr = uiUtilsMod.validateAgentModelConfigDraft({
    enabled: true,
    baseUrl: 'http://admin:123456@192.168.1.2:8000/v1',
    modelName: 'qwen',
    authType: 'NONE',
    apiKeyDraft: '',
  });
  assert.ok(embeddedCredErr !== null);

  // 支持数据中台同款 API_KEY_HEADER (api-key) 认证模式与 Bearer 重复前缀清洗、拦截 **** 脱敏掩码
  assert.equal(
    uiUtilsMod.sanitizeAgentModelApiKeyDraft(' "Bearer sk-real-token-123" ', 'BEARER'),
    'sk-real-token-123',
  );
  assert.equal(
    uiUtilsMod.validateAgentModelConfigDraft({
      enabled: true,
      baseUrl: 'http://192.168.60.172:9090/v1',
      modelName: 'ZDZN',
      authType: 'API_KEY_HEADER',
      apiKeyHeaderName: 'api-key',
      apiKeyDraft: 'zdzn-header-secret',
    }),
    null,
  );
  const maskedPasteErr = uiUtilsMod.validateAgentModelConfigDraft({
    enabled: true,
    baseUrl: 'http://192.168.60.172:9090/v1',
    modelName: 'ZDZN',
    authType: 'BEARER',
    apiKeyDraft: 'sk-****9999',
  });
  assert.ok(maskedPasteErr && maskedPasteErr.includes('脱敏掩码'));
});

test('ToolRegistry 四大核心能力 L0/L1/L2 + 一次性 confirmToken 核销 + Ctrl+Z/Ctrl+Y 单步原子撤销重做', async () => {
  // 构造包含 1 张 CAD 图纸 + 1 个参数化模型 + 超预算阴影灯光的测试场景
  const baseScene = sceneDocMod.createEmptySceneDocument();
  baseScene.name = '智能体集成验收场景';
  baseScene.sceneSettings.shadows = {
    ...baseScene.sceneSettings.shadows,
    enabled: true,
    quality: 'quality',
  };
  baseScene.sceneSettings.viewDistance = 15000;

  const cadEntityId = 'entity_cad_workshop';
  const rackEntityId = 'entity_param_rack';
  baseScene.entityIds.push(cadEntityId, rackEntityId);
  baseScene.entities[cadEntityId] = {
    id: cadEntityId,
    name: '车间平面图_1F',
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
        sourcePath: 'D:/drawings/workshop.dxf',
        sourceUrl: 'editor-asset://local/workshop.dxf',
        sourceUnitCode: 4,
        sourceUnitName: '毫米 (mm)',
        unitDetection: 'insunits',
        unitScaleToMeters: 0.001,
        polylineCount: 2,
        pointCount: 9,
        bounds: {
          min: { x: 0, y: 0, z: 0 },
          max: { x: 20, y: 0, z: 12 },
          center: { x: 10, y: 0, z: 6 },
          size: { x: 20, y: 0, z: 12 },
        },
        layerStats: [{ name: 'A-WALL', entityCount: 1, polylineCount: 1, pointCount: 5 }],
        lineColor: '#38bdf8',
        opacity: 0.9,
      },
    },
  };

  baseScene.entities[rackEntityId] = {
    id: rackEntityId,
    name: '参数化重型货架_01',
    isFolder: false,
    visible: true,
    locked: false,
    parentId: null,
    childrenIds: [],
    components: {
      transform: {
        position: { x: 4, y: 0, z: 4 },
        rotation: { x: 0, y: 0, z: 0 },
        scale: { x: 1, y: 1, z: 1 },
      },
      modelAsset: {
        sourcePath: 'Assets/Models/rack/model.glb',
        sourceUrl: 'editor-asset://local/Assets/Models/rack/model.glb',
        assetCode: 'RACK-01',
        lengthUnit: 'm',
        unitScaleToMeters: 1,
        parameterConfig: {
          version: 1,
          parameters: [
            {
              key: 'height',
              label: '货架高度',
              type: 'number',
              defaultValue: 3.2,
              min: 1,
              max: 12,
              step: 0.1,
              unit: 'm',
            },
          ],
        },
        parameterValues: { height: 3.2 },
      },
    },
  };

  const mockCadParseResult: CadReferenceParseResult = {
    sourceUnitCode: 4,
    sourceUnitName: '毫米 (mm)',
    unitDetection: 'insunits',
    unitScaleToMeters: 0.001,
    polylineCount: 1,
    pointCount: 5,
    budgetLimited: false,
    bounds: {
      min: { x: 0, y: 0, z: 0 },
      max: { x: 20, y: 0, z: 12 },
      center: { x: 10, y: 0, z: 6 },
      size: { x: 20, y: 0, z: 12 },
    },
    layerStats: [{ name: 'A-WALL', entityCount: 1, polylineCount: 1, pointCount: 5 }],
    layers: [
      {
        name: 'A-WALL',
        positions: new Float32Array([0, 0, 0, 20, 0, 0, 20, 0, 12, 0, 0, 12, 0, 0, 0]),
        polylinePointCounts: new Uint32Array([5]),
        entityCount: 1,
        polylineCount: 1,
        pointCount: 5,
      },
    ],
  };

  let liveScene = structuredClone(baseScene);
  let liveHistory = historyMod.createCommandHistory();
  let liveRuntimeMode: 'edit' | 'preview' = 'edit';

  const hostAdapter: import('../../src/editor/agent/toolRegistry.ts').EditorAgentHostAdapter = {
    getSnapshot: () => ({
      scene: liveScene,
      history: liveHistory,
      hierarchySelectionIds: [rackEntityId],
      runtimeMode: liveRuntimeMode,
    }),
    commitSceneAndHistory: ({ scene, history }) => {
      liveScene = scene;
      liveHistory = history;
    },
    loadCadParseResults: async () => ({ [cadEntityId]: mockCadParseResult }),
  };

  // 模拟一次性 CAS confirmToken 账本（与主进程 AgentConfirmationService 契约完全一致）
  const tokenVault = new Map<
    string,
    { toolName: string; frozenArgs: Record<string, unknown>; consumed: boolean }
  >();
  let tokenSeq = 0;

  const mockApi = {
    registerRendererTools: async () => true,
    onRendererToolInvokeRequest: () => () => undefined,
    respondRendererToolInvoke: async () => true,
    issueConfirmation: async (req: {
      toolName: string;
      title: string;
      summary: string;
      requiredFeatures: import('../../electron/shared/editorAgent.ts').EditorAgentFeatureCode[];
      frozenArgs: Record<string, unknown>;
      previewItems?: Array<{ label: string; value: string }>;
      undoHint?: string;
    }) => {
      const token = `cdp_act_test_${++tokenSeq}`;
      const confirmationId = `cfm_test_${tokenSeq}`;
      tokenVault.set(token, {
        toolName: req.toolName,
        frozenArgs: structuredClone(req.frozenArgs),
        consumed: false,
      });
      const card: ActionConfirmationCardPayload = {
        cardType: 'action_confirmation',
        confirmationId,
        confirmToken: token,
        toolName: req.toolName,
        title: req.title,
        summary: req.summary,
        riskTier: 'L2',
        requiredFeatures: req.requiredFeatures,
        previewItems: req.previewItems ?? [],
        undoHint: req.undoHint ?? 'Ctrl+Z',
        status: 'PENDING',
        createdAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 600_000).toISOString(),
      };
      return {
        ok: true,
        errorCode: null,
        errorMessage: null,
        confirmation: { ...card, sessionId: 'ses_test' },
        card,
      };
    },
    consumeConfirmation: async ({ confirmToken }: { confirmToken: string }) => {
      const entry = tokenVault.get(confirmToken);
      if (!entry || entry.consumed) {
        return {
          ok: false,
          errorCode: 'CONFIRM_TOKEN_ALREADY_CONSUMED',
          errorMessage: '确认单已使用或不存在',
          confirmation: null,
          frozenArgs: null,
        };
      }
      entry.consumed = true;
      return {
        ok: true,
        errorCode: null,
        errorMessage: null,
        confirmation: null,
        frozenArgs: entry.frozenArgs,
      };
    },
    cancelConfirmation: async () => ({ ok: true, confirmation: null }),
    appendExecutionResult: async () => null,
  } as unknown as EditorAgentApi;

  const cleanupRegistry = registryMod.installEditorAgentRendererTools({
    api: mockApi,
    adapter: hostAdapter,
  });

  try {
    // 1) CAD L1 方案预览：零场景突变 + 产出 cad_env_plan + pendingConfirmation
    const initialEntityCount = liveScene.entityIds.length;
    const cadPlanRes = await registryMod.invokeEditorAgentRendererTool(
      {
        invocationId: 'inv_cad_1',
        sessionId: 'ses_test',
        toolName: 'generate_cad_environment_plan',
        args: { wallHeightMeters: 7.5, generateFloor: true },
      },
      hostAdapter,
    );
    assert.equal(cadPlanRes.ok, true);
    assert.equal(liveScene.entityIds.length, initialEntityCount, 'L1 方案生成严禁提前修改场景');
    assert.equal(cadPlanRes.uiCards?.[0]?.cardType, 'cad_env_plan');
    assert.ok(cadPlanRes.pendingConfirmation);

    // 签发并消费一次性 confirmToken 执行 CAD 搭建 (L2)
    const cadConfirmCard = await agentStoreMod.useEditorAgentStore
      .getState()
      .issueCardConfirmation(cadPlanRes.pendingConfirmation!, mockApi);
    assert.ok(cadConfirmCard);

    // 验证运行预览只读保护先拦截写入
    liveRuntimeMode = 'preview';
    const blockedInPreview = await registryMod.executeConfirmedEditorAgentL2Tool(
      {
        toolName: 'apply_cad_environment_plan',
        frozenArgs: cadPlanRes.pendingConfirmation!.frozenArgs,
        confirmationId: 'cfm_preview_guard',
      },
      hostAdapter,
    );
    assert.equal(blockedInPreview.ok, false);
    assert.equal(liveScene.entityIds.length, initialEntityCount);
    liveRuntimeMode = 'edit';

    const cadExecCard = await agentStoreMod.useEditorAgentStore
      .getState()
      .confirmAndExecute(cadConfirmCard!, mockApi);
    assert.ok(cadExecCard && cadExecCard.ok);
    assert.equal(cadExecCard.undoAvailable, true);
    assert.ok(liveScene.entityIds.length > initialEntityCount, '确认后场景应写入新建 CAD 三维实体');
    assert.equal(liveHistory.undoStack.length, 1);

    // 重放同一个一次性 confirmToken 必须失败（防重放）
    const replayConsume = await mockApi.consumeConfirmation({
      confirmToken: cadConfirmCard!.confirmToken,
    });
    assert.equal(replayConsume.ok, false);

    // 单步 Ctrl+Z 原子撤销，必须 100% 恢复到搭建前实体数量；Ctrl+Y 重做恢复一致实体集！
    const builtEntityIdsSnapshot = [...liveScene.entityIds];
    const undoneCad = historyMod.undoCommand(liveScene, liveHistory);
    liveScene = undoneCad.scene;
    liveHistory = undoneCad.history;
    assert.equal(liveScene.entityIds.length, initialEntityCount);

    const redoneCad = historyMod.redoCommand(liveScene, liveHistory);
    liveScene = redoneCad.scene;
    liveHistory = redoneCad.history;
    assert.deepEqual(liveScene.entityIds, builtEntityIdsSnapshot);

    // 2) 模型优化与场景优化 L0 审计（无虚假健康分）
    const modelOptRes = await registryMod.invokeEditorAgentRendererTool(
      {
        invocationId: 'inv_mopt_1',
        sessionId: 'ses_test',
        toolName: 'audit_model_optimization',
        args: { scope: 'scene' },
      },
      hostAdapter,
    );
    assert.equal(modelOptRes.ok, true);
    assert.equal(modelOptRes.uiCards?.[0]?.cardType, 'model_optimization_report');

    const sceneOptRes = await registryMod.invokeEditorAgentRendererTool(
      {
        invocationId: 'inv_sopt_1',
        sessionId: 'ses_test',
        toolName: 'audit_scene_optimization',
        args: {},
      },
      hostAdapter,
    );
    assert.equal(sceneOptRes.ok, true);
    const sceneOptCard = sceneOptRes.uiCards?.[0];
    assert.equal(sceneOptCard?.cardType, 'scene_optimization_report');

    // 3) 参数化调整：4500mm 自动换算为 4.5m -> confirmToken 核销应用 -> Ctrl+Z 单步撤销恢复 3.2m
    const paramPreviewRes = await registryMod.invokeEditorAgentRendererTool(
      {
        invocationId: 'inv_param_1',
        sessionId: 'ses_test',
        toolName: 'preview_parametric_adjustments',
        args: {
          adjustments: [
            {
              entityId: rackEntityId,
              parameterKey: 'height',
              value: '4500mm',
            },
          ],
        },
      },
      hostAdapter,
    );
    assert.equal(paramPreviewRes.ok, true);
    const paramCard = paramPreviewRes.uiCards?.[0];
    assert.equal(paramCard?.cardType, 'parametric_adjustment_preview');
    assert.equal(
      liveScene.entities[rackEntityId].components.modelAsset?.parameterValues?.height,
      3.2,
      'L1 参数预览绝不修改原场景',
    );

    const paramConfirm = await agentStoreMod.useEditorAgentStore
      .getState()
      .issueCardConfirmation(paramPreviewRes.pendingConfirmation!, mockApi);
    assert.ok(paramConfirm);

    const paramExec = await agentStoreMod.useEditorAgentStore
      .getState()
      .confirmAndExecute(paramConfirm!, mockApi);
    assert.ok(paramExec && paramExec.ok);
    assert.equal(
      liveScene.entities[rackEntityId].components.modelAsset?.parameterValues?.height,
      4.5,
      'L2 确认后货架高度应准确更新为换算后的 4.5 米',
    );

    const undoneParam = historyMod.undoCommand(liveScene, liveHistory);
    liveScene = undoneParam.scene;
    liveHistory = undoneParam.history;
    assert.equal(
      liveScene.entities[rackEntityId].components.modelAsset?.parameterValues?.height,
      3.2,
      'Ctrl+Z 单步撤销后应恢复原高度 3.2 米',
    );
  } finally {
    cleanupRegistry();
  }
});

async function listSourceFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await listSourceFiles(full)));
    } else if (/\.(ts|tsx)$/.test(entry.name)) {
      files.push(full);
    }
  }
  return files;
}

test('首屏懒加载边界、Viewer 零污染与渲染进程零 Node API / Babylon 根导入静态门禁', async () => {
  const editorLayoutSrc = await readFile(
    path.resolve('src/editor/layout/EditorLayout.tsx'),
    'utf8',
  );
  // EditorLayout 首屏只允许同步引用超轻量 agentLicenseLiteStore，重型组件和引擎必须走动态 import()
  assert.match(editorLayoutSrc, /import\('\.\.\/agent\/ui\/EditorAgentLicenseDialog'\)/);
  assert.match(editorLayoutSrc, /import\('\.\.\/agent\/ui\/EditorAgentHost'\)/);
  assert.doesNotMatch(editorLayoutSrc, /from\s+['"]\.\.\/agent\/toolRegistry/);
  assert.doesNotMatch(editorLayoutSrc, /from\s+['"]\.\.\/agent\/cad/);
  assert.doesNotMatch(editorLayoutSrc, /from\s+['"]\.\.\/agent\/diagnostics/);
  assert.doesNotMatch(editorLayoutSrc, /from\s+['"]\.\.\/agent\/parametric/);

  // Viewer (src/player/**) 严禁引入任何智能体模块
  const playerFiles = await listSourceFiles(path.resolve('src/player'));
  for (const file of playerFiles) {
    const content = await readFile(file, 'utf8');
    assert.doesNotMatch(
      content,
      /editor\/agent|editorAgent/,
      `Viewer 文件 ${file} 不得导入任何编辑器智能体代码`,
    );
  }

  // src/editor/agent/** 严禁导入任何 Node API 或从 @babylonjs/core 根路径导入运行时值
  const agentFiles = await listSourceFiles(path.resolve('src/editor/agent'));
  for (const file of agentFiles) {
    const content = await readFile(file, 'utf8');
    assert.doesNotMatch(
      content,
      /from\s+['"]node:|from\s+['"](?:fs|path|crypto|child_process|os)['"]/,
      `渲染进程文件 ${file} 严禁使用 Node API`,
    );
    assert.doesNotMatch(
      content,
      /import\s+(?!type\b)[^;]*from\s+['"]@babylonjs\/(?:core|loaders)['"]/,
      `文件 ${file} 严禁从 @babylonjs/core 或 @babylonjs/loaders 根路径导入运行时值`,
    );
  }
});

test('三态智能体窗口自由拖拉大小：侧边抽屉/停靠调宽钳制、悬浮窗 8 方向对边锚定缩放与手柄 SSR', () => {
  // 1. 抽屉与停靠栏调宽钳制
  assert.equal(agentStoreMod.clampSidePanelWidth(200, 'drawer', 1920), 340);
  assert.equal(agentStoreMod.clampSidePanelWidth(820, 'drawer', 1920), 820);
  assert.equal(agentStoreMod.clampSidePanelWidth(3000, 'drawer', 1920), 1872);
  assert.equal(agentStoreMod.clampSidePanelWidth(900, 'docked', 1920), 900);
  assert.equal(agentStoreMod.clampSidePanelWidth(1800, 'docked', 1920), 1240);

  // 2. 自由悬浮窗 8 方向缩放（向左上角 nw 拉大与挤压到最小宽高时右/下边缘严格锚定不漂移）
  const startRect = { x: 400, y: 160, width: 500, height: 600 };
  const resizedSE = agentStoreMod.computeFloatingResizeRect(startRect, 'se', 180, 120, 1920, 1080);
  assert.deepEqual(resizedSE, { x: 400, y: 160, width: 680, height: 720 });

  const resizedNWExpand = agentStoreMod.computeFloatingResizeRect(
    startRect,
    'nw',
    -150,
    -60,
    1920,
    1080,
  );
  assert.deepEqual(resizedNWExpand, { x: 250, y: 100, width: 650, height: 660 });

  const resizedNWMinClamp = agentStoreMod.computeFloatingResizeRect(
    startRect,
    'nw',
    400,
    500,
    1920,
    1080,
  );
  assert.equal(
    resizedNWMinClamp.x + resizedNWMinClamp.width,
    startRect.x + startRect.width,
    '向左内推到最小宽度时右边框必须锚定不动',
  );
  assert.equal(
    resizedNWMinClamp.y + resizedNWMinClamp.height,
    startRect.y + startRect.height,
    '向上内推到最小高度时下边框必须锚定不动',
  );
  assert.equal(resizedNWMinClamp.width, agentStoreMod.AGENT_PANEL_MIN_WIDTH);
  assert.equal(resizedNWMinClamp.height, agentStoreMod.AGENT_PANEL_MIN_HEIGHT);

  // 3. SSR 验证抽屉模式渲染左侧缩放分隔条，悬浮模式渲染全部 8 个方向的缩放热区与宽屏按钮
  liteStoreMod.useAgentLicenseLiteStore.getState().setLicenseStatus(makeLicenseSnapshot('ACTIVE'));
  liteStoreMod.useAgentLicenseLiteStore.getState().setDrawerOpen(true);
  Object.assign(
    liteStoreMod.useAgentLicenseLiteStore.getInitialState(),
    liteStoreMod.useAgentLicenseLiteStore.getState(),
  );

  agentStoreMod.useEditorAgentStore.getState().setDisplayMode('drawer');
  agentStoreMod.useEditorAgentStore.getState().setDrawerWidth(680);
  Object.assign(
    agentStoreMod.useEditorAgentStore.getInitialState(),
    agentStoreMod.useEditorAgentStore.getState(),
  );
  const drawerMarkup = renderToStaticMarkup(React.createElement(hostMod.EditorAgentHost));
  assert.match(drawerMarkup, /data-agent-resize-handle="side-left"/);
  assert.match(drawerMarkup, /width:680px/);
  assert.match(drawerMarkup, /宽屏展开智能体窗口/);

  agentStoreMod.useEditorAgentStore.getState().setDisplayMode('floating');
  agentStoreMod.useEditorAgentStore
    .getState()
    .setFloatingRect({ x: 120, y: 90, width: 740, height: 680 });
  Object.assign(
    agentStoreMod.useEditorAgentStore.getInitialState(),
    agentStoreMod.useEditorAgentStore.getState(),
  );
  const floatingMarkup = renderToStaticMarkup(React.createElement(hostMod.EditorAgentHost));
  for (const dir of ['n', 's', 'e', 'w', 'nw', 'ne', 'sw', 'se']) {
    assert.match(floatingMarkup, new RegExp(`data-agent-resize-handle="floating-${dir}"`));
  }
  assert.match(floatingMarkup, /width:740px/);
  assert.match(floatingMarkup, /height:680px/);
});

test('大模型网关配置选择防重置回归：打开周期守卫阻止异步回包覆盖用户选择、预设切换与弹窗 SSR', async () => {
  // 1. 验证 hydrationGuard：用户在弹窗打开后一旦点击选择预设/鉴权/勾选框，晚到的异步 getModelConfig 绝不覆盖用户选择
  const guard = uiUtilsMod.createModelDialogHydrationGuard();
  const cycle1 = guard.beginOpenCycle();
  assert.equal(guard.canApplyAsyncSnapshot(cycle1), true);
  guard.markUserTouched();
  assert.equal(
    guard.canApplyAsyncSnapshot(cycle1),
    false,
    '用户点击选择后必须阻止异步旧快照覆盖表单',
  );

  // 重新关闭再打开弹窗开启新周期后恢复初始回填许可，且旧周期回包被丢弃
  const cycle2 = guard.beginOpenCycle();
  assert.equal(guard.canApplyAsyncSnapshot(cycle1), false);
  assert.equal(guard.canApplyAsyncSnapshot(cycle2), true);

  // 2. 验证常用网关预设选择（Ollama 免密 / DeepSeek Bearer 等）
  const ollamaPreset = uiUtilsMod.resolveModelGatewayPreset('ollama_local');
  assert.ok(ollamaPreset);
  const ollamaDraft = uiUtilsMod.buildDraftFromModelGatewayPreset(ollamaPreset);
  assert.equal(ollamaDraft.authType, 'NONE');
  assert.equal(ollamaDraft.baseUrl, 'http://127.0.0.1:11434/v1');
  assert.equal(uiUtilsMod.matchModelGatewayPresetId(ollamaDraft.baseUrl), 'ollama_local');

  const deepseekPreset = uiUtilsMod.resolveModelGatewayPreset('deepseek');
  assert.ok(deepseekPreset);
  const deepseekDraft = uiUtilsMod.buildDraftFromModelGatewayPreset(deepseekPreset);
  assert.equal(deepseekDraft.authType, 'BEARER');
  assert.equal(deepseekDraft.modelName, 'deepseek-chat');
  assert.equal(uiUtilsMod.matchModelGatewayPresetId('https://custom.corp/v1'), 'custom');

  // 3. 静态防回归审计：EditorAgentModelConfigDialog 的初始化 useEffect 依赖数组严禁再次包含 storedConfig
  const dialogSrc = await readFile(
    path.resolve('src/editor/agent/ui/EditorAgentModelConfigDialog.tsx'),
    'utf8',
  );
  assert.doesNotMatch(
    dialogSrc,
    /\[hydrateFromSnapshot,\s*open,\s*setModelConfig,\s*storedConfig\]/,
    '严禁将 storedConfig 对象引用放入初始化 useEffect 依赖引发无限 IPC 回填死循环',
  );

  // 4. SSR 验证开启 modelConfigDialogOpen 时正确渲染网关预设选择区与深色鉴权下拉框
  liteStoreMod.useAgentLicenseLiteStore.getState().setLicenseStatus(makeLicenseSnapshot('ACTIVE'));
  agentStoreMod.useEditorAgentStore.getState().setModelConfigDialogOpen(true);
  Object.assign(
    liteStoreMod.useAgentLicenseLiteStore.getInitialState(),
    liteStoreMod.useAgentLicenseLiteStore.getState(),
  );
  Object.assign(
    agentStoreMod.useEditorAgentStore.getInitialState(),
    agentStoreMod.useEditorAgentStore.getState(),
  );
  const hostWithModelDialog = renderToStaticMarkup(React.createElement(hostMod.EditorAgentHost));
  assert.match(hostWithModelDialog, /data-agent-model-dialog="true"/);
  assert.match(hostWithModelDialog, /data-model-preset-select="true"/);
  assert.match(hostWithModelDialog, /data-model-preset-id="ollama_local"/);
  assert.match(hostWithModelDialog, /data-model-preset-id="deepseek"/);
  assert.match(hostWithModelDialog, /API_KEY_HEADER/);
  assert.match(hostWithModelDialog, /从网关获取模型/);
  agentStoreMod.useEditorAgentStore.getState().setModelConfigDialogOpen(false);
});

test('CAD 驱动场景构建 3.0：新卡片 SSR 零虚假健康分、快捷按钮与原地刷新自动作废旧 confirmToken', async () => {
  liteStoreMod.useAgentLicenseLiteStore.getState().setLicenseStatus(makeLicenseSnapshot('ACTIVE'));

  // 1. 验证新增的 2 个快捷副驾驶动作按钮已注册
  const workflowIds = uiUtilsMod.QUICK_COPILOT_ACTIONS.map((a) => a.workflowId);
  assert.ok(workflowIds.includes('cad_model_align'));
  assert.ok(workflowIds.includes('cad_equipment_place'));

  // 2. 验证 cad_alignment_preview 与 cad_equipment_placement_plan 两张新交互卡片 SSR 渲染完整且无虚假健康分
  const cad3Cards: EditorAgentUiCard[] = [
    {
      cardType: 'cad_alignment_preview',
      previewId: 'align_ssr_01',
      cadEntityId: 'cad_1',
      drawingName: '立库一层平面图',
      mode: 'snap_models_to_cad_features',
      anchor: 'center',
      title: '模型对齐 CAD 图纸预览',
      summary: '预计对齐 2 台设备，平均位移 1.35m',
      metrics: {
        alignedCount: 2,
        avgShiftMeters: 1.35,
        maxShiftMeters: 2.1,
        parametricAdjustedCount: 1,
        scaleMismatchCount: 1,
      },
      options: {
        alignGround: true,
        autoMatchOrientation: true,
        rotationOffsetDeg: 0,
        elevationOffsetMeters: 0,
        fitParametricOnAlign: true,
        applyScaleToMatchCad: false,
        maxSnapDistanceMeters: 12,
      },
      items: [
        {
          entityId: 'rack_1',
          entityName: '高位货架_A01',
          targetKind: 'model_to_cad',
          matchedFeatureLabel: 'RACK-A01 (12.5m×1.2m)',
          distanceMovedMeters: 1.4,
          deltaRotationYDeg: 0,
          boundsSource: 'babylon_world_bounds',
          parametricSummary: '货架总长度: 6→12.5m',
        },
      ],
      warnings: [],
    },
    {
      cardType: 'cad_equipment_placement_plan',
      planId: 'place_ssr_01',
      cadEntityId: 'cad_1',
      drawingName: '立库一层平面图',
      sourceUnitName: 'millimeter',
      unitScaleToMeters: 0.001,
      elevationOffsetMeters: 0,
      title: '按 CAD 图纸摆放模型设备预览',
      summary: '识别 2 类设备组，待摆真模 3 台，1 组待指定模型（默认跳过）',
      counts: {
        totalGroups: 2,
        matchedGroups: 1,
        unmatchedGroups: 1,
        totalPlannedModels: 3,
        totalPlannedPlaceholders: 0,
        totalSkippedExisting: 0,
        totalParametricFitted: 3,
      },
      options: {
        autoFitParameters: true,
        skipExistingWithinMeters: 0.5,
      },
      regions: [
        {
          regionId: 'reg_asrs',
          regionName: '立库存储区',
          regionSource: 'cad_zone',
          boundsText: 'X: -12.0~0.0m, Z: -0.6~5.6m',
          groupCount: 1,
          featureCount: 3,
          groupKeys: ['grp_rack'],
          highlightPayload: {
            highlightKey: 'region:place_ssr_01:reg_asrs',
            regionTitle: '立库存储区',
            groundYMeters: 0,
            bounds: {
              minX: -12,
              maxX: 0,
              minZ: -0.6,
              maxZ: 5.6,
              centerX: -6,
              centerZ: 2.5,
              widthMeters: 12,
              depthMeters: 6.2,
            },
            spots: [{ centerX: -6, centerZ: 0, lengthMeters: 12, depthMeters: 1.2, rotationY: 0 }],
          },
        },
      ],
      groups: [
        {
          groupKey: 'grp_rack',
          category: 'rack',
          categoryLabel: '货架 / 立库库位',
          displayName: '货架 / 立库库位 (EQ-RACK)',
          layerName: 'EQ-RACK',
          blockName: null,
          regionId: 'reg_asrs',
          regionLabel: '立库存储区 [X: -12.0~0.0m, Z: -0.6~5.6m]',
          featureCount: 3,
          plannedCreateCount: 3,
          skippedExistingCount: 0,
          avgDimensionsMeters: '12.0m × 1.2m',
          sampleAssetCodes: ['RACK-A01', 'RACK-A02'],
          placementMode: 'model_asset',
          selectedAssetPath: 'Assets/Models/rack/model.glb',
          selectedAssetName: '高位重型货架',
          recommendationConfidence: 'high',
          recommendationReason: '匹配类型「货架 / 立库库位」 · 支持按 CAD 自动调参',
          recommendedAssets: [
            {
              assetPath: 'Assets/Models/rack/model.glb',
              sourceUrl: 'editor-asset://local/rack.glb',
              displayName: '高位重型货架',
              hasParameters: true,
              matchScore: 95,
              matchReason: '匹配设备类型',
            },
            {
              assetPath: 'Assets/Models/rack_light/model.glb',
              sourceUrl: 'editor-asset://local/rack_light.glb',
              displayName: '轻型料箱货架',
              hasParameters: true,
              matchScore: 76,
              matchReason: '名称词根吻合',
            },
          ],
          highlightPayload: {
            highlightKey: 'group:place_ssr_01:grp_rack',
            regionTitle: '立库存储区 · 货架',
            groundYMeters: 0,
            bounds: {
              minX: -12,
              maxX: 0,
              minZ: -0.6,
              maxZ: 5.6,
              centerX: -6,
              centerZ: 2.5,
              widthMeters: 12,
              depthMeters: 6.2,
            },
            spots: [{ centerX: -6, centerZ: 0, lengthMeters: 12, depthMeters: 1.2, rotationY: 0 }],
          },
          rotationOffsetDeg: 0,
          autoFitParameters: true,
          parameterPreviewText: 'length→12.5m, layers→6',
        },
        {
          groupKey: 'grp_unknown',
          category: 'generic_equipment',
          categoryLabel: '通用自定义设备',
          displayName: '通用自定义设备 (EQ-CUSTOM)',
          layerName: 'EQ-CUSTOM',
          blockName: null,
          regionId: 'reg_ne',
          regionLabel: '图纸东北区 [X: 12.9~15.1m, Z: 8.1~9.9m]',
          featureCount: 1,
          plannedCreateCount: 1,
          skippedExistingCount: 0,
          avgDimensionsMeters: '2.2m × 1.8m',
          sampleAssetCodes: ['MYSTERY-X9'],
          placementMode: 'model_asset',
          selectedAssetPath: 'Assets/Models/stacker/model.glb',
          selectedAssetName: '巷道堆垛机',
          recommendationConfidence: 'low',
          recommendationReason: '紧凑轮廓契合单机设备',
          recommendedAssets: [
            {
              assetPath: 'Assets/Models/stacker/model.glb',
              sourceUrl: 'editor-asset://local/stacker.glb',
              displayName: '巷道堆垛机',
              matchScore: 26,
              matchReason: '紧凑轮廓契合单机设备',
            },
          ],
          rotationOffsetDeg: 0,
          autoFitParameters: true,
        },
      ],
      warnings: [],
    },
    {
      cardType: 'parametric_adjustment_preview',
      previewId: 'pprev_cad_basis',
      title: '按 CAD 图纸拟合设备参数',
      summary: '共 1 项参数变更',
      targetSystem: 'scene_entity',
      valid: true,
      changes: [
        {
          entityId: 'conv_1',
          entityName: '输送机_CV102',
          parameterKey: 'conveyorLength',
          parameterLabel: '线体长度',
          parameterType: 'number',
          unit: 'mm',
          oldValue: 2000,
          newValue: 8000,
          cadBasisText: 'CV-102 · CAD标注 L=8000',
          valid: true,
        },
      ],
      warnings: [],
    },
  ];

  for (const card of cad3Cards) {
    const html = renderToStaticMarkup(
      React.createElement(cardsMod.EditorAgentCardRenderer, { card }),
    );
    assert.match(html, new RegExp(`data-agent-card="${card.cardType}"`));
    assert.doesNotMatch(html, /健康分|health\s*score/i);
  }
  const paramHtml = renderToStaticMarkup(
    React.createElement(cardsMod.EditorAgentCardRenderer, { card: cad3Cards[2] }),
  );
  assert.match(paramHtml, /CAD 尺寸依据：/);
  assert.match(paramHtml, /CV-102/);

  const placeHtml = renderToStaticMarkup(
    React.createElement(cardsMod.EditorAgentCardRenderer, { card: cad3Cards[1] }),
  );
  assert.match(placeHtml, /data-cad-region-navigator="true"/);
  assert.match(placeHtml, /data-cad-group-highlight="grp_rack"/);
  assert.match(placeHtml, /在场景高亮定位/);
  assert.match(placeHtml, /近似推荐 · 请高亮核对/);
  assert.match(placeHtml, /一键换为候选/);

  // 验证 ViewportDiagnosticBridge 的 CAD 区域高亮触发、toggle 再次点击取消与清除通知
  let currentKey: string | null = null;
  let observedKey: string | null = null;
  const unsubHighlight = viewportBridgeMod.subscribeCadPlacementHighlightChange((k) => {
    observedKey = k;
  });
  const unregBridge = viewportBridgeMod.registerSceneViewportDiagnosticBridge({
    collectRuntimeTelemetry: () => null,
    highlightCadPlacementRegion: (payload) => {
      currentKey = payload.highlightKey;
      return true;
    },
    clearCadPlacementHighlight: () => {
      currentKey = null;
    },
    getActiveCadPlacementHighlightKey: () => currentKey,
  });
  try {
    const sampleRegionPayload = (
      cad3Cards[1] as Extract<EditorAgentUiCard, { cardType: 'cad_equipment_placement_plan' }>
    ).regions![0].highlightPayload;
    const activated = viewportBridgeMod.triggerCadPlacementRegionHighlight(sampleRegionPayload, {
      focusCamera: true,
      toggleIfSame: true,
    });
    assert.equal(activated, true);
    assert.equal(observedKey, 'region:place_ssr_01:reg_asrs');
    // 再次点击同一区域自动取消高亮
    const toggledOff = viewportBridgeMod.triggerCadPlacementRegionHighlight(sampleRegionPayload, {
      focusCamera: true,
      toggleIfSame: true,
    });
    assert.equal(toggledOff, false);
    assert.equal(observedKey, null);
  } finally {
    unsubHighlight();
    unregBridge();
  }

  // 3. 验证卡片原地刷新时（updateCadAlignmentCardInMessages / updateCadEquipmentPlacementCardInMessages）自动废止旧 confirmToken
  const alignWithConfirm: EditorAgentUiCard = {
    ...(cad3Cards[0] as Extract<EditorAgentUiCard, { cardType: 'cad_alignment_preview' }>),
    confirmToken: 'tok_old_align',
  };
  const oldConfirmCard: ActionConfirmationCardPayload = {
    cardType: 'action_confirmation',
    confirmationId: 'cfm_old_align',
    confirmToken: 'tok_old_align',
    toolName: 'apply_align_models_to_cad',
    title: '旧确认单',
    summary: '旧摘要',
    riskTier: 'L2',
    requiredFeatures: ['agent.tools.write', 'agent.cad.build'],
    previewItems: [],
    undoHint: 'Ctrl+Z',
    status: 'PENDING',
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 600_000).toISOString(),
  };

  agentStoreMod.useEditorAgentStore.setState({
    messages: [
      {
        id: 'msg_cad3_align',
        role: 'assistant',
        content: '对齐预览',
        createdAt: new Date().toISOString(),
        uiCards: [alignWithConfirm, oldConfirmCard],
      },
    ],
    confirmationStates: { cfm_old_align: 'PENDING' },
  });

  agentStoreMod.useEditorAgentStore.getState().updateCadAlignmentCardInMessages('align_ssr_01', {
    ...(cad3Cards[0] as Extract<EditorAgentUiCard, { cardType: 'cad_alignment_preview' }>),
    summary: '已刷新为 +90° 朝向偏置',
  });

  const storeAfter = agentStoreMod.useEditorAgentStore.getState();
  assert.equal(storeAfter.confirmationStates['cfm_old_align'], 'CANCELLED');
  const updatedAlignCard = storeAfter.messages[0].uiCards?.[0];
  assert.equal(updatedAlignCard?.cardType, 'cad_alignment_preview');
  assert.equal(
    (updatedAlignCard as Extract<EditorAgentUiCard, { cardType: 'cad_alignment_preview' }>)
      .confirmToken,
    null,
  );
});

test('CAD 框选区域全链路闭环：状态机、sceneContext 透传、ToolRegistry 自动继承与切回全图、Drawer/Card/HUD 三端 SSR', async () => {
  const { generateKeyPairSync, sign } = await import('node:crypto');
  const { AgentConfirmationService } = await import(
    '../../electron/editor-agent/agentConfirmationService.ts'
  );
  const { AgentKnowledgeBase } = await import(
    '../../electron/editor-agent/agentKnowledgeBase.ts'
  );
  const { createAgentLicenseService } = await import(
    '../../electron/editor-agent/agentLicenseService.ts'
  );
  const { AgentLicenseVerifier } = await import(
    '../../electron/editor-agent/agentLicenseVerifier.ts'
  );
  const { AgentModelConfigStore } = await import(
    '../../electron/editor-agent/agentModelConfigStore.ts'
  );
  const { AgentOrchestratorService } = await import(
    '../../electron/editor-agent/agentOrchestratorService.ts'
  );
  const { EditorMachineFingerprint } = await import(
    '../../electron/license/editorMachineFingerprint.ts'
  );
  const {
    EDITOR_AGENT_FEATURES,
    EDITOR_AGENT_LICENSE_PRODUCT_CODE,
    EDITOR_AGENT_LICENSE_TOKEN_PREFIX,
  } = await import('../../electron/shared/editorAgent.ts');

  const scene = sceneDocMod.createEmptySceneDocument();
  scene.id = 'scene_cad_region_e2e';
  scene.name = 'CAD 框选测试车间';
  const cadEntityId = 'cad_floor2';
  scene.entityIds.push(cadEntityId);
  scene.entities[cadEntityId] = {
    id: cadEntityId,
    name: '二层输送线平面图',
    isFolder: false,
    visible: true,
    locked: true,
    parentId: null,
    childrenIds: [],
    components: {
      transform: {
        position: { x: 10, y: 6, z: -4 },
        rotation: { x: 0, y: Math.PI / 2, z: 0 },
        scale: { x: 1, y: 1, z: 1 },
      },
      cadReference: {
        sourcePath: 'C:/Drawings/floor2.dxf',
        sourceUrl: 'editor-asset://local/floor2.dxf',
        sourceFileSizeBytes: 1024,
        importMode: 'standard',
        sourceUnitCode: 4,
        sourceUnitName: '毫米 (mm)',
        unitDetection: 'insunits',
        unitScaleToMeters: 0.001,
        originMode: 'centered',
        lineColor: '#35d6ff',
        opacity: 0.8,
        layerStats: [{ name: 'EQ-RACK', entityCount: 2, polylineCount: 2, pointCount: 10 }],
        bounds: {
          min: { x: -10, y: 0, z: -8 },
          max: { x: 10, y: 0, z: 8 },
          center: { x: 0, y: 0, z: 0 },
          size: { x: 20, y: 0, z: 16 },
        },
        polylineCount: 2,
        pointCount: 10,
      },
    },
  };

  try {
    // 1. 解析旋转/抬高后的 CAD 目标实体（验证标高 Y=6m 与旋转后世界范围）
    const resolvedTarget = cadRegionSelMod.resolveTargetCadEntityForSelection(scene);
    assert.ok(resolvedTarget);
    assert.equal(resolvedTarget.cadEntityId, cadEntityId);
    assert.equal(resolvedTarget.groundYMeters, 6);
    assert.equal(resolvedTarget.worldBounds.widthMeters, 16, '旋转 90° 后 X/Z 跨度互换');
    assert.equal(resolvedTarget.worldBounds.depthMeters, 20);

    // 2. 状态机：启动框选 -> 过小区域被拒绝 -> 反向拖拽自动 normalize 并自动触发摆放事件
    const triggeredEvents: Array<{ width: number; depth: number; source: string }> = [];
    const unsubTrigger = cadRegionSelMod.subscribeCadRegionPlacementRequest((ev) => {
      triggeredEvents.push({
        width: ev.regionBounds.widthMeters,
        depth: ev.regionBounds.depthMeters,
        source: ev.source,
      });
    });
    try {
      cadRegionSelMod.startCadRegionSelection({
        cadEntityId,
        drawingName: resolvedTarget.drawingName,
        groundYMeters: resolvedTarget.groundYMeters,
        autoLaunchPlacementOnComplete: true,
      });
      assert.equal(cadRegionSelMod.getCadRegionSelectionSnapshot().phase, 'selecting');

      // 过小拖拽 (< 0.25m) 必须退回 selecting 并给出提示
      assert.equal(cadRegionSelMod.beginCadRegionDrag({ x: 10, z: 0 }), true);
      cadRegionSelMod.updateCadRegionDrag({ x: 10.1, z: 0.1 });
      const tooSmall = cadRegionSelMod.completeCadRegionDrag({ x: 10.1, z: 0.1 });
      assert.equal(tooSmall, null);
      assert.equal(cadRegionSelMod.getCadRegionSelectionSnapshot().phase, 'selecting');
      assert.match(cadRegionSelMod.getCadRegionSelectionSnapshot().notice ?? '', /过小/);

      // 反向拖拽（从大坐标向小坐标）自动归一化 min <= max，并自动触发 drag_complete 事件
      assert.equal(cadRegionSelMod.beginCadRegionDrag({ x: 18, z: 4 }), true);
      cadRegionSelMod.updateCadRegionDrag({ x: 4, z: -8 });
      const locked = cadRegionSelMod.completeCadRegionDrag({ x: 4, z: -8 });
      assert.ok(locked);
      assert.equal(locked.minX, 4);
      assert.equal(locked.maxX, 18);
      assert.equal(locked.minZ, -8);
      assert.equal(locked.maxZ, 4);
      assert.equal(locked.widthMeters, 14);
      assert.equal(locked.depthMeters, 12);
      assert.equal(locked.groundYMeters, 6);
      assert.equal(cadRegionSelMod.getCadRegionSelectionSnapshot().phase, 'selected');
      assert.equal(triggeredEvents.length, 1);
      assert.equal(triggeredEvents[0].source, 'drag_complete');

      // 3. sceneContext 自动透传 activeCadSelectionRegion
      const ctx = uiUtilsMod.buildEditorSceneContextSummary(scene, []);
      assert.ok(ctx.activeCadSelectionRegion);
      assert.equal(ctx.activeCadSelectionRegion.minX, 4);
      assert.equal(ctx.activeCadSelectionRegion.maxX, 18);
      assert.equal(ctx.activeCadSelectionRegion.groundYMeters, 6);

      // 4. ToolRegistry 自动继承活跃框选区域，传 ignoreActiveRegionSelection=true 时强制全图
      // 两排货架在局部坐标 (0, -4) 和 (0, 4)，绕 Y 旋转 +90° 且平移 (10, 6, -4) 后世界坐标分别为 (6, -4) 与 (14, -4)
      const mockParse: CadReferenceParseResult = {
        sourceUnitCode: 4,
        sourceUnitName: '毫米 (mm)',
        unitDetection: 'insunits',
        unitScaleToMeters: 0.001,
        polylineCount: 2,
        pointCount: 10,
        budgetLimited: false,
        bounds: {
          min: { x: -10, y: 0, z: -8 },
          max: { x: 10, y: 0, z: 8 },
          center: { x: 0, y: 0, z: 0 },
          size: { x: 20, y: 0, z: 16 },
        },
        layerStats: [{ name: 'EQ-RACK', entityCount: 2, polylineCount: 2, pointCount: 10 }],
        layers: [
          {
            name: 'EQ-RACK',
            positions: new Float32Array([
              // 局部货架 1: x∈[-2,2], z∈[-5,-3] -> 旋转+90°后 (z,-x) -> (-4, 0) + (10,-4) = 世界 (6, -4)（落在 x∈[4,18],z∈[-8,4] 内）
              -2, 0, -5, 2, 0, -5, 2, 0, -3, -2, 0, -3, -2, 0, -5,
              // 局部货架 2: x∈[-2,2], z∈[-16,-14] -> 旋转+90°后 (-15, 0) + (10,-4) = 世界 (-5, -4)（落在选框外）
              -2, 0, -16, 2, 0, -16, 2, 0, -14, -2, 0, -14, -2, 0, -16,
            ]),
            polylinePointCounts: new Uint32Array([5, 5]),
            entityCount: 2,
            polylineCount: 2,
            pointCount: 10,
          },
        ],
      };

      const testAdapter: import('../../src/editor/agent/toolRegistry.ts').EditorAgentHostAdapter = {
        getSnapshot: () => ({
          scene,
          history: historyMod.createCommandHistory(),
          hierarchySelectionIds: [],
          runtimeMode: 'edit',
          projectAssets: [
            {
              id: 'asset_rack_1',
              name: '高位货架.glb',
              displayName: '高位重型货架',
              path: 'Assets/Models/rack/model.glb',
              sourceUrl: 'editor-asset://local/rack.glb',
              kind: 'model',
              libraryKind: 'model',
              deviceType: 'rack',
              lengthUnit: 'm',
              unitScaleToMeters: 1,
            },
          ],
        }),
        commitSceneAndHistory: () => undefined,
        loadCadParseResults: async () => ({ [cadEntityId]: mockParse }),
      };

      const inheritedRes = await registryMod.invokeEditorAgentRendererTool(
        {
          invocationId: 'inv_region_auto',
          sessionId: 'ses_region',
          toolName: 'preview_cad_equipment_placement',
          args: {},
        },
        testAdapter,
      );
      assert.equal(inheritedRes.ok, true);
      const inheritedCard = inheritedRes.uiCards?.[0] as Extract<
        EditorAgentUiCard,
        { cardType: 'cad_equipment_placement_plan' }
      >;
      assert.ok(inheritedCard.options.regionBounds, '未显式传参时应自动继承视口活跃框选区域');
      assert.equal(inheritedCard.counts.totalPlannedModels, 1, '框选区内仅应识别出 1 台货架');

      // 4.5 多张 CAD 场景下：即使第一张 CAD 排在前面且未选中第二张 CAD，无参调用工具仍应自动命中框选所属 CAD 及其选区
      const multiCadScene = structuredClone(scene);
      const firstCadId = 'cad_floor1';
      multiCadScene.entityIds = [firstCadId, cadEntityId];
      multiCadScene.selectedEntityId = null;
      multiCadScene.entities[firstCadId] = {
        ...structuredClone(scene.entities[cadEntityId]),
        id: firstCadId,
        name: '一层总平面图',
        components: {
          ...structuredClone(scene.entities[cadEntityId].components),
          transform: {
            position: { x: 0, y: 0, z: 0 },
            rotation: { x: 0, y: 0, z: 0 },
            scale: { x: 1, y: 1, z: 1 },
          },
        },
      };
      const multiCadAdapter = {
        ...testAdapter,
        getSnapshot: () => ({
          ...testAdapter.getSnapshot(),
          scene: multiCadScene,
        }),
        loadCadParseResults: async () => ({
          [firstCadId]: mockParse,
          [cadEntityId]: mockParse,
        }),
      };
      const multiInspectRes = await registryMod.invokeEditorAgentRendererTool(
        {
          invocationId: 'inv_multi_cad_inspect',
          sessionId: 'ses_region',
          toolName: 'inspect_cad_equipment_features',
          args: {},
        },
        multiCadAdapter,
      );
      assert.equal(multiInspectRes.ok, true);
      assert.equal(
        (multiInspectRes.data as { cadEntityId?: string }).cadEntityId,
        cadEntityId,
        '多张 CAD 场景下未传 cadEntityId 时必须自动锁定当前活跃框选所属的 CAD 实体（cad_floor2）而非第一张 CAD',
      );
      assert.equal(
        (multiInspectRes.data as { totalFeatures?: number }).totalFeatures,
        1,
        '多张 CAD 自动继承活跃选区时只应提取框选区内的 1 台设备',
      );

      // 卡片切回全图重算（不复用旧框选 planId，验证会产出独立的全图 planId）
      const fullRecalcCard = await registryMod.recalculateCadEquipmentPlacementForCard(
        {
          cadEntityId,
          regionBounds: null,
          ignoreActiveRegionSelection: true,
        },
        testAdapter,
      );
      assert.ok(fullRecalcCard);
      assert.equal(fullRecalcCard.options.regionBounds, undefined);
      assert.notEqual(
        fullRecalcCard.planId,
        inheritedCard.planId,
        '切回全图摆放时应重新计算全图 planId，不与旧框选方案共享 planId',
      );
      assert.equal(fullRecalcCard.counts.totalPlannedModels, 2, '切回全图后应识别出全部 2 台货架');

      // 卡片重签 L2 确认单必须保留“框选区域”标题及“框选范围/归属分组”预览项
      let issuedConfirmationReq: Record<string, unknown> | null = null;
      const mockIssueApi = {
        issueConfirmation: async (req: Record<string, unknown>) => {
          issuedConfirmationReq = req;
          return { ok: true, card: null };
        },
      } as unknown as Parameters<
        ReturnType<typeof agentStoreMod.useEditorAgentStore.getState>['issueConfirmationForCadEquipmentPlacement']
      >[2];
      await agentStoreMod.useEditorAgentStore
        .getState()
        .issueConfirmationForCadEquipmentPlacement(inheritedCard, 'ses_region', mockIssueApi);
      assert.ok(issuedConfirmationReq);
      assert.match(String(issuedConfirmationReq['title'] ?? ''), /框选区域/);
      const issuedPreviewItems = (issuedConfirmationReq['previewItems'] ?? []) as Array<{
        label: string;
        value: string;
      }>;
      assert.ok(
        issuedPreviewItems.some((item) => item.label === '框选范围' && item.value.includes('14.0m × 12.0m')),
        '重签框选方案确认单必须展示框选范围',
      );
      assert.ok(
        issuedPreviewItems.some((item) => item.label === '归属分组'),
        '重签框选方案确认单必须展示归属分组',
      );

      // 5. 主进程 Orchestrator 区域路由：对话“在这个区域摆模型”与 cad_equipment_place 均透传 regionBounds
      const orchDir = await mkdtemp(path.join(temporaryDir, 'cad-region-orch-'));
      const { publicKey, privateKey } = generateKeyPairSync('ed25519');
      const payload = {
        schemaVersion: 2,
        licenseId: 'lic_region_test',
        productCode: EDITOR_AGENT_LICENSE_PRODUCT_CODE,
        customerName: '框选测试',
        edition: 'AGENT_ENTERPRISE',
        features: [...EDITOR_AGENT_FEATURES],
        quotas: null,
        machineBindingMode: 'UNBOUND',
        machineCode: null,
        machineCodes: [],
        issuedAt: '2026-01-01T00:00:00.000Z',
        notBefore: '2026-01-01T00:00:00.000Z',
        expiresAt: '2027-01-01T00:00:00.000Z',
        remark: '框选测试证',
      };
      const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
      const signingInput = Buffer.from(
        `${EDITOR_AGENT_LICENSE_TOKEN_PREFIX}.${payloadB64}`,
        'ascii',
      );
      const sigB64 = sign(null, signingInput, privateKey).toString('base64url');
      const token = `${EDITOR_AGENT_LICENSE_TOKEN_PREFIX}.${payloadB64}.${sigB64}`;
      const mockCipher = {
        isEncryptionAvailable: () => false,
        encryptString: (s: string) => Buffer.from(s, 'utf8'),
        decryptString: (b: Buffer) => b.toString('utf8'),
      };
      const licenseSvc = createAgentLicenseService({
        userDataDir: orchDir,
        safeStorage: mockCipher,
        verifier: new AgentLicenseVerifier({ publicKey }),
        machineFingerprint: EditorMachineFingerprint.fixedForTest('CDP-MC-V1-REG1000000000001'),
        clock: () => new Date('2026-06-01T00:00:00.000Z'),
        envLicenseFilePath: null,
        installDir: null,
      });
      assert.equal(licenseSvc.activate(token).ok, true);

      const modelStore = new AgentModelConfigStore({
        userDataDir: orchDir,
        safeStorage: mockCipher,
      });
      const kb = new AgentKnowledgeBase({ userDataDir: orchDir });
      const confirmSvc = new AgentConfirmationService({ licenseService: licenseSvc });
      const orchestrator = new AgentOrchestratorService({
        userDataDir: orchDir,
        licenseService: licenseSvc,
        modelConfigStore: modelStore,
        knowledgeBase: kb,
        confirmationService: confirmSvc,
      });
      orchestrator.registerRendererTools([...registryMod.EDITOR_AGENT_RENDERER_TOOL_DEFINITIONS]);

      const capturedToolArgs: Array<{ toolName: string; args: Record<string, unknown> }> = [];
      orchestrator.setRendererToolDispatcher((req) => {
        capturedToolArgs.push({ toolName: req.toolName, args: req.args });
        void registryMod.invokeEditorAgentRendererTool(req, testAdapter).then((resp) => {
          orchestrator.handleRendererToolResponse(resp);
        });
      });

      const donePromise = new Promise<void>((resolve) => {
        orchestrator.setStreamEventHandler((ev) => {
          if (ev.type === 'done' || ev.type === 'error') resolve();
        });
      });
      const chatRes = orchestrator.sendChatStream({
        prompt: '请在这个区域摆放模型',
        sceneContext: ctx,
      });
      assert.equal(chatRes.ok, true);
      await donePromise;
      assert.ok(
        capturedToolArgs.some(
          (call) =>
            call.toolName === 'preview_cad_equipment_placement' &&
            (call.args.regionBounds as { minX?: number } | undefined)?.minX === 4,
        ),
        '本地确定性对话在已有 activeCadSelectionRegion 时必须透传 regionBounds 给 preview_cad_equipment_placement',
      );

      // 5.2 已有活跃框选区域，但用户明确要求“不用管框选，按整张 CAD 图纸摆放模型” => 必须传 ignoreActiveRegionSelection: true
      capturedToolArgs.length = 0;
      const doneFullPromise = new Promise<void>((resolve) => {
        orchestrator.setStreamEventHandler((ev) => {
          if (ev.type === 'done' || ev.type === 'error') resolve();
        });
      });
      const fullChatRes = orchestrator.sendChatStream({
        prompt: '不用管框选，按整张 CAD 图纸摆放模型',
        sceneContext: ctx,
      });
      assert.equal(fullChatRes.ok, true);
      await doneFullPromise;
      assert.ok(
        capturedToolArgs.some(
          (call) =>
            call.toolName === 'preview_cad_equipment_placement' &&
            call.args.ignoreActiveRegionSelection === true &&
            call.args.regionBounds === undefined,
        ),
        '用户明确指令全图/忽略框选时，本地路由必须传 ignoreActiveRegionSelection=true 而不得强行套用旧框选区域',
      );

      // 5.3 已有活跃框选区域，用户问“查看这个框选区域里有哪些设备” => 必须路由到 inspect_cad_equipment_features 而非建墙
      capturedToolArgs.length = 0;
      const doneInspectPromise = new Promise<void>((resolve) => {
        orchestrator.setStreamEventHandler((ev) => {
          if (ev.type === 'done' || ev.type === 'error') resolve();
        });
      });
      const inspectChatRes = orchestrator.sendChatStream({
        prompt: '查看这个框选区域里有哪些设备',
        sceneContext: ctx,
      });
      assert.equal(inspectChatRes.ok, true);
      await doneInspectPromise;
      assert.ok(
        capturedToolArgs.some(
          (call) =>
            call.toolName === 'inspect_cad_equipment_features' &&
            (call.args.regionBounds as { minX?: number } | undefined)?.minX === 4,
        ),
        '询问框选区域内有哪些设备时必须路由到 inspect_cad_equipment_features 并透传 regionBounds',
      );
      orchestrator.dispose();

      // 6. SSR 验证：Drawer / Card（含与不含 regionBounds）/ 3D 视口 HUD（编辑态与预览态）
      liteStoreMod.useAgentLicenseLiteStore.getState().setLicenseStatus(makeLicenseSnapshot('ACTIVE'));
      liteStoreMod.useAgentLicenseLiteStore.getState().setDrawerOpen(true);
      Object.assign(
        liteStoreMod.useAgentLicenseLiteStore.getInitialState(),
        liteStoreMod.useAgentLicenseLiteStore.getState(),
      );
      const drawerWithRegionHtml = renderToStaticMarkup(React.createElement(hostMod.EditorAgentHost));
      assert.match(drawerWithRegionHtml, /data-cad-region-select-btn="true"/);
      assert.match(drawerWithRegionHtml, /data-cad-selected-region-bar="true"/);
      assert.match(drawerWithRegionHtml, /data-cad-selected-place-btn="true"/);
      assert.match(drawerWithRegionHtml, /14\.0m × 12\.0m/);

      const hudSelectedHtml = renderToStaticMarkup(
        React.createElement(cadRegionHudMod.CadRegionSelectionHud, { isRuntimePreview: false }),
      );
      assert.match(hudSelectedHtml, /data-cad-region-selection-hud="selected"/);
      assert.match(hudSelectedHtml, /data-cad-hud-place-btn="true"/);
      assert.match(hudSelectedHtml, /用智能体在此区域摆模型/);

      // 流式生成忙碌态与选区提示文案在 selected 态也必须正确呈现
      cadRegionSelMod.setCadRegionPlacementBusy(true);
      cadRegionSelMod.setCadRegionSelectionNotice('智能体正在执行上一个任务');
      const hudBusyHtml = renderToStaticMarkup(
        React.createElement(cadRegionHudMod.CadRegionSelectionHud, { isRuntimePreview: false }),
      );
      assert.match(hudBusyHtml, /智能体生成中…/);
      assert.match(hudBusyHtml, /智能体正在执行上一个任务/);
      cadRegionSelMod.setCadRegionPlacementBusy(false);
      cadRegionSelMod.setCadRegionSelectionNotice(null);

      const hudPreviewHtml = renderToStaticMarkup(
        React.createElement(cadRegionHudMod.CadRegionSelectionHud, { isRuntimePreview: true }),
      );
      assert.equal(hudPreviewHtml, '', '运行预览态严禁渲染 CAD 区域框选 HUD');

      const cardWithRegionHtml = renderToStaticMarkup(
        React.createElement(cardsMod.EditorAgentCardRenderer, { card: inheritedCard }),
      );
      assert.match(cardWithRegionHtml, /data-cad-card-region-bounds="true"/);
      assert.match(cardWithRegionHtml, /data-cad-card-reselect-region="true"/);
      assert.match(cardWithRegionHtml, /data-cad-card-reset-full-drawing="true"/);

      const cardFullHtml = renderToStaticMarkup(
        React.createElement(cardsMod.EditorAgentCardRenderer, { card: fullRecalcCard }),
      );
      assert.match(cardFullHtml, /data-cad-card-start-region-select="true"/);
    } finally {
      unsubTrigger();
    }
  } finally {
    cadRegionSelMod.clearCadRegionSelection();
  }
});

test('CAD 框选完成后询问选模闭环：目录排序筛选、派发构建、ToolRegistry/卡片原地重算、本地对话路径透传与原生 dialog SSR', async () => {
  const { generateKeyPairSync, sign } = await import('node:crypto');
  const {
    EDITOR_AGENT_FEATURES,
    EDITOR_AGENT_LICENSE_PRODUCT_CODE,
    EDITOR_AGENT_LICENSE_TOKEN_PREFIX,
  } = await import('../../electron/shared/editorAgent.ts');
  const { createAgentLicenseService } = await import(
    '../../electron/editor-agent/agentLicenseService.ts'
  );
  const { AgentLicenseVerifier } = await import(
    '../../electron/editor-agent/agentLicenseVerifier.ts'
  );
  const { EditorMachineFingerprint } = await import(
    '../../electron/license/editorMachineFingerprint.ts'
  );
  const { AgentModelConfigStore } = await import(
    '../../electron/editor-agent/agentModelConfigStore.ts'
  );
  const { AgentKnowledgeBase } = await import(
    '../../electron/editor-agent/agentKnowledgeBase.ts'
  );
  const { AgentConfirmationService } = await import(
    '../../electron/editor-agent/agentConfirmationService.ts'
  );
  const { AgentOrchestratorService } = await import(
    '../../electron/editor-agent/agentOrchestratorService.ts'
  );

  const sampleAssets = [
    {
      id: 'asset_conv_1',
      name: '滚筒输送机.glb',
      displayName: '动力滚筒输送机',
      path: 'Assets/Models/conveyor/roller.glb',
      sourceUrl: 'editor-asset://local/roller.glb',
      kind: 'model' as const,
      libraryKind: 'model' as const,
      deviceType: 'conveyor',
      lengthUnit: 'meter' as const,
      unitScaleToMeters: 1,
    },
    {
      id: 'asset_rack_1',
      name: '高位货架.glb',
      displayName: '高位重型货架',
      path: 'Assets/Models/rack/heavy_rack.glb',
      sourceUrl: 'editor-asset://local/heavy_rack.glb',
      kind: 'model' as const,
      libraryKind: 'model' as const,
      deviceType: 'rack',
      lengthUnit: 'meter' as const,
      unitScaleToMeters: 1,
      parameterConfig: {
        schemaVersion: 1,
        parameters: [
          {
            key: 'length',
            label: '长度',
            type: 'number' as const,
            defaultValue: 6,
            min: 2,
            max: 20,
            unit: 'm',
          },
        ],
      },
    },
    {
      id: 'scene_asset_srm_1',
      name: '巷道堆垛机.glb',
      displayName: '双立柱堆垛机',
      path: 'Assets/Models/stacker/srm.glb',
      sourceUrl: 'editor-asset://local/srm.glb',
      kind: 'model' as const,
      libraryKind: 'model' as const,
      deviceType: 'stacker',
      lengthUnit: 'meter' as const,
      unitScaleToMeters: 1,
    },
  ];

  // 1. 目录排序与筛选：命中本区 CAD 货架特征时，高位重型货架必须置顶并标记 isCadRecommended
  const mockRackGroup = {
    groupKey: 'grp_rack_1',
    category: 'rack' as const,
    categoryLabel: '货架 / 立库库位',
    layerName: 'EQ-RACK',
    blockName: 'RACK_BLK',
    displayName: 'RACK_BLK [货架 / 立库库位]',
    sourceKind: 'block_instance' as const,
    avgLengthMeters: 8,
    avgDepthMeters: 1.2,
    sampleAssetCodes: ['RACK-01'],
    zoneNames: ['立库区'],
    regionName: '框选区域',
    regionSource: 'user_selection' as const,
    features: [
      {
        featureId: 'f1',
        groupKey: 'grp_rack_1',
        category: 'rack' as const,
        categoryLabel: '货架 / 立库库位',
        sourceKind: 'block_instance' as const,
        layerName: 'EQ-RACK',
        blockName: 'RACK_BLK',
        displayLabel: 'RACK_BLK',
        center: { x: 6, z: -4 },
        groundYMeters: 0,
        lengthMeters: 8,
        depthMeters: 1.2,
        rotationY: 0,
        extractedAssetCode: 'RACK-01',
        extractedDimensions: null,
        nearbyAnnotations: [],
        zoneName: '立库区',
        regionName: '框选区域',
        regionSource: 'user_selection' as const,
      },
    ],
  };

  const builtCatalog = cadRegionPickerMod.buildCadRegionModelCatalog({
    assets: sampleAssets,
    cadGroups: [mockRackGroup],
  });
  assert.equal(builtCatalog.items.length, 3);
  assert.equal(builtCatalog.items[0].assetPath, sampleAssets[1].path, '匹配度最高的货架应置顶');
  assert.equal(builtCatalog.items[0].isCadRecommended, true);
  assert.equal(builtCatalog.items[0].hasParameters, true);
  assert.equal(
    builtCatalog.items.find((i) => i.assetPath === sampleAssets[2].path)?.sourceKind,
    'scene',
    '场景兜底模型必须标记 sourceKind=scene',
  );
  assert.equal(builtCatalog.scanSummary.totalFeatures, 1);
  assert.equal(builtCatalog.scanSummary.totalGroups, 1);

  const filteredBySearch = cadRegionPickerMod.filterCadRegionModelCatalog(builtCatalog.items, {
    query: '滚筒',
    categoryFilter: 'all',
  });
  assert.equal(filteredBySearch.length, 1);
  assert.equal(filteredBySearch[0].assetPath, sampleAssets[0].path);

  const filteredByCategory = cadRegionPickerMod.filterCadRegionModelCatalog(builtCatalog.items, {
    categoryFilter: 'stacker',
  });
  assert.equal(filteredByCategory.length, 1);
  assert.equal(filteredByCategory[0].assetPath, sampleAssets[2].path);

  // 2. 派发参数构建：指定模型 / 自动匹配+类型筛选 / 占位体块 / 自定义自然语言对话
  const regionEvent = {
    cadEntityId: 'cad_pick_1',
    drawingName: '一期车间平面图',
    source: 'drag_complete' as const,
    regionBounds: {
      cadEntityId: 'cad_pick_1',
      drawingName: '一期车间平面图',
      minX: 4,
      maxX: 18,
      minZ: -8,
      maxZ: 4,
      groundYMeters: 0,
      widthMeters: 14,
      depthMeters: 12,
      centerX: 11,
      centerZ: -2,
      label: '框选区域',
    },
  };

  const specificDispatch = cadRegionPickerMod.buildCadRegionPlacementDispatch({
    event: regionEvent,
    choice: {
      mode: 'specific_model',
      preferredAssetPath: sampleAssets[1].path,
      preferredAssetName: '高位重型货架',
      autoFitParameters: true,
      rotationOffsetDeg: 90,
    },
  });
  assert.equal(specificDispatch.dispatchKind, 'workflow');
  assert.match(specificDispatch.promptLabel, /高位重型货架/);
  assert.equal(specificDispatch.workflowParams.preferredPlacementMode, 'model_asset');
  assert.equal(specificDispatch.workflowParams.preferredAssetPath, sampleAssets[1].path);
  assert.equal(specificDispatch.workflowParams.preferredAssetName, '高位重型货架');
  assert.equal(specificDispatch.workflowParams.preferredRotationOffsetDeg, 90);

  const autoCatDispatch = cadRegionPickerMod.buildCadRegionPlacementDispatch({
    event: regionEvent,
    choice: {
      mode: 'auto_recommend',
      categoryFilter: ['rack', 'stacker'],
      autoFitParameters: false,
    },
  });
  assert.equal(autoCatDispatch.dispatchKind, 'workflow');
  assert.deepEqual(autoCatDispatch.workflowParams.categoryFilter, ['rack', 'stacker']);
  assert.equal(autoCatDispatch.workflowParams.autoFitParameters, false);

  const placeholderDispatch = cadRegionPickerMod.buildCadRegionPlacementDispatch({
    event: regionEvent,
    choice: {
      mode: 'placeholder',
    },
  });
  assert.equal(placeholderDispatch.dispatchKind, 'workflow');
  assert.equal(placeholderDispatch.workflowParams.preferredPlacementMode, 'placeholder');

  const chatDispatch = cadRegionPickerMod.buildCadRegionPlacementDispatch({
    event: regionEvent,
    choice: {
      mode: 'specific_model',
      preferredAssetPath: sampleAssets[0].path,
      preferredAssetName: '动力滚筒输送机',
      customInstruction: '沿东侧通道顺着对齐摆放',
      dispatchAsChat: true,
    },
  });
  assert.equal(chatDispatch.dispatchKind, 'chat');
  assert.match(chatDispatch.promptLabel, /Assets\/Models\/conveyor\/roller\.glb/);
  assert.match(chatDispatch.promptLabel, /沿东侧通道顺着对齐摆放/);

  // 3. ToolRegistry + 卡片原地重算 + 本地确定性对话透传指定模型路径
  const scene = sceneDocMod.createEmptySceneDocument();
  scene.id = 'scene_cad_picker_e2e';
  scene.name = '框选选模验证场景';
  scene.entityIds.push('cad_pick_1');
  scene.entities['cad_pick_1'] = {
    id: 'cad_pick_1',
    name: '一期车间平面图',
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
        sourcePath: 'C:/Drawings/plant1.dxf',
        sourceUrl: 'editor-asset://local/plant1.dxf',
        sourceFileSizeBytes: 512,
        importMode: 'standard',
        sourceUnitCode: 4,
        sourceUnitName: '毫米 (mm)',
        unitDetection: 'insunits',
        unitScaleToMeters: 0.001,
        originMode: 'centered',
        lineColor: '#35d6ff',
        opacity: 0.8,
        layerStats: [],
        bounds: {
          min: { x: -20, y: 0, z: -20 },
          max: { x: 20, y: 0, z: 20 },
          center: { x: 0, y: 0, z: 0 },
          size: { x: 40, y: 0, z: 40 },
        },
        polylineCount: 0,
        pointCount: 0,
      },
    },
  };
  const emptyParse: CadReferenceParseResult = {
    sourceUnitCode: 4,
    sourceUnitName: '毫米 (mm)',
    unitDetection: 'insunits',
    unitScaleToMeters: 0.001,
    polylineCount: 0,
    pointCount: 0,
    budgetLimited: false,
    bounds: {
      min: { x: -20, y: 0, z: -20 },
      max: { x: 20, y: 0, z: 20 },
      center: { x: 0, y: 0, z: 0 },
      size: { x: 40, y: 0, z: 40 },
    },
    layerStats: [],
    layers: [],
  };
  const pickerTestAdapter: import('../../src/editor/agent/toolRegistry.ts').EditorAgentHostAdapter =
    {
      getSnapshot: () => ({
        scene,
        history: historyMod.createCommandHistory(),
        hierarchySelectionIds: [],
        runtimeMode: 'edit',
        projectAssets: sampleAssets,
      }),
      commitSceneAndHistory: () => undefined,
      loadCadParseResults: async () => ({ cad_pick_1: emptyParse }),
    };

  const blankRegionRes = await registryMod.invokeEditorAgentRendererTool(
    {
      invocationId: 'inv_blank_preferred',
      sessionId: 'ses_picker',
      toolName: 'preview_cad_equipment_placement',
      args: specificDispatch.workflowParams,
    },
    pickerTestAdapter,
  );
  assert.equal(blankRegionRes.ok, true);
  const blankCard = blankRegionRes.uiCards?.[0] as Extract<
    EditorAgentUiCard,
    { cardType: 'cad_equipment_placement_plan' }
  >;
  assert.equal(blankCard.counts.totalPlannedModels, 1, '空白框选区指定模型后必须生成 1 台待摆模型');
  assert.equal(blankCard.options.preferredAssetPath, sampleAssets[1].path);
  assert.equal(blankCard.options.preferredAssetName, '高位重型货架');

  // 在卡片上原地替换空白选区合成组为输送机，验证透传 preferredAssetPath 不丢组且成功替换
  const syntheticGroupKey = blankCard.groups[0].groupKey;
  const recalcReplaced = await registryMod.recalculateCadEquipmentPlacementForCard(
    {
      planId: blankCard.planId,
      cadEntityId: blankCard.cadEntityId,
      regionBounds: blankCard.options.regionBounds,
      preferredAssetPath: blankCard.options.preferredAssetPath,
      preferredPlacementMode: blankCard.options.preferredPlacementMode,
      preferredRotationOffsetDeg: blankCard.options.preferredRotationOffsetDeg,
      groupOverrides: {
        [syntheticGroupKey]: {
          placementMode: 'model_asset',
          assetPath: sampleAssets[0].path,
          rotationOffsetDeg: 180,
          autoFitParameters: true,
        },
      },
    },
    pickerTestAdapter,
  );
  assert.ok(recalcReplaced);
  assert.equal(recalcReplaced.groups.length, 1);
  assert.equal(recalcReplaced.groups[0].selectedAssetPath, sampleAssets[0].path);
  assert.equal(recalcReplaced.groups[0].rotationOffsetDeg, 180);
  assert.equal(
    recalcReplaced.options.preferredAssetName,
    undefined,
    '卡片原地将空白区全部组替换为另一款模型后，options 不得残留旧指定模型名',
  );

  // 验证卡片重签确认单展示“指定模型”，而在全部替换后的卡片重签确认单不得残留旧模型名
  let issuedPickerConfirm: Record<string, unknown> | null = null;
  const mockPickerConfirmApi = {
    issueConfirmation: async (req: Record<string, unknown>) => {
      issuedPickerConfirm = req;
      return { ok: true, card: null };
    },
  } as unknown as Parameters<
    ReturnType<
      typeof agentStoreMod.useEditorAgentStore.getState
    >['issueConfirmationForCadEquipmentPlacement']
  >[2];
  await agentStoreMod.useEditorAgentStore
    .getState()
    .issueConfirmationForCadEquipmentPlacement(blankCard, 'ses_picker', mockPickerConfirmApi);
  assert.ok(issuedPickerConfirm);
  const pickerConfirmItems = (issuedPickerConfirm['previewItems'] ?? []) as Array<{
    label: string;
    value: string;
  }>;
  assert.ok(
    pickerConfirmItems.some(
      (item) => item.label === '指定模型' && item.value === '高位重型货架',
    ),
  );

  issuedPickerConfirm = null;
  await agentStoreMod.useEditorAgentStore
    .getState()
    .issueConfirmationForCadEquipmentPlacement(recalcReplaced, 'ses_picker', mockPickerConfirmApi);
  assert.ok(issuedPickerConfirm);
  const replacedConfirmItems = (issuedPickerConfirm['previewItems'] ?? []) as Array<{
    label: string;
    value: string;
  }>;
  assert.equal(
    replacedConfirmItems.some((item) => item.label === '指定模型'),
    false,
    '全部组手动替换后，L2 确认单不得残留旧的「指定模型」预览项误导用户',
  );

  // 验证 Orchestrator 本地确定性对话回退能从 chatDispatch prompt 中提取指定模型路径并透传
  const orchDir = await mkdtemp(path.join(temporaryDir, 'cad-picker-orch-'));
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const payload = {
    schemaVersion: 2,
    licenseId: 'lic_picker_test',
    productCode: EDITOR_AGENT_LICENSE_PRODUCT_CODE,
    customerName: '选模测试',
    edition: 'AGENT_ENTERPRISE',
    features: [...EDITOR_AGENT_FEATURES],
    quotas: null,
    machineBindingMode: 'UNBOUND',
    machineCode: null,
    machineCodes: [],
    issuedAt: '2026-01-01T00:00:00.000Z',
    notBefore: '2026-01-01T00:00:00.000Z',
    expiresAt: '2027-01-01T00:00:00.000Z',
    remark: '选模测试证',
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sigB64 = sign(
    null,
    Buffer.from(`${EDITOR_AGENT_LICENSE_TOKEN_PREFIX}.${payloadB64}`, 'ascii'),
    privateKey,
  ).toString('base64url');
  const mockCipher = {
    isEncryptionAvailable: () => false,
    encryptString: (s: string) => Buffer.from(s, 'utf8'),
    decryptString: (b: Buffer) => b.toString('utf8'),
  };
  const licenseSvc = createAgentLicenseService({
    userDataDir: orchDir,
    safeStorage: mockCipher,
    verifier: new AgentLicenseVerifier({ publicKey }),
    machineFingerprint: EditorMachineFingerprint.fixedForTest('CDP-MC-V1-PICK000000000001'),
    clock: () => new Date('2026-06-01T00:00:00.000Z'),
    envLicenseFilePath: null,
    installDir: null,
  });
  assert.equal(licenseSvc.activate(`${EDITOR_AGENT_LICENSE_TOKEN_PREFIX}.${payloadB64}.${sigB64}`).ok, true);
  const orchestrator = new AgentOrchestratorService({
    userDataDir: orchDir,
    licenseService: licenseSvc,
    modelConfigStore: new AgentModelConfigStore({ userDataDir: orchDir, safeStorage: mockCipher }),
    knowledgeBase: new AgentKnowledgeBase({ userDataDir: orchDir }),
    confirmationService: new AgentConfirmationService({ licenseService: licenseSvc }),
  });
  orchestrator.registerRendererTools([...registryMod.EDITOR_AGENT_RENDERER_TOOL_DEFINITIONS]);
  const capturedCalls: Array<{ toolName: string; args: Record<string, unknown> }> = [];
  orchestrator.setRendererToolDispatcher((req) => {
    capturedCalls.push({ toolName: req.toolName, args: req.args });
    void registryMod.invokeEditorAgentRendererTool(req, pickerTestAdapter).then((resp) => {
      orchestrator.handleRendererToolResponse(resp);
    });
  });
  cadRegionSelMod.setSelectedCadRegion(regionEvent.regionBounds);
  try {
    const ctx = uiUtilsMod.buildEditorSceneContextSummary(scene, []);
    const chatDone = new Promise<void>((resolve) => {
      orchestrator.setStreamEventHandler((ev) => {
        if (ev.type === 'done' || ev.type === 'error') resolve();
      });
    });
    assert.equal(
      orchestrator.sendChatStream({ prompt: chatDispatch.promptLabel, sceneContext: ctx }).ok,
      true,
    );
    await chatDone;
    assert.ok(
      capturedCalls.some(
        (c) =>
          c.toolName === 'preview_cad_equipment_placement' &&
          c.args.preferredAssetPath === sampleAssets[0].path &&
          (c.args.regionBounds as { minX?: number } | undefined)?.minX === 4,
      ),
      '本地确定性对话回退必须提取并透传用户通过询问框指定的模型路径与框选区域',
    );

    // 回归：含中文括号路径 + 朝向偏置 + 关闭参数拟合 + 补充要求含“全图”不得误丢 regionBounds 或截断路径
    const parenPath = 'Assets/Models/rack/高位货架（标准版）.glb';
    const richChatDispatch = cadRegionPickerMod.buildCadRegionPlacementDispatch({
      event: regionEvent,
      choice: {
        mode: 'specific_model',
        preferredAssetPath: parenPath,
        preferredAssetName: '高位货架（标准版）',
        autoFitParameters: false,
        rotationOffsetDeg: 90,
        customInstruction: '参考全图其他货架朝向保持一致',
        dispatchAsChat: true,
      },
    });
    capturedCalls.length = 0;
    const richDone = new Promise<void>((resolve) => {
      orchestrator.setStreamEventHandler((ev) => {
        if (ev.type === 'done' || ev.type === 'error') resolve();
      });
    });
    assert.equal(
      orchestrator.sendChatStream({ prompt: richChatDispatch.promptLabel, sceneContext: ctx }).ok,
      true,
    );
    await richDone;
    assert.ok(
      capturedCalls.some(
        (c) =>
          c.toolName === 'preview_cad_equipment_placement' &&
          c.args.preferredAssetPath === parenPath &&
          c.args.preferredRotationOffsetDeg === 90 &&
          c.args.autoFitParameters === false &&
          (c.args.regionBounds as { minX?: number } | undefined)?.minX === 4,
      ),
      '含中文括号路径、旋转偏置、关闭自动调参及“参考全图”补充说明时必须完整无损透传且保留框选区域',
    );

    // 回归：自动匹配 + 限定设备类别 走对话模式也能透传 categoryFilter
    const catChatDispatch = cadRegionPickerMod.buildCadRegionPlacementDispatch({
      event: regionEvent,
      choice: {
        mode: 'auto_recommend',
        categoryFilter: ['rack', 'stacker'],
        customInstruction: '按通道顺序编号',
        dispatchAsChat: true,
      },
    });
    capturedCalls.length = 0;
    const catDone = new Promise<void>((resolve) => {
      orchestrator.setStreamEventHandler((ev) => {
        if (ev.type === 'done' || ev.type === 'error') resolve();
      });
    });
    assert.equal(
      orchestrator.sendChatStream({ prompt: catChatDispatch.promptLabel, sceneContext: ctx }).ok,
      true,
    );
    await catDone;
    assert.ok(
      capturedCalls.some(
        (c) =>
          c.toolName === 'preview_cad_equipment_placement' &&
          Array.isArray(c.args.categoryFilter) &&
          c.args.categoryFilter.includes('rack') &&
          c.args.categoryFilter.includes('stacker'),
      ),
      '自动匹配限定设备类别走补充要求对话时必须透传 categoryFilter',
    );
  } finally {
    orchestrator.dispose();
    cadRegionSelMod.clearCadRegionSelection();
  }

  // 4. SSR 验证：原生 <dialog> 弹窗（含模型列表、多组自动模式、空库降级、Host 联动及卡片换选按钮）
  const singleGroupDialogHtml = renderToStaticMarkup(
    React.createElement(cadRegionPickerDialogMod.CadRegionModelPickerDialog, {
      event: regionEvent,
      initialCatalogItems: builtCatalog.items,
      initialScanSummary: builtCatalog.scanSummary,
      onClose: () => undefined,
      onConfirm: () => undefined,
      onReselectRegion: () => undefined,
    }),
  );
  assert.match(singleGroupDialogHtml, /<dialog\b/);
  assert.match(singleGroupDialogHtml, /data-cad-region-model-picker-dialog="true"/);
  assert.match(
    singleGroupDialogHtml,
    /closedby="closerequest"/,
    '挂载首帧必须处于 light-dismiss 保护期（closedby="closerequest"），阻断同手势尾随事件瞬闪轻退',
  );
  assert.doesNotMatch(
    singleGroupDialogHtml,
    /role="dialog"|aria-modal="true"/,
    '原生模态 <dialog> 不应冗余设置 role="dialog" 或 aria-modal',
  );
  assert.match(singleGroupDialogHtml, /<h1[^>]*>要在这个框选区域放入什么模型？<\/h1>/);
  assert.match(singleGroupDialogHtml, /14\.0m × 12\.0m/);
  assert.match(singleGroupDialogHtml, /高位重型货架/);
  assert.match(singleGroupDialogHtml, /★ 推荐/);
  assert.match(singleGroupDialogHtml, /放入「高位重型货架」并预览方案/);

  const busyDialogHtml = renderToStaticMarkup(
    React.createElement(cadRegionPickerDialogMod.CadRegionModelPickerDialog, {
      busy: true,
      event: regionEvent,
      initialCatalogItems: builtCatalog.items,
      initialScanSummary: builtCatalog.scanSummary,
      onClose: () => undefined,
      onConfirm: () => undefined,
      onReselectRegion: () => undefined,
    }),
  );
  assert.match(
    busyDialogHtml,
    /closedby="none"/,
    'busy={true} 时必须保持 closedby="none" 阻断轻退与 Esc',
  );

  // 5. 表单回车与按钮禁用态共享提交守卫 evaluateCadRegionModelChoiceSubmitGuard 全分支校验
  const guardLoadingDirect = cadRegionPickerMod.evaluateCadRegionModelChoiceSubmitGuard({
    busy: false,
    loading: true,
    mode: 'specific_model',
    selectedAssetPath: sampleAssets[1].path,
    scanTotalFeatures: 1,
    customInstruction: '',
    dispatchAsChat: false,
  });
  assert.equal(guardLoadingDirect.canSubmitDirect, false, 'loading 期间不得直接提交');
  assert.equal(guardLoadingDirect.canSubmit, false);

  const guardLoadingChat = cadRegionPickerMod.evaluateCadRegionModelChoiceSubmitGuard({
    busy: false,
    loading: true,
    mode: 'auto_recommend',
    selectedAssetPath: null,
    scanTotalFeatures: 0,
    customInstruction: '请放 2 台货架',
    dispatchAsChat: true,
  });
  assert.equal(guardLoadingChat.canSubmitChat, false, 'loading 期间即使有补充要求也不得回车提交');
  assert.equal(guardLoadingChat.canSubmit, false);

  const guardEmptyAutoDirect = cadRegionPickerMod.evaluateCadRegionModelChoiceSubmitGuard({
    busy: false,
    loading: false,
    mode: 'auto_recommend',
    selectedAssetPath: sampleAssets[1].path,
    scanTotalFeatures: 0,
    customInstruction: '   ',
    dispatchAsChat: false,
  });
  assert.equal(guardEmptyAutoDirect.isEmptyAutoRegion, true);
  assert.equal(guardEmptyAutoDirect.hasCustomNote, false);
  assert.equal(
    guardEmptyAutoDirect.canSubmitDirect,
    false,
    '空白框选区 auto_recommend 且无补充要求时必须阻断直接提交，防止回车派发 0 项请求',
  );
  assert.equal(guardEmptyAutoDirect.canSubmit, false);

  const guardEmptyAutoChat = cadRegionPickerMod.evaluateCadRegionModelChoiceSubmitGuard({
    busy: false,
    loading: false,
    mode: 'auto_recommend',
    selectedAssetPath: null,
    scanTotalFeatures: 0,
    customInstruction: '请沿东侧放 2 台堆垛机',
    dispatchAsChat: true,
  });
  assert.equal(guardEmptyAutoChat.isEmptyAutoRegion, true);
  assert.equal(guardEmptyAutoChat.canSubmitDirect, false, '忽略补充要求直接预览仍必须保持禁用');
  assert.equal(guardEmptyAutoChat.canSubmitChat, true, '加载完成后输入补充要求走对话提交必须放行');
  assert.equal(guardEmptyAutoChat.canSubmit, true);

  const guardSpecificMissingAsset = cadRegionPickerMod.evaluateCadRegionModelChoiceSubmitGuard({
    busy: false,
    loading: false,
    mode: 'specific_model',
    selectedAssetPath: null,
    scanTotalFeatures: 2,
    customInstruction: '',
    dispatchAsChat: false,
  });
  assert.equal(guardSpecificMissingAsset.canSubmit, false);

  const guardPlaceholderBlank = cadRegionPickerMod.evaluateCadRegionModelChoiceSubmitGuard({
    busy: false,
    loading: false,
    mode: 'placeholder',
    selectedAssetPath: null,
    scanTotalFeatures: 0,
    customInstruction: '',
    dispatchAsChat: false,
  });
  assert.equal(guardPlaceholderBlank.canSubmit, true, '空白框选区 3D 占位体块允许直接提交');

  const guardBusy = cadRegionPickerMod.evaluateCadRegionModelChoiceSubmitGuard({
    busy: true,
    loading: false,
    mode: 'placeholder',
    selectedAssetPath: sampleAssets[1].path,
    scanTotalFeatures: 3,
    customInstruction: '测试要求',
    dispatchAsChat: true,
  });
  assert.equal(guardBusy.canSubmitDirect, false);
  assert.equal(guardBusy.canSubmitChat, false);
  assert.equal(guardBusy.canSubmit, false);

  const multiGroupDialogHtml = renderToStaticMarkup(
    React.createElement(cadRegionPickerDialogMod.CadRegionModelPickerDialog, {
      event: regionEvent,
      initialCatalogItems: builtCatalog.items,
      initialScanSummary: {
        totalFeatures: 4,
        totalGroups: 2,
        groups: [
          {
            groupKey: 'g1',
            displayName: '货架组',
            category: 'rack',
            categoryLabel: '货架',
            featureCount: 2,
            topRecommendedName: '高位重型货架',
            topRecommendedScore: 95,
          },
          {
            groupKey: 'g2',
            displayName: '堆垛机组',
            category: 'stacker',
            categoryLabel: '堆垛机',
            featureCount: 2,
            topRecommendedName: '双立柱堆垛机',
            topRecommendedScore: 92,
          },
        ],
        recommendedAssetPaths: [sampleAssets[1].path, sampleAssets[2].path],
      },
      onClose: () => undefined,
      onConfirm: () => undefined,
      onReselectRegion: () => undefined,
    }),
  );
  assert.match(multiGroupDialogHtml, /data-cad-picker-auto-section="true"/);
  assert.match(multiGroupDialogHtml, /按 CAD 自动匹配并预览方案/);

  const emptyLibraryDialogHtml = renderToStaticMarkup(
    React.createElement(cadRegionPickerDialogMod.CadRegionModelPickerDialog, {
      event: regionEvent,
      initialCatalogItems: [],
      initialScanSummary: { totalFeatures: 0, totalGroups: 0, groups: [], recommendedAssetPaths: [] },
      onClose: () => undefined,
      onConfirm: () => undefined,
      onReselectRegion: () => undefined,
    }),
  );
  assert.match(
    emptyLibraryDialogHtml,
    /data-cad-picker-placeholder-section="true"/,
    '空模型库时必须自动降级为 3D 占位体块模式确保可用',
  );

  // Store 驱动 EditorAgentHost 渲染弹窗 + 关闭后彻底卸载
  liteStoreMod.useAgentLicenseLiteStore.getState().setLicenseStatus(makeLicenseSnapshot('ACTIVE'));
  liteStoreMod.useAgentLicenseLiteStore.getState().setDrawerOpen(false);
  agentStoreMod.useEditorAgentStore.getState().openCadRegionModelPrompt(regionEvent);
  Object.assign(
    liteStoreMod.useAgentLicenseLiteStore.getInitialState(),
    liteStoreMod.useAgentLicenseLiteStore.getState(),
  );
  Object.assign(
    agentStoreMod.useEditorAgentStore.getInitialState(),
    agentStoreMod.useEditorAgentStore.getState(),
  );
  try {
    const hostWithDialogHtml = renderToStaticMarkup(React.createElement(hostMod.EditorAgentHost));
    assert.match(
      hostWithDialogHtml,
      /data-cad-region-model-picker-dialog="true"/,
      '即使右侧抽屉收起，框选完成后也必须立即挂载模型选择询问弹窗',
    );
  } finally {
    agentStoreMod.useEditorAgentStore.getState().closeCadRegionModelPrompt();
    Object.assign(
      agentStoreMod.useEditorAgentStore.getInitialState(),
      agentStoreMod.useEditorAgentStore.getState(),
    );
  }
  const hostAfterCloseHtml = renderToStaticMarkup(React.createElement(hostMod.EditorAgentHost));
  assert.doesNotMatch(hostAfterCloseHtml, /data-cad-region-model-picker-dialog="true"/);

  // 预览卡片携带指定模型时显示徽标与“换选模型”入口
  const cardWithPreferredHtml = renderToStaticMarkup(
    React.createElement(cardsMod.EditorAgentCardRenderer, { card: blankCard }),
  );
  assert.match(cardWithPreferredHtml, /指定模型：高位重型货架/);
  assert.match(cardWithPreferredHtml, /data-cad-card-pick-model="true"/);

  // 源码级防穿透与统一询问契约：模态 dialog[open] 必须阻断底层快捷键/相机热键，抽屉快捷入口已有框选区时必须先弹窗询问
  const [layoutSrc, sceneKeysSrc, engineSrc, drawerSrc] = await Promise.all([
    readFile(path.resolve('src/editor/layout/EditorLayout.tsx'), 'utf8'),
    readFile(path.resolve('src/editor/panels/scene-view/useSceneKeyboardShortcuts.ts'), 'utf8'),
    readFile(path.resolve('src/runtime/babylon/createEngine.ts'), 'utf8'),
    readFile(path.resolve('src/editor/agent/ui/EditorAgentDrawer.tsx'), 'utf8'),
  ]);
  assert.match(layoutSrc, /document\.querySelector\('dialog\[open\]'\)/);
  assert.match(sceneKeysSrc, /document\.querySelector\('dialog\[open\]'\)/);
  assert.match(engineSrc, /document\.querySelector\('dialog\[open\]'\)/);
  assert.match(
    drawerSrc,
    /workflowId === 'cad_equipment_place'[\s\S]*?requestCadRegionPlacement\('drawer_button'/,
    '已有框选区时点击快捷工作流「按 CAD 摆模型」必须走模型选择询问弹窗，不得绕过用户直接自动摆放',
  );
});

test('GIS 实景配准：GisSetupPreviewCard SSR 零虚假健康分、快捷入口与本地回退工作流', async () => {
  liteStoreMod.useAgentLicenseLiteStore.getState().setLicenseStatus(
    makeLicenseSnapshot('ACTIVE', {
      features: [
        'agent.chat',
        'agent.tools.write',
        'agent.twin.wiring',
        'agent.knowledge',
      ],
    }),
  );

  const gisAction = uiUtilsMod.QUICK_COPILOT_ACTIONS.find(
    (item) => item.workflowId === 'gis_scene_setup',
  );
  assert.ok(gisAction, 'QUICK_COPILOT_ACTIONS 必须注册 gis_scene_setup');
  assert.equal(gisAction.title, '🌍 GIS 实景配准');
  assert.equal(gisAction.requiredFeature, 'agent.twin.wiring');

  const sampleGisCard: EditorAgentUiCard = {
    cardType: 'gis_setup_preview',
    previewId: 'gis_ssr_01',
    title: 'GIS 实景底图、中台图层与地理锚点配准方案',
    summary: '已同步中台项目坐标并装配瓦片底图、3D Tiles 与地基挖洞',
    valid: true,
    anchorSource: 'platform_project_geo',
    anchor: {
      longitude: 120.1551,
      latitude: 30.2741,
      altitudeMeters: 12,
      northYawDegrees: 0,
      crs: 'GCJ02',
    },
    footprintSource: 'environment_bounds',
    metrics: {
      basemapLabel: '中台/同源瓦片底图',
      tilesetLayerCount: 1,
      vectorLayerCount: 1,
      cutoutPolygonCount: 1,
      flattenPolygonCount: 1,
      extractedFenceCount: 2,
      solarAzimuthDeg: 238.5,
      solarElevationDeg: 68.2,
    },
    actionsSummary: [
      {
        category: 'anchor',
        label: '同步中台项目地理锚点「杭州数字物流园」',
        detail: '(120.155100°, 30.274100°), GCJ02',
      },
    ],
    coordinateConversions: [
      {
        label: '一号门岗',
        direction: 'geo_to_local',
        wgs84: { longitude: 120.1506, latitude: 30.2765, altitudeMeters: 12 },
        gcj02: { longitude: 120.1551, latitude: 30.2741, altitudeMeters: 12 },
        localMeters: { x: 0, y: 0, z: 0 },
      },
    ],
    warnings: [],
    frozenPlan: { schema: 'zending.editor-agent.gis-setup-plan', version: 1 },
  };

  const html = renderToStaticMarkup(
    React.createElement(cardsMod.EditorAgentCardRenderer, { card: sampleGisCard }),
  );
  assert.match(html, /data-agent-card="gis_setup_preview"/);
  assert.match(html, /同步中台项目坐标/);
  assert.match(html, /一号门岗/);
  assert.doesNotMatch(html, /健康分|health\s*score/i);

  const scene = sceneDocMod.createEmptySceneDocument();
  const history = historyMod.createCommandHistory();
  const fallbackRes = await registryMod.runLocalFallbackCopilotWorkflow(
    {
      workflowId: 'gis_scene_setup',
      sessionId: 'ses_gis_fallback',
    },
    {
      getSnapshot: () => ({
        scene,
        sceneSessionId: 'ss_gis_1',
        history,
        hierarchySelectionIds: [],
        runtimeMode: 'edit',
        environmentBounds: {
          minimum: { x: -40, y: 0, z: -25 },
          maximum: { x: 40, y: 12, z: 25 },
        },
      }),
      commitSceneAndHistory: () => undefined,
      loadPlatformGisCatalog: async () => ({
        baseUrl: 'http://127.0.0.1:8000',
        projectId: '1880000000000000001',
        layers: [],
        projectGeo: {
          projectId: '1880000000000000001',
          projectName: '测试园区',
          longitude: 121.4998,
          latitude: 31.2397,
          altitudeMeters: 4.5,
          crs: 'WGS84',
        },
      }),
    },
  );
  assert.equal(fallbackRes.uiCards[0]?.cardType, 'gis_setup_preview');
  assert.equal(fallbackRes.pendingConfirmation?.toolName, 'apply_scene_gis_setup_plan');
});
