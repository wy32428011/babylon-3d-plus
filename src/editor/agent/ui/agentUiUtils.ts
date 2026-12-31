import {
  EDITOR_AGENT_LICENSE_ALLOWED_EXTENSIONS,
  EDITOR_AGENT_LICENSE_MAX_BYTES,
  formatEditorAgentLicenseEditionLabel,
  formatEditorAgentLicenseStatusLabel,
  hasEditorAgentFeature,
  isAllowedEditorAgentLicenseFileName,
  validateEditorAgentLicenseKeyFormat,
  type EditorAgentCopilotWorkflowId,
  type EditorAgentFeatureCode,
  type EditorAgentLicenseBindingMode,
  type EditorAgentLicenseSource,
  type EditorAgentLicenseStatus,
  type EditorAgentLicenseStatusSnapshot,
  type EditorAgentModelAuthType,
  type EditorAgentModelProviderType,
  type EditorAgentSceneContextSummary,
  type EditorAgentSceneGisSummary,
} from '../../../../electron/shared/editorAgent';
import { normalizeSceneGisConfig } from '../../../../electron/shared/sceneGisContract';
import type { SceneDocument } from '../../model/SceneDocument';
import { isGeoTelemetryCoordinateMode } from '../../model/telemetryBinding';
import { getActiveCadReferenceSceneSummary } from '../cadReferenceSceneState';
import { getCadRegionSelectionSnapshot } from '../cadRegionSelectionState';
import { getRegisteredParametricWorkbenchSessionHook } from '../workbenchSessionBridge';

export type AgentStatusTone = 'neutral' | 'success' | 'warning' | 'danger';

export interface EditorAgentStatusUiMeta {
  status: EditorAgentLicenseStatus;
  label: string;
  headline: string;
  tone: AgentStatusTone;
  guidance: string;
}

export const EDITOR_AGENT_STATUS_UI: Record<EditorAgentLicenseStatus, EditorAgentStatusUiMeta> = {
  UNLICENSED: {
    status: 'UNLICENSED',
    label: formatEditorAgentLicenseStatusLabel('UNLICENSED'),
    headline: '数字孪生智能体模块尚未激活',
    tone: 'neutral',
    guidance:
      '智能体为独立授权增强模块；未激活时智能体悬浮入口与快捷键自动保持隐身，基础 3D 编辑器全部功能不受任何影响。复制下方本机机器码获取激活码后即可免重启解锁。',
  },
  ACTIVE: {
    status: 'ACTIVE',
    label: formatEditorAgentLicenseStatusLabel('ACTIVE'),
    headline: '智能体离线数字签名授权已生效',
    tone: 'success',
    guidance:
      '本机 Ed25519 数字签名校验通过，已按下方开通的 11 项功能模块矩阵与配额实时解锁编辑器智能体悬浮球、流式副驾驶与受控场景搭建能力。',
  },
  EXPIRING_SOON: {
    status: 'EXPIRING_SOON',
    label: formatEditorAgentLicenseStatusLabel('EXPIRING_SOON'),
    headline: '智能体授权即将到期（30 天内）',
    tone: 'warning',
    guidance:
      '当前仍可正常使用已开通的智能体能力；建议提前联系管理员签发续期激活码并在此直接更换，全程无需重启或重新加载场景。',
  },
  EXPIRED: {
    status: 'EXPIRED',
    label: formatEditorAgentLicenseStatusLabel('EXPIRED'),
    headline: '当前智能体授权已过有效期',
    tone: 'danger',
    guidance:
      '智能体悬浮入口已自动收起隐藏，基础 3D 编辑器仍可正常编辑与保存。请在下方粘贴或导入新的续期激活码以恢复智能体服务。',
  },
  NOT_YET_VALID: {
    status: 'NOT_YET_VALID',
    label: formatEditorAgentLicenseStatusLabel('NOT_YET_VALID'),
    headline: '智能体授权尚未到达生效时间',
    tone: 'warning',
    guidance: '请检查本机系统日期与时间是否准确，或联系管理员确认授权起始时间。',
  },
  MACHINE_MISMATCH: {
    status: 'MACHINE_MISMATCH',
    label: formatEditorAgentLicenseStatusLabel('MACHINE_MISMATCH'),
    headline: '本机机器码与智能体授权不匹配',
    tone: 'danger',
    guidance:
      '该激活码绑定了其他设备。请复制下方本机机器码发送给管理员，重新签发绑定本机或通用（UNBOUND）模式的智能体激活码。',
  },
  CLOCK_ROLLBACK: {
    status: 'CLOCK_ROLLBACK',
    label: formatEditorAgentLicenseStatusLabel('CLOCK_ROLLBACK'),
    headline: '检测到本机系统时钟异常回拨',
    tone: 'danger',
    guidance:
      '系统时间早于历史水位超过 24 小时，智能体模块已暂停保护。请将系统时钟校准为真实当前时间后重新检测或重新激活。',
  },
  INVALID_SIGNATURE: {
    status: 'INVALID_SIGNATURE',
    label: formatEditorAgentLicenseStatusLabel('INVALID_SIGNATURE'),
    headline: '智能体授权数字签名或产品标识无效',
    tone: 'danger',
    guidance:
      '激活码内容可能被截断、篡改，或误用了其他产品（如基础编辑器/数据中台）的激活码。请确认使用 zending-3d-editor-agent 专属离线授权码。',
  },
};

export interface EditorAgentFeatureCatalogItem {
  code: EditorAgentFeatureCode;
  title: string;
  description: string;
  accent: 'spatial' | 'view' | 'asset' | 'sim' | 'light' | 'cyan';
}

export const EDITOR_AGENT_FEATURE_CATALOG: ReadonlyArray<EditorAgentFeatureCatalogItem> = [
  {
    code: 'agent.chat',
    title: '智能体流式对话与编排',
    description: '多会话持久化、OpenAI 兼容内网/公网主备熔断网关接入与思维链推理编排',
    accent: 'spatial',
  },
  {
    code: 'agent.tools.write',
    title: 'L2 受控确认写入',
    description: '一次性 confirmToken 人工二次确认执行，统一经 CommandHistory 支持 Ctrl+Z 撤销',
    accent: 'light',
  },
  {
    code: 'agent.cad.build',
    title: 'CAD 图纸环境搭建 2.0',
    description: 'DXF 图层交互重映射、门洞过梁切分、可仿真 AGV 路网、安全光墙与多层标高建厂',
    accent: 'asset',
  },
  {
    code: 'agent.optimize',
    title: '模型、场景与空间几何体检',
    description: '真实视口帧率/DrawCall/采样器、浮空贴地、原位重叠幽灵清理与 AGV 通道穿模检测',
    accent: 'sim',
  },
  {
    code: 'agent.parametric',
    title: '模型参数化与工作台 2.0',
    description: '场景参数毫米/厘米自动转米制，工作台 GLB 部件拆解与几何规则自动起草校验',
    accent: 'view',
  },
  {
    code: 'agent.knowledge',
    title: '双层领域知识库与私有 RAG',
    description: '内置全量专题文档索引 + 企业私有设备台账导入、项目级作用域隔离与向量混合检索',
    accent: 'cyan',
  },
  {
    code: 'agent.layout.array',
    title: '智能矩阵阵列与空间布局',
    description: '1D/2D 矩阵阵列（自动编码递增与 ThinInstance 关联）、输送线首尾吸附与正交纠偏',
    accent: 'spatial',
  },
  {
    code: 'agent.twin.wiring',
    title: '产线遥测、大屏与特效装配',
    description: '复合子部件对齐、堆垛机/货格巷道号空间配对、离线同步中台大屏点击与告警看板装配',
    accent: 'sim',
  },
  {
    code: 'agent.cinematics.patrol',
    title: '镜头导演、自动巡检与漫游',
    description: '工段黄金俯视区域视角、Catmull-Rom 自动巡检路线及无障碍安全漫游出生点布设',
    accent: 'view',
  },
  {
    code: 'agent.publish.audit',
    title: '烘焙预检与发布上线守门员',
    description: 'Cycles 混合烘焙动静错标修复、空缺/重复编码去重、雪花 ID 与 URL 凭据脱敏检查',
    accent: 'light',
  },
  {
    code: 'agent.vision',
    title: '3D 视口多模态视觉识图',
    description: '按需离屏限幅截取 3D 视口画面，联合光照曝光、贴图完整性与空间拓扑做视觉诊断',
    accent: 'cyan',
  },
];

export interface QuickCopilotActionMeta {
  workflowId: EditorAgentCopilotWorkflowId;
  title: string;
  subtitle: string;
  prompt: string;
  requiredFeature: EditorAgentFeatureCode;
  /** 当工作流需联合校验多项功能码时填写（顺序含全部所需权限，与工具注册表及编排器保持严格一致）。 */
  requiredFeatures?: readonly EditorAgentFeatureCode[];
  accent: 'asset' | 'sim' | 'light' | 'view';
  primary?: boolean;
}

/** 返回快捷工作流所需的全部功能码列表（单功能与多功能统一口径）。 */
export function getQuickCopilotActionRequiredFeatures(
  action: Pick<QuickCopilotActionMeta, 'requiredFeature' | 'requiredFeatures'>,
): readonly EditorAgentFeatureCode[] {
  if (action.requiredFeatures && action.requiredFeatures.length > 0) {
    return action.requiredFeatures;
  }
  return [action.requiredFeature];
}

/** 校验当前智能体授权是否已开通快捷工作流所需的全部功能码。 */
export function hasQuickCopilotActionFeatures(
  snapshot: EditorAgentLicenseStatusSnapshot | null | undefined,
  action: Pick<QuickCopilotActionMeta, 'requiredFeature' | 'requiredFeatures'>,
): boolean {
  return getQuickCopilotActionRequiredFeatures(action).every((feature) =>
    hasEditorAgentFeature(snapshot, feature),
  );
}

export const QUICK_COPILOT_ACTIONS: ReadonlyArray<QuickCopilotActionMeta> = [
  {
    workflowId: 'cad_env_build',
    title: 'CAD 环境搭建 2.0',
    subtitle: '解析 DXF 图层、门洞、AGV 路网与光墙，生成米制三维车间方案',
    prompt: '请分析当前场景已导入的 CAD 参考图，按米制单位生成三维车间环境搭建方案供我确认。',
    requiredFeature: 'agent.cad.build',
    requiredFeatures: ['agent.chat', 'agent.cad.build'],
    accent: 'asset',
    primary: true,
  },
  {
    workflowId: 'cad_model_align',
    title: '模型对齐 CAD',
    subtitle: '利用真实 3D 包围盒消除原点偏移，将厂房或设备模型精准对齐贴地到 CAD',
    prompt: '请将当前选中的模型（或场景已有设备）按真实世界包围盒精准对齐贴地到 CAD 图纸，并优先拟合参数化设备尺寸。',
    requiredFeature: 'agent.cad.build',
    requiredFeatures: ['agent.chat', 'agent.cad.build'],
    accent: 'view',
    primary: true,
  },
  {
    workflowId: 'cad_equipment_place',
    title: '按 CAD 摆模型设备',
    subtitle: '识别 DXF 设备图块、编号与尺寸标注，自动匹配模型库真模并调准参数',
    prompt: '请深度识别 CAD 图纸中的设备图块、轮廓和编号标注，从项目模型库匹配真实设备模型并生成带参数自适应的摆放方案。',
    requiredFeature: 'agent.cad.build',
    requiredFeatures: ['agent.chat', 'agent.cad.build'],
    accent: 'asset',
    primary: true,
  },
  {
    workflowId: 'cad_warehouse_audit',
    title: '立库 CAD 复核',
    subtitle: '必查堆垛机交接站台挡板 A/B、货架货格点击、立标/生成器与待运行实测清单',
    prompt: '请按立库 CAD 建模规范复核当前场景、堆垛机交接站台挡板 A/B 及待运行预览实测项。',
    requiredFeature: 'agent.cad.build',
    requiredFeatures: ['agent.chat', 'agent.cad.build'],
    accent: 'light',
    primary: true,
  },
  {
    workflowId: 'cad_fix_handoff_baffles',
    title: '关闭交接站台挡板 A/B',
    subtitle: '扫描堆垛机上下架交接站台链条机，一键生成关闭 showPlateA/B 的可撤销预览',
    prompt: '请扫描场景中堆垛机上下架交接站台链条机，生成批量关闭「显示挡板A/B」(showPlateA/showPlateB) 的可撤销预览方案。',
    requiredFeature: 'agent.cad.build',
    requiredFeatures: ['agent.chat', 'agent.cad.build', 'agent.parametric'],
    accent: 'sim',
  },
  {
    workflowId: 'smart_layout_array',
    title: '矩阵阵列与对齐',
    subtitle: '按米制步距生成 2D 矩阵阵列、自动递增唯一编码或正交纠偏',
    prompt: '请为当前选中实体生成矩阵阵列（若未选中则检测全场手拖角度偏差并生成正交纠偏预览）。',
    requiredFeature: 'agent.layout.array',
    accent: 'view',
    primary: true,
  },
  {
    workflowId: 'twin_wiring_setup',
    title: '产线遥测与大屏装配',
    subtitle: '配对巷道号、补齐复合子部件、挂载本地同步大屏与告警看板',
    prompt: '请全面体检产线设备，生成巷道号空间配对、遥测驱动、本地已同步中台大屏交互及告警看板自动装配方案。',
    requiredFeature: 'agent.twin.wiring',
    accent: 'sim',
    primary: true,
  },
  {
    workflowId: 'gis_scene_setup',
    title: '🌍 GIS 实景配准',
    subtitle: '同步中台项目经纬度与托管底图/倾斜摄影，自动按厂房地基挖洞压平并同步真实太阳角',
    prompt: '请读取当前项目的中台地理锚点与可用 GIS 图层，按场景厂房/CAD 外框自动生成底图地基挖洞与倾斜摄影压平，并同步真实物理太阳角。',
    requiredFeature: 'agent.twin.wiring',
    accent: 'view',
    primary: true,
  },
  {
    workflowId: 'publish_readiness_audit',
    title: '烘焙与发布守门员',
    subtitle: '一站式核查烘焙动静错标、重复编码、断链与 URL 明文凭据',
    prompt: '请执行混合光照烘焙预检与数字孪生发布/导出上线前守门员合规体检。',
    requiredFeature: 'agent.publish.audit',
    accent: 'light',
    primary: true,
  },
  {
    workflowId: 'model_optimize',
    title: '模型优化方案',
    subtitle: '审计选中或全场模型面数、贴图显存、Thin Instance 与缩放异常',
    prompt: '请审计当前选中模型（若未选中则审计全场模型资产），给出量化模型优化诊断与安全修复建议。',
    requiredFeature: 'agent.optimize',
    accent: 'sim',
  },
  {
    workflowId: 'scene_optimize',
    title: '场景与光照审计',
    subtitle: '结合视口实时 FPS/DrawCall 诊断阴影预算与混合光照烘焙状态',
    prompt: '请全面诊断当前场景的光源阴影预算、渲染批次与混合光照烘焙状态，并输出场景优化方案。',
    requiredFeature: 'agent.optimize',
    accent: 'light',
  },
  {
    workflowId: 'spatial_anomaly_audit',
    title: '空间浮空与穿模体检',
    subtitle: '扫描悬空设备、原位重复粘贴 (<1mm) 幽灵副本与 AGV 通道穿模',
    prompt: '请执行三维空间几何体检，扫描全场浮空设备、原位重叠幽灵实体与 AGV 通道干涉冲突。',
    requiredFeature: 'agent.optimize',
    accent: 'sim',
  },
  {
    workflowId: 'parametric_adjust',
    title: '参数化与工作台规则',
    subtitle: '场景参数米制调整预览，或为活跃参数化工作台自动起草几何规则',
    prompt: '请盘点当前参数化模型实体或活跃参数化工作台结构，并生成参数/几何规则预览方案。',
    requiredFeature: 'agent.parametric',
    accent: 'view',
  },
  {
    workflowId: 'cinematics_patrol_plan',
    title: '镜头巡检与漫游点',
    subtitle: '生成工段黄金区域视角、平滑自动巡检航线与安全漫游出生点',
    prompt: '请按场景工段分区自动编排黄金区域视角、平滑自动巡检航线并确保手动漫游出生点安全无碰撞。',
    requiredFeature: 'agent.cinematics.patrol',
    accent: 'view',
  },
  {
    workflowId: 'viewport_vision_diagnose',
    title: '视口视觉识图诊断',
    subtitle: '截取当前 3D 视口限幅快照，联合曝光、贴图与空间拓扑做视觉体检',
    prompt: '请截取当前 3D 视口画面并联合场景光照、贴图与空间几何执行多模态视觉诊断。',
    requiredFeature: 'agent.vision',
    accent: 'asset',
  },
];

export function formatAgentLicenseDateTime(value: string | null | undefined): string {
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

export function formatAgentLicenseEdition(edition: string | null | undefined): string {
  return formatEditorAgentLicenseEditionLabel(edition);
}

export function formatAgentBindingMode(mode: EditorAgentLicenseBindingMode | null | undefined): string {
  if (mode === 'BOUND') return '单机绑定（BOUND）';
  if (mode === 'UNBOUND') return '通用不绑机（UNBOUND）';
  return '—';
}

export function formatAgentLicenseSource(source: EditorAgentLicenseSource | null | undefined): string {
  switch (source) {
    case 'LOCAL_STORE':
      return '本机离线激活';
    case 'ENV_FILE':
      return '环境变量挂载授权文件';
    case 'INSTALL_DIR_FILE':
      return '安装目录旁置授权文件';
    case 'NONE':
    default:
      return '未激活';
  }
}

export function formatAgentRemainingDays(
  remainingDays: number | null | undefined,
  status: EditorAgentLicenseStatus,
): string {
  if (status === 'EXPIRED') return '已过期';
  if (remainingDays === null || remainingDays === undefined || !Number.isFinite(remainingDays)) {
    return '—';
  }
  const safeDays = Math.max(0, Math.floor(remainingDays));
  if (safeDays === 0) return '不足 1 天';
  return `剩余 ${safeDays} 天`;
}

export function validateAgentLicenseFileMeta(file: {
  name: string;
  size: number;
}): { ok: true } | { ok: false; message: string } {
  if (!isAllowedEditorAgentLicenseFileName(file.name)) {
    return {
      ok: false,
      message: `不支持的文件格式，请导入 ${EDITOR_AGENT_LICENSE_ALLOWED_EXTENSIONS.join(' / ')} 智能体授权文件。`,
    };
  }
  if (!Number.isFinite(file.size) || file.size <= 0) {
    return {
      ok: false,
      message: '所选授权文件为空，请确认文件包含完整的离线激活码。',
    };
  }
  if (file.size > EDITOR_AGENT_LICENSE_MAX_BYTES) {
    return {
      ok: false,
      message: `授权文件体积超过 ${Math.round(EDITOR_AGENT_LICENSE_MAX_BYTES / 1024)}KB 上限。`,
    };
  }
  return { ok: true };
}

export function precheckAgentLicenseKeyInput(
  raw: string,
): { ok: true; normalizedKey: string } | { ok: false; message: string } {
  const result = validateEditorAgentLicenseKeyFormat(raw);
  if (!result.valid) {
    return {
      ok: false,
      message: result.errorMessage ?? '智能体离线激活码格式无效，请核对后重试。',
    };
  }
  return {
    ok: true,
    normalizedKey: result.normalizedKey,
  };
}

export function extractAgentIpcErrorMessage(
  error: unknown,
  fallback = '智能体操作失败，请稍后重试。',
): string {
  const raw = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  const cleaned = raw
    .replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')
    .trim();
  return cleaned || fallback;
}

function containsAsciiControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

/** 归一化网关源站（scheme + host + port），用于检测修改网关时是否跨源站以防 API Key 外泄。 */
export function normalizeModelGatewayOrigin(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed || containsAsciiControlChar(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.username || parsed.password) return null;
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    const defaultPort = parsed.protocol === 'https:' ? '443' : '80';
    const port = parsed.port || defaultPort;
    return `${parsed.protocol.toLowerCase()}//${parsed.hostname.toLowerCase()}:${port}`;
  } catch {
    return null;
  }
}

export interface AgentModelDraftValidationInput {
  enabled: boolean;
  configCode?: string;
  providerType?: EditorAgentModelProviderType;
  baseUrl: string;
  modelName: string;
  authType: EditorAgentModelAuthType;
  apiKeyHeaderName?: string;
  apiKeyDraft: string;
  clearApiKey?: boolean;
  existingBaseUrl?: string;
  hasExistingApiKey?: boolean;
  existingApiKeyMasked?: string | null;
  enableEmbeddings?: boolean;
  embeddingModelName?: string;
  forTestOnly?: boolean;
  discoverModelsOnly?: boolean;
}

const FRONTEND_HEADER_TOKEN_PATTERN = /^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,64}$/;
const FRONTEND_CONFIG_CODE_PATTERN = /^[a-zA-Z0-9._-]{2,64}$/;

/**
 * 清洗前端草稿中的 API Key：
 * 自动剥离首尾空白、外层成对引号以及 BEARER 模式下误粘贴的重复 `Bearer ` 前缀。
 */
export function sanitizeAgentModelApiKeyDraft(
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

/** 检测输入草稿是否包含连续星号脱敏掩码（如从数据中台列表复制了 `sk-****1234`）。 */
export function containsMaskedApiKeyPlaceholder(rawApiKey: string): boolean {
  return /\*{4,}/.test(rawApiKey.trim());
}

/** 对齐数据中台 needsLanPlainHttpAuthNotice：局域网明文 http:// 携带凭据时展示温和安全提示（绝不阻断保存）。 */
export function needsLanPlainHttpAuthNotice(
  baseUrl: string,
  authType: EditorAgentModelAuthType,
): boolean {
  const origin = normalizeModelGatewayOrigin(baseUrl);
  return Boolean(origin && origin.startsWith('http://') && authType !== 'NONE');
}

export function parseModelGatewayProtocolTag(baseUrl: string): 'https' | 'http' | 'invalid' {
  const origin = normalizeModelGatewayOrigin(baseUrl);
  if (!origin) return 'invalid';
  return origin.startsWith('https://') ? 'https' : 'http';
}

/** 校验大模型网关配置草稿（对齐数据中台：支持内网 http:// 与公网 https://、三种认证方式及跨源站防泄露）。 */
export function validateAgentModelConfigDraft(
  input: AgentModelDraftValidationInput,
): string | null {
  if (
    !input.forTestOnly &&
    !input.discoverModelsOnly &&
    !input.enabled &&
    !input.baseUrl.trim() &&
    !input.modelName.trim()
  ) {
    return null;
  }
  if (
    !input.forTestOnly &&
    !input.discoverModelsOnly &&
    input.configCode !== undefined &&
    input.configCode.trim().length > 0 &&
    !FRONTEND_CONFIG_CODE_PATTERN.test(input.configCode.trim())
  ) {
    return '配置编码需为 2~64 位字母、数字、点、下划线或短横线。';
  }
  const origin = normalizeModelGatewayOrigin(input.baseUrl);
  if (!origin) {
    return '网关 Base URL 须为合法的 http://（内网）或 https://（公网）地址，且不能内嵌账号密码。';
  }
  if (!input.discoverModelsOnly && !input.modelName.trim()) {
    return '请填写模型标识（例如 ZDZN、Qwen2.5-72B-Instruct、deepseek-chat 或 gpt-4o）。';
  }
  if (input.authType === 'API_KEY_HEADER' && input.apiKeyHeaderName?.trim()) {
    const headerTrimmed = input.apiKeyHeaderName.trim();
    if (!FRONTEND_HEADER_TOKEN_PATTERN.test(headerTrimmed)) {
      return '自定义 API Key 请求头名称仅允许字母、数字与短横线（例如 api-key 或 X-API-Key）。';
    }
  }
  if (input.authType !== 'NONE') {
    const trimmedDraft = input.apiKeyDraft.trim();
    const isUnchangedMask = Boolean(
      trimmedDraft &&
        input.existingApiKeyMasked &&
        trimmedDraft === input.existingApiKeyMasked.trim(),
    );
    const cleanedDraft = isUnchangedMask
      ? ''
      : sanitizeAgentModelApiKeyDraft(trimmedDraft, input.authType);
    if (cleanedDraft && containsMaskedApiKeyPlaceholder(cleanedDraft)) {
      return '检测到输入的 API Key 包含“****”脱敏掩码。数据中台列表仅展示脱敏掩码而非真实密钥，请填入完整的原始 API Key（若内网模型免鉴权请切换为 NONE）。';
    }
    const hasNewKey = cleanedDraft.length > 0;
    const existingOrigin = input.existingBaseUrl
      ? normalizeModelGatewayOrigin(input.existingBaseUrl)
      : null;
    const originChanged = Boolean(existingOrigin && existingOrigin !== origin);
    if (originChanged && input.hasExistingApiKey && !hasNewKey && !input.clearApiKey) {
      return '修改网关协议、主机或端口后，为防止已存凭据发往其他地址，请重新输入 API Key。';
    }
    if (!hasNewKey && (!input.hasExistingApiKey || input.clearApiKey)) {
      return `${input.authType === 'API_KEY_HEADER' ? 'API_KEY_HEADER' : 'Bearer'} 认证模式下请输入有效的 API Key（若内网模型免鉴权请切换为无认证 NONE）。`;
    }
  }
  if (
    !input.forTestOnly &&
    !input.discoverModelsOnly &&
    input.enableEmbeddings &&
    !(input.embeddingModelName ?? '').trim() &&
    !input.modelName.trim()
  ) {
    return '开启 Embedding 向量检索时请填写 Embedding 模型标识（如 bge-m3）。';
  }
  return null;
}

/** 计算确认单剩余秒数，已过期返回 0，无法解析返回 null。 */
export function computeRemainingSeconds(expiresAt: string, nowMs = Date.now()): number | null {
  if (!expiresAt) return null;
  const target = Date.parse(expiresAt);
  if (!Number.isFinite(target)) return null;
  return Math.max(0, Math.floor((target - nowMs) / 1000));
}

export function formatCountdownText(seconds: number): string {
  if (seconds <= 0) return '已过期';
  if (seconds < 60) return `${seconds} 秒`;
  const mins = Math.floor(seconds / 60);
  const rem = seconds % 60;
  return `${mins} 分 ${String(rem).padStart(2, '0')} 秒`;
}

export interface BuildSceneContextOptions {
  sceneSessionId?: string;
  runtimeMode?: 'edit' | 'preview';
  activeParametricWorkbench?: boolean;
}

/** 从当前编辑器 SceneDocument 与选中状态提取轻量上下文摘要（绝不拷贝巨型网格字节）。 */
export function buildEditorSceneContextSummary(
  scene: SceneDocument,
  hierarchySelectionIds?: string[],
  workbenchOrOptions?: boolean | BuildSceneContextOptions,
): EditorAgentSceneContextSummary {
  const opts: BuildSceneContextOptions =
    typeof workbenchOrOptions === 'boolean'
      ? { activeParametricWorkbench: workbenchOrOptions }
      : workbenchOrOptions ?? {};

  const wbProject = getRegisteredParametricWorkbenchSessionHook()?.getProject() ?? null;
  const activeWorkbench =
    opts.activeParametricWorkbench ?? Boolean(wbProject);

  const entities = Object.values(scene.entities);
  const rawSelection =
    hierarchySelectionIds && hierarchySelectionIds.length > 0
      ? hierarchySelectionIds
      : scene.selectedEntityId
        ? [scene.selectedEntityId]
        : [];
  const selectedIds = rawSelection.filter((id) => Boolean(scene.entities[id]));
  const selectedNames = selectedIds
    .map((id) => scene.entities[id]?.name ?? id)
    .slice(0, 12);

  let cadEntityCount = 0;
  let parametricEntityCount = 0;
  let modelEntityCount = 0;
  let geoTelemetryEntityCount = 0;
  let geofenceEnabledEntityCount = 0;
  let lightWallFenceEntityCount = 0;

  for (const entity of entities) {
    if (entity.components.cadReference) cadEntityCount += 1;
    if (entity.components.modelAsset) modelEntityCount += 1;
    const hasParamConfig = Boolean(
      entity.components.modelAsset?.parameterConfig?.parameters?.length ||
        (entity.components.modelAsset?.parameterValues &&
          Object.keys(entity.components.modelAsset.parameterValues).length > 0) ||
        entity.components.modelGenerator,
    );
    if (hasParamConfig) parametricEntityCount += 1;

    const tb = entity.components.telemetryBinding;
    const sp = entity.components.deviceSpawner;
    const hasGeoTb = Boolean(tb?.enabled && isGeoTelemetryCoordinateMode(tb.coordinateMode));
    const hasGeoSp = Boolean(sp && isGeoTelemetryCoordinateMode(sp.coordinateMode));
    if (hasGeoTb || hasGeoSp) {
      geoTelemetryEntityCount += 1;
      if (tb?.geoGeofenceAlarmEnabled || sp?.geoGeofenceAlarmEnabled) {
        geofenceEnabledEntityCount += 1;
      }
    }
    if (
      entity.visible &&
      entity.components.poiEffect?.enabled !== false &&
      entity.components.poiEffect?.effectKind === 'light-wall-fence'
    ) {
      lightWallFenceEntityCount += 1;
    }
  }

  const effectiveSceneId =
    activeWorkbench && wbProject?.id ? wbProject.id : scene.id;
  const effectiveSceneName =
    activeWorkbench && wbProject?.name
      ? wbProject.name
      : scene.name || '未命名场景';

  const cadSel = getCadRegionSelectionSnapshot();
  const activeCadSelectionRegion =
    !activeWorkbench &&
    cadSel.phase === 'selected' &&
    cadSel.regionBounds &&
    (!cadSel.cadEntityId || Boolean(scene.entities[cadSel.cadEntityId]?.components.cadReference))
      ? cadSel.regionBounds
      : null;

  const activeCadReferenceScene = !activeWorkbench
    ? getActiveCadReferenceSceneSummary()
    : null;

  const normalizedGis = !activeWorkbench
    ? normalizeSceneGisConfig(scene.sceneSettings?.gis)
    : undefined;
  const gisSummary: EditorAgentSceneGisSummary | undefined =
    !activeWorkbench && (normalizedGis !== undefined || geoTelemetryEntityCount > 0)
      ? {
          enabled: normalizedGis?.enabled === true,
          ...(normalizedGis
            ? {
                anchor: { ...normalizedGis.anchor },
                basemapProviderKind: normalizedGis.basemap.providerKind,
                basemapCrs: normalizedGis.basemap.crs,
                cutoutPolygonCount: normalizedGis.basemap.cutoutPolygons?.length ?? 0,
              }
            : {}),
          tilesetLayerCount: normalizedGis?.tilesetLayers.length ?? 0,
          vectorLayerCount: normalizedGis?.vectorLayers.length ?? 0,
          geoTelemetryEntityCount,
          geofenceEnabledEntityCount,
          lightWallFenceEntityCount,
        }
      : undefined;

  return {
    sceneId: effectiveSceneId,
    ...(opts.sceneSessionId ? { sceneSessionId: opts.sceneSessionId } : {}),
    sceneName: effectiveSceneName,
    ...(opts.runtimeMode ? { runtimeMode: opts.runtimeMode } : {}),
    totalEntities: entities.length,
    selectedEntityIds: selectedIds,
    selectedEntityNames: selectedNames,
    cadEntityCount,
    parametricEntityCount,
    modelEntityCount,
    activeParametricWorkbench: activeWorkbench,
    ...(activeCadSelectionRegion ? { activeCadSelectionRegion } : {}),
    ...(activeCadReferenceScene ? { activeCadReferenceScene } : {}),
    ...(gisSummary ? { gisSummary } : {}),
  };
}

/** 检查给定功能包在当前智能体授权下是否可用。 */
export function isAgentFeatureEnabled(
  snapshot: EditorAgentLicenseStatusSnapshot | null | undefined,
  feature: EditorAgentFeatureCode,
): boolean {
  return hasEditorAgentFeature(snapshot, feature);
}

export const EDITOR_AGENT_MODEL_PROVIDER_OPTIONS: ReadonlyArray<{
  value: EditorAgentModelProviderType;
  label: string;
}> = [
  {
    value: 'OPENAI_COMPATIBLE',
    label: 'OpenAI 兼容网关（vLLM / Ollama / SGLang / FastAPI / DeepSeek / Qwen）',
  },
  { value: 'OLLAMA_NATIVE', label: 'Ollama 原生协议（/api/chat）' },
  { value: 'AZURE_OPENAI', label: 'Azure OpenAI' },
  { value: 'ANTHROPIC_COMPATIBLE', label: 'Anthropic 兼容网关（/v1/messages）' },
];

export const EDITOR_AGENT_MODEL_AUTH_OPTIONS: ReadonlyArray<{
  value: EditorAgentModelAuthType;
  label: string;
}> = [
  { value: 'NONE', label: 'NONE（内网免密网关）' },
  { value: 'BEARER', label: 'BEARER（Authorization: Bearer Token）' },
  { value: 'API_KEY_HEADER', label: 'API_KEY_HEADER（自定义 API Key 头，默认 api-key）' },
];

export interface EditorAgentModelGatewayPreset {
  id: string;
  shortLabel: string;
  configCode: string;
  providerName: string;
  providerType: EditorAgentModelProviderType;
  baseUrl: string;
  defaultModelName: string;
  defaultVisionModelName?: string;
  defaultEmbeddingModelName?: string;
  authType: EditorAgentModelAuthType;
  apiKeyHeaderName?: string;
  description: string;
}

export const EDITOR_AGENT_MODEL_GATEWAY_PRESETS: ReadonlyArray<EditorAgentModelGatewayPreset> = [
  {
    id: 'ollama_local',
    shortLabel: '本地 Ollama (免密)',
    configCode: 'local-ollama',
    providerName: '本机 Ollama 网关',
    providerType: 'OPENAI_COMPATIBLE',
    baseUrl: 'http://127.0.0.1:11434/v1',
    defaultModelName: 'qwen2.5:14b',
    defaultVisionModelName: 'qwen2.5vl:7b',
    defaultEmbeddingModelName: 'bge-m3',
    authType: 'NONE',
    description: '连接本机 Ollama 服务（默认免鉴权 NONE，开箱即用）',
  },
  {
    id: 'intranet_vllm',
    shortLabel: '企业内网 vLLM / FastAPI',
    configCode: 'lan-vllm-gateway',
    providerName: '企业内网推理网关',
    providerType: 'OPENAI_COMPATIBLE',
    baseUrl: 'http://192.168.1.50:8000/v1',
    defaultModelName: 'Qwen2.5-72B-Instruct',
    defaultVisionModelName: 'Qwen2.5-VL-72B-Instruct',
    defaultEmbeddingModelName: 'bge-m3',
    authType: 'NONE',
    description: '连接局域网私有化部署的 vLLM / FastAPI / SGLang 服务（按实际网关选择 NONE / BEARER / API_KEY_HEADER）',
  },
  {
    id: 'deepseek',
    shortLabel: 'DeepSeek 官方',
    configCode: 'deepseek-official',
    providerName: 'DeepSeek 官方网关',
    providerType: 'OPENAI_COMPATIBLE',
    baseUrl: 'https://api.deepseek.com/v1',
    defaultModelName: 'deepseek-chat',
    authType: 'BEARER',
    description: 'DeepSeek V3 / R1 官方接口（模型名可填 deepseek-chat 或 deepseek-reasoner）',
  },
  {
    id: 'dashscope_qwen',
    shortLabel: '阿里云百炼 (Qwen)',
    configCode: 'dashscope-qwen',
    providerName: '阿里云百炼 DashScope',
    providerType: 'OPENAI_COMPATIBLE',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    defaultModelName: 'qwen-plus',
    defaultVisionModelName: 'qwen-vl-max',
    defaultEmbeddingModelName: 'text-embedding-v3',
    authType: 'BEARER',
    description: '阿里云百炼 OpenAI 兼容网关（支持通义千问文本、VL 视觉与向量模型）',
  },
  {
    id: 'siliconflow',
    shortLabel: '硅基流动 SiliconFlow',
    configCode: 'siliconflow-cloud',
    providerName: 'SiliconFlow 网关',
    providerType: 'OPENAI_COMPATIBLE',
    baseUrl: 'https://api.siliconflow.cn/v1',
    defaultModelName: 'Qwen/Qwen2.5-72B-Instruct',
    defaultVisionModelName: 'Qwen/Qwen2.5-VL-72B-Instruct',
    defaultEmbeddingModelName: 'BAAI/bge-m3',
    authType: 'BEARER',
    description: '硅基流动云端推理网关',
  },
  {
    id: 'openai_official',
    shortLabel: 'OpenAI / 通用兼容',
    configCode: 'openai-compatible',
    providerName: 'OpenAI 兼容网关',
    providerType: 'OPENAI_COMPATIBLE',
    baseUrl: 'https://api.openai.com/v1',
    defaultModelName: 'gpt-4o',
    defaultVisionModelName: 'gpt-4o',
    defaultEmbeddingModelName: 'text-embedding-3-small',
    authType: 'BEARER',
    description: '标准 OpenAI 或任意第三方兼容网关',
  },
];

export function resolveModelGatewayPreset(
  presetId: string,
): EditorAgentModelGatewayPreset | null {
  return EDITOR_AGENT_MODEL_GATEWAY_PRESETS.find((item) => item.id === presetId) ?? null;
}

export function matchModelGatewayPresetId(rawBaseUrl: string): string {
  const trimmed = rawBaseUrl.trim().replace(/\/+$/, '').toLowerCase();
  if (!trimmed) return 'custom';
  for (const preset of EDITOR_AGENT_MODEL_GATEWAY_PRESETS) {
    if (preset.baseUrl.replace(/\/+$/, '').toLowerCase() === trimmed) {
      return preset.id;
    }
  }
  return 'custom';
}

export interface ModelGatewayDraftPatch {
  enabled: boolean;
  configCode: string;
  providerName: string;
  providerType: EditorAgentModelProviderType;
  baseUrl: string;
  modelName: string;
  authType: EditorAgentModelAuthType;
  apiKeyHeaderName: string;
  visionModelName?: string;
  embeddingModelName?: string;
}

/**
 * 点击选择网关预设时生成新的表单草稿值：
 * 自动填入标准 configCode、providerName、providerType、baseUrl、authType 并开启 enabled。
 */
export function buildDraftFromModelGatewayPreset(
  preset: EditorAgentModelGatewayPreset,
): ModelGatewayDraftPatch {
  return {
    enabled: true,
    configCode: preset.configCode,
    providerName: preset.providerName,
    providerType: preset.providerType,
    baseUrl: preset.baseUrl,
    modelName: preset.defaultModelName,
    authType: preset.authType,
    apiKeyHeaderName: preset.apiKeyHeaderName ?? 'api-key',
    visionModelName: preset.defaultVisionModelName ?? '',
    embeddingModelName: preset.defaultEmbeddingModelName ?? '',
  };
}

/**
 * 模型配置弹窗打开周期的防重置会话守卫：
 * 根治因 Zustand store 引用更新触发 useEffect 重复回填、或异步 getModelConfig 晚到覆盖用户刚点击选择的表单项。
 */
export function createModelDialogHydrationGuard() {
  let openCycleId = 0;
  let userTouchedInCycle = false;

  return {
    beginOpenCycle(): number {
      openCycleId += 1;
      userTouchedInCycle = false;
      return openCycleId;
    },
    markUserTouched(): void {
      userTouchedInCycle = true;
    },
    canApplyAsyncSnapshot(cycleId: number): boolean {
      return cycleId === openCycleId && !userTouchedInCycle;
    },
    hasUserTouched(): boolean {
      return userTouchedInCycle;
    },
  };
}
