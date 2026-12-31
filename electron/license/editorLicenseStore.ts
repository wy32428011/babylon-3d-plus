import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const LICENSE_RECORD_FILE = 'license-record.json';
const CLOCK_WATERMARK_FILE = 'clock-watermark.json';

export interface EditorLicenseWatermarkCipher {
  isEncryptionAvailable(): boolean;
  encryptString(plainText: string): Buffer;
  decryptString(encrypted: Buffer): string;
}

export interface StoredEditorLicenseRecord {
  version: 1;
  active: boolean;
  /** 仅保存归一化授权码原文，读取后必须实时执行 Ed25519 验签，绝不信任明文字段。 */
  licenseKey: string | null;
  activatedAt: string | null;
  deactivatedAt: string | null;
  updatedAt: string;
}

interface StoredWatermarkEnvelope {
  version: 1;
  encoding: 'safeStorage' | 'plain';
  payload: string;
  updatedAt: string;
}

interface WatermarkPayload {
  lastSeenAt: string;
}

export interface EditorLicenseStoreOptions {
  /** 应用 userData 根目录，默认自动拼接 'license' 子目录。 */
  userDataDir?: string;
  /** 直接指定授权存储目录（优先于 userDataDir，便于单测隔离）。 */
  storageDir?: string;
  /** 可选 Electron safeStorage 或自定义加密适配器，用于保护时间水位防篡改。 */
  safeStorage?: EditorLicenseWatermarkCipher | null;
}

function parseIsoMs(value: unknown): number | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

function writeFileAtomically(filePath: string, content: string): void {
  mkdirSync(path.dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tempPath, content, { encoding: 'utf8', mode: 0o600 });
  renameSync(tempPath, filePath);
}

/**
 * 离线授权本地持久化存储：
 * - 授权记录文件仅保存 licenseKey 原文与激活/停用时间，绝不把明文解析字段当授权依据；
 * - 时间水位文件独立保存并可选用 Electron safeStorage 加密；
 * - 停用授权绝不清空或回退历史最高时间水位，防止通过停用后改系统时间绕过防回拨校验。
 */
export class EditorLicenseStore {
  private readonly storageDir: string;
  private readonly recordFilePath: string;
  private readonly watermarkFilePath: string;
  private readonly safeStorage: EditorLicenseWatermarkCipher | null;

  constructor(options: EditorLicenseStoreOptions) {
    const resolvedDir =
      options.storageDir ??
      (options.userDataDir ? path.join(options.userDataDir, 'license') : null);
    if (!resolvedDir) {
      throw new Error('初始化 EditorLicenseStore 必须提供 userDataDir 或 storageDir。');
    }
    this.storageDir = path.resolve(resolvedDir);
    this.recordFilePath = path.join(this.storageDir, LICENSE_RECORD_FILE);
    this.watermarkFilePath = path.join(this.storageDir, CLOCK_WATERMARK_FILE);
    this.safeStorage = options.safeStorage ?? null;
  }

  getStorageDir(): string {
    return this.storageDir;
  }

  readRecord(): StoredEditorLicenseRecord | null {
    if (!existsSync(this.recordFilePath)) {
      return null;
    }
    try {
      const raw = readFileSync(this.recordFilePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<StoredEditorLicenseRecord>;
      if (!parsed || typeof parsed !== 'object' || parsed.version !== 1) {
        return null;
      }
      return {
        version: 1,
        active: Boolean(parsed.active),
        licenseKey: typeof parsed.licenseKey === 'string' ? parsed.licenseKey : null,
        activatedAt: typeof parsed.activatedAt === 'string' ? parsed.activatedAt : null,
        deactivatedAt: typeof parsed.deactivatedAt === 'string' ? parsed.deactivatedAt : null,
        updatedAt:
          typeof parsed.updatedAt === 'string' ? parsed.updatedAt : new Date(0).toISOString(),
      };
    } catch {
      return null;
    }
  }

  saveActivatedRecord(normalizedLicenseKey: string, activatedAtIso: string): StoredEditorLicenseRecord {
    const record: StoredEditorLicenseRecord = {
      version: 1,
      active: true,
      licenseKey: normalizedLicenseKey,
      activatedAt: activatedAtIso,
      deactivatedAt: null,
      updatedAt: activatedAtIso,
    };
    writeFileAtomically(this.recordFilePath, `${JSON.stringify(record, null, 2)}\n`);
    return record;
  }

  /** 停用授权记录（保留历史时间水位文件不被清空或回退）。 */
  deactivateRecord(deactivatedAtIso: string): void {
    const existing = this.readRecord();
    const record: StoredEditorLicenseRecord = {
      version: 1,
      active: false,
      licenseKey: null,
      activatedAt: existing?.activatedAt ?? null,
      deactivatedAt: deactivatedAtIso,
      updatedAt: deactivatedAtIso,
    };
    writeFileAtomically(this.recordFilePath, `${JSON.stringify(record, null, 2)}\n`);
  }

  /**
   * 读取历史最高单调时间水位（UTC 毫秒）。
   * 同时参考独立时间水位文件与授权记录时间戳，防止单独删除水位文件绕过时钟回拨保护。
   */
  readWatermarkMs(): number | null {
    let maxMs: number | null = this.readDedicatedWatermarkMs();
    const record = this.readRecord();
    if (record) {
      for (const candidate of [record.activatedAt, record.deactivatedAt, record.updatedAt]) {
        const ms = parseIsoMs(candidate);
        if (ms !== null && (maxMs === null || ms > maxMs)) {
          maxMs = ms;
        }
      }
    }
    return maxMs;
  }

  /** 单调推进持久化时间水位；仅当新时间严格晚于现有水位时写入。 */
  advanceWatermarkMs(candidateMs: number): number | null {
    if (!Number.isFinite(candidateMs) || candidateMs <= 0) {
      return this.readWatermarkMs();
    }
    const existingMs = this.readDedicatedWatermarkMs();
    if (existingMs !== null && candidateMs <= existingMs) {
      return existingMs;
    }
    const iso = new Date(candidateMs).toISOString();
    const innerJson = JSON.stringify({ lastSeenAt: iso } satisfies WatermarkPayload);

    let envelope: StoredWatermarkEnvelope;
    if (this.canUseSafeStorage()) {
      const cipherText = this.safeStorage!.encryptString(innerJson).toString('base64');
      envelope = {
        version: 1,
        encoding: 'safeStorage',
        payload: cipherText,
        updatedAt: iso,
      };
    } else {
      envelope = {
        version: 1,
        encoding: 'plain',
        payload: innerJson,
        updatedAt: iso,
      };
    }

    writeFileAtomically(this.watermarkFilePath, `${JSON.stringify(envelope, null, 2)}\n`);
    return candidateMs;
  }

  private readDedicatedWatermarkMs(): number | null {
    if (!existsSync(this.watermarkFilePath)) {
      return null;
    }
    try {
      const raw = readFileSync(this.watermarkFilePath, 'utf8');
      const envelope = JSON.parse(raw) as Partial<StoredWatermarkEnvelope>;
      if (!envelope || typeof envelope !== 'object' || envelope.version !== 1) {
        return null;
      }
      if (typeof envelope.payload !== 'string' || !envelope.payload) {
        return parseIsoMs(envelope.updatedAt);
      }

      let innerText: string;
      if (envelope.encoding === 'safeStorage') {
        if (!this.canUseSafeStorage()) {
          return parseIsoMs(envelope.updatedAt);
        }
        innerText = this.safeStorage!.decryptString(Buffer.from(envelope.payload, 'base64'));
      } else if (envelope.encoding === 'plain') {
        innerText = envelope.payload;
      } else {
        return parseIsoMs(envelope.updatedAt);
      }

      const payload = JSON.parse(innerText) as Partial<WatermarkPayload>;
      const payloadMs = parseIsoMs(payload.lastSeenAt);
      const envelopeMs = parseIsoMs(envelope.updatedAt);
      if (payloadMs !== null && envelopeMs !== null) {
        return Math.max(payloadMs, envelopeMs);
      }
      return payloadMs ?? envelopeMs;
    } catch {
      return null;
    }
  }

  private canUseSafeStorage(): boolean {
    if (!this.safeStorage) return false;
    try {
      return this.safeStorage.isEncryptionAvailable();
    } catch {
      return false;
    }
  }
}
