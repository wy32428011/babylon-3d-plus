import {
  EDITOR_LICENSE_ALLOWED_EXTENSIONS,
  EDITOR_LICENSE_MAX_BYTES,
  formatEditorLicenseEditionLabel,
  formatEditorLicenseStatusLabel,
  isAllowedEditorLicenseFileName,
  validateEditorLicenseKeyFormat,
  type EditorLicenseBindingMode,
  type EditorLicenseSource,
  type EditorLicenseStatus,
  type EditorLicenseStatusSnapshot,
} from '../../../electron/shared/editorLicense.ts';

export type LicenseStatusTone = 'neutral' | 'success' | 'warning' | 'danger';

export interface EditorLicenseStatusUiMeta {
  status: EditorLicenseStatus;
  label: string;
  headline: string;
  tone: LicenseStatusTone;
  guidance: string;
}

export const EDITOR_LICENSE_STATUS_UI: Record<EditorLicenseStatus, EditorLicenseStatusUiMeta> = {
  UNLICENSED: {
    status: 'UNLICENSED',
    label: formatEditorLicenseStatusLabel('UNLICENSED'),
    headline: '请先激活软件授权',
    tone: 'neutral',
    guidance:
      '本软件需使用有效离线激活码方可进入。请复制下方本机机器码发给管理员获取授权，然后粘贴激活码或导入 .lic 文件完成离线激活。',
  },
  ACTIVE: {
    status: 'ACTIVE',
    label: formatEditorLicenseStatusLabel('ACTIVE'),
    headline: '商业授权状态正常',
    tone: 'success',
    guidance: '本机离线数字签名校验通过，可正常使用编辑器全部能力。',
  },
  EXPIRING_SOON: {
    status: 'EXPIRING_SOON',
    label: formatEditorLicenseStatusLabel('EXPIRING_SOON'),
    headline: '软件授权即将到期',
    tone: 'warning',
    guidance: '当前授权将在 30 天内到期，建议尽快联系管理员获取续期激活码并提前更换，避免工作中断。',
  },
  EXPIRED: {
    status: 'EXPIRED',
    label: formatEditorLicenseStatusLabel('EXPIRED'),
    headline: '当前软件授权已过期',
    tone: 'danger',
    guidance: '原有授权已超过有效期，请输入新的续期激活码或导入新的 .lic 文件以恢复使用。',
  },
  NOT_YET_VALID: {
    status: 'NOT_YET_VALID',
    label: formatEditorLicenseStatusLabel('NOT_YET_VALID'),
    headline: '授权尚未到达生效时间',
    tone: 'warning',
    guidance: '请检查本机系统日期与时间是否正确，或联系管理员确认授权生效时间并更换激活码。',
  },
  MACHINE_MISMATCH: {
    status: 'MACHINE_MISMATCH',
    label: formatEditorLicenseStatusLabel('MACHINE_MISMATCH'),
    headline: '本机机器码与授权不匹配',
    tone: 'danger',
    guidance: '该激活码绑定了其他设备。请复制下方本机机器码，联系管理员重新签发对应授权。',
  },
  CLOCK_ROLLBACK: {
    status: 'CLOCK_ROLLBACK',
    label: formatEditorLicenseStatusLabel('CLOCK_ROLLBACK'),
    headline: '检测到系统时间异常回拨',
    tone: 'danger',
    guidance: '系统时钟早于本机历史使用水位超过 24 小时。请校准系统时间至真实当前时间，或联系管理员重新签发授权。',
  },
  INVALID_SIGNATURE: {
    status: 'INVALID_SIGNATURE',
    label: formatEditorLicenseStatusLabel('INVALID_SIGNATURE'),
    headline: '授权签名校验无效',
    tone: 'danger',
    guidance: '激活码内容可能被截断、改动或与当前产品公钥不匹配。请核对后重新粘贴完整激活码或导入官方 .lic 文件。',
  },
};

/** 获取指定授权状态对应的 UI 展示元数据。 */
export function getEditorLicenseStatusUi(status: EditorLicenseStatus): EditorLicenseStatusUiMeta {
  return EDITOR_LICENSE_STATUS_UI[status];
}

/** 格式化 ISO 时间文本为本地可读日期时间，缺失时返回占位符。 */
export function formatLicenseDateTime(value: string | null | undefined): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/** 格式化授权版本名称（标准版 / 专业版 / 自定义版）。 */
export function formatLicenseEdition(edition: string | null | undefined): string {
  return formatEditorLicenseEditionLabel(edition);
}

/** 格式化授权绑定模式中文描述。 */
export function formatLicenseBindingMode(mode: EditorLicenseBindingMode | null | undefined): string {
  if (mode === 'BOUND') return '单机绑定';
  if (mode === 'UNBOUND') return '通用不绑机';
  return '—';
}

/** 格式化授权来源中文描述。 */
export function formatLicenseSource(source: EditorLicenseSource | null | undefined): string {
  switch (source) {
    case 'LOCAL_STORE':
      return '本机离线激活';
    case 'ENV_FILE':
      return '外部环境变量挂载文件';
    case 'INSTALL_DIR_FILE':
      return '安装目录旁置授权文件';
    case 'NONE':
    default:
      return '未激活';
  }
}

/** 格式化剩余有效期文案。 */
export function formatLicenseRemainingDays(
  remainingDays: number | null | undefined,
  status: EditorLicenseStatus,
): string {
  if (status === 'EXPIRED') return '已过期';
  if (remainingDays === null || remainingDays === undefined || !Number.isFinite(remainingDays)) {
    return '—';
  }
  const safeDays = Math.max(0, Math.floor(remainingDays));
  if (safeDays === 0) return '不足 1 天';
  return `剩余 ${safeDays} 天`;
}

export type LicenseFileValidationResult =
  | { ok: true }
  | { ok: false; message: string };

/** 拖拽或选择授权文件前的扩展名与体积预检（仅允许 .lic / .txt 且 <= 64KB）。 */
export function validateLicenseFileMeta(file: {
  name: string;
  size: number;
}): LicenseFileValidationResult {
  if (!isAllowedEditorLicenseFileName(file.name)) {
    return {
      ok: false,
      message: `不支持的文件格式，请导入 ${EDITOR_LICENSE_ALLOWED_EXTENSIONS.join(' / ')} 授权文件。`,
    };
  }
  if (!Number.isFinite(file.size) || file.size <= 0) {
    return {
      ok: false,
      message: '所选授权文件为空，请确认文件包含完整的离线激活码。',
    };
  }
  if (file.size > EDITOR_LICENSE_MAX_BYTES) {
    return {
      ok: false,
      message: `授权文件体积超过 ${Math.round(EDITOR_LICENSE_MAX_BYTES / 1024)}KB 上限，请确认选择了正确的 .lic 或 .txt 文件。`,
    };
  }
  return { ok: true };
}

export type LicenseTextPrecheckResult =
  | { ok: true; normalizedKey: string }
  | { ok: false; message: string };

/** 校验待提交的离线激活码文本格式，在发送给主进程验签前快速给出友好提示。 */
export function precheckLicenseKeyInput(raw: string): LicenseTextPrecheckResult {
  const result = validateEditorLicenseKeyFormat(raw);
  if (!result.valid) {
    return {
      ok: false,
      message: result.errorMessage ?? '离线激活码格式无效，请检查后重试。',
    };
  }
  return {
    ok: true,
    normalizedKey: result.normalizedKey,
  };
}

/** 剥离 Electron IPC 错误包装前缀，提取用户可读的失败原因。 */
export function extractLicenseErrorMessage(
  error: unknown,
  fallback = '授权操作失败，请稍后重试。',
): string {
  const raw = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  const cleaned = raw
    .replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')
    .trim();
  return cleaned || fallback;
}

/** 将文本复制到系统剪贴板，在受限上下文自动降级为 textarea 复制。 */
export async function copyTextToClipboard(text: string): Promise<boolean> {
  const value = text.trim();
  if (!value) return false;

  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(value);
      return true;
    } catch {
      // 回退到 execCommand 复制，兼容非安全上下文或部分 Electron 策略。
    }
  }

  if (typeof document === 'undefined' || !document.body) return false;
  const textarea = document.createElement('textarea');
  textarea.value = value;
  textarea.setAttribute('readonly', 'true');
  textarea.style.position = 'fixed';
  textarea.style.top = '-9999px';
  textarea.style.left = '-9999px';
  textarea.style.opacity = '0';
  document.body.appendChild(textarea);
  textarea.focus();
  textarea.select();
  try {
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    document.body.removeChild(textarea);
  }
}

export type LicenseGateStage =
  | 'checking'
  | 'authorized'
  | 'blocked-entry'
  | 'blocked-in-session'
  | 'unsupported-browser';

export interface LicenseGateDecisionInput {
  hasElectronApi: boolean;
  loading: boolean;
  snapshot: Pick<EditorLicenseStatusSnapshot, 'licensed' | 'status'> | null;
  inActiveWorkSession: boolean;
}

export interface LicenseGateDecision {
  stage: LicenseGateStage;
  renderApp: boolean;
  showBlockingDialog: boolean;
  preserveWorkspaceBehindGate: boolean;
}

/**
 * 启动与运行期授权门禁判定纯函数：
 * - 纯浏览器无 Electron IPC：展示受控提示页，绝不放行编辑态；
 * - 首帧检查中：展示极简暗色过渡占位，不提前挂载首页触发业务 IPC；
 * - 已授权：不弹任何授权框，直接进入编辑器；
 * - 未授权/失效：未进入工作台时渲染锁定背景 + 强制激活弹框；已在工作台中途失效时保留内存工作台并覆盖强制弹框。
 */
export function resolveLicenseGateDecision(input: LicenseGateDecisionInput): LicenseGateDecision {
  if (!input.hasElectronApi) {
    return {
      stage: 'unsupported-browser',
      renderApp: false,
      showBlockingDialog: false,
      preserveWorkspaceBehindGate: false,
    };
  }

  if (input.loading && !input.snapshot) {
    return {
      stage: 'checking',
      renderApp: false,
      showBlockingDialog: false,
      preserveWorkspaceBehindGate: false,
    };
  }

  if (input.snapshot?.licensed) {
    return {
      stage: 'authorized',
      renderApp: true,
      showBlockingDialog: false,
      preserveWorkspaceBehindGate: false,
    };
  }

  if (input.inActiveWorkSession) {
    return {
      stage: 'blocked-in-session',
      renderApp: true,
      showBlockingDialog: true,
      preserveWorkspaceBehindGate: true,
    };
  }

  return {
    stage: 'blocked-entry',
    renderApp: false,
    showBlockingDialog: true,
    preserveWorkspaceBehindGate: false,
  };
}

export interface LicenseToolbarButtonMeta {
  label: string;
  shortLabel: string;
  title: string;
  expiringSoon: boolean;
}

/** 生成首页与编辑器顶栏「授权信息」入口按钮文案和临期预警标记。 */
export function getLicenseToolbarButtonMeta(
  snapshot: Pick<
    EditorLicenseStatusSnapshot,
    'licensed' | 'status' | 'edition' | 'remainingDays' | 'expiringSoon'
  > | null | undefined,
): LicenseToolbarButtonMeta {
  if (!snapshot) {
    return {
      label: '授权信息',
      shortLabel: '授权信息',
      title: '查看或管理软件离线商业授权',
      expiringSoon: false,
    };
  }

  if (snapshot.status === 'EXPIRING_SOON' || (snapshot.licensed && snapshot.expiringSoon)) {
    const days = snapshot.remainingDays !== null && Number.isFinite(snapshot.remainingDays)
      ? Math.max(0, Math.floor(snapshot.remainingDays))
      : null;
    const label = days === null ? '授权即将到期' : `授权余 ${days} 天`;
    return {
      label,
      shortLabel: days === null ? '即将到期' : `余 ${days} 天`,
      title:
        days === null
          ? '软件授权即将到期，点击查看授权信息或续期'
          : `软件授权即将到期（剩余 ${days} 天），点击查看授权信息或续期`,
      expiringSoon: true,
    };
  }

  if (snapshot.licensed) {
    const editionText = formatLicenseEdition(snapshot.edition);
    return {
      label: '授权信息',
      shortLabel: '授权信息',
      title: `商业授权有效（${editionText}）· 点击查看授权信息与续期`,
      expiringSoon: false,
    };
  }

  return {
    label: '激活授权',
    shortLabel: '未激活',
    title: '当前软件尚未激活有效离线授权，点击立即激活',
    expiringSoon: true,
  };
}
