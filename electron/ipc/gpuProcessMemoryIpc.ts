import { app, type ProcessMetric } from 'electron';
import { editorIpc } from './trustedEditorIpc.js';

export const GPU_PROCESS_MEMORY_IPC_CHANNEL = 'system:get-gpu-process-memory';
export const DEFAULT_GPU_PROCESS_MEMORY_CACHE_TTL_MS = 1_000;

export type ProcessMemoryDetail = {
  pid: number;
  type: string;
  workingSetBytes: number;
  peakWorkingSetBytes: number | null;
  privateBytes: number | null;
};

export type GpuProcessMemoryMetrics = {
  available: boolean;
  sampledAt: number;
  cached: boolean;
  gpuProcessCount: number;
  gpu: {
    workingSetBytes: number;
    peakWorkingSetBytes: number | null;
    privateBytes: number | null;
    processes: ProcessMemoryDetail[];
  };
  summary: {
    totalWorkingSetBytes: number;
    mainWorkingSetBytes: number;
    rendererWorkingSetBytes: number;
    gpuWorkingSetBytes: number;
    processCount: number;
  };
};

export type ProcessMetricSample = Pick<ProcessMetric, 'pid' | 'type'> & {
  memory?: {
    workingSetSize?: number;
    peakWorkingSetSize?: number;
    privateBytes?: number;
  } | null;
};

export type GpuProcessMemoryCollectorOptions = {
  getProcessMetrics?: () => readonly ProcessMetricSample[];
  now?: () => number;
  cacheTtlMs?: number;
};

const BYTES_PER_KIB = 1024;

function kbToBytes(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
  return Math.round(value * BYTES_PER_KIB);
}

function cloneMetrics(metrics: GpuProcessMemoryMetrics, cached: boolean): GpuProcessMemoryMetrics {
  return {
    available: metrics.available,
    sampledAt: metrics.sampledAt,
    cached,
    gpuProcessCount: metrics.gpuProcessCount,
    gpu: {
      workingSetBytes: metrics.gpu.workingSetBytes,
      peakWorkingSetBytes: metrics.gpu.peakWorkingSetBytes,
      privateBytes: metrics.gpu.privateBytes,
      processes: metrics.gpu.processes.map((entry) => ({ ...entry })),
    },
    summary: { ...metrics.summary },
  };
}

function createUnavailableMetrics(sampledAt: number): GpuProcessMemoryMetrics {
  return {
    available: false,
    sampledAt,
    cached: false,
    gpuProcessCount: 0,
    gpu: {
      workingSetBytes: 0,
      peakWorkingSetBytes: null,
      privateBytes: null,
      processes: [],
    },
    summary: {
      totalWorkingSetBytes: 0,
      mainWorkingSetBytes: 0,
      rendererWorkingSetBytes: 0,
      gpuWorkingSetBytes: 0,
      processCount: 0,
    },
  };
}

/**
 * 汇总 Electron `app.getAppMetrics()`（进程内存指标，KB -> Bytes），
 * 提取 `type === 'GPU'` 进程及主进程/渲染进程工作集摘要，并兼容部分平台缺失字段。
 */
export function aggregateProcessMemoryMetrics(
  metricsList: readonly ProcessMetricSample[],
  sampledAt: number,
): GpuProcessMemoryMetrics {
  const gpuProcesses: ProcessMemoryDetail[] = [];
  let gpuWorkingSetBytes = 0;
  let gpuPeakWorkingSetBytes = 0;
  let hasGpuPeak = false;
  let gpuPrivateBytes = 0;
  let hasGpuPrivate = false;

  let totalWorkingSetBytes = 0;
  let mainWorkingSetBytes = 0;
  let rendererWorkingSetBytes = 0;
  let processCount = 0;

  for (const item of metricsList) {
    if (!item || typeof item !== 'object') continue;
    processCount += 1;
    const workingSetBytes = kbToBytes(item.memory?.workingSetSize) ?? 0;
    const peakWorkingSetBytes = kbToBytes(item.memory?.peakWorkingSetSize);
    const privateBytes = kbToBytes(item.memory?.privateBytes);

    totalWorkingSetBytes += workingSetBytes;
    if (item.type === 'Browser') {
      mainWorkingSetBytes += workingSetBytes;
    } else if (item.type === 'Tab') {
      rendererWorkingSetBytes += workingSetBytes;
    } else if (item.type === 'GPU') {
      gpuWorkingSetBytes += workingSetBytes;
      if (peakWorkingSetBytes !== null) {
        gpuPeakWorkingSetBytes += peakWorkingSetBytes;
        hasGpuPeak = true;
      }
      if (privateBytes !== null) {
        gpuPrivateBytes += privateBytes;
        hasGpuPrivate = true;
      }
      gpuProcesses.push({
        pid: typeof item.pid === 'number' && Number.isFinite(item.pid) ? item.pid : 0,
        type: item.type,
        workingSetBytes,
        peakWorkingSetBytes,
        privateBytes,
      });
    }
  }

  return {
    available: true,
    sampledAt,
    cached: false,
    gpuProcessCount: gpuProcesses.length,
    gpu: {
      workingSetBytes: gpuWorkingSetBytes,
      peakWorkingSetBytes: hasGpuPeak ? gpuPeakWorkingSetBytes : null,
      privateBytes: hasGpuPrivate ? gpuPrivateBytes : null,
      processes: gpuProcesses,
    },
    summary: {
      totalWorkingSetBytes,
      mainWorkingSetBytes,
      rendererWorkingSetBytes,
      gpuWorkingSetBytes,
      processCount,
    },
  };
}

/** 创建带高频限流缓存（默认 1s）的 GPU 进程内存采集器。 */
export function createGpuProcessMemoryCollector(
  options: GpuProcessMemoryCollectorOptions = {},
): () => GpuProcessMemoryMetrics {
  const now = options.now ?? Date.now;
  const cacheTtlMs = Math.max(0, Math.floor(options.cacheTtlMs ?? DEFAULT_GPU_PROCESS_MEMORY_CACHE_TTL_MS));
  const readMetrics = options.getProcessMetrics
    ?? (() => (typeof app?.getAppMetrics === 'function' ? app.getAppMetrics() : []));
  let cachedSnapshot: GpuProcessMemoryMetrics | null = null;
  let cachedAt = Number.NEGATIVE_INFINITY;

  return (): GpuProcessMemoryMetrics => {
    const currentTime = now();
    if (cachedSnapshot && cacheTtlMs > 0 && currentTime - cachedAt < cacheTtlMs) {
      return cloneMetrics(cachedSnapshot, true);
    }

    try {
      const raw = readMetrics();
      const snapshot = Array.isArray(raw)
        ? aggregateProcessMemoryMetrics(raw, currentTime)
        : createUnavailableMetrics(currentTime);
      cachedSnapshot = snapshot;
      cachedAt = currentTime;
      return cloneMetrics(snapshot, false);
    } catch {
      const fallback = createUnavailableMetrics(currentTime);
      cachedSnapshot = fallback;
      cachedAt = currentTime;
      return cloneMetrics(fallback, false);
    }
  };
}

/** 注册受控 GPU 进程内存诊断 IPC（经 editorIpc 强制校验可信编辑器主页面）。 */
export function registerGpuProcessMemoryIpc(
  options: GpuProcessMemoryCollectorOptions = {},
): void {
  const collect = createGpuProcessMemoryCollector(options);
  editorIpc.handle(GPU_PROCESS_MEMORY_IPC_CHANNEL, () => collect());
}
