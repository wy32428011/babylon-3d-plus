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
  EditorAgentModelProfileSnapshot,
  EditorAgentModelProviderType,
} from '../shared/editorAgent.ts';
import type { AgentSafeStorageCipher } from './agentLicenseStore.ts';

const MODEL_CONFIG_FILE = 'editor-agent-model-config.json';
const LOCAL_KEYFILE_NAME = 'editor-agent-credential.key';
const AES_KEY_BYTES = 32;
const AES_GCM_IV_BYTES = 12;
const CIRCUIT_BREAKER_THRESHOLD = 2;
const CIRCUIT_BREAKER_COOLDOWN_MS = 60_000;
const DEFAULT_API_KEY_HEADER_NAME = 'api-key';
const DEFAULT_ANTHROPIC_HEADER_NAME = 'x-api-key';

const FORBIDDEN_METADATA_HOSTNAMES = new Set([
  'metadata',
  'metadata.google.internal',
  'metadata.goog',
  'instance-data',
]);

const FORBIDDEN_CUSTOM_AUTH_HEADERS = new Set([
  'host',
  'content-length',
  'content-type',
  'transfer-encoding',
  'connection',
  'upgrade',
  'accept',
  'cookie',
]);

const HTTP_HEADER_TOKEN_PATTERN = /^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,64}$/;
const CONFIG_CODE_SANITIZE_PATTERN = /[^a-zA-Z0-9._-]+/g;

interface StoredEncryptedSecret {
  scheme: 'safeStorage' | 'aes-256-gcm';
  ciphertextB64: string;
  ivB64?: string;
  authTagB64?: string;
  masked: string;
}

interface StoredModelProfileRecord {
  id: string;
  configCode: string;
  providerName: string;
  providerType: EditorAgentModelProviderType;
  baseUrl: string;
  modelName: string;
  authType: EditorAgentModelAuthType;
  apiKeyHeaderName: string;
  encryptedApiKey: StoredEncryptedSecret | null;
  isDefault: boolean;
  enabled: boolean;
  fallbackProfileId: string | null;
  supportsToolCalling: boolean;
  supportsStreaming: boolean;
  supportsReasoning: boolean;
  enableEmbeddings: boolean;
  embeddingModelName: string;
  visionModelName: string;
  maxContextTokens: number;
  maxTokens: number;
  temperature: number;
  connectTimeoutMs: number;
  firstTokenTimeoutMs: number;
  idleTimeoutMs: number;
  timeoutMs: number;
  enableBuiltinKnowledge: boolean;
  updatedAt: string | null;
}

interface StoredModelConfigRecord {
  version: 1;
  enabled: boolean;
  providerName: string;
  providerType: EditorAgentModelProviderType;
  baseUrl: string;
  modelName: string;
  authType: EditorAgentModelAuthType;
  apiKeyHeaderName: string;
  encryptedApiKey: StoredEncryptedSecret | null;
  temperature: number;
  maxContextTokens: number;
  maxTokens: number;
  connectTimeoutMs: number;
  firstTokenTimeoutMs: number;
  idleTimeoutMs: number;
  timeoutMs: number;
  supportsToolCalling: boolean;
  supportsStreaming: boolean;
  supportsReasoning: boolean;
  enableBuiltinKnowledge: boolean;
  visionModelName: string;
  enableEmbeddings: boolean;
  embeddingModelName: string;
  fallbackProfileId: string | null;
  fallbackEnabled: boolean;
  fallbackBaseUrl: string;
  fallbackModelName: string;
  fallbackAuthType: EditorAgentModelAuthType;
  fallbackApiKeyHeaderName: string;
  encryptedFallbackApiKey: StoredEncryptedSecret | null;
  profiles: StoredModelProfileRecord[];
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

/**
 * 清洗用户粘贴的原始 API Key：
 * - 自动去除首尾空白、换行/制表控制符及意外包裹的首尾单双引号；
 * - BEARER 模式下若用户误将完整 "Bearer sk-xxx" 粘贴进输入框，自动剥离前导 "Bearer "，根治 "Bearer Bearer sk-xxx" 引发的 HTTP 401。
 */
export function sanitizeRawApiKeyInput(
  rawApiKey: string,
  authType: EditorAgentModelAuthType,
): string {
  let cleaned = rawApiKey.trim().replace(/[\r\n\t]+/g, '');
  if (
    cleaned.length > 2 &&
    ((cleaned.startsWith('"') && cleaned.endsWith('"')) ||
      (cleaned.startsWith("'") && cleaned.endsWith("'")))
  ) {
    cleaned = cleaned.slice(1, -1).trim();
  }
  if (authType === 'BEARER') {
    while (/^bearer\s+/i.test(cleaned)) {
      cleaned = cleaned.replace(/^bearer\s+/i, '').trim();
    }
  }
  return cleaned;
}

/** 检测用户是否误将数据中台或其他界面展示的“sk-****1234”脱敏掩码粘贴为 API Key。 */
export function isLikelyMaskedApiKeyEcho(value: string): boolean {
  return /\*{4,}/.test(value.trim());
}

export function normalizeModelAuthType(raw: unknown): EditorAgentModelAuthType {
  if (typeof raw !== 'string') return 'NONE';
  const upper = raw.trim().toUpperCase();
  if (upper === 'BEARER') return 'BEARER';
  if (upper === 'API_KEY_HEADER') return 'API_KEY_HEADER';
  return 'NONE';
}

export function normalizeModelProviderType(raw: unknown): EditorAgentModelProviderType {
  if (typeof raw !== 'string') return 'OPENAI_COMPATIBLE';
  const upper = raw.trim().toUpperCase();
  if (upper === 'OLLAMA_NATIVE') return 'OLLAMA_NATIVE';
  if (upper === 'AZURE_OPENAI') return 'AZURE_OPENAI';
  if (upper === 'ANTHROPIC_COMPATIBLE') return 'ANTHROPIC_COMPATIBLE';
  return 'OPENAI_COMPATIBLE';
}

/**
 * 校验并归一化 API_KEY_HEADER 模式的自定义请求头名称：
 * 默认与数据中台 OpenAiCompatibleLlmClient 完全一致使用 `api-key`（Anthropic 协议默认 `x-api-key`）。
 */
export function normalizeApiKeyHeaderName(
  rawHeaderName?: string | null,
  providerType: EditorAgentModelProviderType = 'OPENAI_COMPATIBLE',
): { ok: true; headerName: string } | { ok: false; errorMessage: string } {
  const defaultHeader =
    providerType === 'ANTHROPIC_COMPATIBLE'
      ? DEFAULT_ANTHROPIC_HEADER_NAME
      : DEFAULT_API_KEY_HEADER_NAME;
  const trimmed = typeof rawHeaderName === 'string' ? rawHeaderName.trim() : '';
  if (!trimmed) {
    return { ok: true, headerName: defaultHeader };
  }
  if (!HTTP_HEADER_TOKEN_PATTERN.test(trimmed)) {
    return {
      ok: false,
      errorMessage: '自定义 API Key 请求头名称仅允许字母、数字与短横线（如 api-key 或 X-API-Key）。',
    };
  }
  if (FORBIDDEN_CUSTOM_AUTH_HEADERS.has(trimmed.toLowerCase())) {
    return {
      ok: false,
      errorMessage: `禁止将受保护的 HTTP 标准头（${trimmed}）用作自定义 API Key 请求头。`,
    };
  }
  if (
    providerType === 'ANTHROPIC_COMPATIBLE' &&
    trimmed.toLowerCase() === DEFAULT_API_KEY_HEADER_NAME
  ) {
    return { ok: true, headerName: DEFAULT_ANTHROPIC_HEADER_NAME };
  }
  return { ok: true, headerName: trimmed };
}

/**
 * 统一构造大模型网关认证请求头与脱敏摘要（供连通性测试、流式推理、向量检索共用，与数据中台完全对齐）。
 */
export function buildModelGatewayAuthHeaders(params: {
  authType: EditorAgentModelAuthType;
  apiKey: string | null;
  apiKeyHeaderName?: string | null;
  providerType?: EditorAgentModelProviderType;
}): { headers: Record<string, string>; authHeaderSummary: string } {
  const providerType = params.providerType ?? 'OPENAI_COMPATIBLE';
  const headers: Record<string, string> = {};
  if (providerType === 'ANTHROPIC_COMPATIBLE') {
    headers['anthropic-version'] = '2023-06-01';
  }

  const rawKey = typeof params.apiKey === 'string' ? params.apiKey : '';
  const cleanKey = sanitizeRawApiKeyInput(rawKey, params.authType);
  if (params.authType === 'NONE' || !cleanKey) {
    return {
      headers,
      authHeaderSummary: 'NONE（未携带认证头）',
    };
  }

  if (params.authType === 'BEARER') {
    headers.Authorization = `Bearer ${cleanKey}`;
    return {
      headers,
      authHeaderSummary: `Authorization: Bearer ${maskApiKey(cleanKey)}`,
    };
  }

  const headerCheck = normalizeApiKeyHeaderName(params.apiKeyHeaderName, providerType);
  const headerName = headerCheck.ok ? headerCheck.headerName : DEFAULT_API_KEY_HEADER_NAME;
  headers[headerName] = cleanKey;
  return {
    headers,
    authHeaderSummary: `${headerName}: ${maskApiKey(cleanKey)}`,
  };
}

/** 归一化比较两个网关 URL 是否同源（scheme + host + effectivePort），防止跨源站泄露已保存密钥。 */
export function isSameModelGatewayOrigin(urlA: string, urlB: string): boolean {
  const trimA = typeof urlA === 'string' ? urlA.trim() : '';
  const trimB = typeof urlB === 'string' ? urlB.trim() : '';
  if (!trimA || !trimB) return false;
  try {
    const a = new URL(trimA);
    const b = new URL(trimB);
    if (a.protocol.toLowerCase() !== b.protocol.toLowerCase()) return false;
    if (a.hostname.toLowerCase() !== b.hostname.toLowerCase()) return false;
    const portA = a.port || (a.protocol === 'https:' ? '443' : '80');
    const portB = b.port || (b.protocol === 'https:' ? '443' : '80');
    return portA === portB;
  } catch {
    return false;
  }
}

function stripControlCharactersForDisplay(text: string): string {
  let result = '';
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if ((code >= 0 && code <= 0x08) || code === 0x0b || code === 0x0c || (code >= 0x0e && code <= 0x1f) || code === 0x7f) {
      result += ' ';
    } else {
      result += text[i];
    }
  }
  return result;
}

function sanitizeDiagnosticSnippet(text: string, secretToRedact?: string | null): string {
  let out = stripControlCharactersForDisplay(text).trim();
  if (secretToRedact && secretToRedact.trim().length >= 4) {
    out = out.split(secretToRedact.trim()).join('[REDACTED]');
  }
  out = out.replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, 'sk-***[REDACTED]');
  out = out.replace(/(Bearer\s+)[A-Za-z0-9._~+/-]{8,}/gi, '$1[REDACTED]');
  return out.slice(0, 260);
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
  const search = parsed.search || '';
  const normalizedBaseUrl = `${parsed.origin}${cleanPath}${search}`;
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

/**
 * 对齐数据中台 OpenAiCompatibleLlmClient.resolveChatCompletionsUrl：
 * - 若未带 `/v1`（如 `http://192.168.60.172:9090`），自动补齐为 `/v1/chat/completions`；
 * - 若已带 `/v1`（或 `/v2`、`/v3`、`/v4` 等版本后缀），拼接 `/chat/completions`；
 * - 同时原生支持 OLLAMA_NATIVE (`/api/chat`)、AZURE_OPENAI 与 ANTHROPIC_COMPATIBLE (`/v1/messages`)。
 */
export function buildChatCompletionsUrl(
  baseUrl: string,
  providerType: EditorAgentModelProviderType = 'OPENAI_COMPATIBLE',
): string {
  const trimmed = baseUrl.trim();
  const qIdx = trimmed.indexOf('?');
  const pathPart = (qIdx >= 0 ? trimmed.slice(0, qIdx) : trimmed).replace(/\/+$/, '');
  const queryPart = qIdx >= 0 ? trimmed.slice(qIdx) : '';
  const lower = pathPart.toLowerCase();

  if (providerType === 'ANTHROPIC_COMPATIBLE') {
    if (lower.endsWith('/messages')) return `${pathPart}${queryPart}`;
    if (/\/v\d+(?:beta\d*)?$/i.test(lower)) return `${pathPart}/messages${queryPart}`;
    return `${pathPart}/v1/messages${queryPart}`;
  }

  if (providerType === 'OLLAMA_NATIVE') {
    if (lower.endsWith('/api/chat') || lower.endsWith('/chat/completions')) {
      return `${pathPart}${queryPart}`;
    }
    if (/\/v\d+(?:beta\d*)?$/i.test(lower)) {
      return `${pathPart}/chat/completions${queryPart}`;
    }
    if (lower.endsWith('/api')) {
      return `${pathPart}/chat${queryPart}`;
    }
    return `${pathPart}/api/chat${queryPart}`;
  }

  if (providerType === 'AZURE_OPENAI') {
    const fullPath = lower.endsWith('/chat/completions')
      ? pathPart
      : `${pathPart}/chat/completions`;
    if (!queryPart) {
      return `${fullPath}?api-version=2024-06-01`;
    }
    return `${fullPath}${queryPart}`;
  }

  if (lower.endsWith('/chat/completions')) {
    return `${pathPart}${queryPart}`;
  }
  if (/\/v\d+(?:beta\d*)?$/i.test(lower)) {
    return `${pathPart}/chat/completions${queryPart}`;
  }
  return `${pathPart}/v1/chat/completions${queryPart}`;
}

/** 对齐数据中台 OpenAiCompatibleEmbeddingClient.resolveEmbeddingsUrl。 */
export function buildEmbeddingsUrl(baseUrl: string): string {
  const clean = baseUrl.trim().replace(/\/+$/, '');
  const lower = clean.toLowerCase();
  if (lower.endsWith('/embeddings')) {
    return clean;
  }
  if (lower.endsWith('/chat/completions')) {
    return `${clean.slice(0, -'/chat/completions'.length)}/embeddings`;
  }
  if (/\/v\d+(?:beta\d*)?$/i.test(lower)) {
    return `${clean}/embeddings`;
  }
  return `${clean}/v1/embeddings`;
}

/** 解析网关模型发现端点（`GET /v1/models` 或 Ollama `GET /api/tags`）。 */
export function buildModelsDiscoveryUrl(
  baseUrl: string,
  providerType: EditorAgentModelProviderType = 'OPENAI_COMPATIBLE',
): string {
  const trimmed = baseUrl.trim();
  const qIdx = trimmed.indexOf('?');
  const clean = (qIdx >= 0 ? trimmed.slice(0, qIdx) : trimmed).replace(/\/+$/, '');
  const queryPart = qIdx >= 0 ? trimmed.slice(qIdx) : '';
  const lower = clean.toLowerCase();

  if (providerType === 'OLLAMA_NATIVE' && !/\/v\d+(?:beta\d*)?$/i.test(lower)) {
    const root = clean.replace(/\/api(?:\/chat|\/tags)?$/i, '');
    return `${root}/api/tags${queryPart}`;
  }
  if (lower.endsWith('/models')) {
    return `${clean}${queryPart}`;
  }
  if (lower.endsWith('/chat/completions')) {
    return `${clean.slice(0, -'/chat/completions'.length)}/models${queryPart}`;
  }
  if (lower.endsWith('/messages')) {
    return `${clean.slice(0, -'/messages'.length)}/models${queryPart}`;
  }
  if (/\/v\d+(?:beta\d*)?$/i.test(lower)) {
    return `${clean}/models${queryPart}`;
  }
  return `${clean}/v1/models${queryPart}`;
}

function isMaxTokensRejectedErrorBody(rawBody: string): boolean {
  const lower = rawBody.toLowerCase();
  return lower.includes('max_tokens') || lower.includes('max_completion_tokens');
}

function buildHttpStatusDiagnosticMessage(params: {
  status: number;
  safeBody: string;
  endpointUrl: string;
  authHeaderSummary: string;
  authType: EditorAgentModelAuthType;
}): string {
  const detail = params.safeBody ? `；网关原始返回：${params.safeBody}` : '';
  switch (params.status) {
    case 401:
      return (
        `认证失败（HTTP 401）：网关拒绝了当前凭据（已发送 ${params.authHeaderSummary} → ${params.endpointUrl}）。` +
        `请核对：① 认证方式是否与数据中台配置一致（支持 NONE 内网免密、BEARER、API_KEY_HEADER 自定义 api-key 头，当前为 ${params.authType}）；` +
        `② 点击 API Key 右侧「显示」检查是否误粘贴了数据中台列表展示的“****”脱敏掩码或错误密钥${detail}`
      );
    case 403:
      return `拒绝访问（HTTP 403）：请检查该 API Key 的模型调用权限或内网网关 IP 访问白名单（探测地址：${params.endpointUrl}）${detail}`;
    case 404:
      return `接口路径或模型不存在（HTTP 404）：请检查 Base URL（如 http://192.168.60.172:9090/v1）与模型标识 modelName 是否匹配，也可点击「从网关获取模型」核对（探测地址：${params.endpointUrl}）${detail}`;
    default:
      return `模型网关返回 HTTP ${params.status}（${params.endpointUrl}）${params.safeBody ? `：${params.safeBody}` : ''}`;
  }
}

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.round(value)));
}

function normalizeConfigCode(raw: string | undefined, fallbackSeed: string): string {
  const candidate = (raw ?? '')
    .trim()
    .replace(CONFIG_CODE_SANITIZE_PATTERN, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  if (candidate.length >= 2) return candidate;
  const fromSeed = fallbackSeed
    .trim()
    .toLowerCase()
    .replace(CONFIG_CODE_SANITIZE_PATTERN, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return fromSeed.length >= 2 ? fromSeed : `gateway-${Date.now().toString(36).slice(-4)}`;
}

/**
 * 智能体大模型网关配置加密存储、多网关台账管理（对齐数据中台 ai_model_config）、连通性探测与主备熔断路由服务。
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
    fallbackProfile: EditorAgentModelProfileSnapshot | null;
  } {
    const record = this.readRecordOrDefault();
    const primaryProfile = this.selectActivePrimaryProfile(record);
    const apiKey = primaryProfile
      ? primaryProfile.encryptedApiKey
        ? this.decryptSecret(primaryProfile.encryptedApiKey)
        : null
      : record.encryptedApiKey
        ? this.decryptSecret(record.encryptedApiKey)
        : null;

    const linkedFallback = this.resolveLinkedFallbackProfile(record, primaryProfile);
    const fallbackApiKey = linkedFallback
      ? linkedFallback.encryptedApiKey
        ? this.decryptSecret(linkedFallback.encryptedApiKey)
        : null
      : record.encryptedFallbackApiKey
        ? this.decryptSecret(record.encryptedFallbackApiKey)
        : null;

    return {
      snapshot: this.toSnapshot(record),
      apiKey,
      fallbackApiKey,
      fallbackProfile: linkedFallback ? this.toProfileSnapshot(linkedFallback) : null,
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
    const action = request.action ?? 'upsert';

    if (action === 'set_default') {
      return this.handleSetDefaultProfile(existing, request.profileId);
    }
    if (action === 'delete') {
      return this.handleDeleteProfile(existing, request.profileId);
    }

    const isExplicitNew = request.profileId === '__new__';
    const targetExistingProfile = isExplicitNew
      ? null
      : request.profileId
        ? existing.profiles.find((p) => p.id === request.profileId) ?? null
        : this.selectActivePrimaryProfile(existing);

    const providerType = normalizeModelProviderType(
      request.providerType ?? targetExistingProfile?.providerType ?? existing.providerType,
    );
    const authType = normalizeModelAuthType(
      request.authType ?? targetExistingProfile?.authType ?? existing.authType,
    );
    const headerCheck = normalizeApiKeyHeaderName(
      request.apiKeyHeaderName ??
        targetExistingProfile?.apiKeyHeaderName ??
        existing.apiKeyHeaderName,
      providerType,
    );
    if (!headerCheck.ok) {
      return {
        ok: false,
        errorCode: 'AGENT_MODEL_HEADER_INVALID',
        errorMessage: headerCheck.errorMessage,
        config: this.toSnapshot(existing),
      };
    }

    const baseUrlRaw =
      typeof request.baseUrl === 'string'
        ? request.baseUrl.trim()
        : targetExistingProfile?.baseUrl ?? '';
    const modelName =
      typeof request.modelName === 'string'
        ? request.modelName.trim()
        : targetExistingProfile?.modelName ?? '';
    const enabled =
      typeof request.enabled === 'boolean'
        ? request.enabled
        : targetExistingProfile?.enabled ?? true;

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
        errorMessage: '启用外部大模型时必须填写模型名称（例如 ZDZN、Qwen2.5-72B-Instruct 或 deepseek-chat）。',
        config: this.toSnapshot(existing),
      };
    }

    const previousEncrypted = targetExistingProfile
      ? targetExistingProfile.encryptedApiKey
      : isExplicitNew
        ? null
        : existing.encryptedApiKey;
    const previousBaseUrl = targetExistingProfile
      ? targetExistingProfile.baseUrl
      : isExplicitNew
        ? ''
        : existing.baseUrl;

    const secretResolution = this.resolveUpdatedEncryptedSecret({
      authType,
      rawApiKey: request.apiKey,
      clearApiKey: Boolean(request.clearApiKey),
      previousSecret: previousEncrypted,
      previousBaseUrl,
      nextBaseUrl: normalizedBaseUrl,
      requireWhenEnabled: enabled,
      label: '主网关',
    });
    if (!secretResolution.ok) {
      return {
        ok: false,
        errorCode: secretResolution.errorCode,
        errorMessage: secretResolution.errorMessage,
        config: this.toSnapshot(existing),
      };
    }

    // 校验可选内联备用熔断网关配置（向下兼容内联备用，同时支持关联其他 profileId）
    const fallbackProfileId =
      request.fallbackProfileId !== undefined
        ? request.fallbackProfileId?.trim() || null
        : targetExistingProfile?.fallbackProfileId ?? existing.fallbackProfileId;
    if (
      fallbackProfileId &&
      targetExistingProfile &&
      fallbackProfileId === targetExistingProfile.id
    ) {
      return {
        ok: false,
        errorCode: 'AGENT_FALLBACK_SELF_REFERENCE',
        errorMessage: '备选容灾模型不能指向当前网关自身。',
        config: this.toSnapshot(existing),
      };
    }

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
    const fallbackAuthType = normalizeModelAuthType(
      request.fallbackAuthType ?? existing.fallbackAuthType,
    );
    const fbHeaderCheck = normalizeApiKeyHeaderName(
      request.fallbackApiKeyHeaderName ?? existing.fallbackApiKeyHeaderName,
      'OPENAI_COMPATIBLE',
    );
    if (!fbHeaderCheck.ok) {
      return {
        ok: false,
        errorCode: 'AGENT_FALLBACK_HEADER_INVALID',
        errorMessage: fbHeaderCheck.errorMessage,
        config: this.toSnapshot(existing),
      };
    }

    let normalizedFallbackBaseUrl = fallbackBaseUrlRaw;
    if (!fallbackProfileId && (fallbackEnabled || fallbackBaseUrlRaw.length > 0)) {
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
    if (!fallbackProfileId && fallbackEnabled && !fallbackModelName) {
      return {
        ok: false,
        errorCode: 'AGENT_FALLBACK_MODEL_REQUIRED',
        errorMessage: '启用内联备用熔断网关时必须填写备用模型标识。',
        config: this.toSnapshot(existing),
      };
    }

    const fallbackSecretResolution = this.resolveUpdatedEncryptedSecret({
      authType: fallbackAuthType,
      rawApiKey: request.fallbackApiKey,
      clearApiKey: Boolean(request.clearFallbackApiKey),
      previousSecret: existing.encryptedFallbackApiKey,
      previousBaseUrl: existing.fallbackBaseUrl,
      nextBaseUrl: normalizedFallbackBaseUrl,
      requireWhenEnabled: !fallbackProfileId && fallbackEnabled,
      label: '备用网关',
    });
    if (!fallbackSecretResolution.ok) {
      return {
        ok: false,
        errorCode: fallbackSecretResolution.errorCode,
        errorMessage: fallbackSecretResolution.errorMessage,
        config: this.toSnapshot(existing),
      };
    }

    const temperature =
      typeof request.temperature === 'number' && Number.isFinite(request.temperature)
        ? Math.min(2, Math.max(0, request.temperature))
        : targetExistingProfile?.temperature ?? existing.temperature;
    const maxContextTokens = clampInt(
      request.maxContextTokens,
      targetExistingProfile?.maxContextTokens ?? existing.maxContextTokens,
      2048,
      2_000_000,
    );
    const maxTokens = clampInt(
      request.maxTokens,
      targetExistingProfile?.maxTokens ?? existing.maxTokens,
      128,
      65536,
    );
    const connectTimeoutMs = clampInt(
      request.connectTimeoutMs,
      targetExistingProfile?.connectTimeoutMs ?? existing.connectTimeoutMs,
      1000,
      60_000,
    );
    const firstTokenTimeoutMs = clampInt(
      request.firstTokenTimeoutMs,
      targetExistingProfile?.firstTokenTimeoutMs ??
        request.timeoutMs ??
        existing.firstTokenTimeoutMs,
      2000,
      300_000,
    );
    const idleTimeoutMs = clampInt(
      request.idleTimeoutMs,
      targetExistingProfile?.idleTimeoutMs ?? request.timeoutMs ?? existing.idleTimeoutMs,
      2000,
      300_000,
    );
    const timeoutMs = clampInt(
      request.timeoutMs,
      Math.max(firstTokenTimeoutMs, idleTimeoutMs),
      5_000,
      300_000,
    );

    const supportsToolCalling =
      typeof request.supportsToolCalling === 'boolean'
        ? request.supportsToolCalling
        : targetExistingProfile?.supportsToolCalling ?? existing.supportsToolCalling;
    const supportsStreaming =
      typeof request.supportsStreaming === 'boolean'
        ? request.supportsStreaming
        : targetExistingProfile?.supportsStreaming ?? existing.supportsStreaming;
    const supportsReasoning =
      typeof request.supportsReasoning === 'boolean'
        ? request.supportsReasoning
        : targetExistingProfile?.supportsReasoning ?? existing.supportsReasoning;
    const enableBuiltinKnowledge =
      typeof request.enableBuiltinKnowledge === 'boolean'
        ? request.enableBuiltinKnowledge
        : targetExistingProfile?.enableBuiltinKnowledge ?? existing.enableBuiltinKnowledge;
    const visionModelName =
      typeof request.visionModelName === 'string'
        ? request.visionModelName.trim().slice(0, 128)
        : targetExistingProfile?.visionModelName ?? existing.visionModelName;
    const enableEmbeddings =
      typeof request.enableEmbeddings === 'boolean'
        ? request.enableEmbeddings
        : targetExistingProfile?.enableEmbeddings ?? existing.enableEmbeddings;
    const embeddingModelName =
      typeof request.embeddingModelName === 'string'
        ? request.embeddingModelName.trim().slice(0, 128)
        : targetExistingProfile?.embeddingModelName ?? existing.embeddingModelName;

    if (enableEmbeddings && !embeddingModelName && !modelName) {
      return {
        ok: false,
        errorCode: 'AGENT_EMBEDDING_MODEL_REQUIRED',
        errorMessage: '开启 Embedding 向量检索时请填写 Embedding 模型名称（如 bge-m3）。',
        config: this.toSnapshot(existing),
      };
    }

    const nowIso = new Date().toISOString();
    const profileId =
      targetExistingProfile?.id ??
      (request.profileId && request.profileId !== '__new__'
        ? request.profileId.trim()
        : `prof_${Date.now().toString(36)}_${randomBytes(3).toString('hex')}`);
    const providerName =
      typeof request.providerName === 'string' && request.providerName.trim()
        ? request.providerName.trim().slice(0, 64)
        : targetExistingProfile?.providerName ?? existing.providerName;
    const configCode = normalizeConfigCode(
      request.configCode ?? targetExistingProfile?.configCode,
      `${modelName || providerName}-${profileId.slice(-4)}`,
    );

    const otherProfiles = existing.profiles.filter((p) => p.id !== profileId);
    const conflictingCode = otherProfiles.find(
      (p) => p.configCode.toLowerCase() === configCode.toLowerCase(),
    );
    const uniqueConfigCode = conflictingCode
      ? `${configCode.slice(0, 56)}-${profileId.slice(-4)}`
      : configCode;

    const hasOtherDefault = otherProfiles.some((p) => p.isDefault);
    const wantDefault =
      typeof request.isDefault === 'boolean'
        ? request.isDefault
        : targetExistingProfile
          ? targetExistingProfile.isDefault
          : !hasOtherDefault;

    const savedProfile: StoredModelProfileRecord = {
      id: profileId,
      configCode: uniqueConfigCode,
      providerName,
      providerType,
      baseUrl: normalizedBaseUrl,
      modelName: modelName.slice(0, 128),
      authType,
      apiKeyHeaderName: headerCheck.headerName,
      encryptedApiKey: secretResolution.secret,
      isDefault: wantDefault,
      enabled,
      fallbackProfileId,
      supportsToolCalling,
      supportsStreaming,
      supportsReasoning,
      enableEmbeddings,
      embeddingModelName,
      visionModelName,
      maxContextTokens,
      maxTokens,
      temperature,
      connectTimeoutMs,
      firstTokenTimeoutMs,
      idleTimeoutMs,
      timeoutMs,
      enableBuiltinKnowledge,
      updatedAt: nowIso,
    };

    const nextProfiles = otherProfiles.map((p) =>
      wantDefault ? { ...p, isDefault: false } : p,
    );
    if (targetExistingProfile) {
      const origIdx = existing.profiles.findIndex((p) => p.id === profileId);
      nextProfiles.splice(Math.max(0, origIdx), 0, savedProfile);
    } else {
      nextProfiles.unshift(savedProfile);
    }
    if (!nextProfiles.some((p) => p.isDefault) && nextProfiles.length > 0) {
      const preferred = nextProfiles.find((p) => p.enabled) ?? nextProfiles[0];
      preferred.isDefault = true;
    }

    const nextRecord = this.syncTopLevelWithPrimary({
      ...existing,
      fallbackEnabled,
      fallbackBaseUrl: normalizedFallbackBaseUrl,
      fallbackModelName: fallbackModelName.slice(0, 128),
      fallbackAuthType,
      fallbackApiKeyHeaderName: fbHeaderCheck.headerName,
      encryptedFallbackApiKey: fallbackSecretResolution.secret,
      profiles: nextProfiles,
      updatedAt: nowIso,
    });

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
    const targetProfile = request.profileId
      ? existing.profiles.find((p) => p.id === request.profileId) ?? null
      : this.selectActivePrimaryProfile(existing);

    const isDraftOverride = Boolean(
      typeof request.baseUrl === 'string' && request.baseUrl.trim().length > 0,
    );
    const baseUrl = isDraftOverride
      ? request.baseUrl!.trim()
      : targetProfile?.baseUrl ?? existing.baseUrl;
    const modelName =
      typeof request.modelName === 'string' && request.modelName.trim()
        ? request.modelName.trim()
        : targetProfile?.modelName ?? existing.modelName;
    const providerType = normalizeModelProviderType(
      request.providerType ?? targetProfile?.providerType ?? existing.providerType,
    );
    const authType = normalizeModelAuthType(
      request.authType ?? targetProfile?.authType ?? existing.authType,
    );
    const headerCheck = normalizeApiKeyHeaderName(
      request.apiKeyHeaderName ??
        targetProfile?.apiKeyHeaderName ??
        existing.apiKeyHeaderName,
      providerType,
    );
    if (!headerCheck.ok) {
      return {
        ok: false,
        latencyMs: 0,
        statusCode: null,
        modelReplyPreview: null,
        errorCode: 'AGENT_MODEL_HEADER_INVALID',
        errorMessage: headerCheck.errorMessage,
      };
    }

    const discoverModels = Boolean(request.discoverModels);
    const timeoutMs = clampInt(
      request.firstTokenTimeoutMs ?? request.timeoutMs,
      Math.min(30_000, targetProfile?.firstTokenTimeoutMs ?? existing.timeoutMs),
      3_000,
      90_000,
    );

    if (!baseUrl || (!discoverModels && !modelName)) {
      return {
        ok: false,
        latencyMs: 0,
        statusCode: null,
        modelReplyPreview: null,
        errorCode: 'AGENT_MODEL_CONFIG_INCOMPLETE',
        errorMessage: discoverModels
          ? '请先填写模型网关 Base URL 后再拉取可用模型列表。'
          : '请先填写模型网关 Base URL 与模型名称（modelName）后再测试连通性。',
      };
    }

    const storedSecret = targetProfile ? targetProfile.encryptedApiKey : existing.encryptedApiKey;
    const storedBaseUrl = targetProfile ? targetProfile.baseUrl : existing.baseUrl;

    let apiKey: string | null = null;
    if (authType !== 'NONE') {
      const rawDraftKey = typeof request.apiKey === 'string' ? request.apiKey.trim() : '';
      const isUnchangedMask = Boolean(
        rawDraftKey && storedSecret && rawDraftKey === storedSecret.masked,
      );

      if (rawDraftKey && !isUnchangedMask) {
        const sanitized = sanitizeRawApiKeyInput(rawDraftKey, authType);
        if (isLikelyMaskedApiKeyEcho(sanitized)) {
          return {
            ok: false,
            latencyMs: 0,
            statusCode: null,
            modelReplyPreview: null,
            errorCode: 'AGENT_MODEL_API_KEY_MASKED',
            errorMessage:
              '检测到输入的 API Key 包含“****”脱敏掩码。数据中台列表仅展示脱敏掩码而非真实密钥，请填入完整的原始 API Key（若内网网关无需密钥，请将认证方式切换为 NONE 免密模式）。',
          };
        }
        apiKey = sanitized;
      } else if (storedSecret) {
        if (isDraftOverride && storedBaseUrl && !isSameModelGatewayOrigin(baseUrl, storedBaseUrl)) {
          return {
            ok: false,
            latencyMs: 0,
            statusCode: null,
            modelReplyPreview: null,
            errorCode: 'AGENT_MODEL_ORIGIN_CHANGED_KEY_REQUIRED',
            errorMessage:
              '修改网关协议、主机或端口后，为防止已保存凭据泄露至其他地址，请重新填写完整的 API Key 再测试连接。',
          };
        }
        apiKey = this.decryptSecret(storedSecret);
      }

      if (!apiKey) {
        return {
          ok: false,
          latencyMs: 0,
          statusCode: null,
          modelReplyPreview: null,
          errorCode: 'AGENT_MODEL_API_KEY_REQUIRED',
          errorMessage: `${authType} 认证模式下缺少有效 API Key；若内网模型免密访问请切换为 NONE（内网免密网关）。`,
        };
      }
    }

    const endpoint = discoverModels
      ? buildModelsDiscoveryUrl(baseUrl, providerType)
      : buildChatCompletionsUrl(baseUrl, providerType);
    const { headers: authHeaders, authHeaderSummary } = buildModelGatewayAuthHeaders({
      authType,
      apiKey,
      apiKeyHeaderName: headerCheck.headerName,
      providerType,
    });

    const startedAt = Date.now();
    try {
      await assertSafeModelEndpointUrl(endpoint, {
        allowLoopback: this.allowLoopback,
        dnsLookup: this.dnsLookup,
      });

      if (discoverModels) {
        const res = await this.sendRawProbe({
          endpoint,
          method: 'GET',
          headers: {
            Accept: 'application/json',
            ...authHeaders,
          },
          timeoutMs,
        });
        const latencyMs = Math.max(1, Date.now() - startedAt);
        if (!res.ok) {
          const safeErr = sanitizeDiagnosticSnippet(res.rawText, apiKey);
          return {
            ok: false,
            latencyMs,
            statusCode: res.status,
            modelReplyPreview: null,
            endpointUrl: endpoint,
            authHeaderSummary,
            errorCode: `HTTP_${res.status}`,
            errorMessage: buildHttpStatusDiagnosticMessage({
              status: res.status,
              safeBody: safeErr,
              endpointUrl: endpoint,
              authHeaderSummary,
              authType,
            }),
          };
        }
        const availableModels = this.extractDiscoveredModels(res.rawText);
        return {
          ok: true,
          latencyMs,
          statusCode: res.status,
          modelReplyPreview:
            availableModels.length > 0
              ? `发现 ${availableModels.length} 个模型：${availableModels.slice(0, 6).join(', ')}`
              : '网关连接成功（未返回模型列表）',
          modelEcho: availableModels[0] ?? null,
          endpointUrl: endpoint,
          authHeaderSummary,
          availableModels,
          errorCode: null,
          errorMessage: null,
        };
      }

      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        ...authHeaders,
      };

      let probe = await this.sendRawProbe({
        endpoint,
        method: 'POST',
        headers,
        timeoutMs,
        body: this.buildChatProbeBody(providerType, modelName, true),
      });

      // 对齐数据中台 OpenAiCompatibleLlmClient：部分推理模型拒绝 max_tokens 参数报 400 时自动去掉 max_tokens 重试
      if (
        probe.status === 400 &&
        providerType !== 'ANTHROPIC_COMPATIBLE' &&
        isMaxTokensRejectedErrorBody(probe.rawText)
      ) {
        probe = await this.sendRawProbe({
          endpoint,
          method: 'POST',
          headers,
          timeoutMs,
          body: this.buildChatProbeBody(providerType, modelName, false),
        });
      }

      const latencyMs = Math.max(1, Date.now() - startedAt);
      if (!probe.ok) {
        const safeErr = sanitizeDiagnosticSnippet(probe.rawText, apiKey);
        return {
          ok: false,
          latencyMs,
          statusCode: probe.status,
          modelReplyPreview: null,
          endpointUrl: endpoint,
          authHeaderSummary,
          errorCode: `HTTP_${probe.status}`,
          errorMessage: buildHttpStatusDiagnosticMessage({
            status: probe.status,
            safeBody: safeErr,
            endpointUrl: endpoint,
            authHeaderSummary,
            authType,
          }),
        };
      }

      const { preview, modelEcho } = this.extractProbeReplyAndModelEcho(probe.rawText, modelName);
      return {
        ok: true,
        latencyMs,
        statusCode: probe.status,
        modelReplyPreview: preview,
        modelEcho,
        endpointUrl: endpoint,
        authHeaderSummary,
        errorCode: null,
        errorMessage: null,
      };
    } catch (error) {
      const latencyMs = Math.max(1, Date.now() - startedAt);
      const rawMessage = error instanceof Error ? error.message : String(error);
      const safeMessage = sanitizeDiagnosticSnippet(rawMessage, apiKey);
      const isBlocked = rawMessage.includes('[AGENT_EGRESS_BLOCKED]');
      const isAbort =
        (error instanceof Error && error.name === 'AbortError') ||
        /aborted|timeout/i.test(rawMessage);
      return {
        ok: false,
        latencyMs,
        statusCode: null,
        modelReplyPreview: null,
        endpointUrl: endpoint,
        authHeaderSummary,
        errorCode: isBlocked
          ? 'AGENT_EGRESS_BLOCKED'
          : isAbort
            ? 'AGENT_MODEL_TIMEOUT'
            : 'AGENT_MODEL_CONNECT_FAILED',
        errorMessage: isAbort
          ? `连接或首包响应超时（>${timeoutMs}ms），请确认网络可达、防火墙放行或调大首字超时（探测地址：${endpoint}）`
          : isBlocked
            ? safeMessage
            : `无法连接模型网关（${endpoint}）：${safeMessage}`,
      };
    }
  }

  private async sendRawProbe(params: {
    endpoint: string;
    method: 'GET' | 'POST';
    headers: Record<string, string>;
    timeoutMs: number;
    body?: string;
  }): Promise<{ ok: boolean; status: number; rawText: string }> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), params.timeoutMs);
    try {
      const response = await this.fetchImpl(params.endpoint, {
        method: params.method,
        headers: params.headers,
        redirect: 'error',
        signal: controller.signal,
        ...(params.body !== undefined ? { body: params.body } : {}),
      });
      const rawText = await response.text();
      return {
        ok: response.ok,
        status: response.status,
        rawText,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  private buildChatProbeBody(
    providerType: EditorAgentModelProviderType,
    modelName: string,
    includeMaxTokens: boolean,
  ): string {
    if (providerType === 'ANTHROPIC_COMPATIBLE') {
      return JSON.stringify({
        model: modelName,
        max_tokens: 16,
        messages: [{ role: 'user', content: 'ping' }],
      });
    }
    if (providerType === 'OLLAMA_NATIVE') {
      return JSON.stringify({
        model: modelName,
        stream: false,
        messages: [{ role: 'user', content: 'ping' }],
      });
    }
    return JSON.stringify({
      model: modelName,
      stream: false,
      ...(includeMaxTokens ? { max_tokens: 16 } : {}),
      temperature: 0,
      messages: [{ role: 'user', content: 'Reply with OK' }],
    });
  }

  private extractDiscoveredModels(rawText: string): string[] {
    try {
      const parsed = JSON.parse(rawText) as {
        data?: Array<{ id?: unknown }>;
        models?: Array<{ name?: unknown; model?: unknown; id?: unknown }>;
      };
      const names = new Set<string>();
      if (Array.isArray(parsed?.data)) {
        for (const item of parsed.data) {
          if (typeof item?.id === 'string' && item.id.trim()) {
            names.add(item.id.trim());
          }
        }
      }
      if (Array.isArray(parsed?.models)) {
        for (const item of parsed.models) {
          const val = item?.name ?? item?.model ?? item?.id;
          if (typeof val === 'string' && val.trim()) {
            names.add(val.trim());
          }
        }
      }
      return [...names].slice(0, 100);
    } catch {
      return [];
    }
  }

  private extractProbeReplyAndModelEcho(
    rawText: string,
    fallbackModelName: string,
  ): { preview: string; modelEcho: string } {
    let preview = sanitizeDiagnosticSnippet(rawText).slice(0, 120);
    let modelEcho = fallbackModelName;
    try {
      const parsed = JSON.parse(rawText) as {
        model?: unknown;
        content?: Array<{ text?: unknown }>;
        message?: { content?: unknown };
        choices?: Array<{ message?: { content?: unknown; reasoning_content?: unknown } }>;
      };
      if (typeof parsed.model === 'string' && parsed.model.trim()) {
        modelEcho = parsed.model.trim();
      }
      const openAiContent = parsed.choices?.[0]?.message?.content;
      const openAiReasoning = parsed.choices?.[0]?.message?.reasoning_content;
      const ollamaContent = parsed.message?.content;
      const anthropicContent = parsed.content?.[0]?.text;
      const resolved =
        typeof openAiContent === 'string' && openAiContent.trim()
          ? openAiContent.trim()
          : typeof ollamaContent === 'string' && ollamaContent.trim()
            ? ollamaContent.trim()
            : typeof anthropicContent === 'string' && anthropicContent.trim()
              ? anthropicContent.trim()
              : typeof openAiReasoning === 'string' && openAiReasoning.trim()
                ? openAiReasoning.trim()
                : '';
      if (resolved) {
        preview = resolved.slice(0, 120);
      }
    } catch {
      // 保留安全截断后的文本摘要
    }
    return { preview, modelEcho };
  }

  private resolveUpdatedEncryptedSecret(params: {
    authType: EditorAgentModelAuthType;
    rawApiKey: string | null | undefined;
    clearApiKey: boolean;
    previousSecret: StoredEncryptedSecret | null;
    previousBaseUrl: string;
    nextBaseUrl: string;
    requireWhenEnabled: boolean;
    label: string;
  }):
    | { ok: true; secret: StoredEncryptedSecret | null }
    | { ok: false; errorCode: string; errorMessage: string } {
    if (params.clearApiKey || params.authType === 'NONE') {
      return { ok: true, secret: null };
    }

    const rawTrimmed = typeof params.rawApiKey === 'string' ? params.rawApiKey.trim() : '';
    const isUnchangedMask = Boolean(
      rawTrimmed && params.previousSecret && rawTrimmed === params.previousSecret.masked,
    );

    if (rawTrimmed && !isUnchangedMask) {
      const sanitized = sanitizeRawApiKeyInput(rawTrimmed, params.authType);
      if (isLikelyMaskedApiKeyEcho(sanitized)) {
        return {
          ok: false,
          errorCode: 'AGENT_MODEL_API_KEY_MASKED',
          errorMessage: `检测到输入的${params.label} API Key 包含“****”脱敏掩码。数据中台列表仅展示脱敏掩码而非真实密钥，请填入完整原始 API Key。`,
        };
      }
      if (!sanitized) {
        return {
          ok: false,
          errorCode: 'AGENT_MODEL_API_KEY_REQUIRED',
          errorMessage: `${params.label}在 ${params.authType} 认证模式下 API Key 不能为空。`,
        };
      }
      return { ok: true, secret: this.encryptSecret(sanitized) };
    }

    if (params.previousSecret) {
      if (
        params.previousBaseUrl &&
        params.nextBaseUrl &&
        !isSameModelGatewayOrigin(params.previousBaseUrl, params.nextBaseUrl)
      ) {
        return {
          ok: false,
          errorCode: 'AGENT_MODEL_ORIGIN_CHANGED_KEY_REQUIRED',
          errorMessage: `修改${params.label}协议、主机或端口后，为防止已存凭据泄露，请重新输入完整的 API Key。`,
        };
      }
      return { ok: true, secret: params.previousSecret };
    }

    if (params.requireWhenEnabled) {
      return {
        ok: false,
        errorCode: 'AGENT_MODEL_API_KEY_REQUIRED',
        errorMessage: `${params.label}处于 ${params.authType} 认证模式时必须配置 API Key；若使用免认证内网模型，请切换为 NONE（内网免密网关）。`,
      };
    }

    return { ok: true, secret: null };
  }

  private handleSetDefaultProfile(
    existing: StoredModelConfigRecord,
    profileId?: string,
  ): EditorAgentModelConfigSaveResult {
    const targetId = profileId?.trim();
    const target = targetId ? existing.profiles.find((p) => p.id === targetId) : null;
    if (!target) {
      return {
        ok: false,
        errorCode: 'AGENT_MODEL_PROFILE_NOT_FOUND',
        errorMessage: '指定的模型网关配置不存在。',
        config: this.toSnapshot(existing),
      };
    }
    if (!target.enabled) {
      return {
        ok: false,
        errorCode: 'AGENT_MODEL_DISABLED_CANNOT_DEFAULT',
        errorMessage: '已禁用的模型网关不能设为默认，请先编辑启用该网关。',
        config: this.toSnapshot(existing),
      };
    }
    const nowIso = new Date().toISOString();
    const nextProfiles = existing.profiles.map((p) => ({
      ...p,
      isDefault: p.id === target.id,
      updatedAt: p.id === target.id ? nowIso : p.updatedAt,
    }));
    const nextRecord = this.syncTopLevelWithPrimary({
      ...existing,
      profiles: nextProfiles,
      updatedAt: nowIso,
    });
    this.recordPrimarySuccess();
    writeFileAtomically(this.configFilePath, `${JSON.stringify(nextRecord, null, 2)}\n`);
    return {
      ok: true,
      errorCode: null,
      errorMessage: null,
      config: this.toSnapshot(nextRecord),
    };
  }

  private handleDeleteProfile(
    existing: StoredModelConfigRecord,
    profileId?: string,
  ): EditorAgentModelConfigSaveResult {
    const targetId = profileId?.trim();
    if (!targetId || !existing.profiles.some((p) => p.id === targetId)) {
      return {
        ok: false,
        errorCode: 'AGENT_MODEL_PROFILE_NOT_FOUND',
        errorMessage: '待删除的模型网关配置不存在。',
        config: this.toSnapshot(existing),
      };
    }
    const nowIso = new Date().toISOString();
    const remaining = existing.profiles
      .filter((p) => p.id !== targetId)
      .map((p) => ({
        ...p,
        fallbackProfileId: p.fallbackProfileId === targetId ? null : p.fallbackProfileId,
      }));
    if (remaining.length > 0 && !remaining.some((p) => p.isDefault)) {
      const candidate = remaining.find((p) => p.enabled) ?? remaining[0];
      candidate.isDefault = true;
    }

    const baseRecord: StoredModelConfigRecord =
      remaining.length === 0
        ? {
            ...this.createEmptyRecord(),
            updatedAt: nowIso,
          }
        : this.syncTopLevelWithPrimary({
            ...existing,
            profiles: remaining,
            updatedAt: nowIso,
          });

    this.recordPrimarySuccess();
    writeFileAtomically(this.configFilePath, `${JSON.stringify(baseRecord, null, 2)}\n`);
    return {
      ok: true,
      errorCode: null,
      errorMessage: null,
      config: this.toSnapshot(baseRecord),
    };
  }

  private selectActivePrimaryProfile(
    record: StoredModelConfigRecord,
  ): StoredModelProfileRecord | null {
    if (record.profiles.length === 0) return null;
    return (
      record.profiles.find((p) => p.isDefault && p.enabled) ??
      record.profiles.find((p) => p.isDefault) ??
      record.profiles.find((p) => p.enabled) ??
      record.profiles[0]
    );
  }

  private resolveLinkedFallbackProfile(
    record: StoredModelConfigRecord,
    primary: StoredModelProfileRecord | null,
  ): StoredModelProfileRecord | null {
    const fbId = primary?.fallbackProfileId ?? record.fallbackProfileId;
    if (!fbId) return null;
    const found = record.profiles.find(
      (p) => p.id === fbId && p.id !== primary?.id && p.enabled,
    );
    return found ?? null;
  }

  private syncTopLevelWithPrimary(record: StoredModelConfigRecord): StoredModelConfigRecord {
    const primary = this.selectActivePrimaryProfile(record);
    if (!primary) {
      return record;
    }
    return {
      ...record,
      enabled: primary.enabled,
      providerName: primary.providerName,
      providerType: primary.providerType,
      baseUrl: primary.baseUrl,
      modelName: primary.modelName,
      authType: primary.authType,
      apiKeyHeaderName: primary.apiKeyHeaderName,
      encryptedApiKey: primary.encryptedApiKey,
      temperature: primary.temperature,
      maxContextTokens: primary.maxContextTokens,
      maxTokens: primary.maxTokens,
      connectTimeoutMs: primary.connectTimeoutMs,
      firstTokenTimeoutMs: primary.firstTokenTimeoutMs,
      idleTimeoutMs: primary.idleTimeoutMs,
      timeoutMs: primary.timeoutMs,
      supportsToolCalling: primary.supportsToolCalling,
      supportsStreaming: primary.supportsStreaming,
      supportsReasoning: primary.supportsReasoning,
      enableBuiltinKnowledge: primary.enableBuiltinKnowledge,
      visionModelName: primary.visionModelName,
      enableEmbeddings: primary.enableEmbeddings,
      embeddingModelName: primary.embeddingModelName,
      fallbackProfileId: primary.fallbackProfileId,
    };
  }

  private createEmptyRecord(): StoredModelConfigRecord {
    return {
      version: 1,
      enabled: false,
      providerName: 'OpenAI Compatible',
      providerType: 'OPENAI_COMPATIBLE',
      baseUrl: 'http://127.0.0.1:11434/v1',
      modelName: '',
      authType: 'NONE',
      apiKeyHeaderName: DEFAULT_API_KEY_HEADER_NAME,
      encryptedApiKey: null,
      temperature: 0.2,
      maxContextTokens: 32768,
      maxTokens: 4096,
      connectTimeoutMs: 5_000,
      firstTokenTimeoutMs: 30_000,
      idleTimeoutMs: 30_000,
      timeoutMs: 60_000,
      supportsToolCalling: true,
      supportsStreaming: true,
      supportsReasoning: true,
      enableBuiltinKnowledge: true,
      visionModelName: '',
      enableEmbeddings: false,
      embeddingModelName: '',
      fallbackProfileId: null,
      fallbackEnabled: false,
      fallbackBaseUrl: '',
      fallbackModelName: '',
      fallbackAuthType: 'NONE',
      fallbackApiKeyHeaderName: DEFAULT_API_KEY_HEADER_NAME,
      encryptedFallbackApiKey: null,
      profiles: [],
      updatedAt: null,
    };
  }

  private parseEncryptedSecret(raw: unknown): StoredEncryptedSecret | null {
    if (
      raw &&
      typeof raw === 'object' &&
      typeof (raw as StoredEncryptedSecret).ciphertextB64 === 'string'
    ) {
      return raw as StoredEncryptedSecret;
    }
    return null;
  }

  private parseProfileRecord(
    raw: Partial<StoredModelProfileRecord>,
    fallback: StoredModelConfigRecord,
    idx: number,
  ): StoredModelProfileRecord | null {
    if (!raw || typeof raw !== 'object') return null;
    const id =
      typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : `prof_migrated_${idx}`;
    const providerType = normalizeModelProviderType(raw.providerType);
    const headerCheck = normalizeApiKeyHeaderName(raw.apiKeyHeaderName, providerType);
    const firstTokenTimeoutMs = clampInt(raw.firstTokenTimeoutMs, 30_000, 2000, 300_000);
    const idleTimeoutMs = clampInt(raw.idleTimeoutMs, 30_000, 2000, 300_000);
    return {
      id,
      configCode: normalizeConfigCode(
        raw.configCode,
        `${raw.modelName || raw.providerName || 'gateway'}-${idx}`,
      ),
      providerName:
        typeof raw.providerName === 'string' && raw.providerName.trim()
          ? raw.providerName.trim()
          : fallback.providerName,
      providerType,
      baseUrl: typeof raw.baseUrl === 'string' ? raw.baseUrl : fallback.baseUrl,
      modelName: typeof raw.modelName === 'string' ? raw.modelName : '',
      authType: normalizeModelAuthType(raw.authType),
      apiKeyHeaderName: headerCheck.ok ? headerCheck.headerName : DEFAULT_API_KEY_HEADER_NAME,
      encryptedApiKey: this.parseEncryptedSecret(raw.encryptedApiKey),
      isDefault: Boolean(raw.isDefault),
      enabled: typeof raw.enabled === 'boolean' ? raw.enabled : true,
      fallbackProfileId:
        typeof raw.fallbackProfileId === 'string' && raw.fallbackProfileId.trim()
          ? raw.fallbackProfileId.trim()
          : null,
      supportsToolCalling:
        typeof raw.supportsToolCalling === 'boolean' ? raw.supportsToolCalling : true,
      supportsStreaming:
        typeof raw.supportsStreaming === 'boolean' ? raw.supportsStreaming : true,
      supportsReasoning:
        typeof raw.supportsReasoning === 'boolean' ? raw.supportsReasoning : true,
      enableEmbeddings: Boolean(raw.enableEmbeddings),
      embeddingModelName:
        typeof raw.embeddingModelName === 'string' ? raw.embeddingModelName : '',
      visionModelName: typeof raw.visionModelName === 'string' ? raw.visionModelName : '',
      maxContextTokens: clampInt(raw.maxContextTokens, 32768, 2048, 2_000_000),
      maxTokens: clampInt(raw.maxTokens, 4096, 128, 65536),
      temperature:
        typeof raw.temperature === 'number' && Number.isFinite(raw.temperature)
          ? raw.temperature
          : 0.2,
      connectTimeoutMs: clampInt(raw.connectTimeoutMs, 5_000, 1000, 60_000),
      firstTokenTimeoutMs,
      idleTimeoutMs,
      timeoutMs: clampInt(
        raw.timeoutMs,
        Math.max(firstTokenTimeoutMs, idleTimeoutMs),
        5_000,
        300_000,
      ),
      enableBuiltinKnowledge:
        typeof raw.enableBuiltinKnowledge === 'boolean' ? raw.enableBuiltinKnowledge : true,
      updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : null,
    };
  }

  private readRecordOrDefault(): StoredModelConfigRecord {
    const fallback = this.createEmptyRecord();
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

      const providerType = normalizeModelProviderType(parsed.providerType);
      const headerCheck = normalizeApiKeyHeaderName(parsed.apiKeyHeaderName, providerType);
      const fbHeaderCheck = normalizeApiKeyHeaderName(
        parsed.fallbackApiKeyHeaderName,
        'OPENAI_COMPATIBLE',
      );
      const firstTokenTimeoutMs = clampInt(parsed.firstTokenTimeoutMs, 30_000, 2000, 300_000);
      const idleTimeoutMs = clampInt(parsed.idleTimeoutMs, 30_000, 2000, 300_000);
      const encryptedApiKey = this.parseEncryptedSecret(parsed.encryptedApiKey);

      const profiles: StoredModelProfileRecord[] = [];
      if (Array.isArray(parsed.profiles)) {
        parsed.profiles.forEach((rawProf, idx) => {
          const item = this.parseProfileRecord(rawProf, fallback, idx);
          if (item) profiles.push(item);
        });
      }

      // 旧版 v1 单网关配置文件无 profiles 字段时自动无损升级为默认 profile
      const hasLegacyConfiguredData = Boolean(
        parsed.updatedAt ||
          (typeof parsed.modelName === 'string' && parsed.modelName.trim()) ||
          encryptedApiKey,
      );
      if (profiles.length === 0 && hasLegacyConfiguredData) {
        profiles.push({
          id: 'prof_default',
          configCode: 'default-gateway',
          providerName:
            typeof parsed.providerName === 'string' && parsed.providerName.trim()
              ? parsed.providerName.trim()
              : fallback.providerName,
          providerType,
          baseUrl: typeof parsed.baseUrl === 'string' ? parsed.baseUrl : fallback.baseUrl,
          modelName: typeof parsed.modelName === 'string' ? parsed.modelName : '',
          authType: normalizeModelAuthType(parsed.authType),
          apiKeyHeaderName: headerCheck.ok ? headerCheck.headerName : DEFAULT_API_KEY_HEADER_NAME,
          encryptedApiKey,
          isDefault: true,
          enabled: Boolean(parsed.enabled),
          fallbackProfileId: null,
          supportsToolCalling:
            typeof parsed.supportsToolCalling === 'boolean' ? parsed.supportsToolCalling : true,
          supportsStreaming:
            typeof parsed.supportsStreaming === 'boolean' ? parsed.supportsStreaming : true,
          supportsReasoning:
            typeof parsed.supportsReasoning === 'boolean' ? parsed.supportsReasoning : true,
          enableEmbeddings: Boolean(parsed.enableEmbeddings),
          embeddingModelName:
            typeof parsed.embeddingModelName === 'string' ? parsed.embeddingModelName : '',
          visionModelName:
            typeof parsed.visionModelName === 'string' ? parsed.visionModelName : '',
          maxContextTokens: clampInt(parsed.maxContextTokens, 32768, 2048, 2_000_000),
          maxTokens: clampInt(parsed.maxTokens, fallback.maxTokens, 128, 65536),
          temperature:
            typeof parsed.temperature === 'number' && Number.isFinite(parsed.temperature)
              ? parsed.temperature
              : fallback.temperature,
          connectTimeoutMs: clampInt(parsed.connectTimeoutMs, 5_000, 1000, 60_000),
          firstTokenTimeoutMs,
          idleTimeoutMs,
          timeoutMs: clampInt(parsed.timeoutMs, fallback.timeoutMs, 5_000, 300_000),
          enableBuiltinKnowledge:
            typeof parsed.enableBuiltinKnowledge === 'boolean'
              ? parsed.enableBuiltinKnowledge
              : true,
          updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : null,
        });
      }

      const record: StoredModelConfigRecord = {
        version: 1,
        enabled: Boolean(parsed.enabled),
        providerName:
          typeof parsed.providerName === 'string' && parsed.providerName.trim()
            ? parsed.providerName.trim()
            : fallback.providerName,
        providerType,
        baseUrl: typeof parsed.baseUrl === 'string' ? parsed.baseUrl : fallback.baseUrl,
        modelName: typeof parsed.modelName === 'string' ? parsed.modelName : fallback.modelName,
        authType: normalizeModelAuthType(parsed.authType),
        apiKeyHeaderName: headerCheck.ok ? headerCheck.headerName : DEFAULT_API_KEY_HEADER_NAME,
        encryptedApiKey,
        temperature:
          typeof parsed.temperature === 'number' && Number.isFinite(parsed.temperature)
            ? parsed.temperature
            : fallback.temperature,
        maxContextTokens: clampInt(parsed.maxContextTokens, 32768, 2048, 2_000_000),
        maxTokens: clampInt(parsed.maxTokens, fallback.maxTokens, 128, 65536),
        connectTimeoutMs: clampInt(parsed.connectTimeoutMs, 5_000, 1000, 60_000),
        firstTokenTimeoutMs,
        idleTimeoutMs,
        timeoutMs: clampInt(parsed.timeoutMs, fallback.timeoutMs, 5_000, 300_000),
        supportsToolCalling:
          typeof parsed.supportsToolCalling === 'boolean' ? parsed.supportsToolCalling : true,
        supportsStreaming:
          typeof parsed.supportsStreaming === 'boolean' ? parsed.supportsStreaming : true,
        supportsReasoning:
          typeof parsed.supportsReasoning === 'boolean' ? parsed.supportsReasoning : true,
        enableBuiltinKnowledge:
          typeof parsed.enableBuiltinKnowledge === 'boolean'
            ? parsed.enableBuiltinKnowledge
            : true,
        visionModelName:
          typeof parsed.visionModelName === 'string' ? parsed.visionModelName : '',
        enableEmbeddings: Boolean(parsed.enableEmbeddings),
        embeddingModelName:
          typeof parsed.embeddingModelName === 'string' ? parsed.embeddingModelName : '',
        fallbackProfileId:
          typeof parsed.fallbackProfileId === 'string' && parsed.fallbackProfileId.trim()
            ? parsed.fallbackProfileId.trim()
            : null,
        fallbackEnabled: Boolean(parsed.fallbackEnabled),
        fallbackBaseUrl:
          typeof parsed.fallbackBaseUrl === 'string' ? parsed.fallbackBaseUrl : '',
        fallbackModelName:
          typeof parsed.fallbackModelName === 'string' ? parsed.fallbackModelName : '',
        fallbackAuthType: normalizeModelAuthType(parsed.fallbackAuthType),
        fallbackApiKeyHeaderName: fbHeaderCheck.ok
          ? fbHeaderCheck.headerName
          : DEFAULT_API_KEY_HEADER_NAME,
        encryptedFallbackApiKey: this.parseEncryptedSecret(parsed.encryptedFallbackApiKey),
        profiles,
        updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : null,
      };
      return this.syncTopLevelWithPrimary(record);
    } catch {
      return fallback;
    }
  }

  private toProfileSnapshot(profile: StoredModelProfileRecord): EditorAgentModelProfileSnapshot {
    return {
      id: profile.id,
      configCode: profile.configCode,
      providerName: profile.providerName,
      providerType: profile.providerType,
      baseUrl: profile.baseUrl,
      modelName: profile.modelName,
      authType: profile.authType,
      apiKeyHeaderName: profile.apiKeyHeaderName,
      hasApiKey: Boolean(profile.encryptedApiKey),
      apiKeyMasked: profile.encryptedApiKey ? profile.encryptedApiKey.masked : null,
      isDefault: profile.isDefault,
      enabled: profile.enabled,
      fallbackProfileId: profile.fallbackProfileId,
      supportsToolCalling: profile.supportsToolCalling,
      supportsStreaming: profile.supportsStreaming,
      supportsReasoning: profile.supportsReasoning,
      enableEmbeddings: profile.enableEmbeddings,
      embeddingModelName: profile.embeddingModelName,
      visionModelName: profile.visionModelName,
      maxContextTokens: profile.maxContextTokens,
      maxTokens: profile.maxTokens,
      temperature: profile.temperature,
      connectTimeoutMs: profile.connectTimeoutMs,
      firstTokenTimeoutMs: profile.firstTokenTimeoutMs,
      idleTimeoutMs: profile.idleTimeoutMs,
      timeoutMs: profile.timeoutMs,
      enableBuiltinKnowledge: profile.enableBuiltinKnowledge,
      updatedAt: profile.updatedAt,
    };
  }

  private toSnapshot(record: StoredModelConfigRecord): EditorAgentModelConfigSnapshot {
    const primary = this.selectActivePrimaryProfile(record);
    const linkedFallback = this.resolveLinkedFallbackProfile(record, primary);

    return {
      activeProfileId: primary?.id ?? null,
      configCode: primary?.configCode ?? 'default-gateway',
      enabled: primary ? primary.enabled : record.enabled,
      providerName: primary ? primary.providerName : record.providerName,
      providerType: primary ? primary.providerType : record.providerType,
      baseUrl: primary ? primary.baseUrl : record.baseUrl,
      modelName: primary ? primary.modelName : record.modelName,
      authType: primary ? primary.authType : record.authType,
      apiKeyHeaderName: primary ? primary.apiKeyHeaderName : record.apiKeyHeaderName,
      hasApiKey: primary ? Boolean(primary.encryptedApiKey) : Boolean(record.encryptedApiKey),
      apiKeyMasked: primary
        ? primary.encryptedApiKey?.masked ?? null
        : record.encryptedApiKey?.masked ?? null,
      temperature: primary ? primary.temperature : record.temperature,
      maxContextTokens: primary ? primary.maxContextTokens : record.maxContextTokens,
      maxTokens: primary ? primary.maxTokens : record.maxTokens,
      connectTimeoutMs: primary ? primary.connectTimeoutMs : record.connectTimeoutMs,
      firstTokenTimeoutMs: primary ? primary.firstTokenTimeoutMs : record.firstTokenTimeoutMs,
      idleTimeoutMs: primary ? primary.idleTimeoutMs : record.idleTimeoutMs,
      timeoutMs: primary ? primary.timeoutMs : record.timeoutMs,
      supportsToolCalling: primary ? primary.supportsToolCalling : record.supportsToolCalling,
      supportsStreaming: primary ? primary.supportsStreaming : record.supportsStreaming,
      supportsReasoning: primary ? primary.supportsReasoning : record.supportsReasoning,
      enableBuiltinKnowledge: primary
        ? primary.enableBuiltinKnowledge
        : record.enableBuiltinKnowledge,
      visionModelName: primary ? primary.visionModelName : record.visionModelName,
      enableEmbeddings: primary ? primary.enableEmbeddings : record.enableEmbeddings,
      embeddingModelName: primary ? primary.embeddingModelName : record.embeddingModelName,
      fallbackProfileId: primary ? primary.fallbackProfileId : record.fallbackProfileId,
      fallbackEnabled: linkedFallback ? true : record.fallbackEnabled,
      fallbackBaseUrl: linkedFallback ? linkedFallback.baseUrl : record.fallbackBaseUrl,
      fallbackModelName: linkedFallback ? linkedFallback.modelName : record.fallbackModelName,
      fallbackAuthType: linkedFallback ? linkedFallback.authType : record.fallbackAuthType,
      fallbackApiKeyHeaderName: linkedFallback
        ? linkedFallback.apiKeyHeaderName
        : record.fallbackApiKeyHeaderName,
      hasFallbackApiKey: linkedFallback
        ? Boolean(linkedFallback.encryptedApiKey)
        : Boolean(record.encryptedFallbackApiKey),
      fallbackApiKeyMasked: linkedFallback
        ? linkedFallback.encryptedApiKey?.masked ?? null
        : record.encryptedFallbackApiKey?.masked ?? null,
      profiles: record.profiles.map((p) => this.toProfileSnapshot(p)),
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
