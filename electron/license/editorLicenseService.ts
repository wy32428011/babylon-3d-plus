import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import {
  EDITOR_LICENSE_CLOCK_ROLLBACK_TOLERANCE_MS,
  EDITOR_LICENSE_EXPIRING_SOON_MS,
  EDITOR_LICENSE_MAX_BYTES,
  EditorLicenseError,
  errorCodeForEditorLicenseStatus,
  getUtf8ByteLength,
  isAllowedEditorLicenseFileName,
  type EditorLicenseActivateResult,
  type EditorLicenseDeactivateResult,
  type EditorLicenseErrorCode,
  type EditorLicenseSource,
  type EditorLicenseStatus,
  type EditorLicenseStatusSnapshot,
} from '../shared/editorLicense.ts';
import {
  EditorLicenseStore,
  type EditorLicenseWatermarkCipher,
} from './editorLicenseStore.ts';
import {
  EditorLicenseVerifier,
  type ParsedEditorLicensePayload,
} from './editorLicenseVerifier.ts';
import { EditorMachineFingerprint } from './editorMachineFingerprint.ts';

const CACHE_TTL_MS = 30 * 1000;
const LAST_SEEN_ADVANCE_INTERVAL_MS = 5 * 60 * 1000;
const INSTALL_DIR_LICENSE_FILENAME = 'license.lic';
const strictUtf8Decoder = new TextDecoder('utf-8', { fatal: true });

export interface EditorLicenseServiceOptions {
  /** Electron userData 目录；若未直接传入 store，则必填。 */
  userDataDir?: string;
  /** 可选 Electron safeStorage 或自定义水位加密器。 */
  safeStorage?: EditorLicenseWatermarkCipher | null;
  /** 安装目录路径，用于检测旁置 license.lic 离线授权文件。 */
  installDir?: string | null;
  /** 外部挂载离线授权文件路径；未传入时默认读取 process.env.ZENDING_EDITOR_LICENSE_FILE_PATH。 */
  envLicenseFilePath?: string | null;
  store?: EditorLicenseStore;
  verifier?: EditorLicenseVerifier;
  machineFingerprint?: EditorMachineFingerprint;
  /** 注入可控时钟（默认 () => new Date()），便于单元测试模拟时间流逝与回拨。 */
  clock?: () => Date;
}

export type EditorLicenseStatusListener = (status: EditorLicenseStatusSnapshot) => void;

interface CachedLicenseSnapshot {
  snapshot: EditorLicenseStatusSnapshot;
  expiresAtMs: number | null;
  notBeforeMs: number | null;
  watermarkMs: number | null;
  cachedAtWallMs: number;
  cachedAtMonoMs: number;
}

interface ResolvedLicenseCandidate {
  source: EditorLicenseSource;
  rawLicenseKey: string | null;
  activatedAt: string | null;
  fileReadError: { code: EditorLicenseErrorCode; message: string } | null;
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
  prev: EditorLicenseStatusSnapshot | null,
  next: EditorLicenseStatusSnapshot,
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
    prev.message !== next.message
  );
}

/** 校验并严格解码离线授权文件原始字节（.lic/.txt、非空、<=64KB、无 NUL、合法 UTF-8）。 */
export function decodeValidatedLicenseFileBytes(
  fileName: string,
  bytes: Uint8Array,
):
  | { ok: true; text: string }
  | { ok: false; errorCode: EditorLicenseErrorCode; errorMessage: string } {
  if (!isAllowedEditorLicenseFileName(fileName)) {
    return {
      ok: false,
      errorCode: 'EDITOR_LICENSE_FILE_INVALID',
      errorMessage: '仅支持导入 .lic 或 .txt 离线授权文件。',
    };
  }
  if (!bytes || bytes.byteLength === 0) {
    return {
      ok: false,
      errorCode: 'EDITOR_LICENSE_FILE_INVALID',
      errorMessage: '授权文件内容为空，请选择有效的离线授权文件。',
    };
  }
  if (bytes.byteLength > EDITOR_LICENSE_MAX_BYTES) {
    return {
      ok: false,
      errorCode: 'EDITOR_LICENSE_FILE_TOO_LARGE',
      errorMessage: '授权文件大小不能超过 64KB。',
    };
  }
  for (let i = 0; i < bytes.byteLength; i += 1) {
    if (bytes[i] === 0) {
      return {
        ok: false,
        errorCode: 'EDITOR_LICENSE_FILE_INVALID',
        errorMessage: '授权文件包含非法二进制空字节，请导入纯文本 UTF-8 授权文件。',
      };
    }
  }
  let text: string;
  try {
    text = strictUtf8Decoder.decode(bytes);
  } catch {
    return {
      ok: false,
      errorCode: 'EDITOR_LICENSE_FILE_INVALID',
      errorMessage: '授权文件不是合法 UTF-8 纯文本，请确认文件未被损坏。',
    };
  }
  if (text.length > 0 && text.charCodeAt(0) === 0xfeff) {
    text = text.slice(1);
  }
  if (!text.trim()) {
    return {
      ok: false,
      errorCode: 'EDITOR_LICENSE_FILE_INVALID',
      errorMessage: '授权文件内容为空。',
    };
  }
  return { ok: true, text };
}

/**
 * ZENDING 3D EDITOR 离线商业授权核心服务：
 * - 30 秒内存缓存 + 每次评估对 licenseKey 原文实时 Ed25519 验签（绝不信任明文缓存字段）；
 * - 完整 8 状态机 + <=30 天到期预警 + >24 小时防时钟回拨 + 低频单调水位推进；
 * - 支持外部 .lic 文件挂载（ZENDING_EDITOR_LICENSE_FILE_PATH 或安装目录旁置 license.lic），同样走完整 Ed25519 验签；
 * - 生产代码不保留任何跳过授权校验的后门开关。
 */
export class EditorLicenseService {
  private readonly store: EditorLicenseStore;
  private readonly verifier: EditorLicenseVerifier;
  private readonly machineFingerprint: EditorMachineFingerprint;
  private readonly clock: () => Date;
  private readonly installDir: string | null;
  private readonly envLicenseFilePath: string | null;

  private readonly listeners = new Set<EditorLicenseStatusListener>();
  private cached: CachedLicenseSnapshot | null = null;
  private lastNotifiedSnapshot: EditorLicenseStatusSnapshot | null = null;
  private processMaxObservedMs: number | null = null;
  private lastPersistedAdvanceMs: number | null = null;

  constructor(options: EditorLicenseServiceOptions) {
    this.store =
      options.store ??
      new EditorLicenseStore({
        userDataDir: options.userDataDir,
        safeStorage: options.safeStorage,
      });
    this.verifier = options.verifier ?? new EditorLicenseVerifier();
    this.machineFingerprint = options.machineFingerprint ?? new EditorMachineFingerprint();
    this.clock = options.clock ?? (() => new Date());
    this.installDir = options.installDir ? path.resolve(options.installDir) : null;
    if (options.envLicenseFilePath !== undefined) {
      this.envLicenseFilePath = options.envLicenseFilePath?.trim() || null;
    } else {
      const envPath = process.env.ZENDING_EDITOR_LICENSE_FILE_PATH?.trim();
      this.envLicenseFilePath = envPath ? envPath : null;
    }
  }

  getStatus(): EditorLicenseStatusSnapshot {
    const evaluated = this.getOrEvaluateSnapshot();
    return evaluated.snapshot;
  }

  isLicensed(): boolean {
    return this.getStatus().licensed;
  }

  /**
   * 主进程纵深防御断言：未授权或授权已失效时同步抛出携带机器可读错误码的 EditorLicenseError。
   */
  assertLicensed(): void {
    const status = this.getStatus();
    if (!status.licensed) {
      const code =
        status.errorCode ?? errorCodeForEditorLicenseStatus(status.status) ?? 'EDITOR_LICENSE_REQUIRED';
      const message =
        status.message.trim() || '当前软件尚未激活有效离线商业授权，请先输入激活码完成授权。';
      throw new EditorLicenseError(code, message, status.status);
    }
  }

  /** 通过离线激活码文本激活授权（先验签、机器码、时钟回拨与有效期，全部通过再落盘）。 */
  activate(rawLicenseKey: string): EditorLicenseActivateResult {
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
      const boundDisplay = payload.machineCodes.join(', ');
      return {
        ok: false,
        errorCode: 'EDITOR_LICENSE_MACHINE_MISMATCH',
        errorMessage: `授权码绑定的机器码（${boundDisplay}）与本机机器码（${currentMachineCode}）不匹配。`,
        status: this.getStatus(),
      };
    }

    const nowMs = this.clock().getTime();
    const historyWatermarkMs = this.resolveWatermarkMs();
    if (
      historyWatermarkMs !== null &&
      nowMs < historyWatermarkMs - EDITOR_LICENSE_CLOCK_ROLLBACK_TOLERANCE_MS
    ) {
      return {
        ok: false,
        errorCode: 'EDITOR_LICENSE_CLOCK_ROLLBACK',
        errorMessage: '检测到系统时间相对历史运行记录大幅回拨（超过 24 小时），请先校准系统时间后再激活授权。',
        status: this.getStatus(),
      };
    }

    if (nowMs < payload.notBeforeMs) {
      return {
        ok: false,
        errorCode: 'EDITOR_LICENSE_NOT_YET_VALID',
        errorMessage: `该授权码尚未到达生效时间（生效时间：${payload.notBefore}）。`,
        status: this.getStatus(),
      };
    }

    if (payload.expiresAtMs !== null && nowMs >= payload.expiresAtMs) {
      return {
        ok: false,
        errorCode: 'EDITOR_LICENSE_EXPIRED',
        errorMessage: `该授权码已于 ${payload.expiresAt} 过期，请联系厂商续期后重新激活。`,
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

  /** 通过离线授权文件原始字节激活（供主进程文件选择器和单元测试使用）。 */
  activateFromFileBytes(fileName: string, bytes: Uint8Array): EditorLicenseActivateResult {
    const decoded = decodeValidatedLicenseFileBytes(fileName, bytes);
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

  /** 通过前端读取/拖拽的离线授权文件文本内容激活。 */
  activateFromFileContent(fileName: string, content: string): EditorLicenseActivateResult {
    if (!isAllowedEditorLicenseFileName(fileName)) {
      return {
        ok: false,
        errorCode: 'EDITOR_LICENSE_FILE_INVALID',
        errorMessage: '仅支持导入 .lic 或 .txt 离线授权文件。',
        status: this.getStatus(),
      };
    }
    if (typeof content !== 'string' || !content.trim()) {
      return {
        ok: false,
        errorCode: 'EDITOR_LICENSE_FILE_INVALID',
        errorMessage: '授权文件内容为空，请检查文件内容后重试。',
        status: this.getStatus(),
      };
    }
    if (content.includes('\u0000')) {
      return {
        ok: false,
        errorCode: 'EDITOR_LICENSE_FILE_INVALID',
        errorMessage: '授权文件包含非法空字节，请导入纯文本 UTF-8 授权文件。',
        status: this.getStatus(),
      };
    }
    if (getUtf8ByteLength(content) > EDITOR_LICENSE_MAX_BYTES) {
      return {
        ok: false,
        errorCode: 'EDITOR_LICENSE_FILE_TOO_LARGE',
        errorMessage: '授权文件大小不能超过 64KB。',
        status: this.getStatus(),
      };
    }
    return this.activate(content);
  }

  /**
   * 停用本机已激活的本地授权。
   * 注意：停用前先记录当前单调水位且绝不清空历史水位文件，防止通过停用再回拨系统时间绕过校验。
   */
  deactivate(): EditorLicenseDeactivateResult {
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

  /** 订阅授权状态变化事件；返回取消订阅函数。 */
  subscribe(listener: EditorLicenseStatusListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  invalidateCache(): void {
    this.cached = null;
  }

  private getOrEvaluateSnapshot(emitOnChange = true): CachedLicenseSnapshot {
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
    cached: CachedLicenseSnapshot,
    nowMonoMs: number,
    nowWallMs: number,
  ): boolean {
    if (nowMonoMs - cached.cachedAtMonoMs >= CACHE_TTL_MS) {
      return false;
    }
    if (Math.abs(nowWallMs - cached.cachedAtWallMs) >= CACHE_TTL_MS) {
      return false;
    }
    if (
      cached.watermarkMs !== null &&
      nowWallMs < cached.watermarkMs - EDITOR_LICENSE_CLOCK_ROLLBACK_TOLERANCE_MS
    ) {
      return false;
    }
    if (
      cached.expiresAtMs !== null &&
      nowWallMs >= cached.expiresAtMs &&
      cached.snapshot.licensed
    ) {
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
      nowWallMs + EDITOR_LICENSE_EXPIRING_SOON_MS >= cached.expiresAtMs
    ) {
      return false;
    }
    return true;
  }

  private evaluateFresh(nowMonoMs: number, nowWallMs: number): CachedLicenseSnapshot {
    const currentMachineCode = this.machineFingerprint.getMachineCode();
    const publicKeyFingerprint = this.verifier.getPublicKeyFingerprint();
    const checkedAt = new Date(nowWallMs).toISOString();

    const candidate = this.resolveLicenseCandidate();
    if (candidate.fileReadError) {
      const snapshot = this.buildEmptySnapshot({
        status: 'INVALID_SIGNATURE',
        errorCode: candidate.fileReadError.code,
        message: candidate.fileReadError.message,
        machineCode: currentMachineCode,
        publicKeyFingerprint,
        source: candidate.source,
        activatedAt: null,
        checkedAt,
      });
      return {
        snapshot,
        expiresAtMs: null,
        notBeforeMs: null,
        watermarkMs: this.resolveWatermarkMs(),
        cachedAtWallMs: nowWallMs,
        cachedAtMonoMs: nowMonoMs,
      };
    }

    if (!candidate.rawLicenseKey) {
      const snapshot = this.buildEmptySnapshot({
        status: 'UNLICENSED',
        errorCode: 'EDITOR_LICENSE_REQUIRED',
        message: '当前软件尚未激活离线商业授权，请输入激活码或导入 .lic 文件完成授权。',
        machineCode: currentMachineCode,
        publicKeyFingerprint,
        source: 'NONE',
        activatedAt: null,
        checkedAt,
      });
      return {
        snapshot,
        expiresAtMs: null,
        notBeforeMs: null,
        watermarkMs: this.resolveWatermarkMs(),
        cachedAtWallMs: nowWallMs,
        cachedAtMonoMs: nowMonoMs,
      };
    }

    const verified = this.verifier.verify(candidate.rawLicenseKey);
    if (!verified.valid) {
      const snapshot = this.buildEmptySnapshot({
        status: 'INVALID_SIGNATURE',
        errorCode: verified.errorCode,
        message: verified.errorMessage,
        machineCode: currentMachineCode,
        publicKeyFingerprint,
        source: candidate.source,
        activatedAt: candidate.activatedAt,
        checkedAt,
      });
      return {
        snapshot,
        expiresAtMs: null,
        notBeforeMs: null,
        watermarkMs: this.resolveWatermarkMs(),
        cachedAtWallMs: nowWallMs,
        cachedAtMonoMs: nowMonoMs,
      };
    }

    const payload = verified.payload;
    const watermarkMs = this.resolveWatermarkMs();

    // 1. 时钟回拨检查（超过 24 小时）
    if (
      watermarkMs !== null &&
      nowWallMs < watermarkMs - EDITOR_LICENSE_CLOCK_ROLLBACK_TOLERANCE_MS
    ) {
      return this.buildPayloadCachedSnapshot({
        licensed: false,
        status: 'CLOCK_ROLLBACK',
        errorCode: 'EDITOR_LICENSE_CLOCK_ROLLBACK',
        message: '检测到系统时钟相对历史运行水位大幅回拨（超过 24 小时），请校准本机时间后恢复使用。',
        machineCode: currentMachineCode,
        publicKeyFingerprint,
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

    // 2. 机器码绑定检查
    if (
      payload.machineBindingMode === 'BOUND' &&
      !payload.machineCodes.includes(currentMachineCode)
    ) {
      return this.buildPayloadCachedSnapshot({
        licensed: false,
        status: 'MACHINE_MISMATCH',
        errorCode: 'EDITOR_LICENSE_MACHINE_MISMATCH',
        message: `当前电脑机器码（${currentMachineCode}）与授权绑定机器码（${payload.machineCodes.join(', ')}）不一致。`,
        machineCode: currentMachineCode,
        publicKeyFingerprint,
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

    // 3. 生效时间检查
    if (nowWallMs < payload.notBeforeMs) {
      return this.buildPayloadCachedSnapshot({
        licensed: false,
        status: 'NOT_YET_VALID',
        errorCode: 'EDITOR_LICENSE_NOT_YET_VALID',
        message: `软件授权尚未到达生效时间（${payload.notBefore}）。`,
        machineCode: currentMachineCode,
        publicKeyFingerprint,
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

    // 4. 过期时间检查
    if (payload.expiresAtMs !== null && nowWallMs >= payload.expiresAtMs) {
      return this.buildPayloadCachedSnapshot({
        licensed: false,
        status: 'EXPIRED',
        errorCode: 'EDITOR_LICENSE_EXPIRED',
        message: `软件授权已于 ${payload.expiresAt} 过期，请向厂商续期并输入新的离线激活码。`,
        machineCode: currentMachineCode,
        publicKeyFingerprint,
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

    // 5. 有效态：计算剩余天数与 <=30 天临期提醒
    let remainingDays: number | null = null;
    let expiringSoon = false;
    if (payload.expiresAtMs !== null) {
      const remainingSeconds = Math.max(0, Math.floor((payload.expiresAtMs - nowWallMs) / 1000));
      remainingDays = Math.floor((remainingSeconds + 86399) / 86400);
      expiringSoon = nowWallMs + EDITOR_LICENSE_EXPIRING_SOON_MS >= payload.expiresAtMs;
    }

    const finalStatus: EditorLicenseStatus = expiringSoon ? 'EXPIRING_SOON' : 'ACTIVE';
    const message = expiringSoon
      ? `软件授权有效，将在 ${remainingDays} 天后到期，请及时联系厂商续期。`
      : '软件授权有效。';

    // 6. 低频单调推进时间水位（间隔 >= 5 分钟）
    const nextWatermarkMs = maxTimestamp(watermarkMs, nowWallMs) ?? nowWallMs;
    this.updateProcessObservedMs(nextWatermarkMs);
    this.maybeAdvancePersistedWatermark(nowWallMs);

    return this.buildPayloadCachedSnapshot({
      licensed: true,
      status: finalStatus,
      errorCode: null,
      message,
      machineCode: currentMachineCode,
      publicKeyFingerprint,
      source: candidate.source,
      payload,
      remainingDays,
      expiringSoon,
      activatedAt: candidate.activatedAt,
      checkedAt,
      watermarkMs: nextWatermarkMs,
      nowWallMs,
      nowMonoMs,
    });
  }

  private resolveLicenseCandidate(): ResolvedLicenseCandidate {
    const stored = this.store.readRecord();
    if (stored && stored.active && stored.licenseKey && stored.licenseKey.trim().length > 0) {
      return {
        source: 'LOCAL_STORE',
        rawLicenseKey: stored.licenseKey,
        activatedAt: stored.activatedAt,
        fileReadError: null,
      };
    }

    if (this.envLicenseFilePath) {
      const envCandidate = this.readExternalLicenseFile(this.envLicenseFilePath, 'ENV_FILE');
      if (envCandidate) return envCandidate;
    }

    if (this.installDir) {
      const installFile = path.join(this.installDir, INSTALL_DIR_LICENSE_FILENAME);
      const installCandidate = this.readExternalLicenseFile(installFile, 'INSTALL_DIR_FILE');
      if (installCandidate) return installCandidate;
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
  ): ResolvedLicenseCandidate | null {
    if (!existsSync(filePath)) {
      return null;
    }
    try {
      const stat = statSync(filePath);
      if (!stat.isFile()) {
        return null;
      }
      if (stat.size > EDITOR_LICENSE_MAX_BYTES) {
        return {
          source,
          rawLicenseKey: null,
          activatedAt: null,
          fileReadError: {
            code: 'EDITOR_LICENSE_FILE_TOO_LARGE',
            message: `外部挂载授权文件超过 64KB 上限（${path.basename(filePath)}）。`,
          },
        };
      }
      const bytes = readFileSync(filePath);
      const decoded = decodeValidatedLicenseFileBytes(
        isAllowedEditorLicenseFileName(filePath) ? path.basename(filePath) : 'external.lic',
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
          code: 'EDITOR_LICENSE_FILE_INVALID',
          message: `无法读取外部挂载授权文件（${path.basename(filePath)}）。`,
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
      // 落盘异常不中断当前已验签请求，进程内水位仍持续生效
    }
  }

  private notifyListeners(snapshot: EditorLicenseStatusSnapshot): void {
    this.lastNotifiedSnapshot = snapshot;
    for (const listener of this.listeners) {
      try {
        listener(snapshot);
      } catch {
        // 单个监听器异常不影响其余订阅者
      }
    }
  }

  private buildEmptySnapshot(params: {
    status: EditorLicenseStatus;
    errorCode: EditorLicenseErrorCode | null;
    message: string;
    machineCode: string;
    publicKeyFingerprint: string;
    source: EditorLicenseSource;
    activatedAt: string | null;
    checkedAt: string;
  }): EditorLicenseStatusSnapshot {
    return {
      licensed: false,
      status: params.status,
      errorCode: params.errorCode,
      message: params.message,
      machineCode: params.machineCode,
      publicKeyFingerprint: params.publicKeyFingerprint,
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
    status: EditorLicenseStatus;
    errorCode: EditorLicenseErrorCode | null;
    message: string;
    machineCode: string;
    publicKeyFingerprint: string;
    source: EditorLicenseSource;
    payload: ParsedEditorLicensePayload;
    remainingDays: number | null;
    expiringSoon: boolean;
    activatedAt: string | null;
    checkedAt: string;
    watermarkMs: number | null;
    nowWallMs: number;
    nowMonoMs: number;
  }): CachedLicenseSnapshot {
    const snapshot: EditorLicenseStatusSnapshot = {
      licensed: params.licensed,
      status: params.status,
      errorCode: params.errorCode,
      message: params.message,
      machineCode: params.machineCode,
      publicKeyFingerprint: params.publicKeyFingerprint,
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

let defaultEditorLicenseService: EditorLicenseService | null = null;

/** 创建独立的离线授权服务实例。 */
export function createEditorLicenseService(
  options: EditorLicenseServiceOptions,
): EditorLicenseService {
  return new EditorLicenseService(options);
}

/** 初始化并注册进程级默认离线授权服务单例。 */
export function initDefaultEditorLicenseService(
  options: EditorLicenseServiceOptions,
): EditorLicenseService {
  defaultEditorLicenseService = new EditorLicenseService(options);
  return defaultEditorLicenseService;
}

/** 获取进程级默认离线授权服务单例（未初始化时返回 null）。 */
export function getDefaultEditorLicenseService(): EditorLicenseService | null {
  return defaultEditorLicenseService;
}

/** 重置默认单例（仅用于测试清理）。 */
export function resetDefaultEditorLicenseService(): void {
  defaultEditorLicenseService = null;
}
