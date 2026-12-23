export const DEFAULT_VRAM_SOFT_LIMIT_BYTES = 1024 * 1024 * 1024;
export const DEFAULT_VRAM_HARD_LIMIT_BYTES = 1536 * 1024 * 1024;

export type VramResourceCategory =
  | 'texture'
  | 'geometry'
  | 'environment'
  | 'model'
  | 'renderTarget'
  | 'lightmap'
  | 'other';

export type VramPressureLevel = 'normal' | 'warning' | 'critical';

export type VramLedgerRecordInput = {
  resourceKey: string;
  bytes: number;
  category?: VramResourceCategory;
  label?: string;
  referenceCount?: number;
  incrementRef?: boolean;
};

export type VramLedgerEntrySnapshot = {
  resourceKey: string;
  category: VramResourceCategory;
  label: string | null;
  bytes: number;
  referenceCount: number;
  updatedAt: number;
};

export type VramCategorySnapshot = {
  bytes: number;
  ratio: number;
  entryCount: number;
};

export type VramBudgetSnapshot = {
  totalBytes: number;
  activeBytes: number;
  idleBytes: number;
  softLimitBytes: number;
  hardLimitBytes: number;
  softUtilization: number;
  hardUtilization: number;
  exceedsSoftLimit: boolean;
  exceedsHardLimit: boolean;
  pressureLevel: VramPressureLevel;
  entryCount: number;
  activeEntryCount: number;
  idleEntryCount: number;
  byCategory: Record<VramResourceCategory, VramCategorySnapshot>;
  topEntries: VramLedgerEntrySnapshot[];
  pressureTriggerCount: number;
  updatedAt: number;
};

export type VramPressureEvent = {
  level: Exclude<VramPressureLevel, 'normal'>;
  snapshot: VramBudgetSnapshot;
  excessSoftBytes: number;
  excessHardBytes: number;
  triggerKey: string | null;
};

export type VramPressureListener = (event: VramPressureEvent) => void;

export type VramBudgetLedgerOptions = {
  softLimitBytes?: number;
  hardLimitBytes?: number;
  now?: () => number;
};

type VramLedgerEntry = {
  resourceKey: string;
  category: VramResourceCategory;
  label: string | null;
  bytes: number;
  referenceCount: number;
  updatedAt: number;
};

const ALL_CATEGORIES: readonly VramResourceCategory[] = [
  'texture',
  'geometry',
  'environment',
  'model',
  'renderTarget',
  'lightmap',
  'other',
];

function normalizeNonNegativeBytes(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? Math.ceil(value)
    : 0;
}

/**
 * 全局 VRAM 预算估算账本。
 * 按 resourceKey 幂等记账、维护引用计数与分类占比，并在越过软/硬上限时通知注册缓存层触发空闲淘汰。
 * 重型纹理/几何估算函数位于独立按需模块 `vramBudgetEstimator.ts`，不打入首屏主包。
 */
export class VramBudgetLedger {
  private readonly entries = new Map<string, VramLedgerEntry>();
  private readonly pressureListeners = new Set<VramPressureListener>();
  private readonly now: () => number;
  private softLimitBytes: number;
  private hardLimitBytes: number;
  private pressureTriggerCount = 0;
  private lastUpdatedAt: number;
  private notifyingPressure = false;

  constructor(options: VramBudgetLedgerOptions = {}) {
    this.now = options.now ?? Date.now;
    this.softLimitBytes = DEFAULT_VRAM_SOFT_LIMIT_BYTES;
    this.hardLimitBytes = DEFAULT_VRAM_HARD_LIMIT_BYTES;
    this.lastUpdatedAt = this.now();
    this.setLimits({
      softLimitBytes: options.softLimitBytes ?? DEFAULT_VRAM_SOFT_LIMIT_BYTES,
      hardLimitBytes: options.hardLimitBytes ?? DEFAULT_VRAM_HARD_LIMIT_BYTES,
    });
  }

  /** 动态更新软/硬 VRAM 预算上限；若新上限已被当前总量超过则触发压力通知。 */
  setLimits(limits: { softLimitBytes?: number; hardLimitBytes?: number }): void {
    const nextSoft = limits.softLimitBytes ?? this.softLimitBytes;
    const nextHard = limits.hardLimitBytes ?? this.hardLimitBytes;
    if (!Number.isFinite(nextSoft) || nextSoft < 0 || !Number.isFinite(nextHard) || nextHard < 0) {
      throw new RangeError('VRAM 预算上限必须是有限非负数。');
    }
    this.softLimitBytes = Math.floor(nextSoft);
    this.hardLimitBytes = Math.floor(Math.max(nextSoft, nextHard));
    this.lastUpdatedAt = this.now();
    if (this.entries.size > 0) {
      this.notifyIfOverBudget(null);
    }
  }

  /** 按 resourceKey 幂等记账或更新字节估算与引用计数。 */
  record(input: VramLedgerRecordInput): VramLedgerEntrySnapshot {
    const resourceKey = input.resourceKey.trim();
    if (!resourceKey) {
      throw new Error('VRAM 记账 resourceKey 不能为空。');
    }
    const bytes = normalizeNonNegativeBytes(input.bytes);
    const category = input.category ?? 'other';
    const timestamp = this.now();
    const existing = this.entries.get(resourceKey);
    const previousBytes = existing?.bytes ?? 0;

    let entry: VramLedgerEntry;
    if (existing) {
      existing.bytes = bytes;
      existing.category = input.category ?? existing.category;
      if (input.label !== undefined) existing.label = input.label || null;
      if (typeof input.referenceCount === 'number' && Number.isFinite(input.referenceCount)) {
        existing.referenceCount = Math.max(0, Math.floor(input.referenceCount));
      } else if (input.incrementRef) {
        existing.referenceCount += 1;
      }
      existing.updatedAt = timestamp;
      entry = existing;
    } else {
      const referenceCount = typeof input.referenceCount === 'number' && Number.isFinite(input.referenceCount)
        ? Math.max(0, Math.floor(input.referenceCount))
        : 1;
      entry = {
        resourceKey,
        category,
        label: input.label ? input.label : null,
        bytes,
        referenceCount,
        updatedAt: timestamp,
      };
      this.entries.set(resourceKey, entry);
    }

    this.lastUpdatedAt = timestamp;
    if (bytes > previousBytes || (!existing && bytes > 0)) {
      this.notifyIfOverBudget(resourceKey);
    }
    return { ...entry };
  }

  /** 增加指定资源的活动引用计数。 */
  retain(resourceKey: string): number {
    const entry = this.entries.get(resourceKey);
    if (!entry) return 0;
    entry.referenceCount += 1;
    entry.updatedAt = this.now();
    this.lastUpdatedAt = entry.updatedAt;
    return entry.referenceCount;
  }

  /**
   * 归还指定资源的引用计数。
   * 默认归零即减账删除；对于仍在空闲 LRU 池驻留的资源，可传 `{ removeWhenZero: false }` 保留记账。
   */
  release(resourceKey: string, options: { removeWhenZero?: boolean } = {}): number {
    const entry = this.entries.get(resourceKey);
    if (!entry) return 0;
    entry.referenceCount = Math.max(0, entry.referenceCount - 1);
    entry.updatedAt = this.now();
    this.lastUpdatedAt = entry.updatedAt;
    if (entry.referenceCount === 0 && options.removeWhenZero !== false) {
      this.entries.delete(resourceKey);
    }
    return entry.referenceCount;
  }

  /** 从账本中移除指定资源并减账。 */
  remove(resourceKey: string): boolean {
    const deleted = this.entries.delete(resourceKey);
    if (deleted) this.lastUpdatedAt = this.now();
    return deleted;
  }

  getEntry(resourceKey: string): VramLedgerEntrySnapshot | null {
    const entry = this.entries.get(resourceKey);
    return entry ? { ...entry } : null;
  }

  /** 注册超限回调（供缓存层自动触发空闲 LRU 淘汰），返回取消订阅函数。 */
  onPressure(listener: VramPressureListener): () => void {
    this.pressureListeners.add(listener);
    return () => {
      this.pressureListeners.delete(listener);
    };
  }

  /** 主动检查当前是否越过软/硬上限，并在超限时派发压力回调。 */
  triggerPressureCheck(triggerKey: string | null = null): VramBudgetSnapshot {
    this.notifyIfOverBudget(triggerKey);
    return this.getSnapshot();
  }

  /** 获取当前只读诊断快照（总估算字节、分类占比、越限状态与压力等级）。 */
  getSnapshot(topCount = 8): VramBudgetSnapshot {
    let totalBytes = 0;
    let activeBytes = 0;
    let idleBytes = 0;
    let activeEntryCount = 0;
    let idleEntryCount = 0;

    const categoryTotals = new Map<VramResourceCategory, { bytes: number; entryCount: number }>();
    for (const category of ALL_CATEGORIES) {
      categoryTotals.set(category, { bytes: 0, entryCount: 0 });
    }

    const entriesSnapshot: VramLedgerEntrySnapshot[] = [];
    for (const entry of this.entries.values()) {
      totalBytes += entry.bytes;
      if (entry.referenceCount > 0) {
        activeBytes += entry.bytes;
        activeEntryCount += 1;
      } else {
        idleBytes += entry.bytes;
        idleEntryCount += 1;
      }
      const bucket = categoryTotals.get(entry.category) ?? categoryTotals.get('other')!;
      bucket.bytes += entry.bytes;
      bucket.entryCount += 1;
      entriesSnapshot.push({ ...entry });
    }

    const byCategory = {} as Record<VramResourceCategory, VramCategorySnapshot>;
    for (const category of ALL_CATEGORIES) {
      const bucket = categoryTotals.get(category)!;
      byCategory[category] = {
        bytes: bucket.bytes,
        ratio: totalBytes > 0 ? bucket.bytes / totalBytes : 0,
        entryCount: bucket.entryCount,
      };
    }

    const exceedsHardLimit = this.hardLimitBytes > 0 && totalBytes >= this.hardLimitBytes;
    const exceedsSoftLimit = this.softLimitBytes > 0 && totalBytes >= this.softLimitBytes;
    const pressureLevel: VramPressureLevel = exceedsHardLimit
      ? 'critical'
      : exceedsSoftLimit
        ? 'warning'
        : 'normal';

    entriesSnapshot.sort((left, right) => right.bytes - left.bytes);
    const limitedTopCount = Math.max(0, Math.floor(topCount));

    return {
      totalBytes,
      activeBytes,
      idleBytes,
      softLimitBytes: this.softLimitBytes,
      hardLimitBytes: this.hardLimitBytes,
      softUtilization: this.softLimitBytes > 0 ? totalBytes / this.softLimitBytes : 0,
      hardUtilization: this.hardLimitBytes > 0 ? totalBytes / this.hardLimitBytes : 0,
      exceedsSoftLimit,
      exceedsHardLimit,
      pressureLevel,
      entryCount: this.entries.size,
      activeEntryCount,
      idleEntryCount,
      byCategory,
      topEntries: entriesSnapshot.slice(0, limitedTopCount),
      pressureTriggerCount: this.pressureTriggerCount,
      updatedAt: this.lastUpdatedAt,
    };
  }

  clear(): void {
    this.entries.clear();
    this.lastUpdatedAt = this.now();
  }

  dispose(): void {
    this.entries.clear();
    this.pressureListeners.clear();
    this.lastUpdatedAt = this.now();
  }

  private notifyIfOverBudget(triggerKey: string | null): void {
    if (this.notifyingPressure || this.pressureListeners.size === 0) return;
    const snapshot = this.getSnapshot();
    if (snapshot.pressureLevel === 'normal') return;

    this.pressureTriggerCount += 1;
    const event: VramPressureEvent = {
      level: snapshot.pressureLevel,
      snapshot: { ...snapshot, pressureTriggerCount: this.pressureTriggerCount },
      excessSoftBytes: Math.max(0, snapshot.totalBytes - this.softLimitBytes),
      excessHardBytes: Math.max(0, snapshot.totalBytes - this.hardLimitBytes),
      triggerKey,
    };

    this.notifyingPressure = true;
    try {
      for (const listener of [...this.pressureListeners]) {
        try {
          listener(event);
        } catch (error) {
          console.warn('[VRAM budget] 超限压力回调执行失败。', error);
        }
      }
    } finally {
      this.notifyingPressure = false;
    }
  }
}
