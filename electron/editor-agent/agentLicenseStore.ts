import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export const AGENT_LICENSE_RECORD_FILE = 'editor-agent-license.json';
export const AGENT_CLOCK_WATERMARK_FILE = 'editor-agent-clock-watermark.json';

export interface AgentSafeStorageCipher {
  isEncryptionAvailable(): boolean;
  encryptString(plainText: string): Buffer;
  decryptString(encrypted: Buffer): string;
}

export interface StoredEditorAgentLicenseRecord {
  version: 1;
  active: boolean;
  /** 仅保存归一化授权码原文，每次评估实时 Ed25519 验签，绝不信任明文缓存字段。 */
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

export interface AgentLicenseStoreOptions {
  /** 应用 userData 根目录，默认拼接 'editor-agent' 独立子目录。 */
  userDataDir?: string;
  /** 直接指定智能体授权存储目录（优先于 userDataDir，便于单测隔离）。 */
  storageDir?: string;
  /** 可选 Electron safeStorage 加密器，保护时间水位防篡改。 */
  safeStorage?: AgentSafeStorageCipher | null;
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
 * 3D 编辑器智能体独立授权存储（与基础编辑器 license-record.json 彻底隔离）：
 * - 存储于 editor-agent-license.json；
 * - 停用授权绝不清空或回退历史最高时间水位。
 */
export class AgentLicenseStore {
  private readonly storageDir: string;
  private readonly recordFilePath: string;
  private readonly watermarkFilePath: string;
  private readonly safeStorage: AgentSafeStorageCipher | null;

  constructor(options: AgentLicenseStoreOptions) {
    const resolvedDir =
      options.storageDir ??
      (options.userDataDir ? path.join(options.userDataDir, 'editor-agent') : null);
    if (!resolvedDir) {
      throw new Error('初始化 AgentLicenseStore 必须提供 userDataDir 或 storageDir。');
    }
    this.storageDir = path.resolve(resolvedDir);
    this.recordFilePath = path.join(this.storageDir, AGENT_LICENSE_RECORD_FILE);
    this.watermarkFilePath = path.join(this.storageDir, AGENT_CLOCK_WATERMARK_FILE);
    this.safeStorage = options.safeStorage ?? null;
  }

  getStorageDir(): string {
    return this.storageDir;
  }

  getRecordFilePath(): string {
    return this.recordFilePath;
  }

  readRecord(): StoredEditorAgentLicenseRecord | null {
    if (!existsSync(this.recordFilePath)) {
      return null;
    }
    try {
      const raw = readFileSync(this.recordFilePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<StoredEditorAgentLicenseRecord>;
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

  saveActivatedRecord(
    normalizedLicenseKey: string,
    activatedAtIso: string,
  ): StoredEditorAgentLicenseRecord {
    const record: StoredEditorAgentLicenseRecord = {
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

  deactivateRecord(deactivatedAtIso: string): void {
    const existing = this.readRecord();
    const record: StoredEditorAgentLicenseRecord = {
      version: 1,
      active: false,
      licenseKey: null,
      activatedAt: existing?.activatedAt ?? null,
      deactivatedAt: deactivatedAtIso,
      updatedAt: deactivatedAtIso,
    };
    writeFileAtomically(this.recordFilePath, `${JSON.stringify(record, null, 2)}\n`);
  }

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
      let decodedJson: string;
      if (envelope.encoding === 'safeStorage') {
        if (!this.canUseSafeStorage()) {
          return parseIsoMs(envelope.updatedAt);
        }
        decodedJson = this.safeStorage!.decryptString(Buffer.from(envelope.payload, 'base64'));
      } else {
        decodedJson = envelope.payload;
      }
      const parsed = JSON.parse(decodedJson) as Partial<WatermarkPayload>;
      return parseIsoMs(parsed.lastSeenAt) ?? parseIsoMs(envelope.updatedAt);
    } catch {
      return null;
    }
  }

  private canUseSafeStorage(): boolean {
    try {
      return Boolean(this.safeStorage && this.safeStorage.isEncryptionAvailable());
    } catch {
      return false;
    }
  }
}
