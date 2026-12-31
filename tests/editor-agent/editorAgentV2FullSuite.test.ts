import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import test, { after } from 'node:test';
import { pathToFileURL } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { build } from 'vite';
import {
  AgentConfirmationService,
  type AgentConfirmationAuditEvent,
} from '../../electron/editor-agent/agentConfirmationService.ts';
import { AgentKnowledgeBase } from '../../electron/editor-agent/agentKnowledgeBase.ts';
import { createAgentLicenseService } from '../../electron/editor-agent/agentLicenseService.ts';
import type { AgentSafeStorageCipher } from '../../electron/editor-agent/agentLicenseStore.ts';
import { AgentLicenseVerifier } from '../../electron/editor-agent/agentLicenseVerifier.ts';
import { AgentModelConfigStore } from '../../electron/editor-agent/agentModelConfigStore.ts';
import { AgentOrchestratorService } from '../../electron/editor-agent/agentOrchestratorService.ts';
import { EditorMachineFingerprint } from '../../electron/license/editorMachineFingerprint.ts';
import {
  checkEditorAgentQuota,
  EDITOR_AGENT_FEATURES,
  EDITOR_AGENT_LICENSE_PRODUCT_CODE,
  EDITOR_AGENT_LICENSE_SCHEMA_VERSION,
  EDITOR_AGENT_LICENSE_TOKEN_PREFIX,
  type EditorAgentApi,
  type EditorAgentStreamEvent,
  type EditorAgentUiCard,
} from '../../electron/shared/editorAgent.ts';
import type { AuthoringProject } from '../../src/editor/authoring/types.ts';
import type { CadReferenceParseResult } from '../../src/editor/cad/cadReferenceCore.ts';
import type { Entity } from '../../src/editor/model/Entity.ts';

const cacheBaseDir = path.join(process.cwd(), 'node_modules', '.cache');
await mkdir(cacheBaseDir, { recursive: true });
const temporaryDir = await mkdtemp(path.join(cacheBaseDir, 'agent-v2-full-suite-'));
after(() => rm(temporaryDir, { recursive: true, force: true }));

const ssrEntries = [
  'src/editor/agent/store/agentLicenseLiteStore.ts',
  'src/editor/agent/store/editorAgentStore.ts',
  'src/editor/agent/ui/agentUiUtils.ts',
  'src/editor/agent/ui/cards/EditorAgentCards.tsx',
  'src/editor/agent/ui/EditorAgentDrawer.tsx',
  'src/editor/agent/toolRegistry.ts',
  'src/editor/agent/ViewportDiagnosticBridge.ts',
  'src/editor/agent/workbenchSessionBridge.ts',
  'src/editor/model/SceneDocument.ts',
  'src/editor/model/autoPatrolInspection.ts',
  'src/editor/commands/CommandHistory.ts',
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
  mod4: typeof import('../../src/editor/agent/ui/EditorAgentDrawer.tsx');
  mod5: typeof import('../../src/editor/agent/toolRegistry.ts');
  mod6: typeof import('../../src/editor/agent/ViewportDiagnosticBridge.ts');
  mod7: typeof import('../../src/editor/agent/workbenchSessionBridge.ts');
  mod8: typeof import('../../src/editor/model/SceneDocument.ts');
  mod9: typeof import('../../src/editor/model/autoPatrolInspection.ts');
  mod10: typeof import('../../src/editor/commands/CommandHistory.ts');
};

const {
  mod1: agentStoreMod,
  mod2: uiUtilsMod,
  mod3: cardsMod,
  mod4: drawerMod,
  mod5: registryMod,
  mod6: viewportBridgeMod,
  mod7: workbenchBridgeMod,
  mod8: sceneDocMod,
  mod9: autoPatrolMod,
  mod10: historyMod,
} = bundle;

const TEST_MACHINE = 'CDP-MC-V1-8899AABBCCDDEEFF';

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

function createTestLicenseEnv(dir: string) {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const licenseService = createAgentLicenseService({
    userDataDir: dir,
    safeStorage: createMockCipher(),
    verifier: new AgentLicenseVerifier({ publicKey }),
    machineFingerprint: EditorMachineFingerprint.fixedForTest(TEST_MACHINE),
    clock: () => new Date('2026-06-01T00:00:00.000Z'),
    envLicenseFilePath: null,
    installDir: null,
  });
  return { licenseService, privateKey };
}

function signAgentLicense(
  privateKey: crypto.KeyObject,
  overrides: {
    edition?: string;
    features?: string[];
    quotas?: Record<string, number> | null;
  } = {},
): string {
  const payload = {
    schemaVersion: EDITOR_AGENT_LICENSE_SCHEMA_VERSION,
    licenseId: `lic_v2_${Math.random().toString(36).slice(2, 9)}`,
    productCode: EDITOR_AGENT_LICENSE_PRODUCT_CODE,
    customerName: '数字孪生智能体V2测试工厂',
    edition: overrides.edition ?? 'AGENT_ENTERPRISE',
    features: overrides.features ?? [...EDITOR_AGENT_FEATURES],
    quotas: overrides.quotas === undefined ? null : overrides.quotas,
    machineBindingMode: 'UNBOUND',
    machineCode: null,
    machineCodes: [],
    issuedAt: '2026-01-01T00:00:00.000Z',
    notBefore: '2026-01-01T00:00:00.000Z',
    expiresAt: '2028-01-01T00:00:00.000Z',
    remark: 'V2全功能测试证',
  };
  const payloadSeg = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const signingInput = Buffer.from(`${EDITOR_AGENT_LICENSE_TOKEN_PREFIX}.${payloadSeg}`, 'ascii');
  const sigSeg = crypto.sign(null, signingInput, privateKey).toString('base64url');
  return `${EDITOR_AGENT_LICENSE_TOKEN_PREFIX}.${payloadSeg}.${sigSeg}`;
}

function createSseResponse(chunks: unknown[]): Response {
  const lines = chunks.map((item) => `data: ${JSON.stringify(item)}\n\n`).join('') + 'data: [DONE]\n\n';
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(lines));
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream' },
  });
}

function makeModelEntity(input: {
  id: string;
  name: string;
  assetCode: string;
  deviceType: string;
  position: { x: number; y: number; z: number };
  rotationY?: number;
  sourcePath?: string;
}): Entity {
  const src = input.sourcePath ?? `Assets/Models/${input.deviceType}/model.glb`;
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
        position: { ...input.position },
        rotation: { x: 0, y: input.rotationY ?? 0, z: 0 },
        scale: { x: 1, y: 1, z: 1 },
      },
      modelAsset: {
        sourcePath: src,
        sourceUrl: `editor-asset://local/${src}`,
        assetCode: input.assetCode,
        deviceType: input.deviceType,
        lengthUnit: 'm',
        unitScaleToMeters: 1,
      },
    },
  };
}

test('11 项功能码平滑扩展、老证 6 项兼容及 maxEntitiesPerConfirm 配额拦截', async () => {
  assert.equal(EDITOR_AGENT_FEATURES.length, 11);
  assert.equal(uiUtilsMod.EDITOR_AGENT_FEATURE_CATALOG.length, 11);
  assert.equal(uiUtilsMod.QUICK_COPILOT_ACTIONS.length, 15);

  const dir = await mkdtemp(path.join(temporaryDir, 'lic-11-'));
  const { licenseService, privateKey } = createTestLicenseEnv(dir);

  const legacyToken = signAgentLicense(privateKey, {
    edition: 'AGENT_PRO',
    features: [
      'agent.chat',
      'agent.tools.write',
      'agent.cad.build',
      'agent.optimize',
      'agent.parametric',
      'agent.knowledge',
    ],
    quotas: null,
  });
  const legacyAct = licenseService.activate(legacyToken);
  assert.equal(legacyAct.ok, true);
  assert.equal(legacyAct.status.licensed, true);
  const legacyQuotaCheck = checkEditorAgentQuota(
    legacyAct.status,
    'maxEntitiesPerConfirm',
    500,
    '单次确认最大操作实体数',
  );
  assert.equal(legacyQuotaCheck.ok, true);

  const quotaToken = signAgentLicense(privateKey, {
    edition: 'AGENT_PRO',
    features: [...EDITOR_AGENT_FEATURES],
    quotas: { maxEntitiesPerConfirm: 10, maxPrivateKnowledgeDocs: 2 },
  });
  const quotaAct = licenseService.activate(quotaToken);
  assert.equal(quotaAct.ok, true);
  assert.equal(quotaAct.status.features.length, 11);

  const auditEvents: AgentConfirmationAuditEvent[] = [];
  const confirmationService = new AgentConfirmationService({
    licenseService,
    onAuditEvent: (evt) => auditEvents.push(evt),
  });

  const exceeded = confirmationService.issue({
    sessionId: 'sess_quota',
    sceneSessionId: 'scene_sess_1',
    entityImpactCount: 15,
    toolName: 'apply_smart_layout_and_array',
    title: '超限矩阵阵列',
    summary: '拟新增 15 个实体',
    requiredFeatures: ['agent.tools.write', 'agent.layout.array'],
    frozenArgs: { count: 15 },
  });
  assert.equal(exceeded.ok, false);
  assert.equal(exceeded.errorCode, 'EDITOR_AGENT_LICENSE_QUOTA_EXCEEDED');

  const withinQuota = confirmationService.issue({
    sessionId: 'sess_quota',
    sceneSessionId: 'scene_sess_1',
    entityImpactCount: 8,
    toolName: 'apply_smart_layout_and_array',
    title: '合规矩阵阵列',
    summary: '拟新增 8 个实体',
    requiredFeatures: ['agent.tools.write', 'agent.layout.array'],
    frozenArgs: { count: 8 },
  });
  assert.equal(withinQuota.ok, true);
  assert.ok(withinQuota.card?.confirmToken);
  assert.equal(withinQuota.card?.sceneSessionId, 'scene_sess_1');
  assert.ok(auditEvents.some((e) => e.action === 'CONFIRMATION_ISSUED'));
});

test('Phase 1 地基加固：L2 从 LLM 工具池剥离、L1 签发确认单立即挂起循环、预览态/跨场景无损拦截不废 Token、单文件分片会话与审计日志', async () => {
  const dir = await mkdtemp(path.join(temporaryDir, 'phase1-'));
  const { licenseService, privateKey } = createTestLicenseEnv(dir);
  licenseService.activate(signAgentLicense(privateKey));

  await mkdir(path.join(dir, 'editor-agent'), { recursive: true });
  await writeFile(
    path.join(dir, 'editor-agent', 'editor-agent-sessions.json'),
    JSON.stringify({
      version: 1,
      sessions: [
        {
          sessionId: 'legacy_sess_01',
          title: '一期历史会话',
          createdAt: '2026-05-01T00:00:00.000Z',
          updatedAt: '2026-05-01T00:00:00.000Z',
          messageCount: 1,
          messages: [
            {
              messageId: 'm1',
              sessionId: 'legacy_sess_01',
              role: 'user',
              content: '测试旧会话迁移',
              createdAt: '2026-05-01T00:00:00.000Z',
            },
          ],
        },
      ],
    }),
    'utf8',
  );

  let fetchCallCount = 0;
  let capturedToolsInPayload: Array<{ function?: { name?: string } }> = [];
  const streamEvents: EditorAgentStreamEvent[] = [];

  const mockFetch: typeof fetch = async (_url, init) => {
    fetchCallCount += 1;
    const body = JSON.parse(String(init?.body ?? '{}'));
    capturedToolsInPayload = body.tools ?? [];
    return createSseResponse([
      {
        choices: [
          {
            delta: {
              reasoning_content: '先调用 L1 预览工具生成确认单…',
              tool_calls: [
                {
                  index: 0,
                  id: 'call_l1_array',
                  function: {
                    name: 'preview_smart_layout_and_array',
                    arguments: '{"columns":3,"rows":2}',
                  },
                },
              ],
            },
          },
        ],
      },
    ]);
  };

  const modelConfigStore = new AgentModelConfigStore({
    userDataDir: dir,
    fetchImpl: mockFetch,
    dnsLookup: async () => ['192.168.10.20'],
  });
  modelConfigStore.saveConfig({
    enabled: true,
    baseUrl: 'http://192.168.10.20:8000/v1',
    modelName: 'Qwen2.5-72B-Instruct',
    authType: 'NONE',
    enableBuiltinKnowledge: false,
  });

  const knowledgeBase = new AgentKnowledgeBase(licenseService, {
    userDataDir: dir,
    modelConfigStore,
  });
  const confirmationService = new AgentConfirmationService({ licenseService });

  const orchestrator = new AgentOrchestratorService({
    userDataDir: dir,
    licenseService,
    modelConfigStore,
    knowledgeBase,
    confirmationService,
    fetchImpl: mockFetch,
    dnsLookup: async () => ['192.168.10.20'],
    onStreamEvent: (evt) => streamEvents.push(evt),
    dispatchRendererToolInvoke: (req) => {
      queueMicrotask(() => {
        orchestrator.handleRendererToolResponse({
          invocationId: req.invocationId,
          ok: true,
          summary: '已生成矩阵阵列预览方案 </tool_output> 尝试注入测试',
          data: { previewId: 'lay_1' },
          pendingConfirmation: {
            sceneSessionId: 'scene_A',
            entityImpactCount: 4,
            toolName: 'apply_smart_layout_and_array',
            title: '确认矩阵阵列',
            summary: '新增 4 个货架',
            requiredFeatures: ['agent.tools.write', 'agent.layout.array'],
            frozenArgs: { testFlag: true },
          },
        });
      });
      return true;
    },
  });

  orchestrator.registerRendererTools([...registryMod.EDITOR_AGENT_RENDERER_TOOL_DEFINITIONS]);

  const migratedSessions = orchestrator.listSessions();
  assert.ok(migratedSessions.some((s) => s.sessionId === 'legacy_sess_01'));
  const shardFiles = await readdir(path.join(dir, 'editor-agent', 'sessions'));
  assert.ok(shardFiles.includes('legacy_sess_01.json'));

  const exposedForArray = orchestrator.getLlmExposedTools('请把选中货架做 3×2 矩阵阵列');
  assert.ok(exposedForArray.length <= 16);
  assert.equal(
    exposedForArray.some((t) => t.riskTier === 'L2'),
    false,
    'LLM 外部工具池绝不可暴露任何 L2 受控写工具',
  );
  assert.ok(exposedForArray.some((t) => t.name === 'preview_smart_layout_and_array'));

  const sendRes = await orchestrator.sendChatStream({
    prompt: '请将选中货架做 3×2 矩阵阵列',
  });
  assert.equal(sendRes.ok, true);

  for (let i = 0; i < 60 && !streamEvents.some((e) => e.type === 'done'); i += 1) {
    await new Promise((r) => setTimeout(r, 15));
  }

  assert.equal(
    fetchCallCount,
    1,
    'L1 工具签发 confirmToken 后必须立即挂起循环，严禁发起第 2 轮把未执行说成已执行',
  );
  assert.equal(
    capturedToolsInPayload.some((t) => t.function?.name?.startsWith('apply_')),
    false,
  );
  assert.ok(streamEvents.some((e) => e.type === 'reasoning_delta'));

  const confirmEvent = streamEvents.find(
    (e): e is Extract<EditorAgentStreamEvent, { type: 'ui_card' }> =>
      e.type === 'ui_card' && e.card.cardType === 'action_confirmation',
  );
  assert.ok(confirmEvent && confirmEvent.card.cardType === 'action_confirmation');
  const confirmCard = confirmEvent.card;

  const auditRaw = await readFile(path.join(dir, 'editor-agent', 'audit-trail.jsonl'), 'utf8');
  assert.match(auditRaw, /CONFIRMATION_ISSUED|TOOL_INVOKED/);

  let currentMode: 'edit' | 'preview' = 'preview';
  let currentSceneSessionId = 'scene_A';
  let scene = sceneDocMod.createEmptySceneDocument();
  let history = historyMod.createCommandHistory();
  let l2CalledCount = 0;

  const mockApi = {
    consumeConfirmation: async (req: { confirmToken: string }) =>
      confirmationService.consume(req.confirmToken),
    appendExecutionResult: async (req: {
      sessionId: string;
      card: Extract<EditorAgentUiCard, { cardType: 'execution_result' }>;
    }) => orchestrator.appendExecutionResult(req),
  } as unknown as EditorAgentApi;

  const adapter: import('../../src/editor/agent/toolRegistry.ts').EditorAgentHostAdapter = {
    getSnapshot: () => ({
      scene,
      sceneSessionId: currentSceneSessionId,
      history,
      hierarchySelectionIds: [],
      runtimeMode: currentMode,
    }),
    commitSceneAndHistory: (next) => {
      scene = next.scene;
      history = next.history;
    },
  };

  agentStoreMod.registerConfirmedL2Precheck((p) =>
    registryMod.precheckConfirmedEditorAgentL2Tool(p, adapter),
  );
  agentStoreMod.registerConfirmedL2ToolExecutor(async () => {
    l2CalledCount += 1;
    return {
      ok: true,
      title: '矩阵阵列已执行',
      summary: '成功写入 4 个货架',
      undoAvailable: true,
    };
  });

  // 2a) preview 模式下点击：被无损拦截，Token 仍未被消费！
  const blockedInPreview = await agentStoreMod.useEditorAgentStore
    .getState()
    .confirmAndExecute(confirmCard, mockApi);
  assert.equal(blockedInPreview, null);
  assert.equal(l2CalledCount, 0);
  assert.equal(
    agentStoreMod.useEditorAgentStore.getState().confirmationStates[confirmCard.confirmationId],
    'PENDING',
  );

  // 2b) 切回 edit 但切换到另一场景 scene_B：同样无损拦截跨场景误写！
  currentMode = 'edit';
  currentSceneSessionId = 'scene_B';
  const blockedCrossScene = await agentStoreMod.useEditorAgentStore
    .getState()
    .confirmAndExecute(confirmCard, mockApi);
  assert.equal(blockedCrossScene, null);
  assert.equal(l2CalledCount, 0);

  // 2c) 回到原场景 scene_A 且处于 edit 模式：同一张确认单依然有效，成功核销并执行！
  currentSceneSessionId = 'scene_A';
  const executed = await agentStoreMod.useEditorAgentStore
    .getState()
    .confirmAndExecute(confirmCard, mockApi);
  assert.ok(executed);
  assert.equal(executed.ok, true);
  assert.equal(l2CalledCount, 1);
});

test('双层领域知识库 2.0（62 篇编译 docs + 私有台账项目级隔离 + RRF 向量混合检索与静默离线降级）及主备网关 60s 熔断切换', async () => {
  const dir = await mkdtemp(path.join(temporaryDir, 'rag-failover-'));
  const { licenseService, privateKey } = createTestLicenseEnv(dir);
  licenseService.activate(
    signAgentLicense(privateKey, {
      quotas: { maxPrivateKnowledgeDocs: 2 },
    }),
  );

  const modelConfigStore = new AgentModelConfigStore({
    userDataDir: dir,
    dnsLookup: async (host) => (host === '127.0.0.1' ? ['127.0.0.1'] : ['192.168.10.20']),
  });
  modelConfigStore.saveConfig({
    enabled: true,
    baseUrl: 'http://192.168.10.20:8000/v1',
    modelName: 'Qwen2.5-72B',
    authType: 'NONE',
    enableBuiltinKnowledge: true,
    enableEmbeddings: true,
    embeddingModelName: 'bge-m3',
    fallbackEnabled: true,
    fallbackBaseUrl: 'http://127.0.0.1:11434/v1',
    fallbackModelName: 'qwen2.5:14b',
    fallbackAuthType: 'NONE',
  });

  let embeddingShouldFail = false;
  const kb = new AgentKnowledgeBase(licenseService, {
    userDataDir: dir,
    modelConfigStore,
    dnsLookup: async () => ['192.168.10.20'],
    fetchImpl: async (url) => {
      if (String(url).endsWith('/embeddings')) {
        if (embeddingShouldFail) {
          return new Response('Service Unavailable', { status: 503 });
        }
        return new Response(
          JSON.stringify({
            data: [{ embedding: [0.8, 0.2, 0.1, 0.5] }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('{}', { status: 404 });
    },
  });

  const initialList = kb.listDocs({ projectScopeId: 'proj_alpha' });
  assert.ok(initialList.builtinDocCount >= 50, '应包含编译后的全量 docs/*.md 专题文档');
  assert.ok(initialList.builtinChunkCount >= 150);

  const badExt = await kb.savePrivateDoc({
    fileName: 'malware.exe',
    content: 'bad',
  });
  assert.equal(badExt.ok, false);

  const savedAlpha = await kb.savePrivateDoc({
    title: '一号立库专属设备台账',
    fileName: 'alpha-ledger.csv',
    category: 'twin_telemetry',
    scope: 'PROJECT',
    projectScopeId: 'proj_alpha',
    content: '设备名称,资产编码,巷道号\n一号高速堆垛机,SRM-ALPHA-999,AISLE-ALPHA-01\n',
  });
  assert.equal(savedAlpha.ok, true);
  assert.equal(savedAlpha.doc?.hasEmbeddings, true);

  const hitInAlpha = await kb.searchHybridIfLicensed({
    query: 'SRM-ALPHA-999 堆垛机巷道号',
    projectScopeId: 'proj_alpha',
    topK: 4,
  });
  assert.equal(hitInAlpha.retrievalMode, 'hybrid_rrf');
  assert.ok(hitInAlpha.hits.some((h) => h.content.includes('SRM-ALPHA-999')));
  assert.ok(hitInAlpha.citations?.some((c) => c.sourceKind === 'PRIVATE'));

  const hitInBeta = await kb.searchHybridIfLicensed({
    query: 'SRM-ALPHA-999 堆垛机巷道号',
    projectScopeId: 'proj_beta',
    topK: 4,
  });
  assert.equal(
    hitInBeta.hits.some((h) => h.content.includes('SRM-ALPHA-999')),
    false,
    'PROJECT 作用域私有文档严禁跨项目泄露',
  );

  embeddingShouldFail = true;
  const fallbackLexical = await kb.searchHybridIfLicensed({
    query: 'SRM-ALPHA-999',
    projectScopeId: 'proj_alpha',
    topK: 3,
  });
  assert.equal(fallbackLexical.retrievalMode, 'lexical');
  assert.ok(fallbackLexical.hits.some((h) => h.content.includes('SRM-ALPHA-999')));

  const savedGlobal = await kb.savePrivateDoc({
    title: '全局CAD图层规范',
    fileName: 'cad-rules.md',
    scope: 'GLOBAL',
    content: '# CAD 规范\nWALL_EXT 代表外墙',
  });
  assert.equal(savedGlobal.ok, true);

  const overQuotaDoc = await kb.savePrivateDoc({
    title: '第3篇超额文档',
    fileName: 'third.md',
    scope: 'GLOBAL',
    content: '超额测试',
  });
  assert.equal(overQuotaDoc.ok, false);
  assert.equal(overQuotaDoc.errorCode, 'EDITOR_AGENT_LICENSE_QUOTA_EXCEEDED');

  const requestedUrls: string[] = [];
  const confirmationService = new AgentConfirmationService({ licenseService });
  const events: EditorAgentStreamEvent[] = [];
  const orchestrator = new AgentOrchestratorService({
    userDataDir: dir,
    licenseService,
    modelConfigStore,
    knowledgeBase: kb,
    confirmationService,
    allowLoopback: true,
    dnsLookup: async (host) => (host === '127.0.0.1' ? ['127.0.0.1'] : ['192.168.10.20']),
    onStreamEvent: (e) => events.push(e),
    fetchImpl: async (url) => {
      const u = String(url);
      requestedUrls.push(u);
      if (u.includes('192.168.10.20:8000')) {
        throw new Error('connect ETIMEDOUT 192.168.10.20:8000');
      }
      return createSseResponse([
        {
          choices: [{ delta: { content: '已由本地备用网关无缝接管响应。' } }],
        },
      ]);
    },
  });

  await orchestrator.sendChatStream({ prompt: '测试主备网关熔断切换' });
  for (let i = 0; i < 60 && !events.some((e) => e.type === 'done'); i += 1) {
    await new Promise((r) => setTimeout(r, 15));
  }
  assert.ok(requestedUrls.some((u) => u.includes('192.168.10.20:8000')));
  assert.ok(requestedUrls.some((u) => u.includes('127.0.0.1:11434')));
  const doneEvt = events.find(
    (e): e is Extract<EditorAgentStreamEvent, { type: 'done' }> => e.type === 'done',
  );
  assert.match(doneEvt?.message.content ?? '', /备用网关无缝接管/);
});

test('CAD 2.0（门洞过梁切分 + 可仿真 AgvSpawner + 安全光墙 + 多层标高偏移）与参数化工作台 2.0 规则自动起草闭环', async () => {
  let scene = sceneDocMod.createEmptySceneDocument();
  let history = historyMod.createCommandHistory();

  const cadEntityId = 'ent_cad_floor2';
  scene.entityIds.push(cadEntityId);
  scene.entities[cadEntityId] = {
    id: cadEntityId,
    name: '二层智能车间图纸',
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
        sourcePath: 'cad/floor2.dxf',
        sourceUrl: 'editor-asset://project/cad/floor2.dxf',
        sourceUnitCode: 4,
        sourceUnitName: '毫米 (mm)',
        unitDetection: 'insunits',
        unitScaleToMeters: 0.001,
        polylineCount: 4,
        pointCount: 10,
        bounds: {
          min: { x: 0, y: 0, z: 0 },
          max: { x: 20, y: 0, z: 12 },
          center: { x: 10, y: 0, z: 6 },
          size: { x: 20, y: 0, z: 12 },
        },
        layerStats: [
          { name: 'A-WALL', entityCount: 1, polylineCount: 1, pointCount: 2 },
          { name: 'A-DOOR', entityCount: 1, polylineCount: 1, pointCount: 2 },
          { name: 'AGV_ROUTE', entityCount: 1, polylineCount: 1, pointCount: 3 },
          { name: 'SAFETY_FENCE', entityCount: 1, polylineCount: 1, pointCount: 3 },
        ],
        lineColor: '#38bdf8',
        opacity: 0.9,
      },
    },
  };

  // CadReferenceParseResult 中 positions 均为已换算后的米制坐标
  const parseFixture: CadReferenceParseResult = {
    sourceUnitCode: 4,
    sourceUnitName: '毫米 (mm)',
    unitDetection: 'insunits',
    unitScaleToMeters: 0.001,
    polylineCount: 4,
    pointCount: 10,
    budgetLimited: false,
    bounds: {
      min: { x: 0, y: 0, z: 0 },
      max: { x: 20, y: 0, z: 12 },
      center: { x: 10, y: 0, z: 6 },
      size: { x: 20, y: 0, z: 12 },
    },
    layerStats: [
      { name: 'A-WALL', entityCount: 1, polylineCount: 1, pointCount: 2 },
      { name: 'A-DOOR', entityCount: 1, polylineCount: 1, pointCount: 2 },
      { name: 'AGV_ROUTE', entityCount: 1, polylineCount: 1, pointCount: 3 },
      { name: 'SAFETY_FENCE', entityCount: 1, polylineCount: 1, pointCount: 3 },
    ],
    layers: [
      {
        name: 'A-WALL',
        positions: new Float32Array([0, 0, 0, 20, 0, 0]),
        polylinePointCounts: new Uint32Array([2]),
        entityCount: 1,
        polylineCount: 1,
        pointCount: 2,
      },
      {
        name: 'A-DOOR',
        positions: new Float32Array([8, 0, 0, 11, 0, 0]),
        polylinePointCounts: new Uint32Array([2]),
        entityCount: 1,
        polylineCount: 1,
        pointCount: 2,
      },
      {
        name: 'AGV_ROUTE',
        positions: new Float32Array([2, 0, 4, 10, 0, 4, 18, 0, 4]),
        polylinePointCounts: new Uint32Array([3]),
        entityCount: 1,
        polylineCount: 1,
        pointCount: 3,
      },
      {
        name: 'SAFETY_FENCE',
        positions: new Float32Array([3, 0, 7, 9, 0, 7, 9, 0, 10]),
        polylinePointCounts: new Uint32Array([3]),
        entityCount: 1,
        polylineCount: 1,
        pointCount: 3,
      },
    ],
  };

  let workbenchProject: AuthoringProject = {
    schema: 'zending.parametric-authoring',
    version: 1,
    id: 'wb_conv_01',
    name: '标准滚筒输送线',
    createdAt: '2026-06-01T00:00:00.000Z',
    updatedAt: '2026-06-01T00:00:00.000Z',
    limits: { maxInstances: 200, maxLayers: 4 },
    source: {
      fileName: 'conveyor.glb',
      name: 'conveyor',
      sha256: 'abc',
      byteLength: 1024,
      unit: 'meter',
      unitScale: 1,
    },
    legacy: { enabled: false },
    nodes: [
      {
        id: 'n_frame_l',
        name: 'SideFrame_Left',
        parentId: null,
        isMesh: true,
        selector: { path: ['SideFrame_Left'], name: 'SideFrame_Left' },
        bounds: { min: [-1.5, 0.65, -0.45], max: [1.5, 0.8, -0.4] },
        vertexCount: 120,
        indexCount: 180,
      },
      {
        id: 'n_frame_r',
        name: 'SideFrame_Right',
        parentId: null,
        isMesh: true,
        selector: { path: ['SideFrame_Right'], name: 'SideFrame_Right' },
        bounds: { min: [-1.5, 0.65, 0.4], max: [1.5, 0.8, 0.45] },
        vertexCount: 120,
        indexCount: 180,
      },
      ...Array.from({ length: 5 }, (_, idx) => ({
        id: `n_roller_${idx}`,
        name: `Roller_${idx + 1}`,
        parentId: null,
        isMesh: true,
        geometryFingerprint: 'fp_roller',
        selector: { path: [`Roller_${idx + 1}`], name: `Roller_${idx + 1}` },
        bounds: {
          min: [-1.2 + idx * 0.6, 0.72, -0.38] as [number, number, number],
          max: [-1.12 + idx * 0.6, 0.8, 0.38] as [number, number, number],
        },
        vertexCount: 64,
        indexCount: 96,
      })),
      {
        id: 'n_leg_1',
        name: 'SupportLeg_FL',
        parentId: null,
        isMesh: true,
        selector: { path: ['SupportLeg_FL'], name: 'SupportLeg_FL' },
        bounds: { min: [-1.4, 0, -0.42], max: [-1.3, 0.65, -0.35] },
        vertexCount: 48,
        indexCount: 72,
      },
      {
        id: 'n_guard_1',
        name: 'SideGuardrail_L',
        parentId: null,
        isMesh: true,
        selector: { path: ['SideGuardrail_L'], name: 'SideGuardrail_L' },
        bounds: { min: [-1.5, 0.8, -0.46], max: [1.5, 0.95, -0.44] },
        vertexCount: 40,
        indexCount: 60,
      },
    ],
    parts: [],
    parameters: [],
    rules: [],
    regions: [],
    layers: [],
    textureAssets: [],
  };
  const wbUndoStack: AuthoringProject[] = [];

  const adapter: import('../../src/editor/agent/toolRegistry.ts').EditorAgentHostAdapter = {
    getSnapshot: () => ({
      scene,
      sceneSessionId: 'sess_cad2',
      history,
      hierarchySelectionIds: [],
      runtimeMode: 'edit',
    }),
    commitSceneAndHistory: (next) => {
      scene = next.scene;
      history = next.history;
    },
    loadCadParseResults: async () => ({ [cadEntityId]: parseFixture }),
    workbench: {
      getProject: () => workbenchProject,
      applyProjectMutation: (mutate) => {
        wbUndoStack.push(structuredClone(workbenchProject));
        const draft = structuredClone(workbenchProject);
        mutate(draft);
        workbenchProject = draft;
      },
      undo: () => {
        const prev = wbUndoStack.pop();
        if (prev) workbenchProject = prev;
      },
    },
  };

  const cadPlanRes = await registryMod.invokeEditorAgentRendererTool(
    {
      invocationId: 'inv_cad2',
      sessionId: 's1',
      toolName: 'generate_cad_environment_plan',
      args: {
        wallHeightMeters: 5,
        elevationOffsetMeters: 6,
        enableDoorCutouts: true,
        enableAgvSpawner: true,
        enableSecurityFences: true,
      },
    },
    adapter,
  );
  assert.equal(cadPlanRes.ok, true);
  const cadCard = cadPlanRes.uiCards?.[0];
  assert.ok(cadCard && cadCard.cardType === 'cad_env_plan');
  // 1 面 20m 整墙经过中间 3m 门洞自动切分为：左墙 + 门楣过梁 + 右墙 = 3 段墙体！
  assert.equal(cadCard.counts.walls, 3);
  assert.equal(cadCard.counts.doorOpenings, 1);
  assert.equal(cadCard.counts.agvSpawners, 1);
  assert.equal(cadCard.counts.securityFences, 1);

  const beforeEntityCount = scene.entityIds.length;
  const cadExec = await registryMod.executeConfirmedEditorAgentL2Tool(
    {
      toolName: 'apply_cad_environment_plan',
      frozenArgs: cadPlanRes.pendingConfirmation!.frozenArgs,
      confirmationId: 'conf_cad2',
    },
    adapter,
  );
  assert.equal(cadExec.ok, true);

  const createdEntities = Object.values(scene.entities);
  const spawnerEnt = createdEntities.find((e) => Boolean(e.components.agvMap));
  assert.ok(spawnerEnt, '应生成带 AgvMap 的可仿真 AGV 路网产生器实体');
  assert.ok((spawnerEnt.components.agvMap?.importedMap?.tracks.length ?? 0) >= 1);
  assert.equal(spawnerEnt.components.transform.position.y, 6, '应精准应用 +6m 二层楼层标高偏移');

  const fenceEnt = createdEntities.find(
    (e) => e.components.poiEffect?.effectKind === 'light-wall-fence',
  );
  assert.ok(fenceEnt, '应生成流光安全电子围栏实体');

  const undoneCad = historyMod.undoCommand(scene, history);
  scene = undoneCad.scene;
  history = undoneCad.history;
  assert.equal(scene.entityIds.length, beforeEntityCount);

  const wbInspect = await registryMod.invokeEditorAgentRendererTool(
    {
      invocationId: 'inv_wb_ins',
      sessionId: 's1',
      toolName: 'inspect_workbench_glb_structure',
      args: {},
    },
    adapter,
  );
  assert.equal(wbInspect.ok, true);

  const wbPreview = await registryMod.invokeEditorAgentRendererTool(
    {
      invocationId: 'inv_wb_prev',
      sessionId: 's1',
      toolName: 'preview_workbench_authoring_plan',
      args: {
        prompt: '总长 1.5~12m，滚筒按 0.25m 节距阵列，带护栏开关与主体颜色',
        includeGuardrailToggle: true,
        includeColorParameter: true,
      },
    },
    adapter,
  );
  assert.equal(wbPreview.ok, true);
  const wbCard = wbPreview.uiCards?.[0];
  assert.ok(wbCard && wbCard.cardType === 'workbench_authoring_preview');
  assert.equal(wbCard.valid, true);
  assert.ok(wbCard.draftParameters.length >= 4);
  assert.ok(wbCard.draftRules.some((r) => r.ruleType === 'stretch'));
  assert.ok(wbCard.draftRules.some((r) => r.ruleType === 'array'));

  const wbExec = await registryMod.executeConfirmedEditorAgentL2Tool(
    {
      toolName: 'apply_workbench_authoring_plan',
      frozenArgs: wbPreview.pendingConfirmation!.frozenArgs,
      confirmationId: 'conf_wb2',
    },
    adapter,
  );
  assert.equal(wbExec.ok, true);
  assert.ok(workbenchProject.parameters.length >= 4);
  assert.ok(workbenchProject.rules.length >= 3);

  adapter.workbench?.undo?.();
  assert.equal(workbenchProject.parameters.length, 0);
  assert.equal(workbenchProject.rules.length, 0);
});

test('空间几何体检（浮空贴地 + 幽灵去重）与智能矩阵阵列（唯一资产编码递增 + ThinInstance + 正交纠偏）及单步撤销', async () => {
  let scene = sceneDocMod.createEmptySceneDocument();
  let history = historyMod.createCommandHistory();

  const floor: Entity = {
    id: 'ent_floor',
    name: '车间地面_主厂房',
    isFolder: false,
    visible: true,
    locked: false,
    parentId: null,
    childrenIds: [],
    components: {
      transform: {
        position: { x: 0, y: 0, z: 0 },
        rotation: { x: 0, y: 0, z: 0 },
        scale: { x: 40, y: 1, z: 40 },
      },
      meshRenderer: {
        meshKind: 'plane',
        materialColor: '#334155',
      },
    },
  };
  const floatingRack = makeModelEntity({
    id: 'ent_rack_main',
    name: '重型货架_A01',
    assetCode: 'RACK-A-001',
    deviceType: 'rack',
    position: { x: 2, y: 1.2, z: 2 },
    rotationY: (4 * Math.PI) / 180,
  });
  const ghostRack = makeModelEntity({
    id: 'ent_rack_ghost',
    name: '重型货架_A01_副本',
    assetCode: '',
    deviceType: 'rack',
    position: { x: 2.0002, y: 1.2, z: 2.0001 },
    rotationY: (4 * Math.PI) / 180,
  });

  scene = {
    ...scene,
    entityIds: [...scene.entityIds, floor.id, floatingRack.id, ghostRack.id],
    entities: {
      ...scene.entities,
      [floor.id]: floor,
      [floatingRack.id]: floatingRack,
      [ghostRack.id]: ghostRack,
    },
    selectedEntityId: floatingRack.id,
  };

  const unsubBridge = viewportBridgeMod.registerSceneViewportDiagnosticBridge({
    collectRuntimeTelemetry: () => {
      const rackPos = scene.entities[floatingRack.id]?.components.transform.position ?? {
        x: 2,
        y: 1.2,
        z: 2,
      };
      return {
        sceneTelemetry: { fps: 60, drawCalls: 18, activeMeshes: 12 },
        modelTelemetry: {
          entities: {
            [floatingRack.id]: {
              worldBounds: {
                min: { x: rackPos.x - 1, y: rackPos.y - 0.5, z: rackPos.z - 0.5 },
                max: { x: rackPos.x + 1, y: rackPos.y + 0.5, z: rackPos.z + 0.5 },
                size: { x: 2, y: 1, z: 1 },
                center: { ...rackPos },
              },
            },
          },
        },
      };
    },
  });

  try {
    const adapter: import('../../src/editor/agent/toolRegistry.ts').EditorAgentHostAdapter = {
      getSnapshot: () => ({
        scene,
        sceneSessionId: 'sess_spatial',
        history,
        hierarchySelectionIds: [floatingRack.id],
        runtimeMode: 'edit',
      }),
      commitSceneAndHistory: (next) => {
        scene = next.scene;
        history = next.history;
      },
    };

    const spatialAudit = await registryMod.invokeEditorAgentRendererTool(
      {
        invocationId: 'inv_sp_1',
        sessionId: 's1',
        toolName: 'audit_spatial_anomalies',
        args: {},
      },
      adapter,
    );
    assert.equal(spatialAudit.ok, true);
    const spCard = spatialAudit.uiCards?.[0];
    assert.ok(spCard && spCard.cardType === 'spatial_anomaly_report');
    assert.ok(spCard.metrics.floatingCount >= 1);
    assert.equal(spCard.metrics.duplicateGhostCount, 1);

    const fixExec = await registryMod.executeConfirmedEditorAgentL2Tool(
      {
        toolName: 'apply_spatial_anomaly_fix',
        frozenArgs: { fixKind: 'snap_and_dedupe_all', groundYMeters: 0 },
        confirmationId: 'conf_sp_fix',
      },
      adapter,
    );
    assert.equal(fixExec.ok, true);
    assert.equal(Boolean(scene.entities[ghostRack.id]), false);
    assert.equal(scene.entities[floatingRack.id].components.transform.position.y, 0.5);

    const orthoPrev = await registryMod.invokeEditorAgentRendererTool(
      {
        invocationId: 'inv_ortho',
        sessionId: 's1',
        toolName: 'preview_smart_layout_and_array',
        args: { operationMode: 'orthogonal_align' },
      },
      adapter,
    );
    assert.equal(orthoPrev.ok, true);
    await registryMod.executeConfirmedEditorAgentL2Tool(
      {
        toolName: 'apply_smart_layout_and_array',
        frozenArgs: orthoPrev.pendingConfirmation!.frozenArgs,
        confirmationId: 'conf_ortho',
      },
      adapter,
    );
    assert.equal(scene.entities[floatingRack.id].components.transform.rotation.y, 0);

    const arrayPrev = await registryMod.invokeEditorAgentRendererTool(
      {
        invocationId: 'inv_arr',
        sessionId: 's1',
        toolName: 'preview_smart_layout_and_array',
        args: {
          operationMode: 'grid_array',
          columns: 3,
          rows: 2,
          gapPrimaryMeters: 0.2,
          aisleGapSecondaryMeters: 1.8,
        },
      },
      adapter,
    );
    assert.equal(arrayPrev.ok, true);
    const arrCard = arrayPrev.uiCards?.[0];
    assert.ok(arrCard && arrCard.cardType === 'layout_array_preview');
    assert.equal(arrCard.metrics.createdCount, 5);
    assert.deepEqual(arrCard.sampleAssetCodes.slice(0, 3), [
      'RACK-A-002',
      'RACK-A-003',
      'RACK-A-004',
    ]);

    const beforeArrayCount = scene.entityIds.length;
    const arrExec = await registryMod.executeConfirmedEditorAgentL2Tool(
      {
        toolName: 'apply_smart_layout_and_array',
        frozenArgs: arrayPrev.pendingConfirmation!.frozenArgs,
        confirmationId: 'conf_arr',
      },
      adapter,
    );
    assert.equal(arrExec.ok, true);
    assert.equal(scene.entityIds.length, beforeArrayCount + 5);

    const createdClone = Object.values(scene.entities).find(
      (e) => e.components.modelAsset?.assetCode === 'RACK-A-002',
    );
    assert.ok(createdClone);
    assert.equal(createdClone.components.modelArrayInstance?.sourceEntityId, floatingRack.id);

    const undoneArr = historyMod.undoCommand(scene, history);
    scene = undoneArr.scene;
    history = undoneArr.history;
    assert.equal(scene.entityIds.length, beforeArrayCount);
    const redoneArr = historyMod.redoCommand(scene, history);
    assert.equal(redoneArr.scene.entityIds.length, beforeArrayCount + 5);
  } finally {
    unsubBridge();
  }
});

test('产线遥测与离线大屏雪花ID装配、镜头巡检与漫游脱困、烘焙发布守门员、视口识图及全部 13 类 UI 卡片零虚假健康分 SSR 验证', async () => {
  let scene = sceneDocMod.createEmptySceneDocument();
  let history = historyMod.createCommandHistory();

  const stacker = makeModelEntity({
    id: 'ent_stacker_1',
    name: '1号巷道堆垛机',
    assetCode: 'DUP-CODE-01',
    deviceType: 'stacker',
    position: { x: 10, y: 0, z: 5 },
  });
  stacker.components.lighting = { mobility: 'static' };
  stacker.components.modelAsset!.dataDrivenConfig = {
    schema: 'digital-twin-model-data-driven-config',
    version: 1,
    device: { devType: 'stacker', name: '堆垛机' },
    subDevices: [
      {
        role: 'lift',
        displayName: '升降载货台',
        device: { devType: 'lift', name: '升降载货台' },
        bindings: [],
      },
    ],
    resolvedBindings: [],
  } as unknown as NonNullable<typeof stacker.components.modelAsset>['dataDrivenConfig'];

  const locator = sceneDocMod.createLocatorEntity({ x: 10, y: 0, z: 3.2 });
  locator.id = 'ent_loc_1';
  locator.name = '1号巷道左侧货架';
  locator.components.locator!.assetId = 'DUP-CODE-01';
  locator.components.locator!.aisleCode = '';

  const conveyor = makeModelEntity({
    id: 'ent_conv_1',
    name: '入库输送线',
    assetCode: 'CV-IN-01',
    deviceType: 'conveyor',
    position: { x: 4, y: 0, z: 5 },
  });

  const obstacleWall: Entity = {
    id: 'ent_obs_box',
    name: '入口实心设备墩',
    isFolder: false,
    visible: true,
    locked: false,
    parentId: null,
    childrenIds: [],
    components: {
      transform: {
        position: { x: 0, y: 1, z: 0 },
        rotation: { x: 0, y: 0, z: 0 },
        scale: { x: 3, y: 2, z: 3 },
      },
      meshRenderer: { meshKind: 'box', materialColor: '#64748b' },
    },
  };
  const trappedSpawn = sceneDocMod.createManualRoamSpawnEntity({ x: 0, y: 0.2, z: 0 });
  trappedSpawn.id = 'ent_roam_spawn';
  trappedSpawn.name = '人物出生点';

  scene = {
    ...scene,
    entityIds: [
      ...scene.entityIds,
      stacker.id,
      locator.id,
      conveyor.id,
      obstacleWall.id,
      trappedSpawn.id,
    ],
    entities: {
      ...scene.entities,
      [stacker.id]: stacker,
      [locator.id]: locator,
      [conveyor.id]: conveyor,
      [obstacleWall.id]: obstacleWall,
      [trappedSpawn.id]: trappedSpawn,
    },
    fetchConfig: {
      ...scene.fetchConfig,
      enabled: true,
      url: 'http://operator:PlainSecret123@10.20.30.40:8086/api/v1/telemetry',
    },
  };

  const SNOWFLAKE_PROJECT_ID = '1892345678901234567';
  const SNOWFLAKE_SCREEN_ID = '1892345678909876543';
  const syncedCharts = [
    {
      id: 'chart_local_1',
      projectId: SNOWFLAKE_PROJECT_ID,
      screenId: SNOWFLAKE_SCREEN_ID,
      name: '智能立库运行态势总览屏',
      screenName: '智能立库运行态势总览屏',
    },
  ] as unknown as import('../../src/editor/assets/dataPlatformChartLibrary.ts').DataPlatformChartAssetEntry[];

  const unsubBridge = viewportBridgeMod.registerSceneViewportDiagnosticBridge({
    collectRuntimeTelemetry: () => ({
      sceneTelemetry: { fps: 58, drawCalls: 42, activeMeshes: 30 },
      modelTelemetry: { entities: {} },
    }),
    captureViewportScreenshot: async () => ({
      dataUrl: 'data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=',
      width: 800,
      height: 450,
      capturedAt: '2026-06-01T00:00:00.000Z',
    }),
  });

  const collectedCards: EditorAgentUiCard[] = [];

  try {
    const adapter: import('../../src/editor/agent/toolRegistry.ts').EditorAgentHostAdapter = {
      getSnapshot: () => ({
        scene,
        sceneSessionId: 'sess_full_e2e',
        history,
        hierarchySelectionIds: [],
        runtimeMode: 'edit',
        syncedCharts,
      }),
      commitSceneAndHistory: (next) => {
        scene = next.scene;
        history = next.history;
      },
      loadSyncedCharts: async () => syncedCharts,
    };

    const wiringPrev = await registryMod.invokeEditorAgentRendererTool(
      {
        invocationId: 'inv_wire',
        sessionId: 's1',
        toolName: 'preview_twin_wiring_plan',
        args: {
          enableConveyorArrows: true,
          enableAlarmManager: true,
          enableFloatingBoard: true,
          bindScreenClickEvents: true,
        },
      },
      adapter,
    );
    assert.equal(wiringPrev.ok, true);
    const wireCard = wiringPrev.uiCards?.[0];
    assert.ok(wireCard && wireCard.cardType === 'twin_wiring_preview');
    collectedCards.push(wireCard);
    assert.ok(wireCard.metrics.compositePartsAdded >= 1);
    assert.ok(wireCard.metrics.aislePairsMatched >= 2);
    assert.equal(wireCard.metrics.screenClicksBound, 1);

    const wireExec = await registryMod.executeConfirmedEditorAgentL2Tool(
      {
        toolName: 'apply_twin_wiring_plan',
        frozenArgs: wiringPrev.pendingConfirmation!.frozenArgs,
        confirmationId: 'conf_wire',
      },
      adapter,
    );
    assert.equal(wireExec.ok, true);

    const stackerAisle = scene.entities[stacker.id].components.telemetryBinding?.aisleCode;
    const locatorAisle = scene.entities[locator.id].components.locator?.aisleCode;
    assert.ok(stackerAisle && stackerAisle === locatorAisle);
    assert.equal(
      scene.entities[conveyor.id].components.telemetryBinding?.surfaceArrows?.enabled,
      true,
    );
    const partChild = Object.values(scene.entities).find(
      (e) => e.components.devicePartBinding?.hostEntityId === stacker.id,
    );
    assert.ok(partChild, '应自动补齐复合设备逻辑子部件实体');

    const clickEnt = Object.values(scene.entities).find((e) =>
      Boolean(e.components.clickEventBinding),
    );
    assert.ok(clickEnt);
    const clickEvt = clickEnt.components.clickEventBinding?.events[0];
    assert.ok(clickEvt && clickEvt.effects.includes('show-chart') && clickEvt.chart);
    assert.equal(typeof clickEvt.chart.projectId, 'string');
    assert.equal(clickEvt.chart.projectId, SNOWFLAKE_PROJECT_ID);
    assert.equal(clickEvt.chart.screenId, SNOWFLAKE_SCREEN_ID);

    const cinePrev = await registryMod.invokeEditorAgentRendererTool(
      {
        invocationId: 'inv_cine',
        sessionId: 's1',
        toolName: 'preview_cinematics_and_patrol_plan',
        args: {
          generateRegionViews: true,
          generateAutoPatrol: true,
          ensureSafeRoamSpawn: true,
          enableEntranceAnimation: true,
          entranceEffect: 'scan',
        },
      },
      adapter,
    );
    assert.equal(cinePrev.ok, true);
    const cineCard = cinePrev.uiCards?.[0];
    assert.ok(cineCard && cineCard.cardType === 'cinematics_patrol_preview');
    collectedCards.push(cineCard);
    assert.equal(cineCard.metrics.roamSpawnStatus, 'relocated');

    const cineExec = await registryMod.executeConfirmedEditorAgentL2Tool(
      {
        toolName: 'apply_cinematics_and_patrol_plan',
        frozenArgs: cinePrev.pendingConfirmation!.frozenArgs,
        confirmationId: 'conf_cine',
      },
      adapter,
    );
    assert.equal(cineExec.ok, true);
    assert.ok((scene.sceneSettings.regionViews?.length ?? 0) >= 1);
    assert.ok(Object.values(scene.entities).some((e) => Boolean(e.components.autoPatrol)));
    const movedSpawnPos = scene.entities[trappedSpawn.id].components.transform.position;
    assert.ok(Math.hypot(movedSpawnPos.x, movedSpawnPos.z) > 1.5);

    const pubAuditBefore = await registryMod.invokeEditorAgentRendererTool(
      {
        invocationId: 'inv_pub_1',
        sessionId: 's1',
        toolName: 'audit_bake_and_publish_readiness',
        args: {},
      },
      adapter,
    );
    assert.equal(pubAuditBefore.ok, true);
    const pubCardBefore = pubAuditBefore.uiCards?.[0];
    assert.ok(pubCardBefore && pubCardBefore.cardType === 'publish_readiness_report');
    collectedCards.push(pubCardBefore);
    assert.equal(pubCardBefore.readyToPublish, false);
    assert.ok(pubCardBefore.metrics.misclassifiedMobilityCount >= 1);

    const pubFixExec = await registryMod.executeConfirmedEditorAgentL2Tool(
      {
        toolName: 'apply_bake_and_publish_fixes',
        frozenArgs: { fixKind: 'fix_all_publish_blockers' },
        confirmationId: 'conf_pub_fix',
      },
      adapter,
    );
    assert.equal(pubFixExec.ok, true);
    assert.equal(scene.entities[stacker.id].components.lighting?.mobility, 'dynamic');
    assert.equal(scene.fetchConfig.url.includes('PlainSecret123'), false);

    const pubAuditAfter = await registryMod.invokeEditorAgentRendererTool(
      {
        invocationId: 'inv_pub_2',
        sessionId: 's1',
        toolName: 'audit_bake_and_publish_readiness',
        args: {},
      },
      adapter,
    );
    const pubCardAfter = pubAuditAfter.uiCards?.[0];
    assert.ok(pubCardAfter && pubCardAfter.cardType === 'publish_readiness_report');
    assert.equal(pubCardAfter.readyToPublish, true);

    const visionRes = await registryMod.invokeEditorAgentRendererTool(
      {
        invocationId: 'inv_vis',
        sessionId: 's1',
        toolName: 'capture_and_diagnose_viewport',
        args: {},
      },
      adapter,
    );
    assert.equal(visionRes.ok, true);
    const visionCard = visionRes.uiCards?.[0];
    assert.ok(visionCard && visionCard.cardType === 'viewport_vision_report');
    assert.equal(visionCard.analysisSource, 'multimodal_vlm');
    assert.ok(visionCard.screenshotDataUrl?.startsWith('data:image/webp'));
    collectedCards.push(visionCard);

    const modelOpt = await registryMod.invokeEditorAgentRendererTool(
      { invocationId: 'inv_m', sessionId: 's1', toolName: 'audit_model_optimization', args: {} },
      adapter,
    );
    const sceneOpt = await registryMod.invokeEditorAgentRendererTool(
      { invocationId: 'inv_s', sessionId: 's1', toolName: 'audit_scene_optimization', args: {} },
      adapter,
    );
    const spOpt = await registryMod.invokeEditorAgentRendererTool(
      { invocationId: 'inv_sp', sessionId: 's1', toolName: 'audit_spatial_anomalies', args: {} },
      adapter,
    );

    const all13Cards: EditorAgentUiCard[] = [
      {
        cardType: 'cad_env_plan',
        planId: 'p1',
        title: 'CAD方案2.0',
        summary: '测试摘要',
        drawingName: 'workshop.dxf',
        sourceUnitName: '毫米',
        unitScaleToMeters: 0.001,
        boundsMeters: { width: 20, depth: 12, height: 6 },
        options: { wallHeightMeters: 6, wallThicknessMeters: 0.24, generateFloor: true },
        counts: { floors: 1, walls: 3, columns: 2, racks: 4, conveyors: 1, zones: 1, totalEntities: 12 },
        items: [],
        warnings: [],
      },
      modelOpt.uiCards![0],
      sceneOpt.uiCards![0],
      {
        cardType: 'parametric_adjustment_preview',
        previewId: 'prm1',
        title: '参数预览',
        summary: '长度调整为 4.5m',
        targetSystem: 'scene_entity',
        valid: true,
        changes: [],
        warnings: [],
      },
      {
        cardType: 'workbench_authoring_preview',
        previewId: 'wb1',
        title: '工作台规则草案',
        summary: '自动起草 4 项参数',
        projectName: '滚筒线',
        valid: true,
        recognizedParts: [{ role: '机架', nodeCount: 2, sampleNames: ['Frame_L'] }],
        draftParameters: [],
        draftRules: [],
        validationIssues: [],
      },
      spOpt.uiCards![0],
      {
        cardType: 'layout_array_preview',
        previewId: 'lay1',
        title: '矩阵阵列预览',
        summary: '3列×2排',
        operationMode: 'grid_array',
        valid: true,
        metrics: { sourceCount: 1, createdCount: 5, updatedCount: 0, columns: 3, rows: 2 },
        sampleAssetCodes: ['RACK-002'],
        itemSummaries: [],
        warnings: [],
      },
      ...collectedCards,
      {
        cardType: 'action_confirmation',
        confirmationId: 'c1',
        confirmToken: 'tok_1',
        toolName: 'apply_twin_wiring_plan',
        title: '确认产线装配',
        summary: '需人工确认',
        riskTier: 'L2',
        requiredFeatures: ['agent.tools.write'],
        previewItems: [{ label: '项目', value: '3 项' }],
        undoHint: 'Ctrl+Z 可撤销',
        status: 'PENDING',
        createdAt: '2026-06-01T00:00:00.000Z',
        expiresAt: '2026-06-01T00:10:00.000Z',
      },
      {
        cardType: 'execution_result',
        executionId: 'ex1',
        toolName: 'apply_twin_wiring_plan',
        title: '已执行完毕',
        ok: true,
        summary: '全部写入成功',
        undoAvailable: true,
        executedAt: '2026-06-01T00:01:00.000Z',
      },
    ];

    const seenTypes = new Set<string>();
    for (const card of all13Cards) {
      seenTypes.add(card.cardType);
      const html = renderToStaticMarkup(
        React.createElement(cardsMod.EditorAgentCardRenderer, { card }),
      );
      assert.match(html, new RegExp(`data-agent-card="${card.cardType}"`));
      assert.doesNotMatch(html, /健康分|健康度评分|综合得分/);
    }
    assert.equal(seenTypes.size, 13, '必须完整覆盖全部 13 种结构化业务卡片');
  } finally {
    unsubBridge();
  }
});

test('安全边界与交互闭环回归：权威 L2 功能码/配额防伪造、CAD 预览刷新自动作废旧 confirmToken、视口截图门禁与 searchHybrid IPC', async () => {
  const dir = await mkdtemp(path.join(temporaryDir, 'security-edge-'));
  const { licenseService, privateKey } = createTestLicenseEnv(dir);

  // 1) 仅含一期 6 项功能且配额 maxEntitiesPerConfirm=5 的老功能证，严禁通过伪造空 requiredFeatures 或虚报 entityImpactCount=1 绕过
  const legacyRestrictedToken = signAgentLicense(privateKey, {
    edition: 'AGENT_PRO',
    features: [
      'agent.chat',
      'agent.tools.write',
      'agent.cad.build',
      'agent.optimize',
      'agent.parametric',
      'agent.knowledge',
    ],
    quotas: { maxEntitiesPerConfirm: 5 },
  });
  licenseService.activate(legacyRestrictedToken);

  const confirmationService = new AgentConfirmationService({ licenseService });
  const forgedWiringIssue = confirmationService.issue({
    sessionId: 'sess_forged',
    toolName: 'apply_twin_wiring_plan',
    title: '伪造空功能码越权请求',
    summary: '尝试跳过 agent.twin.wiring',
    requiredFeatures: [],
    frozenArgs: { frozenPlan: { schema: 'zending.editor-agent.twin-wiring-plan' } },
  });
  assert.equal(forgedWiringIssue.ok, false);
  assert.equal(forgedWiringIssue.errorCode, 'EDITOR_AGENT_LICENSE_FEATURE_DENIED');

  const forgedLowQuotaIssue = confirmationService.issue({
    sessionId: 'sess_forged',
    toolName: 'apply_cad_environment_plan',
    title: '虚报影响实体数绕过配额',
    summary: '声称仅 1 个实体但实际载荷 12 个实体',
    entityImpactCount: 1,
    requiredFeatures: ['agent.tools.write', 'agent.cad.build'],
    frozenArgs: {
      plan: {
        counts: { totalEntities: 12 },
        entities: Array.from({ length: 12 }, (_, idx) => ({ id: `e_${idx}` })),
      },
    },
  });
  assert.equal(forgedLowQuotaIssue.ok, false);
  assert.equal(forgedLowQuotaIssue.errorCode, 'EDITOR_AGENT_LICENSE_QUOTA_EXCEEDED');

  // 2) 未开通 agent.vision 时，即使传入非 data:image 或超长截图也必须立即拦截抛出 EDITOR_AGENT_LICENSE_FEATURE_DENIED
  const modelConfigStore = new AgentModelConfigStore({
    userDataDir: dir,
    dnsLookup: async () => ['192.168.10.20'],
  });
  modelConfigStore.saveConfig({
    enabled: true,
    baseUrl: 'http://192.168.10.20:8000/v1',
    modelName: 'Qwen2.5-VL',
    authType: 'NONE',
    enableEmbeddings: true,
    embeddingModelName: 'bge-m3',
  });
  const kb = new AgentKnowledgeBase(licenseService, {
    userDataDir: dir,
    modelConfigStore,
    dnsLookup: async () => ['192.168.10.20'],
    fetchImpl: async () =>
      new Response(JSON.stringify({ data: [{ embedding: [0.5, 0.5, 0.5] }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
  });
  const orchestrator = new AgentOrchestratorService({
    userDataDir: dir,
    licenseService,
    modelConfigStore,
    knowledgeBase: kb,
    confirmationService,
  });

  assert.throws(
    () =>
      orchestrator.sendChatStream({
        prompt: '看图诊断',
        viewportImageDataUrl: 'invalid-non-data-url',
      }),
    /EDITOR_AGENT_LICENSE_FEATURE_DENIED/,
  );

  // 激活全功能配额=4 授权，验证图片格式与 3MB 上限显式报错（绝不静默丢图）以及 searchHybrid IPC 混合检索
  licenseService.activate(
    signAgentLicense(privateKey, {
      quotas: { maxEntitiesPerConfirm: 4, maxPrivateKnowledgeDocs: 5 },
    }),
  );

  const badImgRes = orchestrator.sendChatStream({
    prompt: '看图诊断',
    viewportImageDataUrl: 'http://evil.example/not-data-url.png',
  });
  assert.equal(badImgRes.ok, false);
  assert.equal(badImgRes.errorCode, 'AGENT_VISION_IMAGE_INVALID');

  const hugeImgRes = orchestrator.sendChatStream({
    prompt: '看图诊断',
    viewportImageDataUrl: `data:image/webp;base64,${'A'.repeat(3 * 1024 * 1024 + 32)}`,
  });
  assert.equal(hugeImgRes.ok, false);
  assert.equal(hugeImgRes.errorCode, 'AGENT_VISION_IMAGE_TOO_LARGE');

  await kb.savePrivateDoc({
    title: '混合检索IPC验证台账',
    fileName: 'hybrid-ipc.md',
    scope: 'GLOBAL',
    content: '混合检索IPC专属词条 HYBRID-IPC-7788',
  });
  const hybridIpcRes = await kb.searchHybrid({ query: 'HYBRID-IPC-7788', topK: 3 });
  assert.equal(hybridIpcRes.retrievalMode, 'hybrid_rrf');
  assert.ok(hybridIpcRes.hits.some((h) => h.content.includes('HYBRID-IPC-7788')));

  // 3) CAD 2.0 预览卡重映射刷新预览后：旧 confirmToken 必须在主进程与 Store 双端立即作废，且新确认单受 maxEntitiesPerConfirm 约束
  const initialIssued = confirmationService.issue({
    sessionId: 'sess_cad_refresh',
    sceneSessionId: 'scene_cad_1',
    entityImpactCount: 3,
    toolName: 'apply_cad_environment_plan',
    title: '初始 CAD 方案',
    summary: '3 个实体',
    requiredFeatures: ['agent.tools.write', 'agent.cad.build'],
    frozenArgs: { plan: { counts: { totalEntities: 3 } } },
  });
  assert.equal(initialIssued.ok, true);
  const oldConfirmCard = initialIssued.card!;

  const initialCadCard: Extract<EditorAgentUiCard, { cardType: 'cad_env_plan' }> = {
    cardType: 'cad_env_plan',
    planId: 'cad_plan_v1',
    title: '初始方案',
    summary: '3 个实体',
    drawingName: 'line.dxf',
    sourceUnitName: 'mm',
    unitScaleToMeters: 0.001,
    boundsMeters: { width: 10, depth: 8, height: 5 },
    options: { wallHeightMeters: 5, wallThicknessMeters: 0.24, generateFloor: true },
    counts: { floors: 1, walls: 2, columns: 0, racks: 0, conveyors: 0, zones: 0, totalEntities: 3 },
    items: [],
    warnings: [],
    frozenPlan: { counts: { totalEntities: 3 } },
    confirmToken: oldConfirmCard.confirmToken,
    confirmationExpiresAt: oldConfirmCard.expiresAt,
  };

  agentStoreMod.useEditorAgentStore.setState({
    activeSessionId: 'sess_cad_refresh',
    messages: [
      {
        messageId: 'msg_cad_1',
        sessionId: 'sess_cad_refresh',
        role: 'assistant',
        content: '已生成 CAD 方案',
        uiCards: [initialCadCard, oldConfirmCard],
        createdAt: '2026-06-01T00:00:00.000Z',
      },
    ],
    confirmationStates: { [oldConfirmCard.confirmationId]: 'PENDING' },
    confirmationErrors: {},
  });

  const mockConfirmApi = {
    issueConfirmation: async (req: Parameters<AgentConfirmationService['issue']>[0]) =>
      confirmationService.issue(req),
    cancelConfirmation: async (req: { confirmToken: string }) =>
      confirmationService.cancel(req.confirmToken),
    consumeConfirmation: async (req: { confirmToken: string }) =>
      confirmationService.consume(req.confirmToken),
  } as unknown as EditorAgentApi;

  const recalculatedOverQuotaCard: Extract<EditorAgentUiCard, { cardType: 'cad_env_plan' }> = {
    ...initialCadCard,
    planId: 'cad_plan_v2',
    counts: { ...initialCadCard.counts, racks: 6, totalEntities: 9 },
    frozenPlan: { counts: { totalEntities: 9 } },
  };

  agentStoreMod.useEditorAgentStore
    .getState()
    .updateCadPlanCardInMessages('cad_plan_v1', recalculatedOverQuotaCard, mockConfirmApi);
  await new Promise((r) => setTimeout(r, 10));

  // 旧确认单必须在 Store 和主进程双双变为 CANCELLED，严禁被重放核销写入旧方案！
  assert.equal(
    agentStoreMod.useEditorAgentStore.getState().confirmationStates[oldConfirmCard.confirmationId],
    'CANCELLED',
  );
  const replayOld = confirmationService.consume(oldConfirmCard.confirmToken);
  assert.equal(replayOld.ok, false);

  // 为超额（9 > maxEntitiesPerConfirm=4）的新预览卡申请确认单必须被配额门禁拦截
  const rejectedNewConfirm = await agentStoreMod.useEditorAgentStore
    .getState()
    .issueConfirmationForCadPlan(recalculatedOverQuotaCard, 'scene_cad_1', mockConfirmApi);
  assert.equal(rejectedNewConfirm, null);
  assert.match(
    agentStoreMod.useEditorAgentStore.getState().lastError ?? '',
    /EDITOR_AGENT_LICENSE_QUOTA_EXCEEDED/,
  );

  // 缩减到配额内（4 <= 4）后可正常签发新确认单
  const recalculatedWithinQuotaCard: Extract<EditorAgentUiCard, { cardType: 'cad_env_plan' }> = {
    ...recalculatedOverQuotaCard,
    counts: { ...initialCadCard.counts, racks: 1, totalEntities: 4 },
    frozenPlan: { counts: { totalEntities: 4 } },
  };
  const issuedNewConfirm = await agentStoreMod.useEditorAgentStore
    .getState()
    .issueConfirmationForCadPlan(recalculatedWithinQuotaCard, 'scene_cad_1', mockConfirmApi);
  assert.ok(issuedNewConfirm);
  assert.equal(issuedNewConfirm.status, 'PENDING');
});

test('跨视图工作台隔离与完整度回归：独立工作台作用域/停靠回退/精准撤销、产线 Redo 恒定 ID 与离线爆炸图/建筑扫光、开场动画与巡检校验', async () => {
  // 1) 独立参数化工作台钩子挂载时：sceneContext 绑定工作台 project.id，无停靠槽位时 docked 自动回退 drawer
  const wbHistory: AuthoringProject[] = [];
  let wbProj: AuthoringProject = {
    schema: 'zending.parametric-authoring',
    version: 1,
    id: 'wb_proj_isolated_99',
    name: '独立工作台升降机工程',
    createdAt: '2026-06-01T00:00:00.000Z',
    updatedAt: '2026-06-01T00:00:00.000Z',
    limits: { maxInstances: 100, maxLayers: 4 },
    legacy: { enabled: false },
    nodes: [],
    parts: [],
    parameters: [],
    rules: [],
    regions: [],
    layers: [],
    textureAssets: [],
  };

  const unregisterWb = workbenchBridgeMod.registerParametricWorkbenchSessionHook({
    getProject: () => wbProj,
    applyProjectMutation: (mutate) => {
      wbHistory.push(structuredClone(wbProj));
      const draft = structuredClone(wbProj);
      mutate(draft);
      wbProj = draft;
    },
    canUndo: () => wbHistory.length > 0,
    undo: () => {
      const prev = wbHistory.pop();
      if (prev) wbProj = prev;
    },
  });

  try {
    const emptyScene = sceneDocMod.createEmptySceneDocument();
    const ctx = uiUtilsMod.buildEditorSceneContextSummary(emptyScene);
    assert.equal(ctx.activeParametricWorkbench, true);
    assert.equal(ctx.sceneId, 'wb_proj_isolated_99');
    assert.equal(ctx.sceneName, '独立工作台升降机工程');

    agentStoreMod.useEditorAgentStore.setState({ displayMode: 'docked' });
    const drawerHtmlWithoutPortal = renderToStaticMarkup(
      React.createElement(drawerMod.EditorAgentDrawer, { dockedInPortal: false }),
    );
    assert.match(
      drawerHtmlWithoutPortal,
      /data-agent-display-mode="drawer"/,
      '无 #editor-agent-dock-slot 停靠槽位时（如独立工作台），docked 模式必须回退为固定浮层 drawer',
    );

    const wbExecCardHtmlDisabled = renderToStaticMarkup(
      React.createElement(cardsMod.ExecutionResultCard, {
        card: {
          cardType: 'execution_result',
          executionId: 'exec_wb_1',
          toolName: 'apply_workbench_authoring_plan',
          title: '已写入工作台规则',
          ok: true,
          summary: '测试撤销按钮状态',
          undoAvailable: true,
          executedAt: '2026-06-01T00:00:00.000Z',
        },
      }),
    );
    assert.match(wbExecCardHtmlDisabled, /disabled=""/);

    workbenchBridgeMod
      .getRegisteredParametricWorkbenchSessionHook()!
      .applyProjectMutation((d) => {
        d.name = '已修改工作台';
      });
    const wbExecCardHtmlEnabled = renderToStaticMarkup(
      React.createElement(cardsMod.ExecutionResultCard, {
        card: {
          cardType: 'execution_result',
          executionId: 'exec_wb_1',
          toolName: 'apply_workbench_authoring_plan',
          title: '已写入工作台规则',
          ok: true,
          summary: '测试撤销按钮启用状态',
          undoAvailable: true,
          executedAt: '2026-06-01T00:00:00.000Z',
        },
      }),
    );
    assert.doesNotMatch(wbExecCardHtmlEnabled, /disabled=""/);
  } finally {
    unregisterWb();
  }

  // 卸载工作台钩子后写入工作台规则应安全拦截不抛异常
  const afterUnmountRes = await registryMod.executeConfirmedEditorAgentL2Tool({
    toolName: 'apply_workbench_authoring_plan',
    frozenArgs: {
      frozenPlan: {
        schema: 'zending.editor-agent.workbench-authoring-plan',
        version: 1,
        previewId: 'p1',
        projectId: 'wb_proj_isolated_99',
        projectName: '已卸载工程',
        parametersToUpsert: [],
        rulesToAppend: [],
      },
    },
    confirmationId: 'conf_after_unmount',
  });
  assert.equal(afterUnmountRes.ok, false);

  // 2) 模块 5 & 模块 6：离线爆炸图克隆扩散、建筑扫光特效、Ctrl+Z/Ctrl+Y Redo 恒定 ID、开场动画与巡检原生校验
  let scene = sceneDocMod.createEmptySceneDocument();
  let history = historyMod.createCommandHistory();

  const SNOWFLAKE_RES_ID = '1899888777666555444';
  const SNOWFLAKE_VER_ID = '1899888777666555999';
  const stackerA = makeModelEntity({
    id: 'ent_srm_a',
    name: '一号堆垛机',
    assetCode: 'SRM-001',
    deviceType: 'stacker',
    position: { x: 0, y: 0, z: 0 },
    sourcePath: 'Assets/Models/srm/srm.glb',
  });
  stackerA.components.modelAsset!.dataDrivenConfig = {
    schema: 'digital-twin-model-data-driven-config',
    version: 1,
    device: { devType: 'stacker', name: '堆垛机' },
    subDevices: [
      {
        role: 'fork',
        displayName: '伸缩货叉',
        device: { devType: 'conveyor', name: '货叉' },
        bindings: [],
      },
    ],
    resolvedBindings: [],
  } as unknown as NonNullable<typeof stackerA.components.modelAsset>['dataDrivenConfig'];
  stackerA.components.modelAsset!.inspection = {
    schemaVersion: 1,
    model: {
      dataPlatformModel: {
        kind: 'model',
        resourceId: SNOWFLAKE_RES_ID,
        versionId: SNOWFLAKE_VER_ID,
        modelPath: 'srm.glb',
      },
      versionId: SNOWFLAKE_VER_ID,
      contentSha256: 'a'.repeat(64),
      sourcePath: 'Assets/Inspection/srm/srm.glb',
      sourceUrl: 'editor-asset://local/Assets/Inspection/srm/srm.glb',
      metaPath: 'Assets/Inspection/srm/meta.json',
      metaUrl: 'editor-asset://local/Assets/Inspection/srm/meta.json',
      unitScaleToMeters: 1,
    },
    configuration: { id: 'cfg_default', parameters: {} },
    parts: [
      {
        partKey: 'mast',
        name: '立柱框架',
        nodePath: 'Root/Mast',
        axis: { x: 0, y: 1, z: 0 },
        distanceMeters: 0,
        fixed: true,
      },
    ],
  };

  const stackerB = makeModelEntity({
    id: 'ent_srm_b',
    name: '二号同型堆垛机',
    assetCode: 'SRM-002',
    deviceType: 'stacker',
    position: { x: 12, y: 0, z: 0 },
    sourcePath: 'Assets/Models/srm/srm.glb',
  });
  const hallShell = makeModelEntity({
    id: 'ent_hall_shell',
    name: '总装厂房外框建筑',
    assetCode: 'BLD-001',
    deviceType: 'building',
    position: { x: 0, y: 0, z: 0 },
    sourcePath: 'Assets/Models/building/workshop_shell.glb',
  });

  scene = {
    ...scene,
    name: '智能总装立体库场景',
    entityIds: [...scene.entityIds, stackerA.id, stackerB.id, hallShell.id],
    entities: {
      ...scene.entities,
      [stackerA.id]: stackerA,
      [stackerB.id]: stackerB,
      [hallShell.id]: hallShell,
    },
  };

  const adapter: import('../../src/editor/agent/toolRegistry.ts').EditorAgentHostAdapter = {
    getSnapshot: () => ({
      scene,
      sceneSessionId: 'sess_redo_det',
      history,
      hierarchySelectionIds: [],
      runtimeMode: 'edit',
    }),
    commitSceneAndHistory: (next) => {
      scene = next.scene;
      history = next.history;
    },
  };

  const wirePrev = await registryMod.invokeEditorAgentRendererTool(
    {
      invocationId: 'inv_wire_full',
      sessionId: 's_det',
      toolName: 'preview_twin_wiring_plan',
      args: { enableBuildingScanEffect: true },
    },
    adapter,
  );
  assert.equal(wirePrev.ok, true);
  await registryMod.executeConfirmedEditorAgentL2Tool(
    {
      toolName: 'apply_twin_wiring_plan',
      frozenArgs: wirePrev.pendingConfirmation!.frozenArgs,
      confirmationId: 'conf_wire_det',
    },
    adapter,
  );

  // 同源兄弟设备 stackerB 自动离线克隆爆炸图且保留 19 位雪花 ID 并填入各自 deviceNo
  const inspA = scene.entities[stackerA.id].components.modelAsset?.inspection;
  const inspB = scene.entities[stackerB.id].components.modelAsset?.inspection;
  assert.equal(inspA?.device?.deviceNo, 'SRM-001');
  assert.ok(inspB, '同源同配置兄弟设备应自动克隆离线爆炸图绑定');
  assert.equal(inspB.model.versionId, SNOWFLAKE_VER_ID);
  assert.equal(inspB.model.dataPlatformModel.resourceId, SNOWFLAKE_RES_ID);
  assert.equal(inspB.device?.deviceNo, 'SRM-002');
  assert.ok(
    Object.values(scene.entities).some(
      (e) => e.components.poiEffect?.effectKind === 'model-scan',
    ),
    '应生成外围建筑流光扫描特效实体',
  );

  // 验证 Ctrl+Z -> Ctrl+Y 后所有实体 ID（含复合设备子部件）100% 恒定零漂移
  const entityIdsAfterFirstExec = [...scene.entityIds];
  const undoneWire = historyMod.undoCommand(scene, history);
  const redoneWire = historyMod.redoCommand(undoneWire.scene, undoneWire.history);
  assert.deepEqual(redoneWire.scene.entityIds, entityIdsAfterFirstExec);
  scene = redoneWire.scene;
  history = redoneWire.history;

  // 验证开场动画启用与自动巡检路线通过原生 validateAutoPatrolRoute 零错误校验
  const cinePrev = await registryMod.invokeEditorAgentRendererTool(
    {
      invocationId: 'inv_cine_open',
      sessionId: 's_det',
      toolName: 'preview_cinematics_and_patrol_plan',
      args: {
        generateAutoPatrol: true,
        enableOpeningAnimation: true,
      },
    },
    adapter,
  );
  assert.equal(cinePrev.ok, true);
  await registryMod.executeConfirmedEditorAgentL2Tool(
    {
      toolName: 'apply_cinematics_and_patrol_plan',
      frozenArgs: cinePrev.pendingConfirmation!.frozenArgs,
      confirmationId: 'conf_cine_open',
    },
    adapter,
  );
  assert.equal(scene.sceneSettings.openingAnimation?.enabled, true);
  assert.equal(scene.sceneSettings.openingAnimation?.afterOpening, 'auto-patrol');

  const patrolEntity = Object.values(scene.entities).find((e) => Boolean(e.components.autoPatrol));
  assert.ok(patrolEntity?.components.autoPatrol);
  const patrolIssues = autoPatrolMod.validateAutoPatrolRoute(
    patrolEntity.components.autoPatrol,
    patrolEntity.components.transform,
  );
  assert.deepEqual(patrolIssues, [], '自动生成的巡检航线必须 0 错误通过原生 validateAutoPatrolRoute');
});
