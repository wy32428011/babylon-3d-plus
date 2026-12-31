import { createHash, createPublicKey, verify, type KeyObject } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  EDITOR_AGENT_LICENSE_PRODUCT_CODE,
  EDITOR_AGENT_LICENSE_SCHEMA_VERSION,
  EDITOR_AGENT_LICENSE_TOKEN_PREFIX,
  isValidEditorAgentMachineCode,
  validateEditorAgentLicenseKeyFormat,
  type EditorAgentLicenseBindingMode,
  type EditorAgentLicenseErrorCode,
  type EditorAgentPublicKeySource,
} from '../shared/editorAgent.ts';

const ED25519_SIGNATURE_BYTES = 64;
const ED25519_RAW_PUBLIC_KEY_BYTES = 32;
const ED25519_SPKI_DER_BYTES = 44;
const ED25519_SPKI_PREFIX = Buffer.from([
  0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00,
]);

const ISO_8601_WITH_ZONE_REGEX =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:\d{2})$/;
const BASE64URL_NO_PAD_REGEX = /^[A-Za-z0-9_-]+$/;
export const AGENT_PUBLIC_KEY_FILENAME = 'editor-agent-license-public.key';

const strictUtf8Decoder = new TextDecoder('utf-8', { fatal: true });

export interface ParsedEditorAgentLicensePayload {
  schemaVersion: 2;
  productCode: string;
  licenseId: string;
  customerName: string;
  edition: string;
  features: string[];
  quotas: Record<string, number> | null;
  machineBindingMode: EditorAgentLicenseBindingMode;
  machineCode: string | null;
  machineCodes: string[];
  issuedAt: string;
  issuedAtMs: number;
  notBefore: string;
  notBeforeMs: number;
  expiresAt: string | null;
  expiresAtMs: number | null;
  remark: string | null;
}

export type EditorAgentLicenseVerificationResult =
  | {
      valid: true;
      errorCode: null;
      errorMessage: null;
      normalizedLicenseKey: string;
      payload: ParsedEditorAgentLicensePayload;
    }
  | {
      valid: false;
      errorCode: EditorAgentLicenseErrorCode;
      errorMessage: string;
      normalizedLicenseKey: null;
      payload: null;
    };

export interface AgentLicenseVerifierOptions {
  publicKey?: KeyObject | string;
  publicKeyPath?: string;
  envPublicKeyPath?: string | null;
  installDir?: string | null;
  userDataDir?: string | null;
  expectedProductCode?: string;
}

/** 默认内置智能体公钥文件路径（编译后位于 dist-electron/editor-agent/）。 */
export function resolveBundledAgentPublicKeyPath(): string {
  return path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    AGENT_PUBLIC_KEY_FILENAME,
  );
}

/** 解析 Ed25519 公钥（兼容带注释 .key、PEM PUBLIC KEY 或 44 字节 X.509 SPKI Base64）。 */
export function parseAgentEd25519PublicKey(rawContent: string): KeyObject {
  const trimmed = rawContent.trim();
  if (!trimmed) {
    throw new Error('智能体 Ed25519 授权公钥内容不能为空。');
  }

  let keyObject: KeyObject;
  if (trimmed.includes('-----BEGIN')) {
    try {
      keyObject = createPublicKey(trimmed);
    } catch (error) {
      throw new Error('解析 PEM 格式智能体 Ed25519 公钥失败。', { cause: error });
    }
  } else {
    const base64Lines: string[] = [];
    for (const line of trimmed.split(/\r?\n/)) {
      const clean = line.trim();
      if (!clean || clean.startsWith('#') || clean.startsWith('-----')) continue;
      base64Lines.push(clean);
    }
    const base64Body = base64Lines.join('');
    if (!base64Body) {
      throw new Error('未在智能体授权公钥文件中找到有效的 Base64 数据。');
    }
    const rawBytes = Buffer.from(base64Body, 'base64');
    const derBytes =
      rawBytes.length === ED25519_RAW_PUBLIC_KEY_BYTES
        ? Buffer.concat([ED25519_SPKI_PREFIX, rawBytes])
        : rawBytes;
    if (derBytes.length !== ED25519_SPKI_DER_BYTES) {
      throw new Error(
        `智能体 Ed25519 X.509 SPKI DER 长度非法（期望 ${ED25519_SPKI_DER_BYTES} 字节，实际 ${derBytes.length} 字节）。`,
      );
    }
    try {
      keyObject = createPublicKey({ key: derBytes, format: 'der', type: 'spki' });
    } catch (error) {
      throw new Error('解析 X.509 SPKI 智能体 Ed25519 公钥失败。', { cause: error });
    }
  }

  if (keyObject.asymmetricKeyType !== 'ed25519') {
    throw new Error(
      `提供的智能体授权公钥不是 Ed25519 算法（实际：${keyObject.asymmetricKeyType ?? 'unknown'}）。`,
    );
  }
  return keyObject;
}

/** 计算与 License Studio 一致的公钥指纹：sha256:<前16位小写hex>。 */
export function computeAgentPublicKeyFingerprint(publicKey: KeyObject): string {
  const spkiDer = publicKey.export({ type: 'spki', format: 'der' });
  const digestHex = createHash('sha256').update(spkiDer).digest('hex');
  return `sha256:${digestHex.slice(0, 16)}`;
}

function isReadableFile(candidatePath: string | null | undefined): candidatePath is string {
  if (!candidatePath || !candidatePath.trim()) return false;
  try {
    return existsSync(candidatePath) && statSync(candidatePath).isFile();
  } catch {
    return false;
  }
}

/**
 * 解析智能体验签公钥：
 * 支持运维放置自建 License Studio 导出的外部公钥文件（仅替换验签公钥，零私钥、零免验签后门）。
 */
export function resolveAgentPublicKey(options: AgentLicenseVerifierOptions = {}): {
  publicKey: KeyObject;
  source: EditorAgentPublicKeySource;
} {
  if (options.publicKey) {
    const keyObj =
      typeof options.publicKey === 'string'
        ? parseAgentEd25519PublicKey(options.publicKey)
        : options.publicKey;
    if (keyObj.asymmetricKeyType !== 'ed25519') {
      throw new Error('构造 AgentLicenseVerifier 必须提供 Ed25519 公钥。');
    }
    return { publicKey: keyObj, source: 'BUILTIN' };
  }

  if (options.publicKeyPath) {
    const content = readFileSync(options.publicKeyPath, 'utf8');
    return {
      publicKey: parseAgentEd25519PublicKey(content),
      source: 'OVERRIDE_FILE',
    };
  }

  const envKeyPath =
    options.envPublicKeyPath !== undefined
      ? options.envPublicKeyPath
      : process.env.TWIN_EDITOR_AGENT_PUBLIC_KEY_PATH?.trim() || null;

  const overrideCandidates: Array<string | null> = [
    envKeyPath ? path.resolve(envKeyPath) : null,
    options.installDir ? path.join(path.resolve(options.installDir), AGENT_PUBLIC_KEY_FILENAME) : null,
    options.userDataDir ? path.join(path.resolve(options.userDataDir), AGENT_PUBLIC_KEY_FILENAME) : null,
    options.userDataDir
      ? path.join(path.resolve(options.userDataDir), 'editor-agent', AGENT_PUBLIC_KEY_FILENAME)
      : null,
  ];

  for (const candidate of overrideCandidates) {
    if (isReadableFile(candidate)) {
      const content = readFileSync(candidate, 'utf8');
      return {
        publicKey: parseAgentEd25519PublicKey(content),
        source: 'OVERRIDE_FILE',
      };
    }
  }

  const bundledPath = resolveBundledAgentPublicKeyPath();
  const bundledContent = readFileSync(bundledPath, 'utf8');
  return {
    publicKey: parseAgentEd25519PublicKey(bundledContent),
    source: 'BUILTIN',
  };
}

function decodeStrictBase64UrlNoPad(segment: string): Buffer | null {
  if (!segment || !BASE64URL_NO_PAD_REGEX.test(segment) || segment.length % 4 === 1) {
    return null;
  }
  const bytes = Buffer.from(segment, 'base64url');
  if (bytes.toString('base64url') !== segment) {
    return null;
  }
  return bytes;
}

function parseStrictIsoTimestamp(value: unknown): { iso: string; ms: number } | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  const match = ISO_8601_WITH_ZONE_REGEX.exec(trimmed);
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);

  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) {
    return null;
  }
  const calendarCheck = new Date(Date.UTC(year, month - 1, day));
  if (
    calendarCheck.getUTCFullYear() !== year ||
    calendarCheck.getUTCMonth() !== month - 1 ||
    calendarCheck.getUTCDate() !== day
  ) {
    return null;
  }

  const ms = Date.parse(trimmed);
  if (!Number.isFinite(ms)) return null;
  return { iso: new Date(ms).toISOString(), ms };
}

function readRequiredString(
  record: Record<string, unknown>,
  field: string,
  maxLength: number,
): string | null {
  const value = record[field];
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > maxLength) return null;
  return trimmed;
}

function invalidResult(
  errorCode: EditorAgentLicenseErrorCode,
  errorMessage: string,
): EditorAgentLicenseVerificationResult {
  return {
    valid: false,
    errorCode,
    errorMessage,
    normalizedLicenseKey: null,
    payload: null,
  };
}

/**
 * 数字孪生 3D 编辑器智能体（zending-3d-editor-agent）独立离线 Ed25519 数字签名验签器。
 * 严格隔离 productCode === 'zending-3d-editor-agent'，拒绝基础版 zending-3d-editor 授权串用。
 */
export class AgentLicenseVerifier {
  private readonly publicKey: KeyObject;
  private readonly publicKeyFingerprint: string;
  private readonly publicKeySource: EditorAgentPublicKeySource;
  private readonly expectedProductCode: string;

  constructor(options: AgentLicenseVerifierOptions = {}) {
    const resolved = resolveAgentPublicKey(options);
    this.publicKey = resolved.publicKey;
    this.publicKeySource = resolved.source;
    this.publicKeyFingerprint = computeAgentPublicKeyFingerprint(this.publicKey);
    this.expectedProductCode = options.expectedProductCode ?? EDITOR_AGENT_LICENSE_PRODUCT_CODE;
  }

  getPublicKeyFingerprint(): string {
    return this.publicKeyFingerprint;
  }

  getPublicKeySource(): EditorAgentPublicKeySource {
    return this.publicKeySource;
  }

  getExpectedProductCode(): string {
    return this.expectedProductCode;
  }

  verify(rawLicenseKey: string): EditorAgentLicenseVerificationResult {
    const formatCheck = validateEditorAgentLicenseKeyFormat(rawLicenseKey);
    if (!formatCheck.valid) {
      return invalidResult(
        formatCheck.errorCode ?? 'EDITOR_AGENT_LICENSE_INVALID',
        formatCheck.errorMessage ?? '智能体授权码格式非法。',
      );
    }

    const normalized = formatCheck.normalizedKey;
    const parts = normalized.split('.');
    const payloadB64 = parts[1];
    const sigB64 = parts[2];

    const payloadBytes = decodeStrictBase64UrlNoPad(payloadB64);
    const sigBytes = decodeStrictBase64UrlNoPad(sigB64);
    if (!payloadBytes || !sigBytes) {
      return invalidResult('EDITOR_AGENT_LICENSE_INVALID', '智能体授权码 Base64URL 编码非法。');
    }
    if (sigBytes.length !== ED25519_SIGNATURE_BYTES) {
      return invalidResult('EDITOR_AGENT_LICENSE_INVALID', 'Ed25519 数字签名长度非法。');
    }

    const signingInput = Buffer.from(
      `${EDITOR_AGENT_LICENSE_TOKEN_PREFIX}.${payloadB64}`,
      'ascii',
    );
    let signatureVerified: boolean;
    try {
      signatureVerified = verify(null, signingInput, this.publicKey, sigBytes);
    } catch {
      signatureVerified = false;
    }
    if (!signatureVerified) {
      return invalidResult(
        'EDITOR_AGENT_LICENSE_INVALID',
        `智能体授权码数字签名校验失败，请确认授权码由匹配的智能体产品公钥（${this.publicKeyFingerprint}）签发。`,
      );
    }

    if (payloadBytes.includes(0)) {
      return invalidResult('EDITOR_AGENT_LICENSE_INVALID', '智能体授权载荷包含非法空字节。');
    }

    let payloadJsonText: string;
    try {
      payloadJsonText = strictUtf8Decoder.decode(payloadBytes);
    } catch {
      return invalidResult('EDITOR_AGENT_LICENSE_INVALID', '智能体授权载荷不是合法 UTF-8 文本。');
    }

    return this.parseAndValidatePayload(normalized, payloadJsonText);
  }

  private parseAndValidatePayload(
    normalizedLicenseKey: string,
    payloadJsonText: string,
  ): EditorAgentLicenseVerificationResult {
    let parsed: unknown;
    try {
      parsed = JSON.parse(payloadJsonText);
    } catch {
      return invalidResult('EDITOR_AGENT_LICENSE_INVALID', '智能体授权载荷 JSON 解析失败。');
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return invalidResult('EDITOR_AGENT_LICENSE_INVALID', '智能体授权载荷必须为 JSON 对象。');
    }
    const root = parsed as Record<string, unknown>;

    if (
      typeof root.schemaVersion !== 'number' ||
      !Number.isInteger(root.schemaVersion) ||
      root.schemaVersion !== EDITOR_AGENT_LICENSE_SCHEMA_VERSION
    ) {
      return invalidResult(
        'EDITOR_AGENT_LICENSE_INVALID',
        `不支持的授权协议版本 schemaVersion，仅接受 ${EDITOR_AGENT_LICENSE_SCHEMA_VERSION}。`,
      );
    }

    const productCode = readRequiredString(root, 'productCode', 64);
    if (!productCode) {
      return invalidResult(
        'EDITOR_AGENT_LICENSE_PRODUCT_MISMATCH',
        '智能体授权载荷缺少合法 productCode。',
      );
    }
    if (productCode !== this.expectedProductCode) {
      return invalidResult(
        'EDITOR_AGENT_LICENSE_PRODUCT_MISMATCH',
        `授权产品编码不匹配：智能体模块要求 ${this.expectedProductCode}，当前授权码属于 ${productCode}（基础编辑器授权不可用于解锁智能体）。`,
      );
    }

    const licenseId = readRequiredString(root, 'licenseId', 64);
    if (!licenseId) {
      return invalidResult(
        'EDITOR_AGENT_LICENSE_INVALID',
        '智能体授权载荷缺少合法 licenseId（1~64 字符）。',
      );
    }

    const customerName = readRequiredString(root, 'customerName', 128);
    if (!customerName) {
      return invalidResult(
        'EDITOR_AGENT_LICENSE_INVALID',
        '智能体授权载荷缺少合法 customerName（1~128 字符）。',
      );
    }

    const edition = readRequiredString(root, 'edition', 32);
    if (!edition) {
      return invalidResult(
        'EDITOR_AGENT_LICENSE_INVALID',
        '智能体授权载荷缺少合法 edition（1~32 字符）。',
      );
    }

    if (!Array.isArray(root.features) || root.features.length === 0) {
      return invalidResult(
        'EDITOR_AGENT_LICENSE_INVALID',
        '智能体授权载荷 features 必须为非空字符串数组。',
      );
    }
    const featureSet = new Set<string>();
    for (const item of root.features) {
      if (typeof item !== 'string') {
        return invalidResult('EDITOR_AGENT_LICENSE_INVALID', '授权载荷 features 包含非字符串项。');
      }
      const feature = item.trim();
      if (feature.length === 0 || feature.length > 64) {
        return invalidResult('EDITOR_AGENT_LICENSE_INVALID', '授权载荷 features 包含非法功能标识。');
      }
      featureSet.add(feature);
    }
    const features = [...featureSet];

    let quotas: Record<string, number> | null = null;
    if (root.quotas !== undefined && root.quotas !== null) {
      if (typeof root.quotas !== 'object' || Array.isArray(root.quotas)) {
        return invalidResult('EDITOR_AGENT_LICENSE_INVALID', '授权载荷 quotas 格式非法。');
      }
      const normalizedQuotas: Record<string, number> = {};
      for (const [key, value] of Object.entries(root.quotas as Record<string, unknown>)) {
        const cleanKey = key.trim();
        if (!cleanKey || typeof value !== 'number' || !Number.isFinite(value)) {
          return invalidResult('EDITOR_AGENT_LICENSE_INVALID', '授权载荷 quotas 包含非法配额项。');
        }
        normalizedQuotas[cleanKey] = value;
      }
      quotas = Object.keys(normalizedQuotas).length > 0 ? normalizedQuotas : null;
    }

    const bindingModeRaw = readRequiredString(root, 'machineBindingMode', 16);
    if (bindingModeRaw !== 'BOUND' && bindingModeRaw !== 'UNBOUND') {
      return invalidResult(
        'EDITOR_AGENT_LICENSE_INVALID',
        '授权载荷 machineBindingMode 仅支持 BOUND 或 UNBOUND。',
      );
    }
    const machineBindingMode: EditorAgentLicenseBindingMode = bindingModeRaw;

    if (
      root.machineCode !== undefined &&
      root.machineCode !== null &&
      typeof root.machineCode !== 'string'
    ) {
      return invalidResult('EDITOR_AGENT_LICENSE_INVALID', '授权载荷 machineCode 类型非法。');
    }
    if (
      root.machineCodes !== undefined &&
      root.machineCodes !== null &&
      !Array.isArray(root.machineCodes)
    ) {
      return invalidResult('EDITOR_AGENT_LICENSE_INVALID', '授权载荷 machineCodes 类型非法。');
    }

    let boundMachineCode: string | null = null;
    const boundMachineCodes: string[] = [];
    if (machineBindingMode === 'BOUND') {
      const seenCodes = new Set<string>();
      const pushCode = (candidate: unknown): boolean => {
        if (typeof candidate !== 'string') return false;
        const clean = candidate.trim();
        if (!clean) return true;
        if (!isValidEditorAgentMachineCode(clean)) return false;
        if (!seenCodes.has(clean)) {
          seenCodes.add(clean);
          boundMachineCodes.push(clean);
        }
        return true;
      };

      if (typeof root.machineCode === 'string' && root.machineCode.trim().length > 0) {
        if (!pushCode(root.machineCode)) {
          return invalidResult(
            'EDITOR_AGENT_LICENSE_INVALID',
            'BOUND 模式下 machineCode 格式必须为 CDP-MC-V1-<16位大写HEX>。',
          );
        }
      }
      if (Array.isArray(root.machineCodes)) {
        for (const entry of root.machineCodes) {
          if (typeof entry !== 'string' || !pushCode(entry)) {
            return invalidResult(
              'EDITOR_AGENT_LICENSE_INVALID',
              'BOUND 模式下 machineCodes 必须全为合法的 CDP-MC-V1-<16位大写HEX>。',
            );
          }
        }
      }
      if (boundMachineCodes.length === 0) {
        return invalidResult(
          'EDITOR_AGENT_LICENSE_INVALID',
          'BOUND 模式下必须填写至少一个合法的绑定机器码。',
        );
      }
      boundMachineCode = boundMachineCodes[0];
    }

    const issuedAt = parseStrictIsoTimestamp(root.issuedAt);
    if (!issuedAt) {
      return invalidResult(
        'EDITOR_AGENT_LICENSE_INVALID',
        '授权载荷 issuedAt 必须为合法 ISO-8601 UTC 时间。',
      );
    }

    const notBefore = parseStrictIsoTimestamp(root.notBefore);
    if (!notBefore) {
      return invalidResult(
        'EDITOR_AGENT_LICENSE_INVALID',
        '授权载荷 notBefore 必须为合法 ISO-8601 UTC 时间。',
      );
    }

    let expiresAtIso: string | null = null;
    let expiresAtMs: number | null = null;
    if (root.expiresAt !== undefined && root.expiresAt !== null) {
      if (typeof root.expiresAt !== 'string') {
        return invalidResult('EDITOR_AGENT_LICENSE_INVALID', '授权载荷 expiresAt 格式非法。');
      }
      const trimmedExpires = root.expiresAt.trim();
      if (trimmedExpires.length > 0) {
        const parsedExpires = parseStrictIsoTimestamp(trimmedExpires);
        if (!parsedExpires) {
          return invalidResult(
            'EDITOR_AGENT_LICENSE_INVALID',
            '授权载荷 expiresAt 必须为合法 ISO-8601 UTC 时间或 null。',
          );
        }
        if (parsedExpires.ms < notBefore.ms) {
          return invalidResult(
            'EDITOR_AGENT_LICENSE_INVALID',
            '授权载荷 expiresAt 不能早于 notBefore。',
          );
        }
        expiresAtIso = parsedExpires.iso;
        expiresAtMs = parsedExpires.ms;
      }
    }

    let remark: string | null = null;
    if (root.remark !== undefined && root.remark !== null) {
      if (typeof root.remark !== 'string') {
        return invalidResult('EDITOR_AGENT_LICENSE_INVALID', '授权载荷 remark 必须为字符串或 null。');
      }
      const trimmedRemark = root.remark.trim();
      if (trimmedRemark.length > 256) {
        return invalidResult(
          'EDITOR_AGENT_LICENSE_INVALID',
          '授权载荷 remark 长度不能超过 256 字符。',
        );
      }
      remark = trimmedRemark.length > 0 ? trimmedRemark : null;
    }

    return {
      valid: true,
      errorCode: null,
      errorMessage: null,
      normalizedLicenseKey,
      payload: {
        schemaVersion: EDITOR_AGENT_LICENSE_SCHEMA_VERSION,
        productCode,
        licenseId,
        customerName,
        edition,
        features,
        quotas,
        machineBindingMode,
        machineCode: boundMachineCode,
        machineCodes: boundMachineCodes,
        issuedAt: issuedAt.iso,
        issuedAtMs: issuedAt.ms,
        notBefore: notBefore.iso,
        notBeforeMs: notBefore.ms,
        expiresAt: expiresAtIso,
        expiresAtMs,
        remark,
      },
    };
  }
}
