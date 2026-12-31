import type { ScenePerformanceSnapshot } from '../runtime/babylon/ScenePerformanceMonitor';
import { copyFrameWorkTiming, FRAME_WORK_TIMING_SEMANTICS } from '../runtime/babylon/GpuFrameTimeSampler.ts';
import type { FrameTimingReport } from '../runtime/babylon/FrameTimingWindow';
import { copySceneRenderPassSnapshot } from '../runtime/babylon/SceneRenderPassDiagnostics.ts';
import { copyTelemetryPerformanceStages, type TelemetryPerformanceStages } from '../runtime/babylon/telemetry/telemetryPerformanceStages.ts';
import {
  summarizeLatestScenePerformanceGis,
  summarizeSceneGisMetrics,
  type ScenePerformanceGisSummary,
} from '../runtime/babylon/gis/gisPerformanceSummary.ts';

const SAMPLE_INTERVAL_MS = 1_000;
const HISTORY_WINDOW_MS = 60_000;
const MAX_SAMPLES = 60;

export type PlayerPerformanceSourceSnapshot = Pick<ScenePerformanceSnapshot,
  'sampledAt' | 'fps' | 'frameTimeMs' | 'renderTimeMs' | 'activeMeshesEvaluationMs'
  | 'gpuFrameTimeMs' | 'cpuFrameMs' | 'gpuFrameMs' | 'gpuTimingStatus' | 'gpuFrameSamples'
  | 'renderSurface' | 'renderPasses' | 'gpuParticles' | 'shaderCompilationMs' | 'drawCalls' | 'activeMeshes'
  | 'totalMeshes' | 'totalVertices' | 'thinInstances' | 'longTaskCount' | 'longTaskDurationMs'> & {
  gis?: ScenePerformanceSnapshot['gis'] | ScenePerformanceGisSummary;
};

export type PlayerPerformanceMonitor = {
  start(onSample: (snapshot: PlayerPerformanceSourceSnapshot) => void, intervalMs: number): void;
  dispose(): void;
  getFrameTimingReport?(): FrameTimingReport | null;
};

export type PlayerTelemetryPerformanceMetrics = {
  frames: number;
  candidateRebuilds: number;
  contextSignatureBuilds: number;
  diagnosticWrites: number;
  lastFrameTimeMs: number | null;
  maxFrameTimeMs: number | null;
  stages?: TelemetryPerformanceStages | null;
};

export type PlayerPerformanceSample = Omit<PlayerPerformanceSourceSnapshot, 'gis'> & {
  gis?: ScenePerformanceGisSummary;
  telemetry: PlayerTelemetryPerformanceMetrics | null;
};

export type PlayerPerformanceSession = {
  createReport(): string;
  dispose(): void;
};

export function isPlayerPerformanceEnabled(search: string): boolean {
  return new URLSearchParams(search).get('performance') === '1';
}

/** 使用固定白名单，避免把运行配置、资源名称或业务数据带入可复制报告。 */
function selectPerformanceMetrics(
  sample: PlayerPerformanceSourceSnapshot,
): Omit<PlayerPerformanceSourceSnapshot, 'gis'> & { gis?: ScenePerformanceGisSummary } {
  const surface = sample.renderSurface;
  const renderSurface = surface && [surface.width, surface.height, surface.hardwareScalingLevel]
    .every(value => Number.isFinite(value) && value > 0)
    ? { width: surface.width, height: surface.height, hardwareScalingLevel: surface.hardwareScalingLevel } : null;
  const runtimeGis = (sample as { runtime?: { gis?: ScenePerformanceSnapshot['gis'] } }).runtime?.gis;
  const gisSummary = summarizeSceneGisMetrics(sample.gis ?? runtimeGis);
  return {
    sampledAt: sample.sampledAt,
    fps: sample.fps,
    frameTimeMs: nullableMetric(sample.frameTimeMs),
    renderTimeMs: nullableMetric(sample.renderTimeMs),
    activeMeshesEvaluationMs: nullableMetric(sample.activeMeshesEvaluationMs),
    gpuFrameTimeMs: nullableMetric(sample.gpuFrameTimeMs),
    ...copyFrameWorkTiming(sample),
    ...(surface !== undefined ? { renderSurface } : {}),
    ...(sample.renderPasses !== undefined ? { renderPasses: copySceneRenderPassSnapshot(sample.renderPasses) } : {}),
    ...(sample.gpuParticles ? { gpuParticles: {
      requested: sample.gpuParticles.requested, backend: sample.gpuParticles.backend, ready: sample.gpuParticles.ready,
      reason: sample.gpuParticles.reason, activeGpuSystems: sample.gpuParticles.activeGpuSystems, activeCpuSystems: sample.gpuParticles.activeCpuSystems,
    } } : {}),
    ...(gisSummary ? { gis: gisSummary } : {}),
    shaderCompilationMs: nullableMetric(sample.shaderCompilationMs),
    drawCalls: nullableMetric(sample.drawCalls),
    activeMeshes: sample.activeMeshes,
    totalMeshes: sample.totalMeshes,
    totalVertices: sample.totalVertices,
    thinInstances: sample.thinInstances,
    longTaskCount: sample.longTaskCount,
    longTaskDurationMs: sample.longTaskDurationMs,
  };
}

/** 未采集与真实零值分开，避免缺失指标进入均值或分位数。 */
function nullableMetric(value: number | null): number | null {
  return value !== null && Number.isFinite(value) && value >= 0 ? value : null;
}

function selectTelemetryMetrics(metrics: PlayerTelemetryPerformanceMetrics | null): PlayerTelemetryPerformanceMetrics | null {
  if (!metrics) return null;
  return {
    frames: metrics.frames,
    candidateRebuilds: metrics.candidateRebuilds,
    contextSignatureBuilds: metrics.contextSignatureBuilds,
    diagnosticWrites: metrics.diagnosticWrites,
    lastFrameTimeMs: metrics.lastFrameTimeMs,
    maxFrameTimeMs: metrics.maxFrameTimeMs,
    ...(metrics.stages ? { stages: copyTelemetryPerformanceStages(metrics.stages) } : {}),
  };
}

function summarize(samples: PlayerPerformanceSourceSnapshot[]) {
  const frameTimes = samples.map((sample) => sample.frameTimeMs).filter((value): value is number => value !== null).sort((a, b) => a - b);
  const gpuTimes = samples.map((sample) => sample.gpuFrameTimeMs).filter((value): value is number => value !== null);
  const drawCounts = samples.map((sample) => sample.drawCalls).filter((value): value is number => value !== null);
  const gisSummary = summarizeLatestScenePerformanceGis(samples);
  return {
    sampleCount: samples.length,
    averageFps: samples.length > 0 ? samples.reduce((total, sample) => total + sample.fps, 0) / samples.length : null,
    minimumFps: samples.length > 0 ? Math.min(...samples.map((sample) => sample.fps)) : null,
    // Babylon 采样值是最近一秒计数器均值；不能把其分位数表述成逐帧 P95/P99。
    p95SampleFrameTimeMs: frameTimes[Math.ceil(frameTimes.length * 0.95) - 1] ?? null,
    p99SampleFrameTimeMs: frameTimes[Math.ceil(frameTimes.length * 0.99) - 1] ?? null,
    maximumGpuFrameTimeMs: gpuTimes.length > 0 ? Math.max(...gpuTimes) : null,
    maximumDrawCalls: drawCounts.length > 0 ? Math.max(...drawCounts) : null,
    maximumActiveMeshes: samples.length > 0 ? Math.max(...samples.map((sample) => sample.activeMeshes)) : null,
    longTaskCount: samples.reduce((total, sample) => total + sample.longTaskCount, 0),
    longTaskDurationMs: samples.reduce((total, sample) => total + sample.longTaskDurationMs, 0),
    ...(gisSummary ? { gis: gisSummary } : {}),
  };
}

/** 未启用时不创建监控；关闭与初始化失败时统一释放 Instrumentation 和其计时器。 */
export function startPlayerPerformanceSession(
  enabled: boolean,
  createMonitor: () => PlayerPerformanceMonitor,
  onSample: (snapshot: PlayerPerformanceSample) => void,
  now: () => number = Date.now,
  getTelemetryMetrics: () => PlayerTelemetryPerformanceMetrics | null = () => null,
): PlayerPerformanceSession | null {
  if (!enabled) return null;
  const monitor = createMonitor();
  const history: { at: number; sample: PlayerPerformanceSample }[] = [];
  let disposed = false;
  const pruneHistory = () => {
    const cutoff = now() - HISTORY_WINDOW_MS;
    while (history.length > 0 && (history[0].at < cutoff || history.length > MAX_SAMPLES)) history.shift();
  };
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    monitor.dispose();
    history.length = 0;
  };
  try {
    monitor.start((snapshot) => {
      if (disposed) return;
      const sample = { ...selectPerformanceMetrics(snapshot), telemetry: selectTelemetryMetrics(getTelemetryMetrics()) };
      history.push({ at: now(), sample });
      pruneHistory();
      onSample(sample);
    }, SAMPLE_INTERVAL_MS);
  } catch (error) {
    dispose();
    throw error;
  }
  return {
    dispose,
    createReport: () => {
      pruneHistory();
      const samples = history.map((entry) => entry.sample);
      return JSON.stringify({
        version: 1,
        generatedAt: new Date(now()).toISOString(),
        sampleIntervalMs: SAMPLE_INTERVAL_MS,
        historyWindowMs: HISTORY_WINDOW_MS,
        frameWorkTimingSemantics: FRAME_WORK_TIMING_SEMANTICS,
        counterSemantics: 'Legacy CPU/draw Babylon counters use the last-second mean when available; summary percentiles describe samples, not individual frames. frameTiming separately reports completed-render-frame intervals. Null counters mean unavailable and are excluded from summaries; measured zero remains zero.',
        telemetrySemantics: 'Counters cover the runtime lifetime; lastFrameTimeMs times the last telemetry frame and maxFrameTimeMs covers this diagnostic session. stages are exclusive subspans and must not be added to the total. Callbacks outside this frame require a CPU profile. Null timing means unavailable.',
        summary: summarize(samples),
        frameTiming: monitor.getFrameTimingReport?.() ?? null,
        samples,
      }, null, 2);
    },
  };
}
