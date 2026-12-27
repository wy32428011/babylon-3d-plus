import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import type {
  EditorAgentModelAuthType,
  EditorAgentModelConfigSaveRequest,
  EditorAgentModelConfigSaveResult,
  EditorAgentModelConfigSnapshot,
  EditorAgentModelConfigTestRequest,
  EditorAgentModelConfigTestResult,
} from '../shared/editorAgent.ts';
import type { AgentSafeStorageCipher } from './agentLicenseStore.ts';

const MODEL_CONFIG_FILE = 'editor-agent-model-config.json';
const LOCAL_KEYFILE_NAME = 'editor-agent-credential.key';
const AES_KEY_BYTES = 32;
const AES_GCM_IV_BYTES = 12;
const CIRCUIT_BREAKER_THRESHOLD = 2;
const CIRCUIT_BREAKER_COOLDOWN_MS = 60_000;

const FORBIDDEN_METADATA_HOSTNAMES = new Set([
  'metadata',
  'metadata.google.internal',
  'metadata.goog',
  'instance-data',
]);

interface StoredEncryptedSecret {
  scheme: 'safeStorage' | 'aes-256-gcm';
  ciphertextB64: string;
  ivB64?: string;
  authTagB64?: string;
  masked: string;
}

interface StoredModelConfigRecord {
  version: 1;
  enabled: boolean;
  providerName: string;
  baseUrl: string;
  modelName: string;
  authType: EditorAgentModelAuthType;
  encryptedApiKey: StoredEncryptedSecret | null;
  temperature: number;
  maxTokens: number;
  timeoutMs: number;
  enableBuiltinKnowledge: boolean;
  visionModelName: string;
  enableEmbeddings: boolean;
  embeddingModelName: string;
  fallbackEnabled: boolean;
  fallbackBaseUrl: string;
  fallbackModelName: string;
  fallbackAuthType: EditorAgentModelAuthType;
  encryptedFallbackApiKey: StoredEncryptedSecret | null;
  updatedAt: string | null;
}

export interface AgentModelConfigStoreOptions {
  userDataDir?: string;
  storageDir?: string;
  safeStorage?: AgentSafeStorageCipher | null;
  allowLoopback?: boolean;
  dnsLookup?: (hostname: string) => Promise<readonly string[]>;
  fetchImpl?: typeof fetch;
}

function writeFileAtomically(filePath: string, content: string | Buffer): void {
  mkdirSync(path.dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  if (typeof content === 'string') {
    writeFileSync(tempPath, content, { encoding: 'utf8', mode: 0o600 });
  } else {
    writeFileSync(tempPath, content, { mode: 0o600 });
  }
  renameSync(tempPath, filePath);
}

/** 脱敏显示 API Key，绝不暴露完整明文。 */
export function maskApiKey(apiKey: string): string {
  const trimmed = apiKey.trim();
  if (!trimmed) return '';
  if (trimmed.length <= 6) {
    return `${trimmed.slice(0, 1)}****`;
  }
  if (trimmed.length <= 12) {
    return `${trimmed.slice(0, 2)}****${trimmed.slice(-2)}`;
  }
  return `${trimmed.slice(0, 3)}****${trimmed.slice(-4)}`;
}

function parseIpv4Octets(ip: string): [number, number, number, number] | null {
  const parts = ip.trim().split('.');
  if (parts.length !== 4) return null;
  const nums: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (n < 0 || n > 255) return null;
    nums.push(n);
  }
  return [nums[0], nums[1], nums[2], nums[3]];
}

/** 将合法 IPv6 地址展开为 8 个 16-bit 无符号整数段，便于识别 IPv4-mapped 与 NAT64。 */
function expandIpv6Words(rawIp: string): number[] | null {
  let ip = rawIp.trim().toLowerCase();
  const zoneIdx = ip.indexOf('%');
  if (zoneIdx >= 0) {
    ip = ip.slice(0, zoneIdx);
  }
  if (net.isIPv6(ip) === false) return null;

  const lastColon = ip.lastIndexOf(':');
  if (lastColon >= 0 && ip.slice(lastColon + 1).includes('.')) {
    const v4 = parseIpv4Octets(ip.slice(lastColon + 1));
    if (!v4) return null;
    const hi = ((v4[0] << 8) | v4[1]).toString(16);
    const lo = ((v4[2] << 8) | v4[3]).toString(16);
    ip = `${ip.slice(0, lastColon)}:${hi}:${lo}`;
  }

  const doubleColonParts = ip.split('::');
  if (doubleColonParts.length > 2) return null;

  const left = doubleColonParts[0] ? doubleColonParts[0].split(':').filter(Boolean) : [];
  const right =
    doubleColonParts.length === 2 && doubleColonParts[1]
      ? doubleColonParts[1].split(':').filter(Boolean)
      : [];

  const missing = doubleColonParts.length === 2 ? 8 - (left.length + right.length) : 0;
  if (missing < 0) return null;
  if (doubleColonParts.length === 1 && left.length !== 8) return null;

  const fullHex = [...left, ...Array<string>(missing).fill('0'), ...right];
  if (fullHex.length !== 8) return null;

  const words: number[] = [];
  for (const h of fullHex) {
    if (!/^[0-9a-f]{1,4}$/.test(h)) return null;
    words.push(Number.parseInt(h, 16));
  }
  return words;
}

function isForbiddenIpv4Octets(
  octets: [number, number, number, number],
  allowLoopback: boolean,
): {
  forbidden: boolean;
  reason?: string;
} {
  const [a, b, c, d] = octets;
  if (a === 169 && b === 254) {
    return {
      forbidden: true,
      reason: '禁止访问云主机元数据与链路本地地址（169.254.0.0/16）。',
    };
  }
  if (a === 100 && b === 100 && c === 100 && d === 200) {
    return {
      forbidden: true,
      reason: '禁止访问云主机元数据地址（100.100.100.200）。',
    };
  }
  if (a === 0) {
    return {
      forbidden: true,
      reason: '禁止将模型端点指向 0.0.0.0/8 未指定地址段。',
    };
  }
  if (!allowLoopback && a === 127) {
    return {
      forbidden: true,
      reason: '当前策略已禁用本机回环地址（127.0.0.0/8）。',
    };
  }
  return { forbidden: false };
}

/**
 * 判断单个 IP（IPv4 或 IPv6）是否命中无条件硬拦截名单：
 * 包括 169.254.169.254、100.100.100.200、fd00:ec2::254 及 IPv4-mapped IPv6 / NAT64 映射变形。
 */
export function inspectModelEndpointIpSafety(
  rawIp: string,
  allowLoopback = true,
): { safe: boolean; reason: string | null } {
  const cleaned = rawIp.trim().replace(/^\[|\]$/g, '');
  const v4 = parseIpv4Octets(cleaned);
  if (v4) {
    const check = isForbiddenIpv4Octets(v4, allowLoopback);
    return check.forbidden
      ? { safe: false, reason: check.reason ?? '禁止访问受限 IP 地址。' }
      : { safe: true, reason: null };
  }

  const words = expandIpv6Words(cleaned);
  if (!words) {
    return { safe: false, reason: `非法 IP 地址格式：${rawIp}` };
  }

  if (words.every((w) => w === 0)) {
    return { safe: false, reason: '禁止访问 IPv6 未指定地址（::）。' };
  }

  if (words.slice(0, 7).every((w) => w === 0) && words[7] === 1) {
    if (!allowLoopback) {
      return { safe: false, reason: '当前策略已禁用本机 IPv6 回环地址（::1）。' };
    }
    return { safe: true, reason: null };
  }

  if (
    words[0] === 0xfd00 &&
    words[1] === 0x0ec2 &&
    words[2] === 0 &&
    words[3] === 0 &&
    words[4] === 0 &&
    words[5] === 0 &&
    words[6] === 0 &&
    words[7] === 0x0254
  ) {
    return { safe: false, reason: '禁止访问云主机 IPv6 元数据地址（fd00:ec2::254）。' };
  }

  if ((words[0] & 0xffc0) === 0xfe80) {
    return { safe: false, reason: '禁止访问 IPv6 链路本地地址（fe80::/10）。' };
  }

  const isIpv4Mapped =
    words[0] === 0 &&
    words[1] === 0 &&
    words[2] === 0 &&
    words[3] === 0 &&
    words[4] === 0 &&
    (words[5] === 0xffff || words[5] === 0);

  const isNat64 =
    words[0] === 0x0064 &&
    words[1] === 0xff9b &&
    ((words[2] === 0 && words[3] === 0 && words[4] === 0 && words[5] === 0) || words[2] === 1);

  if (isIpv4Mapped || isNat64) {
    const embeddedV4: [number, number, number, number] = [
      (words[6] >> 8) & 0xff,
      words[6] & 0xff,
      (words[7] >> 8) & 0xff,
      words[7] & 0xff,
    ];
    const check = isForbiddenIpv4Octets(embeddedV4, allowLoopback);
    if (check.forbidden) {
      return {
        safe: false,
        reason: `禁止通过 IPv6 映射/NAT64 访问受限地址：${check.reason}`,
      };
    }
  }

  return { safe: true, reason: null };
}

/**
 * 同步校验模型网关 URL 结构与字面量主机/IP 安全性（保存前与发起请求前均调用）。
 */
export function validateModelBaseUrlSync(
  rawBaseUrl: string,
  allowLoopback = true,
): { ok: true; normalizedBaseUrl: string; parsedUrl: URL } | { ok: false; errorMessage: string } {
  const trimmed = typeof rawBaseUrl === 'string' ? rawBaseUrl.trim() : '';
  if (!trimmed) {
    return { ok: false, errorMessage: '模型服务 Base URL 不能为空。' };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, errorMessage: '模型服务 Base URL 不是合法的 http:// 或 https:// 地址。' };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, errorMessage: '模型服务仅支持 http://（企业内网）或 https:// 协议。' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, errorMessage: '模型服务 Base URL 不得内嵌用户名或密码，请使用 API Key 认证。' };
  }

  const rawHost = parsed.hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!rawHost) {
    return { ok: false, errorMessage: '模型服务 Base URL 缺少有效主机名。' };
  }
  if (FORBIDDEN_METADATA_HOSTNAMES.has(rawHost) || rawHost.endsWith('.metadata.google.internal')) {
    return { ok: false, errorMessage: `禁止将模型端点指向云主机元数据域名（${rawHost}）。` };
  }
  if (!allowLoopback && (rawHost === 'localhost' || rawHost.endsWith('.localhost'))) {
    return { ok: false, errorMessage: '当前策略已禁用 localhost 回环地址。' };
  }

  if (net.isIP(rawHost) !== 0) {
    const ipSafety = inspectModelEndpointIpSafety(rawHost, allowLoopback);
    if (!ipSafety.safe) {
      return { ok: false, errorMessage: ipSafety.reason ?? '禁止访问受限的模型服务 IP 地址。' };
    }
  }

  const cleanPath = parsed.pathname.replace(/\/+$/, '');
  const normalizedBaseUrl = `${parsed.origin}${cleanPath}`;
  return { ok: true, normalizedBaseUrl, parsedUrl: new URL(normalizedBaseUrl) };
}

/**
 * 发起网络请求前执行完整 URL + DNS 解析 IP 校验，防止域名解析至云元数据 IP（DNS SSRF）。
 */
export async function assertSafeModelEndpointUrl(
  rawUrl: string,
  options: {
    allowLoopback?: boolean;
    dnsLookup?: (hostname: string) => Promise<readonly string[]>;
  } = {},
): Promise<URL> {
  const allowLoopback =
    options.allowLoopback ??
    process.env.TWIN_EDITOR_AGENT_ALLOW_LOOPBACK?.trim().toLowerCase() !== 'false';
  const syncCheck = validateModelBaseUrlSync(rawUrl, allowLoopback);
  if (!syncCheck.ok) {
    throw new Error(`[AGENT_EGRESS_BLOCKED] ${syncCheck.errorMessage}`);
  }

  const host = syncCheck.parsedUrl.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host) === 0) {
    const resolveFn =
      options.dnsLookup ??
      (async (hostname: string) => {
        const records = await lookup(hostname, { all: true, verbatim: true });
        return records.map((r) => r.address);
      });
    let addresses: readonly string[];
    try {
      addresses = await resolveFn(host);
    } catch (error) {
      throw new Error(
        `无法解析模型网关域名 ${host}：${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
    if (!addresses || addresses.length === 0) {
      throw new Error(`模型网关域名 ${host} 未返回任何有效 IP 地址。`);
    }
    for (const addr of addresses) {
      const safety = inspectModelEndpointIpSafety(addr, allowLoopback);
      if (!safety.safe) {
        throw new Error(
          `[AGENT_EGRESS_BLOCKED] 模型网关域名 ${host} 解析到受限地址（${addr}）：${safety.reason}`,
        );
      }
    }
  }

  return new URL(rawUrl);
}

export function buildChatCompletionsUrl(baseUrl: string): string {
  const clean = baseUrl.trim().replace(/\/+$/, '');
  if (clean.endsWith('/chat/completions')) {
    return clean;
  }
  return `${clean}/chat/completions`;
}

export function buildEmbeddingsUrl(baseUrl: string): string {
  const clean = baseUrl.trim().replace(/\/+$/, '');
  if (clean.endsWith('/embeddings')) {
    return clean;
  }
  if (clean.endsWith('/chat/completions')) {
    return `${clean.slice(0, -'/chat/completions'.length)}/embeddings`;
  }
  return `${clean}/embeddings`;
}

/**
 * 智能体 OpenAI 兼容模型配置加密存储、连通性探测与主备熔断路由服务。
 * API Key 强制走 safeStorage 或本机 32 字节强随机密钥文件 AES-256-GCM 静态加密，永不落盘或回显明文。
 */
export class AgentModelConfigStore {
  private readonly storageDir: string;
  private readonly configFilePath: string;
  private readonly localKeyFilePath: string;
  private readonly safeStorage: AgentSafeStorageCipher | null;
  private readonly allowLoopback: boolean;
  private readonly dnsLookup?: (hostname: string) => Promise<readonly string[]>;
  private readonly fetchImpl: typeof fetch;

  private consecutivePrimaryFailures = 0;
  private circuitOpenedUntilMs = 0;

  constructor(options: AgentModelConfigStoreOptions) {
    const resolvedDir =
      options.storageDir ??
      (options.userDataDir ? path.join(options.userDataDir, 'editor-agent') : null);
    if (!resolvedDir) {
      throw new Error('初始化 AgentModelConfigStore 必须提供 userDataDir 或 storageDir。');
    }
    this.storageDir = path.resolve(resolvedDir);
    this.configFilePath = path.join(this.storageDir, MODEL_CONFIG_FILE);
    this.localKeyFilePath = path.join(this.storageDir, LOCAL_KEYFILE_NAME);
    this.safeStorage = options.safeStorage ?? null;
    this.allowLoopback =
      options.allowLoopback ??
      process.env.TWIN_EDITOR_AGENT_ALLOW_LOOPBACK?.trim().toLowerCase() !== 'false';
    this.dnsLookup = options.dnsLookup;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
  }

  getSnapshot(): EditorAgentModelConfigSnapshot {
    const record = this.readRecordOrDefault();
    return this.toSnapshot(record);
  }

  /** 仅供主进程内部发起大模型/Embedding 请求时解密读取，绝不通过 IPC 返回给渲染进程。 */
  resolveRuntimeCredentials(): {
    snapshot: EditorAgentModelConfigSnapshot;
    apiKey: string | null;
    fallbackApiKey: string | null;
  } {
    const record = this.readRecordOrDefault();
    const apiKey = record.encryptedApiKey ? this.decryptSecret(record.encryptedApiKey) : null;
    const fallbackApiKey = record.encryptedFallbackApiKey
      ? this.decryptSecret(record.encryptedFallbackApiKey)
      : null;
    return {
      snapshot: this.toSnapshot(record),
      apiKey,
      fallbackApiKey,
    };
  }

  isPrimaryCircuitOpen(nowMs = Date.now()): boolean {
    if (this.circuitOpenedUntilMs <= 0) return false;
    if (nowMs >= this.circuitOpenedUntilMs) {
      this.circuitOpenedUntilMs = 0;
      this.consecutivePrimaryFailures = 0;
      return false;
    }
    return true;
  }

  recordPrimarySuccess(): void {
    this.consecutivePrimaryFailures = 0;
    this.circuitOpenedUntilMs = 0;
  }

  recordPrimaryFailure(nowMs = Date.now()): boolean {
    this.consecutivePrimaryFailures += 1;
    if (this.consecutivePrimaryFailures >= CIRCUIT_BREAKER_THRESHOLD) {
      this.circuitOpenedUntilMs = nowMs + CIRCUIT_BREAKER_COOLDOWN_MS;
      return true;
    }
    return false;
  }

  saveConfig(request: EditorAgentModelConfigSaveRequest): EditorAgentModelConfigSaveResult {
    const existing = this.readRecordOrDefault();
    const baseUrlRaw = typeof request.baseUrl === 'string' ? request.baseUrl.trim() : '';
    const modelName = typeof request.modelName === 'string' ? request.modelName.trim() : '';
    const authType: EditorAgentModelAuthType = request.authType === 'NONE' ? 'NONE' : 'BEARER';
    const enabled = Boolean(request.enabled);

    let normalizedBaseUrl = baseUrlRaw;
    if (enabled || baseUrlRaw.length > 0) {
      const urlCheck = validateModelBaseUrlSync(baseUrlRaw, this.allowLoopback);
      if (!urlCheck.ok) {
        return {
          ok: false,
          errorCode: 'AGENT_MODEL_URL_INVALID',
          errorMessage: urlCheck.errorMessage,
          config: this.toSnapshot(existing),
        };
      }
      normalizedBaseUrl = urlCheck.normalizedBaseUrl;
    }

    if (enabled && !modelName) {
      return {
        ok: false,
        errorCode: 'AGENT_MODEL_NAME_REQUIRED',
        errorMessage: '启用外部大模型时必须填写模型名称（例如 qwen2.5-coder:32b 或 gpt-4o）。',
        config: this.toSnapshot(existing),
      };
    }

    let nextSecret: StoredEncryptedSecret | null = existing.encryptedApiKey;
    if (request.clearApiKey || authType === 'NONE') {
      nextSecret = null;
    } else if (typeof request.apiKey === 'string' && request.apiKey.trim().length > 0) {
      nextSecret = this.encryptSecret(request.apiKey.trim());
    }

    if (enabled && authType === 'BEARER' && !nextSecret) {
      return {
        ok: false,
        errorCode: 'AGENT_MODEL_API_KEY_REQUIRED',
        errorMessage:
          'BEARER 认证模式下必须配置 API Key；若使用免认证内网模型（如本地 Ollama），请切换为无认证（NONE）。',
        config: this.toSnapshot(existing),
      };
    }

    // 校验可选备用熔断模型配置
    const fallbackEnabled =
      typeof request.fallbackEnabled === 'boolean'
        ? request.fallbackEnabled
        : existing.fallbackEnabled;
    const fallbackBaseUrlRaw =
      typeof request.fallbackBaseUrl === 'string'
        ? request.fallbackBaseUrl.trim()
        : existing.fallbackBaseUrl;
    const fallbackModelName =
      typeof request.fallbackModelName === 'string'
        ? request.fallbackModelName.trim()
        : existing.fallbackModelName;
    const fallbackAuthType: EditorAgentModelAuthType =
      request.fallbackAuthType === 'BEARER'
        ? 'BEARER'
        : request.fallbackAuthType === 'NONE'
          ? 'NONE'
          : existing.fallbackAuthType;

    let normalizedFallbackBaseUrl = fallbackBaseUrlRaw;
    if (fallbackEnabled || fallbackBaseUrlRaw.length > 0) {
      const fbCheck = validateModelBaseUrlSync(fallbackBaseUrlRaw, this.allowLoopback);
      if (!fbCheck.ok) {
        return {
          ok: false,
          errorCode: 'AGENT_FALLBACK_URL_INVALID',
          errorMessage: `备用模型网关地址无效：${fbCheck.errorMessage}`,
          config: this.toSnapshot(existing),
        };
      }
      normalizedFallbackBaseUrl = fbCheck.normalizedBaseUrl;
    }
    if (fallbackEnabled && !fallbackModelName) {
      return {
        ok: false,
        errorCode: 'AGENT_FALLBACK_MODEL_REQUIRED',
        errorMessage: '启用备用熔断网关时必须填写备用模型标识。',
        config: this.toSnapshot(existing),
      };
    }

    let nextFallbackSecret: StoredEncryptedSecret | null = existing.encryptedFallbackApiKey;
    if (request.clearFallbackApiKey || fallbackAuthType === 'NONE') {
      nextFallbackSecret = null;
    } else if (
      typeof request.fallbackApiKey === 'string' &&
      request.fallbackApiKey.trim().length > 0
    ) {
      nextFallbackSecret = this.encryptSecret(request.fallbackApiKey.trim());
    }
    if (fallbackEnabled && fallbackAuthType === 'BEARER' && !nextFallbackSecret) {
      return {
        ok: false,
        errorCode: 'AGENT_FALLBACK_API_KEY_REQUIRED',
        errorMessage: '备用网关处于 BEARER 认证模式下必须配置备用 API Key。',
        config: this.toSnapshot(existing),
      };
    }

    const temperature =
      typeof request.temperature === 'number' && Number.isFinite(request.temperature)
        ? Math.min(2, Math.max(0, request.temperature))
        : existing.temperature;
    const maxTokens =
      typeof request.maxTokens === 'number' && Number.isFinite(request.maxTokens)
        ? Math.min(32768, Math.max(256, Math.round(request.maxTokens)))
        : existing.maxTokens;
    const timeoutMs =
      typeof request.timeoutMs === 'number' && Number.isFinite(request.timeoutMs)
        ? Math.min(300_000, Math.max(5_000, Math.round(request.timeoutMs)))
        : existing.timeoutMs;

    const visionModelName =
      typeof request.visionModelName === 'string'
        ? request.visionModelName.trim().slice(0, 128)
        : existing.visionModelName;
    const enableEmbeddings =
      typeof request.enableEmbeddings === 'boolean'
        ? request.enableEmbeddings
        : existing.enableEmbeddings;
    const embeddingModelName =
      typeof request.embeddingModelName === 'string'
        ? request.embeddingModelName.trim().slice(0, 128)
        : existing.embeddingModelName;

    const nextRecord: StoredModelConfigRecord = {
      version: 1,
      enabled,
      providerName:
        typeof request.providerName === 'string' && request.providerName.trim()
          ? request.providerName.trim().slice(0, 64)
          : existing.providerName,
      baseUrl: normalizedBaseUrl,
      modelName: modelName.slice(0, 128),
      authType,
      encryptedApiKey: nextSecret,
      temperature,
      maxTokens,
      timeoutMs,
      enableBuiltinKnowledge:
        typeof request.enableBuiltinKnowledge === 'boolean'
          ? request.enableBuiltinKnowledge
          : existing.enableBuiltinKnowledge,
      visionModelName,
      enableEmbeddings,
      embeddingModelName,
      fallbackEnabled,
      fallbackBaseUrl: normalizedFallbackBaseUrl,
      fallbackModelName: fallbackModelName.slice(0, 128),
      fallbackAuthType,
      encryptedFallbackApiKey: nextFallbackSecret,
      updatedAt: new Date().toISOString(),
    };

    this.recordPrimarySuccess();
    writeFileAtomically(this.configFilePath, `${JSON.stringify(nextRecord, null, 2)}\n`);
    return {
      ok: true,
      errorCode: null,
      errorMessage: null,
      config: this.toSnapshot(nextRecord),
    };
  }

  async testConnection(
    request: EditorAgentModelConfigTestRequest = {},
  ): Promise<EditorAgentModelConfigTestResult> {
    const existing = this.readRecordOrDefault();
    const baseUrl =
      typeof request.baseUrl === 'string' && request.baseUrl.trim()
        ? request.baseUrl.trim()
        : existing.baseUrl;
    const modelName =
      typeof request.modelName === 'string' && request.modelName.trim()
        ? request.modelName.trim()
        : existing.modelName;
    const authType: EditorAgentModelAuthType = request.authType ?? existing.authType;
    const timeoutMs =
      typeof request.timeoutMs === 'number' && Number.isFinite(request.timeoutMs)
        ? Math.min(60_000, Math.max(3_000, Math.round(request.timeoutMs)))
        : Math.min(20_000, existing.timeoutMs);

    if (!baseUrl || !modelName) {
      return {
        ok: false,
        latencyMs: 0,
        statusCode: null,
        modelReplyPreview: null,
        errorCode: 'AGENT_MODEL_CONFIG_INCOMPLETE',
        errorMessage: '请先填写模型网关 Base URL 与模型名称后再测试连通性。',
      };
    }

    let apiKey: string | null = null;
    if (authType === 'BEARER') {
      if (typeof request.apiKey === 'string' && request.apiKey.trim()) {
        apiKey = request.apiKey.trim();
      } else if (existing.encryptedApiKey) {
        apiKey = this.decryptSecret(existing.encryptedApiKey);
      }
      if (!apiKey) {
        return {
          ok: false,
          latencyMs: 0,
          statusCode: null,
          modelReplyPreview: null,
          errorCode: 'AGENT_MODEL_API_KEY_REQUIRED',
          errorMessage: 'BEARER 认证模式下缺少 API Key。',
        };
      }
    }

    const startedAt = Date.now();
    try {
      const endpoint = buildChatCompletionsUrl(baseUrl);
      await assertSafeModelEndpointUrl(endpoint, {
        allowLoopback: this.allowLoopback,
        dnsLookup: this.dnsLookup,
      });

      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
      };
      if (authType === 'BEARER' && apiKey) {
        headers.Authorization = `Bearer ${apiKey}`;
      }

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      let response: Response;
      try {
        response = await this.fetchImpl(endpoint, {
          method: 'POST',
          headers,
          redirect: 'error',
          signal: controller.signal,
          body: JSON.stringify({
            model: modelName,
            stream: false,
            max_tokens: 16,
            temperature: 0,
            messages: [{ role: 'user', content: 'Reply with OK' }],
          }),
        });
      } finally {
        clearTimeout(timer);
      }

      const latencyMs = Math.max(1, Date.now() - startedAt);
      const rawText = await response.text();
      if (!response.ok) {
        return {
          ok: false,
          latencyMs,
          statusCode: response.status,
          modelReplyPreview: null,
          errorCode: `HTTP_${response.status}`,
          errorMessage: `模型网关返回 HTTP ${response.status}：${rawText.slice(0, 200)}`,
        };
      }

      let preview = rawText.slice(0, 120);
      try {
        const parsed = JSON.parse(rawText) as {
          choices?: Array<{ message?: { content?: unknown } }>;
        };
        const content = parsed.choices?.[0]?.message?.content;
        if (typeof content === 'string' && content.trim()) {
          preview = content.trim().slice(0, 120);
        }
      } catch {
        // 保留原始文本摘要
      }

      return {
        ok: true,
        latencyMs,
        statusCode: response.status,
        modelReplyPreview: preview,
        errorCode: null,
        errorMessage: null,
      };
    } catch (error) {
      const latencyMs = Math.max(1, Date.now() - startedAt);
      const message = error instanceof Error ? error.message : String(error);
      const isBlocked = message.includes('[AGENT_EGRESS_BLOCKED]');
      return {
        ok: false,
        latencyMs,
        statusCode: null,
        modelReplyPreview: null,
        errorCode: isBlocked ? 'AGENT_EGRESS_BLOCKED' : 'AGENT_MODEL_CONNECT_FAILED',
        errorMessage: message,
      };
    }
  }

  private readRecordOrDefault(): StoredModelConfigRecord {
    const fallback: StoredModelConfigRecord = {
      version: 1,
      enabled: false,
      providerName: 'OpenAI Compatible',
      baseUrl: 'http://127.0.0.1:11434/v1',
      modelName: '',
      authType: 'NONE',
      encryptedApiKey: null,
      temperature: 0.2,
      maxTokens: 4096,
      timeoutMs: 60_000,
      enableBuiltinKnowledge: true,
      visionModelName: '',
      enableEmbeddings: false,
      embeddingModelName: '',
      fallbackEnabled: false,
      fallbackBaseUrl: '',
      fallbackModelName: '',
      fallbackAuthType: 'NONE',
      encryptedFallbackApiKey: null,
      updatedAt: null,
    };

    if (!existsSync(this.configFilePath)) {
      return fallback;
    }
    try {
      const parsed = JSON.parse(readFileSync(this.configFilePath, 'utf8')) as Partial<
        StoredModelConfigRecord
      >;
      if (!parsed || typeof parsed !== 'object' || parsed.version !== 1) {
        return fallback;
      }
      return {
        version: 1,
        enabled: Boolean(parsed.enabled),
        providerName:
          typeof parsed.providerName === 'string' && parsed.providerName.trim()
            ? parsed.providerName.trim()
            : fallback.providerName,
        baseUrl: typeof parsed.baseUrl === 'string' ? parsed.baseUrl : fallback.baseUrl,
        modelName: typeof parsed.modelName === 'string' ? parsed.modelName : fallback.modelName,
        authType: parsed.authType === 'BEARER' ? 'BEARER' : 'NONE',
        encryptedApiKey:
          parsed.encryptedApiKey &&
          typeof parsed.encryptedApiKey === 'object' &&
          typeof parsed.encryptedApiKey.ciphertextB64 === 'string'
            ? parsed.encryptedApiKey
            : null,
        temperature:
          typeof parsed.temperature === 'number' && Number.isFinite(parsed.temperature)
            ? parsed.temperature
            : fallback.temperature,
        maxTokens:
          typeof parsed.maxTokens === 'number' && Number.isFinite(parsed.maxTokens)
            ? parsed.maxTokens
            : fallback.maxTokens,
        timeoutMs:
          typeof parsed.timeoutMs === 'number' && Number.isFinite(parsed.timeoutMs)
            ? parsed.timeoutMs
            : fallback.timeoutMs,
        enableBuiltinKnowledge:
          typeof parsed.enableBuiltinKnowledge === 'boolean'
            ? parsed.enableBuiltinKnowledge
            : true,
        visionModelName:
          typeof parsed.visionModelName === 'string' ? parsed.visionModelName : '',
        enableEmbeddings: Boolean(parsed.enableEmbeddings),
        embeddingModelName:
          typeof parsed.embeddingModelName === 'string' ? parsed.embeddingModelName : '',
        fallbackEnabled: Boolean(parsed.fallbackEnabled),
        fallbackBaseUrl:
          typeof parsed.fallbackBaseUrl === 'string' ? parsed.fallbackBaseUrl : '',
        fallbackModelName:
          typeof parsed.fallbackModelName === 'string' ? parsed.fallbackModelName : '',
        fallbackAuthType: parsed.fallbackAuthType === 'BEARER' ? 'BEARER' : 'NONE',
        encryptedFallbackApiKey:
          parsed.encryptedFallbackApiKey &&
          typeof parsed.encryptedFallbackApiKey === 'object' &&
          typeof parsed.encryptedFallbackApiKey.ciphertextB64 === 'string'
            ? parsed.encryptedFallbackApiKey
            : null,
        updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : null,
      };
    } catch {
      return fallback;
    }
  }

  private toSnapshot(record: StoredModelConfigRecord): EditorAgentModelConfigSnapshot {
    return {
      enabled: record.enabled,
      providerName: record.providerName,
      baseUrl: record.baseUrl,
      modelName: record.modelName,
      authType: record.authType,
      hasApiKey: Boolean(record.encryptedApiKey),
      apiKeyMasked: record.encryptedApiKey ? record.encryptedApiKey.masked : null,
      temperature: record.temperature,
      maxTokens: record.maxTokens,
      timeoutMs: record.timeoutMs,
      enableBuiltinKnowledge: record.enableBuiltinKnowledge,
      visionModelName: record.visionModelName,
      enableEmbeddings: record.enableEmbeddings,
      embeddingModelName: record.embeddingModelName,
      fallbackEnabled: record.fallbackEnabled,
      fallbackBaseUrl: record.fallbackBaseUrl,
      fallbackModelName: record.fallbackModelName,
      fallbackAuthType: record.fallbackAuthType,
      hasFallbackApiKey: Boolean(record.encryptedFallbackApiKey),
      fallbackApiKeyMasked: record.encryptedFallbackApiKey
        ? record.encryptedFallbackApiKey.masked
        : null,
      updatedAt: record.updatedAt,
    };
  }

  private encryptSecret(plainApiKey: string): StoredEncryptedSecret {
    const masked = maskApiKey(plainApiKey);
    if (this.canUseSafeStorage()) {
      const encrypted = this.safeStorage!.encryptString(plainApiKey);
      return {
        scheme: 'safeStorage',
        ciphertextB64: encrypted.toString('base64'),
        masked,
      };
    }
    const key = this.getOrCreateLocalAesKey();
    const iv = randomBytes(AES_GCM_IV_BYTES);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    const ciphertext = Buffer.concat([cipher.update(plainApiKey, 'utf8'), cipher.final()]);
    const authTag = cipher.getAuthTag();
    return {
      scheme: 'aes-256-gcm',
      ciphertextB64: ciphertext.toString('base64'),
      ivB64: iv.toString('base64'),
      authTagB64: authTag.toString('base64'),
      masked,
    };
  }

  private decryptSecret(secret: StoredEncryptedSecret): string | null {
    try {
      if (secret.scheme === 'safeStorage') {
        if (!this.canUseSafeStorage()) return null;
        return this.safeStorage!.decryptString(Buffer.from(secret.ciphertextB64, 'base64'));
      }
      if (!secret.ivB64 || !secret.authTagB64) return null;
      const key = this.getOrCreateLocalAesKey();
      const decipher = createDecipheriv(
        'aes-256-gcm',
        key,
        Buffer.from(secret.ivB64, 'base64'),
      );
      decipher.setAuthTag(Buffer.from(secret.authTagB64, 'base64'));
      const plain = Buffer.concat([
        decipher.update(Buffer.from(secret.ciphertextB64, 'base64')),
        decipher.final(),
      ]);
      return plain.toString('utf8');
    } catch {
      return null;
    }
  }

  private getOrCreateLocalAesKey(): Buffer {
    if (existsSync(this.localKeyFilePath)) {
      const raw = readFileSync(this.localKeyFilePath, 'utf8').trim();
      const decoded = Buffer.from(raw, 'base64');
      if (decoded.length === AES_KEY_BYTES) {
        return decoded;
      }
    }
    const freshKey = randomBytes(AES_KEY_BYTES);
    writeFileAtomically(this.localKeyFilePath, `${freshKey.toString('base64')}\n`);
    return freshKey;
  }

  private canUseSafeStorage(): boolean {
    try {
      return Boolean(this.safeStorage && this.safeStorage.isEncryptionAvailable());
    } catch {
      return false;
    }
  }
}
