export const EDITOR_LICENSE_PRODUCT_CODE = 'zending-3d-editor';
export const EDITOR_LICENSE_TOKEN_PREFIX = 'CDP-LIC-V2';
export const EDITOR_LICENSE_SCHEMA_VERSION = 2;
export const EDITOR_LICENSE_MACHINE_CODE_PREFIX = 'CDP-MC-V1-';
export const EDITOR_LICENSE_MACHINE_CODE_REGEX = /^CDP-MC-V1-[0-9A-F]{16}$/;
export const EDITOR_LICENSE_MAX_BYTES = 64 * 1024;
export const EDITOR_LICENSE_ALLOWED_EXTENSIONS = ['.lic', '.txt'] as const;
export const EDITOR_LICENSE_EXPIRING_SOON_DAYS = 30;
export const EDITOR_LICENSE_EXPIRING_SOON_MS =
  EDITOR_LICENSE_EXPIRING_SOON_DAYS * 24 * 60 * 60 * 1000;
export const EDITOR_LICENSE_CLOCK_ROLLBACK_TOLERANCE_MS = 24 * 60 * 60 * 1000;
export const EDITOR_LICENSE_FEATURE_FULL = 'editor.full';

export const EDITOR_LICENSE_EDITIONS = ['EDITOR_STANDARD', 'EDITOR_PRO', 'CUSTOM'] as const;
export type EditorLicenseEdition = (typeof EDITOR_LICENSE_EDITIONS)[number];

export const EDITOR_LICENSE_BINDING_MODES = ['BOUND', 'UNBOUND'] as const;
export type EditorLicenseBindingMode = (typeof EDITOR_LICENSE_BINDING_MODES)[number];

export type EditorLicenseStatus =
  | 'UNLICENSED'
  | 'ACTIVE'
  | 'EXPIRING_SOON'
  | 'EXPIRED'
  | 'NOT_YET_VALID'
  | 'MACHINE_MISMATCH'
  | 'CLOCK_ROLLBACK'
  | 'INVALID_SIGNATURE';

export type EditorLicenseSource = 'NONE' | 'LOCAL_STORE' | 'ENV_FILE' | 'INSTALL_DIR_FILE';

export type EditorLicenseErrorCode =
  | 'EDITOR_LICENSE_REQUIRED'
  | 'EDITOR_LICENSE_INVALID'
  | 'EDITOR_LICENSE_EXPIRED'
  | 'EDITOR_LICENSE_NOT_YET_VALID'
  | 'EDITOR_LICENSE_MACHINE_MISMATCH'
  | 'EDITOR_LICENSE_CLOCK_ROLLBACK'
  | 'EDITOR_LICENSE_PRODUCT_MISMATCH'
  | 'EDITOR_LICENSE_FILE_INVALID'
  | 'EDITOR_LICENSE_FILE_TOO_LARGE';

export const EDITOR_LICENSE_IPC_CHANNELS = {
  getStatus: 'license:getStatus',
  activate: 'license:activate',
  pickFileContent: 'license:pickFileContent',
  selectAndActivateFile: 'license:selectAndActivateFile',
  activateFromFileContent: 'license:activateFromFileContent',
  deactivate: 'license:deactivate',
  statusChanged: 'license:statusChanged',
} as const;

export interface EditorLicenseStatusSnapshot {
  licensed: boolean;
  status: EditorLicenseStatus;
  errorCode: EditorLicenseErrorCode | null;
  message: string;
  machineCode: string;
  publicKeyFingerprint: string;
  source: EditorLicenseSource;
  licenseId: string | null;
  productCode: string | null;
  customerName: string | null;
  edition: string | null;
  features: string[];
  quotas: Record<string, number> | null;
  machineBindingMode: EditorLicenseBindingMode | null;
  boundMachineCode: string | null;
  boundMachineCodes: string[];
  issuedAt: string | null;
  notBefore: string | null;
  expiresAt: string | null;
  remainingDays: number | null;
  expiringSoon: boolean;
  remark: string | null;
  activatedAt: string | null;
  checkedAt: string;
}

export interface EditorLicenseActivateRequest {
  licenseKey: string;
}

export interface EditorLicenseActivateFromFileRequest {
  fileName: string;
  content: string;
}

export interface EditorLicensePickFileResult {
  canceled: boolean;
  fileName: string | null;
  content: string | null;
  errorCode?: EditorLicenseErrorCode | null;
  errorMessage?: string | null;
}

export interface EditorLicenseActivateResult {
  ok: boolean;
  canceled?: boolean;
  errorCode: EditorLicenseErrorCode | null;
  errorMessage: string | null;
  status: EditorLicenseStatusSnapshot;
}

export interface EditorLicenseDeactivateResult {
  ok: boolean;
  status: EditorLicenseStatusSnapshot;
}

export interface EditorLicenseFormatCheckResult {
  valid: boolean;
  normalizedKey: string;
  errorCode: EditorLicenseErrorCode | null;
  errorMessage: string | null;
}

export class EditorLicenseError extends Error {
  readonly code: EditorLicenseErrorCode;
  readonly status: EditorLicenseStatus | null;

  constructor(
    code: EditorLicenseErrorCode,
    message: string,
    status: EditorLicenseStatus | null = null,
    options?: ErrorOptions,
  ) {
    super(`[${code}] ${message}`, options);
    this.name = 'EditorLicenseError';
    this.code = code;
    this.status = status;
  }
}

const BASE64URL_SEGMENT_REGEX = /^[A-Za-z0-9_-]+$/;
const utf8Encoder = new TextEncoder();

export const EDITOR_LICENSE_STATUS_LABELS: Record<EditorLicenseStatus, string> = {
  UNLICENSED: '未激活',
  ACTIVE: '已授权',
  EXPIRING_SOON: '即将到期',
  EXPIRED: '已过期',
  NOT_YET_VALID: '尚未生效',
  MACHINE_MISMATCH: '机器码不匹配',
  CLOCK_ROLLBACK: '系统时间异常',
  INVALID_SIGNATURE: '授权无效',
};

export const EDITOR_LICENSE_EDITION_LABELS: Record<string, string> = {
  EDITOR_STANDARD: '标准版',
  EDITOR_PRO: '专业版',
  CUSTOM: '自定义版',
};

/** 计算字符串 UTF-8 字节长度（浏览器与 Node 通用）。 */
export function getUtf8ByteLength(text: string): number {
  return utf8Encoder.encode(text).byteLength;
}

/** 去除 UTF-8 BOM 与所有空白字符，得到标准授权码文本。 */
export function normalizeEditorLicenseKey(raw: string): string {
  if (typeof raw !== 'string') return '';
  const withoutBom = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
  return withoutBom.replace(/\s+/g, '');
}

/** 校验机器码格式是否符合 CDP-MC-V1-<16位大写HEX>。 */
export function isValidEditorMachineCode(value: string | null | undefined): boolean {
  return typeof value === 'string' && EDITOR_LICENSE_MACHINE_CODE_REGEX.test(value.trim());
}

/** 校验授权文件扩展名是否为允许的 .lic 或 .txt。 */
export function isAllowedEditorLicenseFileName(fileName: string | null | undefined): boolean {
  if (typeof fileName !== 'string') return false;
  const lower = fileName.trim().toLowerCase();
  return EDITOR_LICENSE_ALLOWED_EXTENSIONS.some((ext) => lower.endsWith(ext));
}

/** 将授权运行态状态映射为对应的机器可读错误码；有效状态返回 null。 */
export function errorCodeForEditorLicenseStatus(
  status: EditorLicenseStatus,
): EditorLicenseErrorCode | null {
  switch (status) {
    case 'ACTIVE':
    case 'EXPIRING_SOON':
      return null;
    case 'UNLICENSED':
      return 'EDITOR_LICENSE_REQUIRED';
    case 'EXPIRED':
      return 'EDITOR_LICENSE_EXPIRED';
    case 'NOT_YET_VALID':
      return 'EDITOR_LICENSE_NOT_YET_VALID';
    case 'MACHINE_MISMATCH':
      return 'EDITOR_LICENSE_MACHINE_MISMATCH';
    case 'CLOCK_ROLLBACK':
      return 'EDITOR_LICENSE_CLOCK_ROLLBACK';
    case 'INVALID_SIGNATURE':
      return 'EDITOR_LICENSE_INVALID';
  }
}

/** 轻量离线授权码格式预检（去空白、检查 NUL/64KB 与 CDP-LIC-V2.<payload>.<sig> 三段结构）。 */
export function validateEditorLicenseKeyFormat(raw: string): EditorLicenseFormatCheckResult {
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    return {
      valid: false,
      normalizedKey: '',
      errorCode: 'EDITOR_LICENSE_INVALID',
      errorMessage: '授权码不能为空，请粘贴离线激活码或导入 .lic 文件。',
    };
  }
  if (raw.includes('\u0000')) {
    return {
      valid: false,
      normalizedKey: '',
      errorCode: 'EDITOR_LICENSE_FILE_INVALID',
      errorMessage: '授权码包含非法空字节，请确认内容为纯文本离线激活码。',
    };
  }
  if (getUtf8ByteLength(raw) > EDITOR_LICENSE_MAX_BYTES) {
    return {
      valid: false,
      normalizedKey: '',
      errorCode: 'EDITOR_LICENSE_FILE_TOO_LARGE',
      errorMessage: '授权码大小超过 64KB 上限，请检查是否误粘贴了其他内容。',
    };
  }
  const normalizedKey = normalizeEditorLicenseKey(raw);
  if (normalizedKey.length === 0) {
    return {
      valid: false,
      normalizedKey: '',
      errorCode: 'EDITOR_LICENSE_INVALID',
      errorMessage: '授权码不能为空。',
    };
  }
  if (getUtf8ByteLength(normalizedKey) > EDITOR_LICENSE_MAX_BYTES) {
    return {
      valid: false,
      normalizedKey: '',
      errorCode: 'EDITOR_LICENSE_FILE_TOO_LARGE',
      errorMessage: '授权码大小超过 64KB 上限。',
    };
  }
  const parts = normalizedKey.split('.');
  if (parts.length !== 3 || parts[0] !== EDITOR_LICENSE_TOKEN_PREFIX) {
    return {
      valid: false,
      normalizedKey,
      errorCode: 'EDITOR_LICENSE_INVALID',
      errorMessage: `授权码格式错误，必须为 ${EDITOR_LICENSE_TOKEN_PREFIX}.<payload>.<signature> 格式。`,
    };
  }
  if (!parts[1] || !parts[2]) {
    return {
      valid: false,
      normalizedKey,
      errorCode: 'EDITOR_LICENSE_INVALID',
      errorMessage: '授权码载荷或签名段缺失，请确认已完整复制激活码。',
    };
  }
  if (!BASE64URL_SEGMENT_REGEX.test(parts[1]) || !BASE64URL_SEGMENT_REGEX.test(parts[2])) {
    return {
      valid: false,
      normalizedKey,
      errorCode: 'EDITOR_LICENSE_INVALID',
      errorMessage: '授权码包含非法的 Base64URL 字符，请确认未被截断或误编辑。',
    };
  }
  return {
    valid: true,
    normalizedKey,
    errorCode: null,
    errorMessage: null,
  };
}

/** 格式化授权状态中文标签。 */
export function formatEditorLicenseStatusLabel(status: EditorLicenseStatus): string {
  return EDITOR_LICENSE_STATUS_LABELS[status];
}

/** 格式化授权版本中文标签。 */
export function formatEditorLicenseEditionLabel(edition: string | null | undefined): string {
  if (!edition) return '未指定';
  const trimmed = edition.trim();
  return EDITOR_LICENSE_EDITION_LABELS[trimmed] ?? trimmed;
}

/** 生成主进程守卫拦截用的统一中文错误文案（含机器可读错误码）。 */
export function formatEditorLicenseGuardError(snapshot: EditorLicenseStatusSnapshot): string {
  const code = snapshot.errorCode ?? errorCodeForEditorLicenseStatus(snapshot.status) ?? 'EDITOR_LICENSE_REQUIRED';
  const detail = snapshot.message.trim() || '当前软件尚未激活有效离线商业授权，请先输入激活码完成授权。';
  return `[${code}] ${detail}`;
}
