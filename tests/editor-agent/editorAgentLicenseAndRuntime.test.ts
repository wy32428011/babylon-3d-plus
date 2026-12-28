import assert from 'node:assert/strict';
import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { AgentConfirmationService } from '../../electron/editor-agent/agentConfirmationService.ts';
import { AgentKnowledgeBase } from '../../electron/editor-agent/agentKnowledgeBase.ts';
import { createAgentLicenseService } from '../../electron/editor-agent/agentLicenseService.ts';
import type { AgentSafeStorageCipher } from '../../electron/editor-agent/agentLicenseStore.ts';
import {
  AGENT_PUBLIC_KEY_FILENAME,
  AgentLicenseVerifier,
  computeAgentPublicKeyFingerprint,
  resolveBundledAgentPublicKeyPath,
} from '../../electron/editor-agent/agentLicenseVerifier.ts';
import {
  AgentModelConfigStore,
  assertSafeModelEndpointUrl,
  buildChatCompletionsUrl,
  buildModelGatewayAuthHeaders,
  buildModelsDiscoveryUrl,
  inspectModelEndpointIpSafety,
  sanitizeRawApiKeyInput,
  validateModelBaseUrlSync,
} from '../../electron/editor-agent/agentModelConfigStore.ts';
import { AgentOrchestratorService } from '../../electron/editor-agent/agentOrchestratorService.ts';
import { EditorLicenseVerifier } from '../../electron/license/editorLicenseVerifier.ts';
import { EditorMachineFingerprint } from '../../electron/license/editorMachineFingerprint.ts';
import {
  EDITOR_AGENT_FEATURES,
  EDITOR_AGENT_IPC_CHANNELS,
  EDITOR_AGENT_LICENSE_PRODUCT_CODE,
  EDITOR_AGENT_LICENSE_TOKEN_PREFIX,
  EditorAgentLicenseError,
  type CadEnvPlanCardPayload,
  type EditorAgentStreamEvent,
  type ModelOptimizationReportCardPayload,
} from '../../electron/shared/editorAgent.ts';
import { EDITOR_LICENSE_PRODUCT_CODE } from '../../electron/shared/editorLicense.ts';

const REPO_ROOT = fileURLToPath(new URL('../..', import.meta.url));
const HOUR_MS = 60 * 60 * 1000;
const MACHINE_A = 'CDP-MC-V1-1111222233334444';
const MACHINE_B = 'CDP-MC-V1-AAAABBBBCCCCDDDD';

function createTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'zending-editor-agent-test-'));
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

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

function issueAgentV2Token(
  privateKey: KeyObject,
  overrides: Record<string, unknown> = {},
): string {
  const payload = {
    schemaVersion: 2,
    productCode: EDITOR_AGENT_LICENSE_PRODUCT_CODE,
    licenseId: 'LIC-AGENT-001',
    customerName: '数字孪生智能工厂研究院',
    edition: 'AGENT_PRO',
    features: [...EDITOR_AGENT_FEATURES],
    machineBindingMode: 'BOUND',
    machineCode: MACHINE_A,
    issuedAt: '2026-01-01T00:00:00Z',
    notBefore: '2026-01-01T00:00:00Z',
    expiresAt: '2026-06-01T00:00:00Z',
    ...overrides,
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sigB64 = sign(
    null,
    Buffer.from(`${EDITOR_AGENT_LICENSE_TOKEN_PREFIX}.${payloadB64}`, 'ascii'),
    privateKey,
  ).toString('base64url');
  return `${EDITOR_AGENT_LICENSE_TOKEN_PREFIX}.${payloadB64}.${sigB64}`;
}

test('内置智能体公钥与外部公钥覆盖生效，且跨产品与基础编辑器（zending-3d-editor）双向严格隔离', (t) => {
  const tempDir = createTempDir(t);
  assert.equal(existsSync(resolveBundledAgentPublicKeyPath()), true);

  const defaultVerifier = new AgentLicenseVerifier({
    envPublicKeyPath: null,
    installDir: null,
    userDataDir: null,
  });
  assert.equal(defaultVerifier.getPublicKeySource(), 'BUILTIN');
  assert.match(defaultVerifier.getPublicKeyFingerprint(), /^sha256:[0-9a-f]{16}$/);

  // 外部公钥文件覆盖（仅替换验签公钥，仍强制完整 Ed25519 验签）
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const spkiB64 = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
  const overrideKeyFile = path.join(tempDir, AGENT_PUBLIC_KEY_FILENAME);
  writeFileSync(
    overrideKeyFile,
    `# 自定义 License Studio 导出的智能体公钥\n${spkiB64}\n`,
    'utf8',
  );

  const overrideVerifier = new AgentLicenseVerifier({
    userDataDir: tempDir,
    envPublicKeyPath: null,
  });
  assert.equal(overrideVerifier.getPublicKeySource(), 'OVERRIDE_FILE');
  assert.equal(
    overrideVerifier.getPublicKeyFingerprint(),
    computeAgentPublicKeyFingerprint(publicKey),
  );

  // 1. 合法智能体授权验签通过
  const validAgentToken = issueAgentV2Token(privateKey);
  const okRes = overrideVerifier.verify(validAgentToken);
  assert.equal(okRes.valid, true);
  assert.equal(okRes.payload?.productCode, 'zending-3d-editor-agent');

  // 2. 篡改任意载荷字符必须验签失败
  const segments = validAgentToken.split('.');
  const flipped = segments[1][6] === 'A' ? 'B' : 'A';
  const tamperedToken = `${segments[0]}.${segments[1].slice(0, 6)}${flipped}${segments[1].slice(7)}.${segments[2]}`;
  const tamperedRes = overrideVerifier.verify(tamperedToken);
  assert.equal(tamperedRes.valid, false);
  assert.equal(tamperedRes.errorCode, 'EDITOR_AGENT_LICENSE_INVALID');

  // 3. 基础编辑器授权（zending-3d-editor）绝对不能激活智能体
  const baseEditorToken = issueAgentV2Token(privateKey, {
    productCode: EDITOR_LICENSE_PRODUCT_CODE,
    edition: 'EDITOR_PRO',
    features: ['editor.full'],
  });
  const baseOnAgentRes = overrideVerifier.verify(baseEditorToken);
  assert.equal(baseOnAgentRes.valid, false);
  assert.equal(baseOnAgentRes.errorCode, 'EDITOR_AGENT_LICENSE_PRODUCT_MISMATCH');

  // 4. 智能体授权（zending-3d-editor-agent）也绝对不能激活基础编辑器
  const baseEditorVerifier = new EditorLicenseVerifier({ publicKey });
  const agentOnBaseRes = baseEditorVerifier.verify(validAgentToken);
  assert.equal(agentOnBaseRes.valid, false);
  assert.equal(agentOnBaseRes.errorCode, 'EDITOR_LICENSE_PRODUCT_MISMATCH');

  // 5. 生产源码安全审计：无私钥、无免验签后门
  for (const rel of [
    'electron/editor-agent/agentLicenseVerifier.ts',
    'electron/editor-agent/agentLicenseService.ts',
    'electron/ipc/editorAgentIpc.ts',
  ]) {
    const src = readFileSync(path.join(REPO_ROOT, rel), 'utf8');
    assert.equal(src.includes('PRIVATE KEY'), false, `${rel} 不得包含任何私钥材料`);
    assert.equal(src.includes('SKIP_LICENSE'), false, `${rel} 不得包含任何免验签后门`);
  }
});

test('智能体独立授权服务完整状态机：机器绑定、<=30天即将到期、>24h时钟回拨阻断与独立存储文件', (t) => {
  const tempDir = createTempDir(t);
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  let nowMs = Date.parse('2026-02-01T00:00:00Z');

  const service = createAgentLicenseService({
    userDataDir: tempDir,
    safeStorage: createMockCipher(),
    verifier: new AgentLicenseVerifier({ publicKey }),
    machineFingerprint: EditorMachineFingerprint.fixedForTest(MACHINE_A),
    clock: () => new Date(nowMs),
    envLicenseFilePath: null,
    installDir: null,
  });

  // 初始未授权
  assert.equal(service.getStatus().licensed, false);
  assert.equal(service.getStatus().status, 'UNLICENSED');

  // 机器码不匹配拒绝激活
  const wrongMachineToken = issueAgentV2Token(privateKey, { machineCode: MACHINE_B });
  const wrongMachineAct = service.activate(wrongMachineToken);
  assert.equal(wrongMachineAct.ok, false);
  assert.equal(wrongMachineAct.errorCode, 'EDITOR_AGENT_LICENSE_MACHINE_MISMATCH');

  // 尚未生效拒绝激活
  const futureToken = issueAgentV2Token(privateKey, {
    notBefore: '2026-03-01T00:00:00Z',
    expiresAt: '2026-09-01T00:00:00Z',
  });
  assert.equal(service.activate(futureToken).errorCode, 'EDITOR_AGENT_LICENSE_NOT_YET_VALID');

  // 正常激活并写入独立存储文件 editor-agent-license.json
  const activeToken = issueAgentV2Token(privateKey, {
    notBefore: '2026-01-15T00:00:00Z',
    expiresAt: '2026-03-15T00:00:00Z',
  });
  const actRes = service.activate(activeToken);
  assert.equal(actRes.ok, true);
  assert.equal(actRes.status.licensed, true);
  assert.equal(actRes.status.status, 'ACTIVE');
  assert.equal(
    existsSync(path.join(tempDir, 'editor-agent', 'editor-agent-license.json')),
    true,
  );
  assert.equal(existsSync(path.join(tempDir, 'license', 'license-record.json')), false);

  // 推进至距离到期 <= 30 天 -> EXPIRING_SOON（仍保持 licensed = true）
  nowMs = Date.parse('2026-02-25T00:00:00Z');
  service.invalidateCache();
  const soonStatus = service.getStatus();
  assert.equal(soonStatus.licensed, true);
  assert.equal(soonStatus.status, 'EXPIRING_SOON');
  assert.equal(soonStatus.expiringSoon, true);
  assert.ok((soonStatus.remainingDays ?? 0) <= 30 && (soonStatus.remainingDays ?? 0) > 0);

  // 轻微时钟波动（回拨 12 小时 <= 24 小时容忍窗口）保持可用
  nowMs -= 12 * HOUR_MS;
  service.invalidateCache();
  assert.equal(service.getStatus().licensed, true);

  // 大幅时钟回拨（相对历史最高水位 2026-02-25 回拨 30 小时 > 24 小时）立即阻断
  nowMs = Date.parse('2026-02-25T00:00:00Z') - 30 * HOUR_MS;
  service.invalidateCache();
  const rollbackStatus = service.getStatus();
  assert.equal(rollbackStatus.licensed, false);
  assert.equal(rollbackStatus.status, 'CLOCK_ROLLBACK');
  assert.equal(rollbackStatus.errorCode, 'EDITOR_AGENT_LICENSE_CLOCK_ROLLBACK');

  // 恢复时钟并推进到过期时间之后 -> EXPIRED
  nowMs = Date.parse('2026-03-16T00:00:00Z');
  service.invalidateCache();
  const expiredStatus = service.getStatus();
  assert.equal(expiredStatus.licensed, false);
  assert.equal(expiredStatus.status, 'EXPIRED');

  // 停用授权后回拨系统时间再尝试激活新授权码，依然被历史持久化水位拦截
  service.deactivate();
  nowMs = Date.parse('2026-03-10T00:00:00Z');
  const postDeactivateRollback = service.activate(
    issueAgentV2Token(privateKey, {
      expiresAt: '2026-12-31T00:00:00Z',
    }),
  );
  assert.equal(postDeactivateRollback.ok, false);
  assert.equal(postDeactivateRollback.errorCode, 'EDITOR_AGENT_LICENSE_CLOCK_ROLLBACK');
});

test('功能项门控（Feature Gating）与一次性 confirmToken 原子 CAS 单次消费', (t) => {
  const tempDir = createTempDir(t);
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  let nowMs = Date.parse('2026-02-10T00:00:00Z');

  const licenseService = createAgentLicenseService({
    userDataDir: tempDir,
    verifier: new AgentLicenseVerifier({ publicKey }),
    machineFingerprint: EditorMachineFingerprint.fixedForTest(MACHINE_A),
    clock: () => new Date(nowMs),
    envLicenseFilePath: null,
  });
  const modelConfigStore = new AgentModelConfigStore({ userDataDir: tempDir });
  const knowledgeBase = new AgentKnowledgeBase(licenseService);
  const confirmationService = new AgentConfirmationService({
    licenseService,
    ttlMs: 60_000,
    clock: () => new Date(nowMs),
  });
  const orchestrator = new AgentOrchestratorService({
    userDataDir: tempDir,
    licenseService,
    modelConfigStore,
    knowledgeBase,
    confirmationService,
  });

  // 1. 激活仅含只读对话与优化诊断的标准子集授权（无 knowledge / cad / tools.write）
  const subsetToken = issueAgentV2Token(privateKey, {
    edition: 'AGENT_STANDARD',
    features: ['agent.chat', 'agent.optimize'],
    machineBindingMode: 'UNBOUND',
    machineCode: null,
  });
  assert.equal(licenseService.activate(subsetToken).ok, true);

  // 未包含 agent.knowledge 时禁止检索知识库
  assert.throws(
    () => knowledgeBase.search({ query: 'CAD 米制单位' }),
    (err: unknown) =>
      err instanceof EditorAgentLicenseError &&
      err.code === 'EDITOR_AGENT_LICENSE_FEATURE_DENIED',
  );

  // 动态工具过滤：仅暴露 agent.optimize 的 L0 工具，不含 CAD / 参数化 / L2 写工具
  const subsetTools = orchestrator.getAuthorizedTools().map((tool) => tool.name);
  assert.deepEqual(subsetTools.sort(), [
    'audit_model_optimization',
    'audit_scene_optimization',
  ]);

  // 未包含 agent.cad.build 时拒绝运行 CAD 快捷工作流
  assert.throws(
    () => orchestrator.runCopilotWorkflow({ workflowId: 'cad_env_build' }),
    (err: unknown) =>
      err instanceof EditorAgentLicenseError &&
      err.code === 'EDITOR_AGENT_LICENSE_FEATURE_DENIED',
  );

  // 未包含 agent.tools.write 时拒绝签发 L2 confirmToken
  const deniedConfirm = confirmationService.issue({
    toolName: 'apply_safe_optimization_action',
    title: '归一化异常缩放',
    summary: '将 1000 倍缩放恢复为米制',
    requiredFeatures: ['agent.optimize'],
    frozenArgs: { actionKind: 'normalize_scale', targetEntityIds: ['ent_1'] },
  });
  assert.equal(deniedConfirm.ok, false);
  assert.equal(deniedConfirm.errorCode, 'EDITOR_AGENT_LICENSE_FEATURE_DENIED');

  // 2. 升级激活全功能 AGENT_PRO 授权
  assert.equal(licenseService.activate(issueAgentV2Token(privateKey)).ok, true);

  const kbHits = knowledgeBase.search({ query: 'DXF 毫米 米制 墙高' });
  assert.ok(kbHits.hits.length > 0);
  assert.equal(kbHits.hits[0].category, 'cad_units');

  // 签发 confirmToken 并验证参数深冻结与 CAS 单次消费
  const mutableInputArgs: Record<string, unknown> = {
    wallHeightMeters: 6,
    nested: { generateFloor: true },
  };
  const issued = confirmationService.issue({
    sessionId: 'ses_test',
    toolName: 'apply_cad_environment_plan',
    title: '执行 CAD 车间搭建',
    summary: '创建地面与 12 段墙体',
    requiredFeatures: ['agent.cad.build'],
    frozenArgs: mutableInputArgs,
  });
  assert.equal(issued.ok, true);
  assert.ok(issued.confirmation?.confirmToken.startsWith('cdp_act_'));
  assert.equal(issued.card?.cardType, 'action_confirmation');

  // 外部篡改原对象不得影响已冻结的确认单参数
  mutableInputArgs.wallHeightMeters = 999;
  (mutableInputArgs.nested as Record<string, unknown>).generateFloor = false;

  const token = issued.confirmation!.confirmToken;
  const firstConsume = confirmationService.consume(token);
  assert.equal(firstConsume.ok, true);
  assert.equal(firstConsume.confirmation?.status, 'CONFIRMED');
  assert.deepEqual(firstConsume.frozenArgs, {
    wallHeightMeters: 6,
    nested: { generateFloor: true },
  });

  // 第二次重放同一 confirmToken 必须原子失败
  const secondConsume = confirmationService.consume(token);
  assert.equal(secondConsume.ok, false);
  assert.equal(secondConsume.errorCode, 'AGENT_CONFIRM_ALREADY_USED');

  // 过期确认单无法消费
  const expiringIssue = confirmationService.issue({
    toolName: 'apply_cad_environment_plan',
    title: '测试过期确认单',
    summary: '测试过期',
    requiredFeatures: ['agent.cad.build'],
    frozenArgs: { wallHeightMeters: 6 },
  });
  nowMs += 61_000;
  const expiredConsume = confirmationService.consume(expiringIssue.confirmation!.confirmToken);
  assert.equal(expiredConsume.ok, false);
  assert.equal(expiredConsume.errorCode, 'AGENT_CONFIRM_EXPIRED');

  orchestrator.dispose();
});

test('模型配置 API Key AES-256-GCM 静态加密与云元数据 IP（含 IPv4-mapped IPv6 / NAT64 / DNS）SSRF 硬拦截', async (t) => {
  const tempDir = createTempDir(t);
  // 不注入 safeStorage，验证自动回退本机强随机密钥文件 AES-256-GCM 加密且绝不落盘明文
  const store = new AgentModelConfigStore({
    userDataDir: tempDir,
    safeStorage: null,
  });

  const secretKey = 'sk-secret-intranet-token-987654';
  const saved = store.saveConfig({
    enabled: true,
    providerName: 'Enterprise vLLM',
    baseUrl: 'http://10.20.30.40:8000/v1/',
    modelName: 'Qwen2.5-Coder-32B-Instruct',
    authType: 'BEARER',
    apiKey: secretKey,
    temperature: 0.15,
    maxTokens: 4096,
  });
  assert.equal(saved.ok, true);
  assert.equal(saved.config.baseUrl, 'http://10.20.30.40:8000/v1');
  assert.equal(saved.config.hasApiKey, true);
  assert.equal(saved.config.apiKeyMasked, 'sk-****7654');
  assert.equal(saved.config.apiKeyMasked?.includes('secret'), false);

  const rawJsonOnDisk = readFileSync(
    path.join(tempDir, 'editor-agent', 'editor-agent-model-config.json'),
    'utf8',
  );
  assert.equal(rawJsonOnDisk.includes(secretKey), false, '磁盘配置文件严禁出现明文 API Key');
  assert.equal(rawJsonOnDisk.includes('"aes-256-gcm"'), true);
  assert.equal(store.resolveRuntimeCredentials().apiKey, secretKey);

  // SSRF 静态 IP 与 URL 硬拦截验证
  const blockedUrls = [
    'http://169.254.169.254/latest/meta-data/',
    'http://169.254.170.2/v2/credentials',
    'http://100.100.100.200/latest/meta-data/',
    'http://[fd00:ec2::254]/latest/meta-data/',
    'http://[::ffff:169.254.169.254]/v1',
    'http://[::ffff:100.100.100.200]/v1',
    'http://[64:ff9b::169.254.169.254]/v1',
    'http://[64:ff9b::100.100.100.200]/v1',
    'http://metadata.google.internal/computeMetadata/v1/',
    'file:///etc/passwd',
    'https://user:pass@api.example.com/v1',
  ];
  for (const badUrl of blockedUrls) {
    const syncRes = validateModelBaseUrlSync(badUrl, true);
    assert.equal(syncRes.ok, false, `应当拦截受限地址: ${badUrl}`);
  }

  assert.equal(inspectModelEndpointIpSafety('127.0.0.1', true).safe, true);
  assert.equal(inspectModelEndpointIpSafety('127.0.0.1', false).safe, false);
  assert.equal(inspectModelEndpointIpSafety('192.168.1.50', true).safe, true);

  // DNS 重绑定/解析至云元数据 IP 必须在发起请求前被拦截
  await assert.rejects(
    () =>
      assertSafeModelEndpointUrl('http://evil-rebind.internal.example/v1/chat/completions', {
        dnsLookup: async () => ['100.100.100.200'],
      }),
    /AGENT_EGRESS_BLOCKED/,
  );

  await assert.doesNotReject(() =>
    assertSafeModelEndpointUrl('https://llm.enterprise.example/v1/chat/completions', {
      dnsLookup: async () => ['10.88.1.15'],
    }),
  );
});

test('对齐数据中台模型配置：API_KEY_HEADER / Bearer 前缀自愈 / 掩码防呆 / max_tokens 重试 / 模型发现与多网关台账', async (t) => {
  const tempDir = createTempDir(t);
  const capturedRequests: Array<{
    url: string;
    method: string;
    headers: Record<string, string>;
    body: string;
  }> = [];
  let probeAttempt = 0;

  const mockFetch: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const method = init?.method ?? 'GET';
    const rawHeaders = (init?.headers ?? {}) as Record<string, string>;
    const body = typeof init?.body === 'string' ? init.body : '';
    capturedRequests.push({ url, method, headers: { ...rawHeaders }, body });

    if (url.endsWith('/v1/models')) {
      if (rawHeaders['api-key'] !== 'zdzn-real-key-8888') {
        return new Response('{"error":"Unauthorized sk-leak-99999999"}', { status: 401 });
      }
      return new Response(
        JSON.stringify({ object: 'list', data: [{ id: 'ZDZN' }, { id: 'Qwen2.5-72B' }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }

    probeAttempt += 1;
    if (probeAttempt === 1 && body.includes('"max_tokens":16')) {
      return new Response(
        '{"error":{"message":"Unsupported parameter: max_tokens is not supported, use max_completion_tokens"}}',
        { status: 400 },
      );
    }
    if (
      rawHeaders.Authorization === 'Bearer sk-zdzn-bearer-7777' ||
      rawHeaders['api-key'] === 'zdzn-real-key-8888'
    ) {
      return new Response(
        JSON.stringify({
          id: 'cmpl_zdzn_1',
          model: 'ZDZN',
          choices: [{ message: { role: 'assistant', content: 'OK' } }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    return new Response('{"error":"Unauthorized"}', { status: 401 });
  };

  const store = new AgentModelConfigStore({
    userDataDir: tempDir,
    safeStorage: null,
    fetchImpl: mockFetch,
    dnsLookup: async () => ['192.168.60.172'],
  });

  // 1. URL 自动补齐 /v1（对齐数据中台 resolveChatCompletionsUrl）与 Bearer 重复前缀清洗
  assert.equal(
    buildChatCompletionsUrl('http://192.168.60.172:9090'),
    'http://192.168.60.172:9090/v1/chat/completions',
  );
  assert.equal(
    buildModelsDiscoveryUrl('http://192.168.60.172:9090/v1/'),
    'http://192.168.60.172:9090/v1/models',
  );
  assert.equal(
    sanitizeRawApiKeyInput('  "Bearer Bearer sk-zdzn-bearer-7777" \n', 'BEARER'),
    'sk-zdzn-bearer-7777',
  );
  const headerBuilt = buildModelGatewayAuthHeaders({
    authType: 'API_KEY_HEADER',
    apiKey: 'zdzn-real-key-8888',
    apiKeyHeaderName: 'api-key',
  });
  assert.equal(headerBuilt.headers['api-key'], 'zdzn-real-key-8888');
  assert.equal(headerBuilt.authHeaderSummary.includes('8888'), true);
  assert.equal(headerBuilt.authHeaderSummary.includes('real-key'), false);

  // 2. 拦截误将“sk-****1234”脱敏掩码粘贴为新密钥（根治抄写数据中台掩码导致 401）
  const maskedAttempt = await store.testConnection({
    baseUrl: 'http://192.168.60.172:9090/v1',
    modelName: 'ZDZN',
    authType: 'BEARER',
    apiKey: 'sk-****1234',
  });
  assert.equal(maskedAttempt.ok, false);
  assert.equal(maskedAttempt.errorCode, 'AGENT_MODEL_API_KEY_MASKED');

  // 3. Bearer 前缀自愈 + max_tokens 400 自动无参重试
  const bearerProbe = await store.testConnection({
    baseUrl: 'http://192.168.60.172:9090',
    modelName: 'ZDZN',
    authType: 'BEARER',
    apiKey: 'Bearer sk-zdzn-bearer-7777',
  });
  assert.equal(bearerProbe.ok, true);
  assert.equal(bearerProbe.modelEcho, 'ZDZN');
  assert.equal(bearerProbe.endpointUrl, 'http://192.168.60.172:9090/v1/chat/completions');
  assert.equal(capturedRequests.length, 2, '首次 max_tokens 400 后应自动无 max_tokens 重试');
  assert.equal(capturedRequests[1].headers.Authorization, 'Bearer sk-zdzn-bearer-7777');
  assert.equal(capturedRequests[1].body.includes('max_tokens'), false);

  // 4. API_KEY_HEADER 鉴权与 /v1/models 模型列表在线拉取 + 401 诊断脱敏
  const fail401 = await store.testConnection({
    baseUrl: 'http://192.168.60.172:9090/v1',
    authType: 'API_KEY_HEADER',
    apiKeyHeaderName: 'api-key',
    apiKey: 'wrong-secret-key',
    discoverModels: true,
  });
  assert.equal(fail401.ok, false);
  assert.equal(fail401.statusCode, 401);
  assert.match(fail401.errorMessage ?? '', /API_KEY_HEADER/);
  assert.equal((fail401.errorMessage ?? '').includes('wrong-secret-key'), false);
  assert.equal((fail401.errorMessage ?? '').includes('sk-leak-99999999'), false);

  const discovered = await store.testConnection({
    baseUrl: 'http://192.168.60.172:9090/v1',
    authType: 'API_KEY_HEADER',
    apiKeyHeaderName: 'api-key',
    apiKey: 'zdzn-real-key-8888',
    discoverModels: true,
  });
  assert.equal(discovered.ok, true);
  assert.deepEqual(discovered.availableModels, ['ZDZN', 'Qwen2.5-72B']);

  // 5. 多网关台账保存、切换默认、备选容灾关联、跨源站防凭据外泄与删除
  const prof1 = store.saveConfig({
    profileId: '__new__',
    configCode: 'lan-zdzn',
    providerName: '内网 ZDZN 网关',
    providerType: 'OPENAI_COMPATIBLE',
    baseUrl: 'http://192.168.60.172:9090/v1',
    modelName: 'ZDZN',
    authType: 'API_KEY_HEADER',
    apiKeyHeaderName: 'api-key',
    apiKey: 'zdzn-real-key-8888',
    isDefault: true,
    enabled: true,
  });
  assert.equal(prof1.ok, true);
  assert.equal(prof1.config.profiles?.length, 1);
  const prof1Id = prof1.config.profiles![0].id;

  // 编辑态跨源站且留空密钥测试 -> 主进程必须拒绝复用原加密密钥
  const exfilAttempt = await store.testConnection({
    profileId: prof1Id,
    baseUrl: 'http://192.168.60.199:9090/v1',
    modelName: 'ZDZN',
    authType: 'API_KEY_HEADER',
    apiKey: '',
  });
  assert.equal(exfilAttempt.ok, false);
  assert.equal(exfilAttempt.errorCode, 'AGENT_MODEL_ORIGIN_CHANGED_KEY_REQUIRED');

  const prof2 = store.saveConfig({
    profileId: '__new__',
    configCode: 'local-ollama-backup',
    providerName: '本机 Ollama 备选',
    providerType: 'OLLAMA_NATIVE',
    baseUrl: 'http://127.0.0.1:11434',
    modelName: 'qwen2.5:14b',
    authType: 'NONE',
    isDefault: false,
    enabled: true,
  });
  assert.equal(prof2.ok, true);
  assert.equal(prof2.config.profiles?.length, 2);
  const prof2Id = prof2.config.profiles!.find((p) => p.configCode === 'local-ollama-backup')!.id;

  // 将主网关关联备选容灾模型 prof2Id
  const linked = store.saveConfig({
    profileId: prof1Id,
    fallbackProfileId: prof2Id,
  });
  assert.equal(linked.ok, true);
  assert.equal(store.resolveRuntimeCredentials().fallbackProfile?.id, prof2Id);

  // 切换 prof2 为默认再删除 prof2 -> 自动将剩余已启用的 prof1 恢复为默认
  const switched = store.saveConfig({ action: 'set_default', profileId: prof2Id });
  assert.equal(switched.ok, true);
  assert.equal(switched.config.activeProfileId, prof2Id);

  const deleted = store.saveConfig({ action: 'delete', profileId: prof2Id });
  assert.equal(deleted.ok, true);
  assert.equal(deleted.config.profiles?.length, 1);
  assert.equal(deleted.config.activeProfileId, prof1Id);
  assert.equal(deleted.config.fallbackProfileId, null);
});

test('编排服务：本地确定性快捷工作流 + OpenAI 兼容 SSE 流式 Tool Calling 双引擎闭环', async (t) => {
  const tempDir = createTempDir(t);
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const fixedNow = new Date('2026-02-15T00:00:00Z');
  const licenseService = createAgentLicenseService({
    userDataDir: tempDir,
    verifier: new AgentLicenseVerifier({ publicKey }),
    machineFingerprint: EditorMachineFingerprint.fixedForTest(MACHINE_A),
    clock: () => fixedNow,
    envLicenseFilePath: null,
  });
  assert.equal(licenseService.activate(issueAgentV2Token(privateKey)).ok, true);

  let fetchCallCount = 0;
  const mockSseFetch: typeof fetch = async () => {
    fetchCallCount += 1;
    const encoder = new TextEncoder();
    if (fetchCallCount === 1) {
      // 第 1 轮：流式下发 tool_calls 调用 audit_model_optimization
      const sseRound1 = [
        'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_llm_1","function":{"name":"audit_model_optimization","arguments":"{\\"scope\\":"}}]}}]}\n\n',
        'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\\"selected\\"}"}}]}}]}\n\n',
        'data: [DONE]\n\n',
      ].join('');
      return new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(encoder.encode(sseRound1));
            controller.close();
          },
        }),
        { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
      );
    }
    // 第 2 轮：消费工具结果并流式输出自然语言总结
    const sseRound2 = [
      'data: {"choices":[{"delta":{"content":"已根据模型审计报告完成分析，"}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"发现 3 组可合并实例化资产。"}}]}\n\n',
      'data: [DONE]\n\n',
    ].join('');
    return new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(encoder.encode(sseRound2));
          controller.close();
        },
      }),
      { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
    );
  };

  const modelConfigStore = new AgentModelConfigStore({
    userDataDir: tempDir,
    fetchImpl: mockSseFetch,
    dnsLookup: async () => ['10.0.0.12'],
  });
  const knowledgeBase = new AgentKnowledgeBase(licenseService);
  const confirmationService = new AgentConfirmationService({ licenseService });

  const eventsByStream = new Map<string, EditorAgentStreamEvent[]>();
  const donePromises = new Map<string, { resolve: () => void }>();

  const orchestrator = new AgentOrchestratorService({
    userDataDir: tempDir,
    licenseService,
    modelConfigStore,
    knowledgeBase,
    confirmationService,
    fetchImpl: mockSseFetch,
    dnsLookup: async () => ['10.0.0.12'],
    onStreamEvent: (event) => {
      const list = eventsByStream.get(event.streamId) ?? [];
      list.push(event);
      eventsByStream.set(event.streamId, list);
      if (event.type === 'done' || event.type === 'error') {
        donePromises.get(event.streamId)?.resolve();
      }
    },
    dispatchRendererToolInvoke: (req) => {
      queueMicrotask(() => {
        if (req.toolName === 'generate_cad_environment_plan') {
          const cadCard: CadEnvPlanCardPayload = {
            cardType: 'cad_env_plan',
            planId: 'plan_01',
            title: '一号总装车间三维搭建方案',
            summary: '识别墙体 16 段、立柱 24 根、地面 1 块',
            drawingName: 'workshop_v1.dxf',
            sourceUnitName: 'mm',
            unitScaleToMeters: 0.001,
            boundsMeters: { width: 80, depth: 48, height: 6 },
            options: { wallHeightMeters: 6, wallThicknessMeters: 0.24, generateFloor: true },
            counts: {
              floors: 1,
              walls: 16,
              columns: 24,
              racks: 8,
              conveyors: 2,
              zones: 3,
              totalEntities: 54,
            },
            items: [],
            warnings: [],
          };
          orchestrator.handleRendererToolResponse({
            invocationId: req.invocationId,
            ok: true,
            summary: '生成 54 个米制车间结构图元方案',
            uiCards: [cadCard],
            pendingConfirmation: {
              toolName: 'apply_cad_environment_plan',
              title: '一键搭建一号总装车间三维环境',
              summary: '创建 54 个三维实体并编组（支持 Ctrl+Z 单步撤销）',
              requiredFeatures: ['agent.cad.build'],
              frozenArgs: { planId: 'plan_01', wallHeightMeters: 6 },
            },
          });
        } else if (req.toolName === 'audit_model_optimization') {
          const reportCard: ModelOptimizationReportCardPayload = {
            cardType: 'model_optimization_report',
            reportId: 'rep_01',
            title: '选中模型优化审计报告',
            summary: '共审计 6 个模型实体',
            scope: 'selected',
            auditedModelCount: 6,
            metrics: {
              duplicateAssetGroups: 3,
              thinInstanceCandidates: 3,
              unitScaleAnomalies: 1,
            },
            findings: [],
            inEditorActions: [],
            pipelineRecommendations: ['建议将 4K PNG 漫反射贴图离线压缩为 KTX2'],
          };
          orchestrator.handleRendererToolResponse({
            invocationId: req.invocationId,
            ok: true,
            summary: '审计 6 个模型，发现 3 组 Thin Instance 候选',
            data: reportCard.metrics,
            uiCards: [reportCard],
          });
        }
      });
      return true;
    },
  });

  // 1. 免大模型配置的确定性快捷工作流（CAD 环境搭建）
  const wfDone = new Promise<void>((resolve) => {
    const res = orchestrator.runCopilotWorkflow({ workflowId: 'cad_env_build' });
    assert.equal(res.ok, true);
    donePromises.set(res.streamId, { resolve });
  });
  await wfDone;

  const wfEvents = [...eventsByStream.values()][0] ?? [];
  const wfCards = wfEvents.filter((e) => e.type === 'ui_card');
  assert.equal(wfCards.length, 2);
  assert.equal(wfCards[0].type === 'ui_card' && wfCards[0].card.cardType, 'cad_env_plan');
  assert.ok(
    wfCards[0].type === 'ui_card' &&
      wfCards[0].card.cardType === 'cad_env_plan' &&
      wfCards[0].card.confirmToken?.startsWith('cdp_act_'),
  );
  assert.equal(wfCards[1].type === 'ui_card' && wfCards[1].card.cardType, 'action_confirmation');

  // 2. 启用 OpenAI 兼容流式大模型并跑通 SSE Tool Calling 多轮循环
  modelConfigStore.saveConfig({
    enabled: true,
    baseUrl: 'http://internal-llm.factory.local:8000/v1',
    modelName: 'qwen2.5-coder',
    authType: 'NONE',
  });

  let chatStreamId = '';
  const chatDone = new Promise<void>((resolve) => {
    const res = orchestrator.sendChatStream({
      prompt: '请帮我审计当前选中模型的优化空间',
      sceneContext: { selectedEntityIds: ['ent_a'] },
    });
    assert.equal(res.ok, true);
    chatStreamId = res.streamId;
    donePromises.set(res.streamId, { resolve });
  });
  await chatDone;

  assert.equal(fetchCallCount, 2);
  const chatEvents = eventsByStream.get(chatStreamId) ?? [];
  assert.equal(chatEvents.some((e) => e.type === 'tool_call_start'), true);
  assert.equal(
    chatEvents.some(
      (e) => e.type === 'ui_card' && e.card.cardType === 'model_optimization_report',
    ),
    true,
  );
  const doneEvent = chatEvents.find((e) => e.type === 'done');
  assert.ok(doneEvent && doneEvent.type === 'done');
  assert.match(doneEvent.message.content, /发现 3 组可合并实例化资产/);

  orchestrator.dispose();
});

test('preload.cts、preload.ts 与 editorAgentIpc 完整对齐全部 EDITOR_AGENT_IPC_CHANNELS 且遵循 sandbox 内联规范', () => {
  const preloadCts = readFileSync(path.join(REPO_ROOT, 'electron', 'preload.cts'), 'utf8');
  const preloadTs = readFileSync(path.join(REPO_ROOT, 'electron', 'preload.ts'), 'utf8');
  const ipcSource = readFileSync(
    path.join(REPO_ROOT, 'electron', 'ipc', 'editorAgentIpc.ts'),
    'utf8',
  );

  // sandbox preload 绝不可运行时导入 ./shared/editorAgent.js
  assert.equal(/import\s+\{[^}]*\}\s+from\s+['"]\.\/shared\/editorAgent\.js['"]/.test(preloadCts), false);
  assert.equal(/import\s+\{[^}]*\}\s+from\s+['"]\.\/shared\/editorAgent\.js['"]/.test(preloadTs), false);

  // 所有定义的智能体 IPC 通道字符串必须在 preload.cts 与 preload.ts 中完整暴露
  for (const [key, channel] of Object.entries(EDITOR_AGENT_IPC_CHANNELS)) {
    assert.equal(
      preloadCts.includes(`'${channel}'`),
      true,
      `preload.cts 缺少智能体通道 ${key}: ${channel}`,
    );
    assert.equal(
      preloadTs.includes(`'${channel}'`),
      true,
      `preload.ts 缺少智能体通道 ${key}: ${channel}`,
    );
    assert.equal(
      ipcSource.includes(`EDITOR_AGENT_IPC_CHANNELS.${key}`),
      true,
      `editorAgentIpc.ts 未接入智能体通道 ${key}`,
    );
  }
});

