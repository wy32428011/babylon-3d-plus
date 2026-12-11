import {
  DECIMAL_POSITIVE_PATTERN,
  isPlainArray,
  isPlainObject,
  isValidIsoDateTime,
  normalizeRequiredString as requireTrimmedString,
  normalizeSha256 as requireSha256,
} from './dataPlatformSidecarIndexCore.ts';

export type DataPlatformSkyboxRecord = {
  id: string;
  displayName: string;
  fileName: string;
  fileUrl: string;
  format: 'hdr' | 'exr';
  fileSizeBytes: number;
  sha256: string;
  revision: string;
  updatedAt: string | null;
};

export type DataPlatformSkyboxPage = {
  records: DataPlatformSkyboxRecord[];
  total: number;
  pageNum: number;
  pageSize: number;
};

type DecimalBound = number | bigint;

type BoundedDecimalOptions = {
  label: string;
  min: DecimalBound;
  max: DecimalBound;
};

export const MAX_SKYBOX_FILE_BYTES = 512 * 1024 * 1024;
const POSITIVE_DECIMAL_PATTERN = /^[1-9]\d*$/;

export function parseBoundedDecimalString(value: unknown, options: BoundedDecimalOptions): number {
  if (typeof value !== 'string') {
    throw new Error(`${options.label}必须是十进制字符串。`);
  }

  const normalized = value.trim();
  if (!/^\d+$/.test(normalized)) {
    throw new Error(`${options.label}必须是十进制字符串。`);
  }

  const min = normalizeDecimalBound(options.min, `${options.label}最小值`);
  const max = normalizeDecimalBound(options.max, `${options.label}最大值`);
  if (min > max) throw new Error(`${options.label}范围配置无效。`);

  const parsed = BigInt(normalized);
  if (parsed < min || parsed > max) {
    throw new Error(`${options.label}必须在 ${min} 到 ${max} 之间。`);
  }

  const result = Number(parsed);
  if (!Number.isSafeInteger(result)) {
    throw new Error(`${options.label}超出 JavaScript 安全整数范围。`);
  }
  return result;
}

export function normalizePositiveIdentifier(value: unknown, label = '标识符'): string {
  if (typeof value === 'string') {
    const normalized = value.trim();
    if (DECIMAL_POSITIVE_PATTERN.test(normalized)) return normalized;
  }
  throw new Error(`${label}必须是最多 64 位的正十进制字符串。`);
}

export function normalizeSkyboxQueryResponse(value: unknown): DataPlatformSkyboxPage {
  if (!isPlainObject(value)) {
    throw new Error('数据中台天空盒响应结构不正确。');
  }
  if (!Object.hasOwn(value, 'success')) {
    throw new Error('数据中台天空盒响应结构不正确：缺少 success。');
  }

  if (readOwnField(value, 'success') !== true) {
    throw new Error(normalizeOptionalNonEmptyString(readOwnField(value, 'message')) ?? '查询天空盒失败');
  }

  const data = readOwnField(value, 'data');
  if (!isPlainObject(data)) {
    throw new Error('数据中台天空盒响应结构不正确：data 不是普通对象。');
  }

  const rawRecords = readOwnField(data, 'records');
  if (!isPlainArray(rawRecords)) {
    throw new Error('数据中台天空盒响应结构不正确：data.records 不是数组。');
  }

  const total = parseBoundedDecimalString(readOwnField(data, 'total'), {
    label: 'data.total',
    min: 0,
    max: 100000,
  });
  const pageNum = parseBoundedDecimalString(readOwnField(data, 'pageNum'), {
    label: 'data.pageNum',
    min: 1,
    max: 1000,
  });
  const pageSize = parseBoundedDecimalString(readOwnField(data, 'pageSize'), {
    label: 'data.pageSize',
    min: 1,
    max: 100,
  });

  if (rawRecords.length > pageSize) {
    throw new Error('数据中台天空盒响应结构不正确：记录数量不能超过 pageSize。');
  }
  if (rawRecords.length > total) {
    throw new Error('数据中台天空盒响应结构不正确：记录数量不能超过 total。');
  }

  const records = rawRecords.map((record, index) => normalizeSkyboxRecord(record, index));
  assertUniqueSkyboxRecords(records);

  return { records, total, pageNum, pageSize };
}

export function assertUniqueSkyboxRecords(records: readonly DataPlatformSkyboxRecord[]): void {
  const ids = new Set<string>();
  const normalizedNames = new Set<string>();
  const hashes = new Set<string>();

  for (const record of records) {
    if (ids.has(record.id)) {
      throw new Error(`数据中台天空盒存在重复 ID：${record.id}`);
    }
    ids.add(record.id);

    const normalizedName = record.displayName.normalize('NFKC').trim().toLowerCase();
    if (normalizedNames.has(normalizedName)) {
      throw new Error(`数据中台天空盒存在重复名称：${record.displayName}`);
    }
    normalizedNames.add(normalizedName);

    if (hashes.has(record.sha256)) {
      throw new Error(`数据中台天空盒存在重复 SHA-256：${record.sha256}`);
    }
    hashes.add(record.sha256);
  }
}

function normalizeSkyboxRecord(value: unknown, index: number): DataPlatformSkyboxRecord {
  const label = `数据中台天空盒第 ${index + 1} 项`;
  if (!isPlainObject(value)) throw new Error(`${label}不是普通对象。`);

  const fileName = normalizeRequiredString(readOwnField(value, 'fileName'), `${label} fileName`);
  const format = normalizeFileFormat(readOwnField(value, 'fileFormat'), `${label} fileFormat`);
  if (!fileName.toLowerCase().endsWith(`.${format}`)) {
    throw new Error(`${label}文件扩展名必须与 ${format.toUpperCase()} 格式一致。`);
  }

  return {
    id: normalizePositiveIdentifier(readOwnField(value, 'id'), `${label} id`),
    displayName: normalizeRequiredString(readOwnField(value, 'skyboxName'), `${label} skyboxName`),
    fileName,
    fileUrl: normalizeRequiredString(readOwnField(value, 'fileUrl'), `${label} fileUrl`),
    format,
    fileSizeBytes: parseBoundedDecimalString(readOwnField(value, 'fileSize'), {
      label: `${label} fileSize`,
      min: 1,
      max: MAX_SKYBOX_FILE_BYTES,
    }),
    sha256: normalizeSha256(readOwnField(value, 'fileSha256'), `${label} SHA-256`),
    revision: normalizePositiveRevision(readOwnField(value, 'revision'), `${label} revision`),
    updatedAt: normalizeUpdatedAt(readOwnField(value, 'updatedAt'), `${label} updatedAt`),
  };
}

function normalizeDecimalBound(value: DecimalBound, label: string): bigint {
  if (typeof value === 'bigint') return value;
  if (Number.isSafeInteger(value)) return BigInt(value);
  throw new Error(`${label}必须是安全整数。`);
}

function normalizeRequiredString(value: unknown, label: string): string {
  return requireTrimmedString(value, `${label}不能为空。`);
}

function normalizeOptionalNonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function normalizeFileFormat(value: unknown, label: string): 'hdr' | 'exr' {
  if (typeof value === 'string') {
    const normalized = value.trim();
    if (normalized === 'HDR') return 'hdr';
    if (normalized === 'EXR') return 'exr';
  }
  throw new Error(`${label}仅支持 HDR 或 EXR。`);
}

function normalizeSha256(value: unknown, label: string): string {
  return requireSha256(value, `${label}必须是 64 位小写十六进制字符串。`);
}

function normalizePositiveRevision(value: unknown, label: string): string {
  if (typeof value === 'string') {
    const normalized = value.trim();
    if (POSITIVE_DECIMAL_PATTERN.test(normalized)) return normalized;
  }
  throw new Error(`${label}必须是正十进制字符串。`);
}

function normalizeUpdatedAt(value: unknown, label: string): string | null {
  if (value === null) return null;
  if (typeof value !== 'string') throw new Error(`${label}必须是有效日期时间字符串或 null。`);
  const normalized = value.trim();
  if (!isValidIsoDateTime(normalized, false)) {
    throw new Error(`${label}必须是有效日期时间字符串或 null。`);
  }
  return normalized;
}

function readOwnField(value: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(value, key) ? value[key] : undefined;
}
