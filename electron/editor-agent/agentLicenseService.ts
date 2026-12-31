import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { EditorMachineFingerprint } from '../license/editorMachineFingerprint.ts';
import {
  EDITOR_AGENT_LICENSE_CLOCK_ROLLBACK_TOLERANCE_MS,
  EDITOR_AGENT_LICENSE_EXPIRING_SOON_MS,
  EDITOR_AGENT_LICENSE_MAX_BYTES,
  EditorAgentLicenseError,
  errorCodeForEditorAgentLicenseStatus,
  formatEditorAgentFeatureLabel,
  getEditorAgentUtf8ByteLength,
  hasEditorAgentFeature,
  isAllowedEditorAgentLicenseFileName,
  type EditorAgentFeatureCode,
  type EditorAgentLicenseActivateResult,
  type EditorAgentLicenseDeactivateResult,
  type EditorAgentLicenseErrorCode,
  type EditorAgentLicenseSource,
  type EditorAgentLicenseStatus,
  type EditorAgentLicenseStatusSnapshot,
} from '../shared/editorAgent.ts';
import { AgentLicenseStore, type AgentSafeStorageCipher } from './agentLicenseStore.ts';
import {
  AgentLicenseVerifier,
  type ParsedEditorAgentLicensePayload,
} from './agentLicenseVerifier.ts';

const CACHE_TTL_MS = 30 * 1000;
const LAST_SEEN_ADVANCE_INTERVAL_MS = 5 * 60 * 1000;
const INSTALL_DIR_AGENT_LICENSE_FILENAME = 'editor-agent-license.lic';
const DAY_MS = 24 * 60 * 60 * 1000;
const strictUtf8Decoder = new TextDecoder('utf-8', { fatal: true });

export interface AgentLicenseServiceOptions {
  userDataDir?: string;
  safeStorage?: AgentSafeStorageCipher | null;
  installDir?: string | null;
  /** 外部挂载智能体离线授权文件路径；默认读取 TWIN_EDITOR_AGENT_LICENSE_FILE_PATH。 */
  envLicenseFilePath?: string | null;
  /** 外部替换验签公钥路径；默认读取 TWIN_EDITOR_AGENT_PUBLIC_KEY_PATH。 */
  envPublicKeyPath?: string | null;
  store?: AgentLicenseStore;
  verifier?: AgentLicenseVerifier;
  machineFingerprint?: EditorMachineFingerprint;
  clock?: () => Date;
}

export type AgentLicenseStatusListener = (status: EditorAgentLicenseStatusSnapshot) => void;

interface CachedAgentLicenseSnapshot {
  snapshot: EditorAgentLicenseStatusSnapshot;
  expiresAtMs: number | null;
  notBeforeMs: number | null;
  watermarkMs: number | null;
  cachedAtWallMs: number;
  cachedAtMonoMs: number;
}

interface ResolvedAgentLicenseCandidate {
  source: EditorAgentLicenseSource;
  rawLicenseKey: string | null;
  activatedAt: string | null;
  fileReadError: { code: EditorAgentLicenseErrorCode; message: string } | null;
}

function nowMonotonicMs(): number {
  return Number(process.hrtime.bigint() / 1_000_000n);
}

function maxTimestamp(a: number | null, b: number | null): number | null {
  if (a === null) return b;
  if (b === null) return a;
  return a >= b ? a : b;
}

function statusSnapshotChanged(
  prev: EditorAgentLicenseStatusSnapshot | null,
  next: EditorAgentLicenseStatusSnapshot,
): boolean {
  if (!prev) return false;
  return (
    prev.licensed !== next.licensed ||
    prev.status !== next.status ||
    prev.errorCode !== next.errorCode ||
    prev.licenseId !== next.licenseId ||
    prev.expiresAt !== next.expiresAt ||
    prev.remainingDays !== next.remainingDays ||
    prev.source !== next.source ||
    prev.features.join(',') !== next.features.join(',') ||
    prev.message !== next.message
  );
}

/** 校验并解码智能体离线授权文件字节（.lic/.txt、<=64KB、无 NUL、严格 UTF-8）。 */
export function decodeValidatedAgentLicenseFileBytes(
  fileName: string,
  bytes: Uint8Array,
):
  | { ok: true; text: string }
  | { ok: false; errorCode: EditorAgentLicenseErrorCode; errorMessage: string } {
  if (!isAllowedEditorAgentLicenseFileName(fileName)) {
    return {
      ok: false,
      errorCode: 'EDITOR_AGENT_LICENSE_FILE_INVALID',
      errorMessage: '仅支持导入 .lic 或 .txt 智能体离线授权文件。',
    };
  }
  if (!bytes || bytes.byteLength === 0) {
    return {
      ok: false,
      errorCode: 'EDITOR_AGENT_LICENSE_FILE_INVALID',
      errorMessage: '智能体授权文件内容为空，请选择有效的离线授权文件。',
    };
  }
  if (bytes.byteLength > EDITOR_AGENT_LICENSE_MAX_BYTES) {
    return {
      ok: false,
      errorCode: 'EDITOR_AGENT_LICENSE_FILE_TOO_LARGE',
      errorMessage: '智能体授权文件大小不能超过 64KB。',
    };
  }
  for (let i = 0; i < bytes.byteLength; i += 1) {
    if (bytes[i] === 0) {
      return {
        ok: false,
        errorCode: 'EDITOR_AGENT_LICENSE_FILE_INVALID',
        errorMessage: '智能体授权文件包含非法二进制空字节，请导入纯文本 UTF-8 授权文件。',
      };
    }
  }
  let text: string;
  try {
    text = strictUtf8Decoder.decode(bytes);
  } catch {
    return {
      ok: false,
      errorCode: 'EDITOR_AGENT_LICENSE_FILE_INVALID',
      errorMessage: '智能体授权文件不是合法 UTF-8 纯文本。',
    };
  }
  if (text.length > 0 && text.charCodeAt(0) === 0xfeff) {
    text = text.slice(1);
  }
  if (!text.trim()) {
    return {
      ok: false,
      errorCode: 'EDITOR_AGENT_LICENSE_FILE_INVALID',
      errorMessage: '智能体授权文件内容为空。',
    };
  }
  return { ok: true, text };
}

/**
 * 数字孪生 3D 编辑器智能体（zending-3d-editor-agent）独立商业授权服务：
 * - 与基础编辑器授权完全分离：基础编辑器无智能体授权时 100% 正常工作，智能体入口保持隐藏；
 * - 每次评估对 licenseKey 原文实时执行 Ed25519 数字签名与 productCode 校验；
 * - 严格按功能包（agent.chat / agent.tools.write / agent.cad.build / agent.optimize / agent.parametric / agent.knowledge）动态门控；
 * - 零私钥、零免验签环境变量后门。
 */
export class AgentLicenseService {
  private readonly store: AgentLicenseStore;
  private readonly verifier: AgentLicenseVerifier;
  private readonly machineFingerprint: EditorMachineFingerprint;
  private readonly clock: () => Date;
  private readonly installDir: string | null;
  private readonly envLicenseFilePath: string | null;

  private readonly listeners = new Set<AgentLicenseStatusListener>();
  private cached: CachedAgentLicenseSnapshot | null = null;
  private lastNotifiedSnapshot: EditorAgentLicenseStatusSnapshot | null = null;
  private processMaxObservedMs: number | null = null;
  private lastPersistedAdvanceMs: number | null = null;

  constructor(options: AgentLicenseServiceOptions) {
    this.store =
      options.store ??
      new AgentLicenseStore({
        userDataDir: options.userDataDir,
        safeStorage: options.safeStorage,
      });
    this.verifier =
      options.verifier ??
      new AgentLicenseVerifier({
        envPublicKeyPath: options.envPublicKeyPath,
        installDir: options.installDir,
        userDataDir: options.userDataDir,
      });
    this.machineFingerprint = options.machineFingerprint ?? new EditorMachineFingerprint();
    this.clock = options.clock ?? (() => new Date());
    this.installDir = options.installDir ? path.resolve(options.installDir) : null;
    if (options.envLicenseFilePath !== undefined) {
      this.envLicenseFilePath = options.envLicenseFilePath?.trim() || null;
    } else {
      const envPath = process.env.TWIN_EDITOR_AGENT_LICENSE_FILE_PATH?.trim();
      this.envLicenseFilePath = envPath ? envPath : null;
    }
  }

  getStatus(): EditorAgentLicenseStatusSnapshot {
    return this.getOrEvaluateSnapshot().snapshot;
  }

  isLicensed(): boolean {
    return this.getStatus().licensed;
  }

  hasFeature(feature: EditorAgentFeatureCode): boolean {
    return hasEditorAgentFeature(this.getStatus(), feature);
  }

  assertLicensed(): EditorAgentLicenseStatusSnapshot {
    const status = this.getStatus();
    if (!status.licensed) {
      const code =
        status.errorCode ??
        errorCodeForEditorAgentLicenseStatus(status.status) ??
        'EDITOR_AGENT_LICENSE_REQUIRED';
      const message =
        status.message.trim() ||
        '当前尚未激活有效的 3D 编辑器智能体授权，请先在顶部工具栏「智能体授权」完成离线激活。';
      throw new EditorAgentLicenseError(code, message, status.status);
    }
    return status;
  }

  assertFeatures(requiredFeatures: readonly EditorAgentFeatureCode[]): EditorAgentLicenseStatusSnapshot {
    const status = this.assertLicensed();
    for (const feature of requiredFeatures) {
      if (!hasEditorAgentFeature(status, feature)) {
        const label = formatEditorAgentFeatureLabel(feature);
        throw new EditorAgentLicenseError(
          'EDITOR_AGENT_LICENSE_FEATURE_DENIED',
          `当前智能体授权未包含「${label}」(${feature}) 功能权限。`,
          status.status,
        );
      }
    }
    return status;
  }

  activate(rawLicenseKey: string): EditorAgentLicenseActivateResult {
    const verification = this.verifier.verify(rawLicenseKey);
    if (!verification.valid) {
      return {
        ok: false,
        errorCode: verification.errorCode,
        errorMessage: verification.errorMessage,
        status: this.getStatus(),
      };
    }

    const payload = verification.payload;
    const currentMachineCode = this.machineFingerprint.getMachineCode();
    if (
      payload.machineBindingMode === 'BOUND' &&
      !payload.machineCodes.includes(currentMachineCode)
    ) {
      return {
        ok: false,
        errorCode: 'EDITOR_AGENT_LICENSE_MACHINE_MISMATCH',
        errorMessage: `智能体授权绑定的机器码（${payload.machineCodes.join(', ')}）与本机机器码（${currentMachineCode}）不匹配。`,
        status: this.getStatus(),
      };
    }

    const nowMs = this.clock().getTime();
    const historyWatermarkMs = this.resolveWatermarkMs();
    if (
      historyWatermarkMs !== null &&
      nowMs < historyWatermarkMs - EDITOR_AGENT_LICENSE_CLOCK_ROLLBACK_TOLERANCE_MS
    ) {
      return {
        ok: false,
        errorCode: 'EDITOR_AGENT_LICENSE_CLOCK_ROLLBACK',
        errorMessage: '检测到系统时间相对历史记录回拨超过 24 小时，请先校准系统时间后再激活智能体授权。',
        status: this.getStatus(),
      };
    }

    if (nowMs < payload.notBeforeMs) {
      return {
        ok: false,
        errorCode: 'EDITOR_AGENT_LICENSE_NOT_YET_VALID',
        errorMessage: `该智能体授权码尚未到达生效时间（生效时间：${payload.notBefore}）。`,
        status: this.getStatus(),
      };
    }

    if (payload.expiresAtMs !== null && nowMs >= payload.expiresAtMs) {
      return {
        ok: false,
        errorCode: 'EDITOR_AGENT_LICENSE_EXPIRED',
        errorMessage: `该智能体授权码已于 ${payload.expiresAt} 过期，请联系厂商续期后重新激活。`,
        status: this.getStatus(),
      };
    }

    const nowIso = new Date(nowMs).toISOString();
    const effectiveWatermarkMs = maxTimestamp(historyWatermarkMs, nowMs) ?? nowMs;
    this.store.saveActivatedRecord(verification.normalizedLicenseKey, nowIso);
    this.persistWatermarkSafe(effectiveWatermarkMs);
    this.updateProcessObservedMs(effectiveWatermarkMs);

    this.invalidateCache();
    const nextStatus = this.getOrEvaluateSnapshot(false).snapshot;
    this.notifyListeners(nextStatus);
    return {
      ok: true,
      errorCode: null,
      errorMessage: null,
      status: nextStatus,
    };
  }

  activateFromFileBytes(fileName: string, bytes: Uint8Array): EditorAgentLicenseActivateResult {
    const decoded = decodeValidatedAgentLicenseFileBytes(fileName, bytes);
    if (!decoded.ok) {
      return {
        ok: false,
        errorCode: decoded.errorCode,
        errorMessage: decoded.errorMessage,
        status: this.getStatus(),
      };
    }
    return this.activate(decoded.text);
  }

  activateFromFileContent(fileName: string, content: string): EditorAgentLicenseActivateResult {
    if (!isAllowedEditorAgentLicenseFileName(fileName)) {
      return {
        ok: false,
        errorCode: 'EDITOR_AGENT_LICENSE_FILE_INVALID',
        errorMessage: '仅支持导入 .lic 或 .txt 智能体离线授权文件。',
        status: this.getStatus(),
      };
    }
    if (typeof content !== 'string' || !content.trim()) {
      return {
        ok: false,
        errorCode: 'EDITOR_AGENT_LICENSE_FILE_INVALID',
        errorMessage: '智能体授权文件内容为空，请检查文件内容后重试。',
        status: this.getStatus(),
      };
    }
    if (content.includes('\u0000')) {
      return {
        ok: false,
        errorCode: 'EDITOR_AGENT_LICENSE_FILE_INVALID',
        errorMessage: '智能体授权文件包含非法空字节，请导入纯文本 UTF-8 授权文件。',
        status: this.getStatus(),
      };
    }
    if (getEditorAgentUtf8ByteLength(content) > EDITOR_AGENT_LICENSE_MAX_BYTES) {
      return {
        ok: false,
        errorCode: 'EDITOR_AGENT_LICENSE_FILE_TOO_LARGE',
        errorMessage: '智能体授权文件大小不能超过 64KB。',
        status: this.getStatus(),
      };
    }
    return this.activate(content);
  }

  deactivate(): EditorAgentLicenseDeactivateResult {
    const nowMs = this.clock().getTime();
    const nowIso = new Date(nowMs).toISOString();
    const effectiveWatermarkMs = maxTimestamp(this.resolveWatermarkMs(), nowMs);
    if (effectiveWatermarkMs !== null) {
      this.persistWatermarkSafe(effectiveWatermarkMs);
      this.updateProcessObservedMs(effectiveWatermarkMs);
    }
    this.store.deactivateRecord(nowIso);
    this.invalidateCache();
    const nextStatus = this.getOrEvaluateSnapshot(false).snapshot;
    this.notifyListeners(nextStatus);
    return {
      ok: true,
      status: nextStatus,
    };
  }

  subscribe(listener: AgentLicenseStatusListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  invalidateCache(): void {
    this.cached = null;
  }

  private getOrEvaluateSnapshot(emitOnChange = true): CachedAgentLicenseSnapshot {
    const nowMonoMs = nowMonotonicMs();
    const nowWallMs = this.clock().getTime();
    const existing = this.cached;
    if (existing && this.isCacheFresh(existing, nowMonoMs, nowWallMs)) {
      return existing;
    }
    const evaluated = this.evaluateFresh(nowMonoMs, nowWallMs);
    this.cached = evaluated;

    if (emitOnChange) {
      if (statusSnapshotChanged(this.lastNotifiedSnapshot, evaluated.snapshot)) {
        this.notifyListeners(evaluated.snapshot);
      } else if (this.lastNotifiedSnapshot === null) {
        this.lastNotifiedSnapshot = evaluated.snapshot;
      }
    }
    return evaluated;
  }

  private isCacheFresh(
    cached: CachedAgentLicenseSnapshot,
    nowMonoMs: number,
    nowWallMs: number,
  ): boolean {
    if (nowMonoMs - cached.cachedAtMonoMs >= CACHE_TTL_MS) return false;
    if (Math.abs(nowWallMs - cached.cachedAtWallMs) >= CACHE_TTL_MS) return false;
    if (
      cached.watermarkMs !== null &&
      nowWallMs < cached.watermarkMs - EDITOR_AGENT_LICENSE_CLOCK_ROLLBACK_TOLERANCE_MS
    ) {
      return false;
    }
    if (cached.expiresAtMs !== null && nowWallMs >= cached.expiresAtMs && cached.snapshot.licensed) {
      return false;
    }
    if (
      cached.notBeforeMs !== null &&
      nowWallMs >= cached.notBeforeMs &&
      cached.snapshot.status === 'NOT_YET_VALID'
    ) {
      return false;
    }
    if (
      cached.expiresAtMs !== null &&
      cached.snapshot.status === 'ACTIVE' &&
      nowWallMs + EDITOR_AGENT_LICENSE_EXPIRING_SOON_MS >= cached.expiresAtMs
    ) {
      return false;
    }
    return true;
  }

  private evaluateFresh(nowMonoMs: number, nowWallMs: number): CachedAgentLicenseSnapshot {
    const currentMachineCode = this.machineFingerprint.getMachineCode();
    const publicKeyFingerprint = this.verifier.getPublicKeyFingerprint();
    const publicKeySource = this.verifier.getPublicKeySource();
    const checkedAt = new Date(nowWallMs).toISOString();

    const candidate = this.resolveLicenseCandidate();
    if (candidate.fileReadError) {
      return {
        snapshot: this.buildEmptySnapshot({
          status: 'INVALID_SIGNATURE',
          errorCode: candidate.fileReadError.code,
          message: candidate.fileReadError.message,
          machineCode: currentMachineCode,
          publicKeyFingerprint,
          publicKeySource,
          source: candidate.source,
          activatedAt: null,
          checkedAt,
        }),
        expiresAtMs: null,
        notBeforeMs: null,
        watermarkMs: this.resolveWatermarkMs(),
        cachedAtWallMs: nowWallMs,
        cachedAtMonoMs: nowMonoMs,
      };
    }

    if (!candidate.rawLicenseKey) {
      return {
        snapshot: this.buildEmptySnapshot({
          status: 'UNLICENSED',
          errorCode: 'EDITOR_AGENT_LICENSE_REQUIRED',
          message: '当前尚未激活 3D 编辑器智能体授权，请输入激活码或导入 .lic 文件解锁智能体能力。',
          machineCode: currentMachineCode,
          publicKeyFingerprint,
          publicKeySource,
          source: 'NONE',
          activatedAt: null,
          checkedAt,
        }),
        expiresAtMs: null,
        notBeforeMs: null,
        watermarkMs: this.resolveWatermarkMs(),
        cachedAtWallMs: nowWallMs,
        cachedAtMonoMs: nowMonoMs,
      };
    }

    const verified = this.verifier.verify(candidate.rawLicenseKey);
    if (!verified.valid) {
      return {
        snapshot: this.buildEmptySnapshot({
          status: 'INVALID_SIGNATURE',
          errorCode: verified.errorCode,
          message: verified.errorMessage,
          machineCode: currentMachineCode,
          publicKeyFingerprint,
          publicKeySource,
          source: candidate.source,
          activatedAt: candidate.activatedAt,
          checkedAt,
        }),
        expiresAtMs: null,
        notBeforeMs: null,
        watermarkMs: this.resolveWatermarkMs(),
        cachedAtWallMs: nowWallMs,
        cachedAtMonoMs: nowMonoMs,
      };
    }

    const payload = verified.payload;
    const watermarkMs = this.resolveWatermarkMs();

    if (
      watermarkMs !== null &&
      nowWallMs < watermarkMs - EDITOR_AGENT_LICENSE_CLOCK_ROLLBACK_TOLERANCE_MS
    ) {
      return this.buildPayloadCachedSnapshot({
        licensed: false,
        status: 'CLOCK_ROLLBACK',
        errorCode: 'EDITOR_AGENT_LICENSE_CLOCK_ROLLBACK',
        message: '检测到系统时钟相对历史运行水位回拨超过 24 小时，请校准本机时间后恢复智能体使用。',
        machineCode: currentMachineCode,
        publicKeyFingerprint,
        publicKeySource,
        source: candidate.source,
        payload,
        remainingDays: null,
        expiringSoon: false,
        activatedAt: candidate.activatedAt,
        checkedAt,
        watermarkMs,
        nowWallMs,
        nowMonoMs,
      });
    }

    if (
      payload.machineBindingMode === 'BOUND' &&
      !payload.machineCodes.includes(currentMachineCode)
    ) {
      return this.buildPayloadCachedSnapshot({
        licensed: false,
        status: 'MACHINE_MISMATCH',
        errorCode: 'EDITOR_AGENT_LICENSE_MACHINE_MISMATCH',
        message: `当前电脑机器码（${currentMachineCode}）与智能体授权绑定机器码（${payload.machineCodes.join(', ')}）不一致。`,
        machineCode: currentMachineCode,
        publicKeyFingerprint,
        publicKeySource,
        source: candidate.source,
        payload,
        remainingDays: null,
        expiringSoon: false,
        activatedAt: candidate.activatedAt,
        checkedAt,
        watermarkMs,
        nowWallMs,
        nowMonoMs,
      });
    }

    if (nowWallMs < payload.notBeforeMs) {
      return this.buildPayloadCachedSnapshot({
        licensed: false,
        status: 'NOT_YET_VALID',
        errorCode: 'EDITOR_AGENT_LICENSE_NOT_YET_VALID',
        message: `智能体授权尚未到达生效时间（${payload.notBefore}）。`,
        machineCode: currentMachineCode,
        publicKeyFingerprint,
        publicKeySource,
        source: candidate.source,
        payload,
        remainingDays: null,
        expiringSoon: false,
        activatedAt: candidate.activatedAt,
        checkedAt,
        watermarkMs,
        nowWallMs,
        nowMonoMs,
      });
    }

    if (payload.expiresAtMs !== null && nowWallMs >= payload.expiresAtMs) {
      return this.buildPayloadCachedSnapshot({
        licensed: false,
        status: 'EXPIRED',
        errorCode: 'EDITOR_AGENT_LICENSE_EXPIRED',
        message: `智能体授权已于 ${payload.expiresAt} 过期，请联系厂商续期并激活新的离线授权码。`,
        machineCode: currentMachineCode,
        publicKeyFingerprint,
        publicKeySource,
        source: candidate.source,
        payload,
        remainingDays: 0,
        expiringSoon: false,
        activatedAt: candidate.activatedAt,
        checkedAt,
        watermarkMs,
        nowWallMs,
        nowMonoMs,
      });
    }

    this.updateProcessObservedMs(nowWallMs);
    this.maybeAdvancePersistedWatermark(nowWallMs);
    const effectiveWatermarkMs = maxTimestamp(watermarkMs, nowWallMs);

    let remainingDays: number | null = null;
    let expiringSoon = false;
    let status: EditorAgentLicenseStatus = 'ACTIVE';
    let message = `3D 编辑器智能体授权有效（客户：${payload.customerName}）。`;

    if (payload.expiresAtMs !== null) {
      const remainingMs = payload.expiresAtMs - nowWallMs;
      remainingDays = Math.max(1, Math.ceil(remainingMs / DAY_MS));
      if (remainingMs <= EDITOR_AGENT_LICENSE_EXPIRING_SOON_MS) {
        expiringSoon = true;
        status = 'EXPIRING_SOON';
        message = `智能体授权即将到期（剩余 ${remainingDays} 天，到期时间：${payload.expiresAt}），请提前准备续期。`;
      }
    }

    return this.buildPayloadCachedSnapshot({
      licensed: true,
      status,
      errorCode: null,
      message,
      machineCode: currentMachineCode,
      publicKeyFingerprint,
      publicKeySource,
      source: candidate.source,
      payload,
      remainingDays,
      expiringSoon,
      activatedAt: candidate.activatedAt,
      checkedAt,
      watermarkMs: effectiveWatermarkMs,
      nowWallMs,
      nowMonoMs,
    });
  }

  private resolveLicenseCandidate(): ResolvedAgentLicenseCandidate {
    const localRecord = this.store.readRecord();
    if (localRecord && localRecord.active && localRecord.licenseKey) {
      return {
        source: 'LOCAL_STORE',
        rawLicenseKey: localRecord.licenseKey,
        activatedAt: localRecord.activatedAt,
        fileReadError: null,
      };
    }

    if (this.envLicenseFilePath) {
      return this.readExternalLicenseFile(this.envLicenseFilePath, 'ENV_FILE');
    }

    if (this.installDir) {
      const installFilePath = path.join(this.installDir, INSTALL_DIR_AGENT_LICENSE_FILENAME);
      if (existsSync(installFilePath)) {
        return this.readExternalLicenseFile(installFilePath, 'INSTALL_DIR_FILE');
      }
    }

    return {
      source: 'NONE',
      rawLicenseKey: null,
      activatedAt: null,
      fileReadError: null,
    };
  }

  private readExternalLicenseFile(
    filePath: string,
    source: 'ENV_FILE' | 'INSTALL_DIR_FILE',
  ): ResolvedAgentLicenseCandidate {
    try {
      if (!existsSync(filePath)) {
        return {
          source,
          rawLicenseKey: null,
          activatedAt: null,
          fileReadError: {
            code: 'EDITOR_AGENT_LICENSE_FILE_INVALID',
            message: `外部智能体授权文件不存在（${path.basename(filePath)}）。`,
          },
        };
      }
      const stat = statSync(filePath);
      if (!stat.isFile()) {
        return {
          source,
          rawLicenseKey: null,
          activatedAt: null,
          fileReadError: {
            code: 'EDITOR_AGENT_LICENSE_FILE_INVALID',
            message: `外部智能体授权路径不是普通文件（${path.basename(filePath)}）。`,
          },
        };
      }
      if (stat.size > EDITOR_AGENT_LICENSE_MAX_BYTES) {
        return {
          source,
          rawLicenseKey: null,
          activatedAt: null,
          fileReadError: {
            code: 'EDITOR_AGENT_LICENSE_FILE_TOO_LARGE',
            message: '外部智能体授权文件超过 64KB 上限。',
          },
        };
      }
      const bytes = readFileSync(filePath);
      const decoded = decodeValidatedAgentLicenseFileBytes(
        isAllowedEditorAgentLicenseFileName(filePath)
          ? path.basename(filePath)
          : 'editor-agent-external.lic',
        bytes,
      );
      if (!decoded.ok) {
        return {
          source,
          rawLicenseKey: null,
          activatedAt: null,
          fileReadError: {
            code: decoded.errorCode,
            message: decoded.errorMessage,
          },
        };
      }
      return {
        source,
        rawLicenseKey: decoded.text,
        activatedAt: null,
        fileReadError: null,
      };
    } catch {
      return {
        source,
        rawLicenseKey: null,
        activatedAt: null,
        fileReadError: {
          code: 'EDITOR_AGENT_LICENSE_FILE_INVALID',
          message: `无法读取外部挂载的智能体授权文件（${path.basename(filePath)}）。`,
        },
      };
    }
  }

  private resolveWatermarkMs(): number | null {
    const persisted = this.store.readWatermarkMs();
    return maxTimestamp(this.processMaxObservedMs, persisted);
  }

  private updateProcessObservedMs(timestampMs: number): void {
    if (this.processMaxObservedMs === null || timestampMs > this.processMaxObservedMs) {
      this.processMaxObservedMs = timestampMs;
    }
  }

  private maybeAdvancePersistedWatermark(nowWallMs: number): void {
    const persisted = this.lastPersistedAdvanceMs ?? this.store.readWatermarkMs();
    if (persisted === null || nowWallMs - persisted >= LAST_SEEN_ADVANCE_INTERVAL_MS) {
      this.persistWatermarkSafe(nowWallMs);
    }
  }

  private persistWatermarkSafe(timestampMs: number): void {
    try {
      const saved = this.store.advanceWatermarkMs(timestampMs);
      if (saved !== null) {
        this.lastPersistedAdvanceMs = maxTimestamp(this.lastPersistedAdvanceMs, saved);
      }
    } catch {
      // 落盘异常不阻断当前已验签请求，进程内最高水位仍继续生效
    }
  }

  private notifyListeners(snapshot: EditorAgentLicenseStatusSnapshot): void {
    this.lastNotifiedSnapshot = snapshot;
    for (const listener of this.listeners) {
      try {
        listener(snapshot);
      } catch {
        // 单个监听器错误不影响其他订阅者
      }
    }
  }

  private buildEmptySnapshot(params: {
    status: EditorAgentLicenseStatus;
    errorCode: EditorAgentLicenseErrorCode | null;
    message: string;
    machineCode: string;
    publicKeyFingerprint: string;
    publicKeySource: 'BUILTIN' | 'OVERRIDE_FILE';
    source: EditorAgentLicenseSource;
    activatedAt: string | null;
    checkedAt: string;
  }): EditorAgentLicenseStatusSnapshot {
    return {
      licensed: false,
      status: params.status,
      errorCode: params.errorCode,
      message: params.message,
      machineCode: params.machineCode,
      publicKeyFingerprint: params.publicKeyFingerprint,
      publicKeySource: params.publicKeySource,
      source: params.source,
      licenseId: null,
      productCode: null,
      customerName: null,
      edition: null,
      features: [],
      quotas: null,
      machineBindingMode: null,
      boundMachineCode: null,
      boundMachineCodes: [],
      issuedAt: null,
      notBefore: null,
      expiresAt: null,
      remainingDays: null,
      expiringSoon: false,
      remark: null,
      activatedAt: params.activatedAt,
      checkedAt: params.checkedAt,
    };
  }

  private buildPayloadCachedSnapshot(params: {
    licensed: boolean;
    status: EditorAgentLicenseStatus;
    errorCode: EditorAgentLicenseErrorCode | null;
    message: string;
    machineCode: string;
    publicKeyFingerprint: string;
    publicKeySource: 'BUILTIN' | 'OVERRIDE_FILE';
    source: EditorAgentLicenseSource;
    payload: ParsedEditorAgentLicensePayload;
    remainingDays: number | null;
    expiringSoon: boolean;
    activatedAt: string | null;
    checkedAt: string;
    watermarkMs: number | null;
    nowWallMs: number;
    nowMonoMs: number;
  }): CachedAgentLicenseSnapshot {
    const snapshot: EditorAgentLicenseStatusSnapshot = {
      licensed: params.licensed,
      status: params.status,
      errorCode: params.errorCode,
      message: params.message,
      machineCode: params.machineCode,
      publicKeyFingerprint: params.publicKeyFingerprint,
      publicKeySource: params.publicKeySource,
      source: params.source,
      licenseId: params.payload.licenseId,
      productCode: params.payload.productCode,
      customerName: params.payload.customerName,
      edition: params.payload.edition,
      features: [...params.payload.features],
      quotas: params.payload.quotas ? { ...params.payload.quotas } : null,
      machineBindingMode: params.payload.machineBindingMode,
      boundMachineCode: params.payload.machineCode,
      boundMachineCodes: [...params.payload.machineCodes],
      issuedAt: params.payload.issuedAt,
      notBefore: params.payload.notBefore,
      expiresAt: params.payload.expiresAt,
      remainingDays: params.remainingDays,
      expiringSoon: params.expiringSoon,
      remark: params.payload.remark,
      activatedAt: params.activatedAt,
      checkedAt: params.checkedAt,
    };
    return {
      snapshot,
      expiresAtMs: params.payload.expiresAtMs,
      notBeforeMs: params.payload.notBeforeMs,
      watermarkMs: params.watermarkMs,
      cachedAtWallMs: params.nowWallMs,
      cachedAtMonoMs: params.nowMonoMs,
    };
  }
}

let defaultAgentLicenseService: AgentLicenseService | null = null;

export function createAgentLicenseService(
  options: AgentLicenseServiceOptions,
): AgentLicenseService {
  return new AgentLicenseService(options);
}

export function initDefaultAgentLicenseService(
  options: AgentLicenseServiceOptions,
): AgentLicenseService {
  defaultAgentLicenseService = new AgentLicenseService(options);
  return defaultAgentLicenseService;
}

export function getDefaultAgentLicenseService(): AgentLicenseService | null {
  return defaultAgentLicenseService;
}

export function resetDefaultAgentLicenseService(): void {
  defaultAgentLicenseService = null;
}
