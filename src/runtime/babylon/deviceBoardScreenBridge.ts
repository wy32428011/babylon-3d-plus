import { resolveRuntimePublishedUrl } from '../../../electron/shared/dataPlatformPublishedUrl.ts';

export const DEVICE_BOARD_BRIDGE_CHANNEL = 'zending.device-board.bridge' as const;
export const DEVICE_BOARD_BRIDGE_VERSION = 1 as const;
export const DEVICE_BOARD_POOL_HARD_LIMIT = 5;

export type DeviceBoardBridgeDeviceParams = {
  assetCode: string;
  deviceNo?: string;
  deviceType?: string;
  targetId?: string;
};

export type DeviceBoardSetParamsMessage = {
  channel: typeof DEVICE_BOARD_BRIDGE_CHANNEL;
  version: typeof DEVICE_BOARD_BRIDGE_VERSION;
  type: 'board.setDeviceParams';
  payload: {
    assetCode: string;
    deviceNo: string;
    deviceType?: string;
    targetId?: string;
  };
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function sanitizeParam(value: string | undefined): string {
  if (!value) return '';
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 256) return '';
  for (let i = 0; i < trimmed.length; i += 1) {
    const code = trimmed.charCodeAt(i);
    if (code < 32 || code === 127) return '';
  }
  return trimmed;
}

/**
 * 构造带设备编号参数的大屏嵌入 URL：
 * - 支持中台 Umi Hash 路由（#/bigscreen-designer/published/202?zending3dBoard=1&...）与同源相对路径；
 * - 发布态（publishedRuntime=true）自动将旧包残留的内网地址与 `/preview/` 归一为当前同源发布地址；
 * - 拒绝非 HTTP(S) 或带内嵌账号密码的地址。
 */
export function createDeviceBoardScreenUrl(
  rawScreenUrl: string,
  params: DeviceBoardBridgeDeviceParams,
  options?: { publishedRuntime?: boolean; pageBaseUrl?: string },
): string | null {
  try {
    const pageBaseUrl = options?.pageBaseUrl ?? (typeof window === 'undefined' ? 'http://localhost/' : window.location.href);
    const normalizedScreenUrl = options?.publishedRuntime
      ? resolveRuntimePublishedUrl(rawScreenUrl, { publishedRuntime: true, pageBaseUrl })
      : rawScreenUrl.trim();
    const url = new URL(normalizedScreenUrl, pageBaseUrl);
    if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username || url.password) {
      return null;
    }
    const assetCode = sanitizeParam(params.assetCode);
    const deviceNo = sanitizeParam(params.deviceNo) || assetCode;
    const deviceType = sanitizeParam(params.deviceType);
    const targetId = sanitizeParam(params.targetId);

    const writeParams = (searchParams: URLSearchParams): void => {
      searchParams.set('zending3dBoard', '1');
      if (assetCode) searchParams.set('assetCode', assetCode);
      if (deviceNo) searchParams.set('deviceNo', deviceNo);
      if (deviceType) searchParams.set('deviceType', deviceType);
      if (targetId) searchParams.set('targetId', targetId);
    };

    if (url.hash && url.hash.startsWith('#/')) {
      const qIndex = url.hash.indexOf('?');
      const hashPath = qIndex >= 0 ? url.hash.slice(0, qIndex) : url.hash;
      const hashParams = new URLSearchParams(qIndex >= 0 ? url.hash.slice(qIndex + 1) : '');
      writeParams(hashParams);
      url.hash = `${hashPath}?${hashParams.toString()}`;
    } else {
      writeParams(url.searchParams);
    }
    return url.toString();
  } catch {
    return null;
  }
}

export function createDeviceBoardSetParamsMessage(
  params: DeviceBoardBridgeDeviceParams,
): DeviceBoardSetParamsMessage {
  const assetCode = sanitizeParam(params.assetCode);
  const deviceNo = sanitizeParam(params.deviceNo) || assetCode;
  const deviceType = sanitizeParam(params.deviceType);
  const targetId = sanitizeParam(params.targetId);
  return {
    channel: DEVICE_BOARD_BRIDGE_CHANNEL,
    version: DEVICE_BOARD_BRIDGE_VERSION,
    type: 'board.setDeviceParams',
    payload: {
      assetCode,
      deviceNo,
      ...(deviceType ? { deviceType } : {}),
      ...(targetId ? { targetId } : {}),
    },
  };
}

export function isDeviceBoardReadyMessage(value: unknown): boolean {
  if (!isRecord(value)) return false;
  const keys = Object.keys(value);
  return (
    keys.length === 3
    && keys.every((key) => ['channel', 'version', 'type'].includes(key))
    && value.channel === DEVICE_BOARD_BRIDGE_CHANNEL
    && value.version === DEVICE_BOARD_BRIDGE_VERSION
    && value.type === 'board.ready'
  );
}

export type PoolSlotState = {
  slotId: string;
  baseScreenUrl: string;
  assignedKey: string | null;
  lastUsedSeq: number;
};

export type PoolAssignmentRequest = {
  key: string;
  baseScreenUrl: string;
};

export type PoolReconcileResult = {
  assigned: Map<string, PoolSlotState>;
  created: PoolSlotState[];
  reused: Array<{ slot: PoolSlotState; previousKey: string | null }>;
  parked: PoolSlotState[];
  evicted: PoolSlotState[];
};

/**
 * 纯逻辑 iframe 对象池分配器：
 * - 优先原地保持已绑定车辆的 slot，避免闪烁；
 * - 新入场车辆优先复用同大屏地址的空闲 slot（通过 postMessage 无刷新换车）；
 * - 严格限制同时存活 iframe 数量不超过 maxPoolSize，超限时按 LRU 淘汰最久未用空闲 slot。
 */
export class DeviceBoardIframePoolAllocator {
  private readonly slots = new Map<string, PoolSlotState>();
  private sequence = 0;
  private slotCounter = 0;
  private readonly maxPoolSize: number;

  constructor(maxPoolSize = DEVICE_BOARD_POOL_HARD_LIMIT) {
    this.maxPoolSize = Math.max(1, Math.min(DEVICE_BOARD_POOL_HARD_LIMIT, Math.floor(maxPoolSize)));
  }

  getSlots(): readonly PoolSlotState[] {
    return [...this.slots.values()];
  }

  reconcile(requests: readonly PoolAssignmentRequest[]): PoolReconcileResult {
    const seq = ++this.sequence;
    const bounded = requests.slice(0, this.maxPoolSize);
    const wantedByKey = new Map<string, PoolAssignmentRequest>();
    for (const item of bounded) {
      if (!wantedByKey.has(item.key)) wantedByKey.set(item.key, item);
    }

    const assigned = new Map<string, PoolSlotState>();
    const created: PoolSlotState[] = [];
    const reused: Array<{ slot: PoolSlotState; previousKey: string | null }> = [];
    const parked: PoolSlotState[] = [];
    const evicted: PoolSlotState[] = [];

    // 第一步：原地保留仍活跃且 baseScreenUrl 一致的既有绑定
    for (const slot of this.slots.values()) {
      if (!slot.assignedKey) continue;
      const wanted = wantedByKey.get(slot.assignedKey);
      if (wanted && wanted.baseScreenUrl === slot.baseScreenUrl) {
        slot.lastUsedSeq = seq;
        assigned.set(wanted.key, slot);
      } else {
        slot.assignedKey = null;
        parked.push(slot);
      }
    }

    // 第二步：为新入场车辆分配同 URL 的空闲 slot，或创建新 slot（必要时淘汰 LRU 空闲 slot）
    for (const req of wantedByKey.values()) {
      if (assigned.has(req.key)) continue;

      let candidate: PoolSlotState | null = null;
      for (const slot of this.slots.values()) {
        if (slot.assignedKey === null && slot.baseScreenUrl === req.baseScreenUrl) {
          if (!candidate || slot.lastUsedSeq > candidate.lastUsedSeq) {
            candidate = slot;
          }
        }
      }

      if (candidate) {
        const previousKey = candidate.assignedKey;
        candidate.assignedKey = req.key;
        candidate.lastUsedSeq = seq;
        assigned.set(req.key, candidate);
        reused.push({ slot: candidate, previousKey });
        const parkedIdx = parked.indexOf(candidate);
        if (parkedIdx >= 0) parked.splice(parkedIdx, 1);
        continue;
      }

      if (this.slots.size >= this.maxPoolSize) {
        let oldestIdle: PoolSlotState | null = null;
        for (const slot of this.slots.values()) {
          if (slot.assignedKey !== null) continue;
          if (!oldestIdle || slot.lastUsedSeq < oldestIdle.lastUsedSeq) {
            oldestIdle = slot;
          }
        }
        if (!oldestIdle) continue;
        this.slots.delete(oldestIdle.slotId);
        evicted.push(oldestIdle);
        const parkedIdx = parked.indexOf(oldestIdle);
        if (parkedIdx >= 0) parked.splice(parkedIdx, 1);
      }

      const fresh: PoolSlotState = {
        slotId: `board_pool_${++this.slotCounter}`,
        baseScreenUrl: req.baseScreenUrl,
        assignedKey: req.key,
        lastUsedSeq: seq,
      };
      this.slots.set(fresh.slotId, fresh);
      assigned.set(req.key, fresh);
      created.push(fresh);
    }

    return { assigned, created, reused, parked, evicted };
  }

  clear(): PoolSlotState[] {
    const removed = [...this.slots.values()];
    this.slots.clear();
    return removed;
  }
}
