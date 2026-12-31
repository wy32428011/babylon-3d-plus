import { randomBytes, randomUUID } from 'node:crypto';
import {
  checkEditorAgentQuota,
  EDITOR_AGENT_CONFIRM_TOKEN_TTL_MS,
  EditorAgentLicenseError,
  type ActionConfirmationCardPayload,
  type EditorAgentCancelConfirmationResult,
  type EditorAgentConfirmationRecord,
  type EditorAgentConsumeConfirmationResult,
  type EditorAgentFeatureCode,
  type EditorAgentIssueConfirmationRequest,
  type EditorAgentIssueConfirmationResult,
} from '../shared/editorAgent.ts';
import type { AgentLicenseService } from './agentLicenseService.ts';

const DEFAULT_UNDO_HINT = '执行后写入编辑器命令历史，支持 Ctrl+Z 单步撤销与 Ctrl+Y 重做';
const MAX_STORED_CONFIRMATIONS = 256;

const AUTHORITATIVE_L2_TOOL_REQUIRED_FEATURES: Readonly<
  Record<string, readonly EditorAgentFeatureCode[]>
> = {
  apply_cad_environment_plan: ['agent.tools.write', 'agent.cad.build'],
  apply_align_models_to_cad: ['agent.tools.write', 'agent.cad.build'],
  apply_cad_equipment_placement: ['agent.tools.write', 'agent.cad.build'],
  apply_safe_optimization_action: ['agent.tools.write', 'agent.optimize'],
  apply_model_optimization_action: ['agent.tools.write', 'agent.optimize'],
  apply_scene_optimization_action: ['agent.tools.write', 'agent.optimize'],
  apply_spatial_anomaly_fix: ['agent.tools.write', 'agent.optimize'],
  apply_parametric_adjustments: ['agent.tools.write', 'agent.parametric'],
  apply_workbench_authoring_plan: ['agent.tools.write', 'agent.parametric'],
  apply_smart_layout_and_array: ['agent.tools.write', 'agent.layout.array'],
  apply_twin_wiring_plan: ['agent.tools.write', 'agent.twin.wiring'],
  apply_scene_gis_setup_plan: ['agent.tools.write', 'agent.twin.wiring'],
  apply_cinematics_and_patrol_plan: ['agent.tools.write', 'agent.cinematics.patrol'],
  apply_bake_and_publish_fixes: ['agent.tools.write', 'agent.publish.audit'],
};

interface InternalConfirmationEntry {
  record: EditorAgentConfirmationRecord;
  frozenArgsJson: string;
  expiresAtMs: number;
}

export interface AgentConfirmationAuditEvent {
  action: 'CONFIRMATION_ISSUED' | 'CONFIRMATION_CONSUMED' | 'CONFIRMATION_CANCELLED' | 'CONFIRMATION_REJECTED';
  confirmationId?: string | null;
  sessionId?: string | null;
  sceneSessionId?: string | null;
  toolName: string;
  entityImpactCount?: number;
  reason?: string | null;
  timestamp: string;
}

export interface AgentConfirmationServiceOptions {
  licenseService: AgentLicenseService;
  ttlMs?: number;
  clock?: () => Date;
  onAuditEvent?: (event: AgentConfirmationAuditEvent) => void;
}

function normalizeRequiredFeatures(
  toolName: string,
  features: readonly EditorAgentFeatureCode[],
  extraRegistered?: readonly EditorAgentFeatureCode[],
): EditorAgentFeatureCode[] {
  const unique = new Set<EditorAgentFeatureCode>(['agent.tools.write']);
  const authoritative = AUTHORITATIVE_L2_TOOL_REQUIRED_FEATURES[toolName];
  if (authoritative) {
    for (const feat of authoritative) {
      unique.add(feat);
    }
  }
  if (extraRegistered) {
    for (const feat of extraRegistered) {
      if (feat) unique.add(feat);
    }
  }
  for (const item of features) {
    if (item) unique.add(item);
  }
  return [...unique];
}

function cloneFrozenArgs(args: Record<string, unknown>): Record<string, unknown> {
  return JSON.parse(JSON.stringify(args ?? {})) as Record<string, unknown>;
}

function inferPayloadEntityImpactCount(frozenArgs: Record<string, unknown>): number | undefined {
  const candidates: number[] = [];
  const pushIfFinite = (val: unknown) => {
    if (typeof val === 'number' && Number.isFinite(val) && val >= 0) {
      candidates.push(Math.floor(val));
    }
  };

  if (Array.isArray(frozenArgs.targetEntityIds)) {
    candidates.push(frozenArgs.targetEntityIds.length);
  }
  if (Array.isArray(frozenArgs.changes)) {
    candidates.push(frozenArgs.changes.length);
  }
  if (Array.isArray(frozenArgs.adjustments)) {
    candidates.push(frozenArgs.adjustments.length);
  }

  const frozenBatch = (frozenArgs.frozenBatch ?? frozenArgs.frozenAdjustments) as
    | Record<string, unknown>
    | undefined;
  if (frozenBatch && typeof frozenBatch === 'object' && Array.isArray(frozenBatch.mutations)) {
    candidates.push(frozenBatch.mutations.length);
  }

  const rawPlan = (frozenArgs.plan ?? frozenArgs.frozenPlan) as
    | Record<string, unknown>
    | undefined;
  const plan =
    rawPlan &&
    typeof rawPlan === 'object' &&
    !Array.isArray(rawPlan) &&
    typeof rawPlan.frozenPlan === 'object' &&
    rawPlan.frozenPlan !== null
      ? (rawPlan.frozenPlan as Record<string, unknown>)
      : rawPlan;

  if (plan && typeof plan === 'object' && !Array.isArray(plan)) {
    const counts = plan.counts as Record<string, unknown> | undefined;
    if (counts && typeof counts === 'object') {
      pushIfFinite(counts.totalEntities);
    }
    pushIfFinite(plan.createdCount);
    if (Array.isArray(plan.entities)) {
      candidates.push(plan.entities.length);
    }
    if (Array.isArray(plan.placements)) {
      candidates.push(plan.placements.length);
    }
    if (Array.isArray(plan.items)) {
      candidates.push(plan.items.length);
    }
    if (Array.isArray(plan.entitiesToCreate) || Array.isArray(plan.entityUpdates)) {
      const createLen = Array.isArray(plan.entitiesToCreate) ? plan.entitiesToCreate.length : 0;
      const updateLen = Array.isArray(plan.entityUpdates) ? plan.entityUpdates.length : 0;
      const folderLen = plan.folderToCreate ? 1 : 0;
      candidates.push(createLen + updateLen + folderLen);
    }
    if (Array.isArray(plan.parametersToUpsert) || Array.isArray(plan.rulesToAppend)) {
      const pLen = Array.isArray(plan.parametersToUpsert) ? plan.parametersToUpsert.length : 0;
      const rLen = Array.isArray(plan.rulesToAppend) ? plan.rulesToAppend.length : 0;
      candidates.push(pLen + rLen);
    }
    if (
      plan.schema === 'zending.editor-agent.gis-setup-plan' ||
      Array.isArray(plan.fencesToCreate)
    ) {
      const fencesLen = Array.isArray(plan.fencesToCreate) ? plan.fencesToCreate.length : 0;
      candidates.push(Math.max(1, fencesLen));
    }
    if (
      plan.schema === 'zending.editor-agent.twin-wiring-plan' ||
      Array.isArray(plan.aisleAssignments) ||
      Array.isArray(plan.telemetryToAttach) ||
      Array.isArray(plan.gpsTelemetryToAttach)
    ) {
      const codeFixLen =
        plan.assetCodeFixes && typeof plan.assetCodeFixes === 'object'
          ? Object.keys(plan.assetCodeFixes).length
          : 0;
      const aisleLen = Array.isArray(plan.aisleAssignments) ? plan.aisleAssignments.length : 0;
      const teleLen = Array.isArray(plan.telemetryToAttach) ? plan.telemetryToAttach.length : 0;
      const gpsLen = Array.isArray(plan.gpsTelemetryToAttach)
        ? plan.gpsTelemetryToAttach.length
        : 0;
      const inspectLen = Array.isArray(plan.inspectionsToAttach)
        ? plan.inspectionsToAttach.length
        : 0;
      const extraEnts =
        (plan.clickBindingEntityToCreate ? 1 : 0) +
        (plan.alarmEntityToCreate ? 1 : 0) +
        (plan.floatingBoardEntityToCreate ? 1 : 0) +
        (plan.buildingScanEntityToCreate ? 1 : 0);
      candidates.push(codeFixLen + aisleLen + teleLen + gpsLen + inspectLen + extraEnts);
    }
  }

  return candidates.length > 0 ? Math.max(...candidates) : undefined;
}

function inferEntityImpactCount(
  explicitCount: number | undefined,
  frozenArgs: Record<string, unknown>,
): number | undefined {
  const validExplicit =
    typeof explicitCount === 'number' && Number.isFinite(explicitCount) && explicitCount >= 0
      ? Math.floor(explicitCount)
      : undefined;
  const payloadCount = inferPayloadEntityImpactCount(frozenArgs);
  if (validExplicit !== undefined && payloadCount !== undefined) {
    return Math.max(validExplicit, payloadCount);
  }
  return payloadCount ?? validExplicit;
}

/**
 * L2 场景写操作一次性人工二次确认单服务：
 * - 签发与消费双阶段强制校验 agent.tools.write + 对应领域功能授权 + maxEntitiesPerConfirm 商业配额；
 * - 严格冻结参数（JSON 快照深拷贝）并记录目标 sceneSessionId，杜绝确认后参数被篡改或切场景误写；
 * - 单进程同步原子 CAS 状态翻转（PENDING -> CONFIRMED），彻底阻止并发或重复重放消费。
 */
export class AgentConfirmationService {
  private readonly licenseService: AgentLicenseService;
  private readonly ttlMs: number;
  private readonly clock: () => Date;
  private onAuditEvent?: (event: AgentConfirmationAuditEvent) => void;
  private readonly entriesByToken = new Map<string, InternalConfirmationEntry>();
  private readonly registeredToolFeatures = new Map<string, readonly EditorAgentFeatureCode[]>();

  constructor(options: AgentConfirmationServiceOptions) {
    this.licenseService = options.licenseService;
    this.ttlMs = options.ttlMs ?? EDITOR_AGENT_CONFIRM_TOKEN_TTL_MS;
    this.clock = options.clock ?? (() => new Date());
    this.onAuditEvent = options.onAuditEvent;
  }

  setAuditEventHandler(handler: ((event: AgentConfirmationAuditEvent) => void) | undefined): void {
    this.onAuditEvent = handler;
  }

  registerToolRequiredFeatures(
    toolName: string,
    requiredFeatures: readonly EditorAgentFeatureCode[],
  ): void {
    const clean = toolName.trim();
    if (!clean) return;
    this.registeredToolFeatures.set(clean, [...requiredFeatures]);
  }

  issue(request: EditorAgentIssueConfirmationRequest): EditorAgentIssueConfirmationResult {
    const toolName = typeof request.toolName === 'string' ? request.toolName.trim() : '';
    const title = typeof request.title === 'string' ? request.title.trim() : '';
    const summary = typeof request.summary === 'string' ? request.summary.trim() : '';
    const nowIso = this.clock().toISOString();

    if (!toolName || !title) {
      return {
        ok: false,
        errorCode: 'AGENT_CONFIRM_INVALID_REQUEST',
        errorMessage: '签发二次确认单必须提供合法的 toolName 与 title。',
        confirmation: null,
        card: null,
      };
    }

    const requiredFeatures = normalizeRequiredFeatures(
      toolName,
      request.requiredFeatures ?? [],
      this.registeredToolFeatures.get(toolName),
    );
    let licenseStatus;
    try {
      licenseStatus = this.licenseService.assertFeatures(requiredFeatures);
    } catch (error) {
      const code =
        error instanceof EditorAgentLicenseError
          ? error.code
          : 'EDITOR_AGENT_LICENSE_FEATURE_DENIED';
      const message = error instanceof Error ? error.message : String(error);
      this.emitAudit({
        action: 'CONFIRMATION_REJECTED',
        sessionId: request.sessionId ?? null,
        sceneSessionId: request.sceneSessionId ?? null,
        toolName,
        reason: message,
        timestamp: nowIso,
      });
      return {
        ok: false,
        errorCode: code,
        errorMessage: message,
        confirmation: null,
        card: null,
      };
    }

    const safeObj =
      request.frozenArgs &&
      typeof request.frozenArgs === 'object' &&
      !Array.isArray(request.frozenArgs)
        ? request.frozenArgs
        : {};

    const entityImpactCount = inferEntityImpactCount(request.entityImpactCount, safeObj);
    if (entityImpactCount !== undefined) {
      const quotaCheck = checkEditorAgentQuota(
        licenseStatus,
        'maxEntitiesPerConfirm',
        entityImpactCount,
        '单次确认创建/修改实体上限',
      );
      if (!quotaCheck.ok) {
        this.emitAudit({
          action: 'CONFIRMATION_REJECTED',
          sessionId: request.sessionId ?? null,
          sceneSessionId: request.sceneSessionId ?? null,
          toolName,
          entityImpactCount,
          reason: quotaCheck.errorMessage,
          timestamp: nowIso,
        });
        return {
          ok: false,
          errorCode: 'EDITOR_AGENT_LICENSE_QUOTA_EXCEEDED',
          errorMessage: quotaCheck.errorMessage,
          confirmation: null,
          card: null,
        };
      }
    }

    let frozenArgsJson: string;
    try {
      frozenArgsJson = JSON.stringify(safeObj);
    } catch {
      return {
        ok: false,
        errorCode: 'AGENT_CONFIRM_ARGS_NOT_SERIALIZABLE',
        errorMessage: '确认单冻结参数无法序列化为纯 JSON。',
        confirmation: null,
        card: null,
      };
    }

    this.pruneOldEntries();

    const nowMs = this.clock().getTime();
    const expiresAtMs = nowMs + this.ttlMs;
    const createdAt = new Date(nowMs).toISOString();
    const expiresAt = new Date(expiresAtMs).toISOString();
    const confirmationId = `cfm_${randomUUID()}`;
    const confirmToken = `cdp_act_${randomBytes(24).toString('base64url')}`;
    const sceneSessionId =
      typeof request.sceneSessionId === 'string' && request.sceneSessionId.trim()
        ? request.sceneSessionId.trim()
        : typeof safeObj.__sceneSessionId === 'string' && safeObj.__sceneSessionId.trim()
          ? safeObj.__sceneSessionId.trim()
          : null;
    const undoHint =
      typeof request.undoHint === 'string' && request.undoHint.trim()
        ? request.undoHint.trim()
        : DEFAULT_UNDO_HINT;
    const previewItems = Array.isArray(request.previewItems)
      ? request.previewItems
          .filter(
            (item) =>
              item &&
              typeof item.label === 'string' &&
              typeof item.value === 'string',
          )
          .map((item) => ({ label: item.label.trim(), value: item.value.trim() }))
      : [];

    const record: EditorAgentConfirmationRecord = {
      confirmationId,
      confirmToken,
      sessionId: typeof request.sessionId === 'string' ? request.sessionId : null,
      ...(sceneSessionId ? { sceneSessionId } : {}),
      ...(entityImpactCount !== undefined ? { entityImpactCount } : {}),
      toolName,
      title,
      summary: summary || title,
      riskTier: 'L2',
      requiredFeatures,
      previewItems,
      undoHint,
      status: 'PENDING',
      createdAt,
      expiresAt,
    };

    this.entriesByToken.set(confirmToken, {
      record,
      frozenArgsJson,
      expiresAtMs,
    });

    this.emitAudit({
      action: 'CONFIRMATION_ISSUED',
      confirmationId,
      sessionId: record.sessionId,
      sceneSessionId,
      toolName,
      entityImpactCount,
      timestamp: createdAt,
    });

    const card: ActionConfirmationCardPayload = {
      cardType: 'action_confirmation',
      confirmationId: record.confirmationId,
      confirmToken: record.confirmToken,
      ...(sceneSessionId ? { sceneSessionId } : {}),
      ...(entityImpactCount !== undefined ? { entityImpactCount } : {}),
      toolName: record.toolName,
      title: record.title,
      summary: record.summary,
      riskTier: 'L2',
      requiredFeatures: [...record.requiredFeatures],
      previewItems: [...record.previewItems],
      undoHint: record.undoHint,
      status: 'PENDING',
      createdAt: record.createdAt,
      expiresAt: record.expiresAt,
    };

    return {
      ok: true,
      errorCode: null,
      errorMessage: null,
      confirmation: { ...record, requiredFeatures: [...record.requiredFeatures] },
      card,
    };
  }

  /**
   * 原子单次消费 confirmToken（CAS）：
   * 校验当前授权仍然包含 agent.tools.write + 领域功能项、配额未越界、未过期且状态严格为 PENDING，随后立即翻转为 CONFIRMED 并返回冻结参数。
   */
  consume(confirmToken: string): EditorAgentConsumeConfirmationResult {
    const token = typeof confirmToken === 'string' ? confirmToken.trim() : '';
    if (!token) {
      return {
        ok: false,
        errorCode: 'AGENT_CONFIRM_TOKEN_REQUIRED',
        errorMessage: '缺少二次确认令牌 confirmToken。',
        confirmation: null,
        frozenArgs: null,
      };
    }

    const entry = this.entriesByToken.get(token);
    if (!entry) {
      return {
        ok: false,
        errorCode: 'AGENT_CONFIRM_NOT_FOUND',
        errorMessage: '二次确认单不存在或已失效，请重新生成预览方案后再确认。',
        confirmation: null,
        frozenArgs: null,
      };
    }

    let licenseStatus;
    try {
      licenseStatus = this.licenseService.assertFeatures(entry.record.requiredFeatures);
    } catch (error) {
      const code =
        error instanceof EditorAgentLicenseError
          ? error.code
          : 'EDITOR_AGENT_LICENSE_FEATURE_DENIED';
      const message = error instanceof Error ? error.message : String(error);
      return {
        ok: false,
        errorCode: code,
        errorMessage: message,
        confirmation: { ...entry.record },
        frozenArgs: null,
      };
    }

    if (entry.record.entityImpactCount !== undefined) {
      const quotaCheck = checkEditorAgentQuota(
        licenseStatus,
        'maxEntitiesPerConfirm',
        entry.record.entityImpactCount,
        '单次确认创建/修改实体上限',
      );
      if (!quotaCheck.ok) {
        return {
          ok: false,
          errorCode: 'EDITOR_AGENT_LICENSE_QUOTA_EXCEEDED',
          errorMessage: quotaCheck.errorMessage,
          confirmation: { ...entry.record },
          frozenArgs: null,
        };
      }
    }

    const nowMs = this.clock().getTime();
    if (entry.record.status === 'PENDING' && nowMs >= entry.expiresAtMs) {
      entry.record.status = 'EXPIRED';
    }

    if (entry.record.status === 'CONFIRMED') {
      return {
        ok: false,
        errorCode: 'AGENT_CONFIRM_ALREADY_USED',
        errorMessage: '该二次确认单已执行过一次，一次性令牌禁止重复消费。',
        confirmation: { ...entry.record },
        frozenArgs: null,
      };
    }
    if (entry.record.status === 'CANCELLED') {
      return {
        ok: false,
        errorCode: 'AGENT_CONFIRM_CANCELLED',
        errorMessage: '该二次确认单已被取消。',
        confirmation: { ...entry.record },
        frozenArgs: null,
      };
    }
    if (entry.record.status === 'EXPIRED') {
      return {
        ok: false,
        errorCode: 'AGENT_CONFIRM_EXPIRED',
        errorMessage: '该二次确认单已超过有效期，请重新发起方案预览。',
        confirmation: { ...entry.record },
        frozenArgs: null,
      };
    }

    // 原子 CAS 状态翻转：PENDING -> CONFIRMED
    entry.record.status = 'CONFIRMED';
    const frozenArgs = cloneFrozenArgs(
      JSON.parse(entry.frozenArgsJson) as Record<string, unknown>,
    );

    this.emitAudit({
      action: 'CONFIRMATION_CONSUMED',
      confirmationId: entry.record.confirmationId,
      sessionId: entry.record.sessionId,
      sceneSessionId: entry.record.sceneSessionId ?? null,
      toolName: entry.record.toolName,
      entityImpactCount: entry.record.entityImpactCount,
      timestamp: new Date(nowMs).toISOString(),
    });

    return {
      ok: true,
      errorCode: null,
      errorMessage: null,
      confirmation: { ...entry.record, requiredFeatures: [...entry.record.requiredFeatures] },
      frozenArgs,
    };
  }

  cancel(confirmToken: string): EditorAgentCancelConfirmationResult {
    const token = typeof confirmToken === 'string' ? confirmToken.trim() : '';
    const entry = token ? this.entriesByToken.get(token) : undefined;
    if (!entry) {
      return { ok: false, confirmation: null };
    }
    if (entry.record.status === 'PENDING') {
      entry.record.status = 'CANCELLED';
      this.emitAudit({
        action: 'CONFIRMATION_CANCELLED',
        confirmationId: entry.record.confirmationId,
        sessionId: entry.record.sessionId,
        sceneSessionId: entry.record.sceneSessionId ?? null,
        toolName: entry.record.toolName,
        timestamp: this.clock().toISOString(),
      });
    }
    return {
      ok: true,
      confirmation: { ...entry.record, requiredFeatures: [...entry.record.requiredFeatures] },
    };
  }

  private emitAudit(event: AgentConfirmationAuditEvent): void {
    try {
      this.onAuditEvent?.(event);
    } catch {
      // 忽略审计回调异常
    }
  }

  private pruneOldEntries(): void {
    if (this.entriesByToken.size < MAX_STORED_CONFIRMATIONS) return;
    const nowMs = this.clock().getTime();
    for (const [token, entry] of this.entriesByToken.entries()) {
      if (entry.record.status !== 'PENDING' || nowMs >= entry.expiresAtMs) {
        this.entriesByToken.delete(token);
      }
      if (this.entriesByToken.size < MAX_STORED_CONFIRMATIONS * 0.75) break;
    }
    while (this.entriesByToken.size >= MAX_STORED_CONFIRMATIONS) {
      const oldestKey = this.entriesByToken.keys().next().value;
      if (!oldestKey) break;
      this.entriesByToken.delete(oldestKey);
    }
  }
}
