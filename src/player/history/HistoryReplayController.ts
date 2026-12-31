import type {
  HistoryCoverageGap,
  HistoryReplaySpeed,
  HistoryReplayUiStatus,
  HistoryTimeRange,
  HistoryTimelineEvent,
  HistoryVersionBoundary,
} from '../../runtime/history/historyReplayContract';
import {
  ingestDeviceTelemetryMessage,
  parseDeviceTelemetryTopic,
  type TelemetryAdapterConfig,
} from '../../runtime/mqtt/deviceTelemetry.ts';
import type { FetchContainerRecord } from '../../runtime/babylon/LocatorFetchRuntime';
import type { RuntimeClock } from '../../runtime/clock/RuntimeClock.ts';
import type {
  HistoryCoverageResponse,
  HistoryReadApi,
  HistoryStreamEvent,
} from './historyReadContract';

const PREFETCH_WINDOW_MS = 30_000;
const PREFETCH_TRIGGER_SECONDS = 10;
const PRE_ROLL_STEP_MS = 50;
const MAX_PRE_ROLL_STEPS = 2400; // 最长 120s 预热保护

/** 宿主运行端适配器：复用现有 Babylon SceneRuntime，无需另写第二套 3D 物理引擎。 */
export interface HistoryReplayRuntimeHost {
  readonly runtimeClock: RuntimeClock;
  /** 可选预加载钩子：在首帧关键帧注入与快进前确保按需模块（如 GPS 遥测驱动）就绪。 */
  prepareHistoryReplay?(): Promise<void>;
  enterHistoryReplay(initialTimeMs: number, onFrameTick: (realDeltaSeconds: number) => void): void;
  exitHistoryReplay(): Promise<void>;
  resetHistoryReplayState(): void;
  stepHistoryReplayFrame(deltaSeconds: number, nowMs: number): void;
  applyHistoricalInventorySnapshot(records: readonly FetchContainerRecord[]): void;
}

export type HistoryReplaySnapshot = {
  status: HistoryReplayUiStatus;
  range: HistoryTimeRange | null;
  currentTime: number | null;
  pendingTime: number | null;
  blockedTime: number | null;
  bufferedRange: HistoryTimeRange | null;
  speed: HistoryReplaySpeed;
  sourceName: string;
  sourceQuality: string | null;
  versionLabel: string | null;
  queryableThrough: number | null;
  gaps: readonly HistoryCoverageGap[];
  versionBoundaries: readonly HistoryVersionBoundary[];
  events: readonly HistoryTimelineEvent[];
  eventsKnown: boolean;
  error: string | null;
  nextAvailableTime: number | null;
  canSeek: boolean;
  canAdvance: boolean;
};

export type HistoryReplayControllerOptions = {
  api: HistoryReadApi;
  host: HistoryReplayRuntimeHost;
  projectId: string;
  preRollSeconds?: number;
  initialSpeed?: HistoryReplaySpeed;
  mqttAdapter?: TelemetryAdapterConfig;
  onExitLive?: () => void;
};

/**
 * 兼容历史快照中的扁平室外 GPS / 预换算位姿 JSON 报文：
 * - 标准 EPV 格式（含 `data: [...]` 数组）直接原样透传；
 * - 若历史归档存为扁平 JSON 对象（如 `{ lng, lat, alt, heading, speed }` 或 `{ localPose: { x, y, z, yaw } }`），
 *   则展平转换为标准 EPV `data` 数组供统一遥测入口与 GPS 驱动消费，确保历史回放无缝还原轨迹与朝向。
 */
export function normalizeHistoryReplayMqttPayload(
  topic: string,
  payloadText: string,
  adapter: TelemetryAdapterConfig,
): string {
  if (adapter.kind === 'json-path') return payloadText;
  let parsed: unknown;
  try {
    parsed = JSON.parse(payloadText);
  } catch {
    return payloadText;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return payloadText;
  const record = parsed as Record<string, unknown>;
  if (Array.isArray(record.data)) return payloadText;

  const topicInfo = parseDeviceTelemetryTopic(topic);
  const assetCode = (typeof record.assetCode === 'string' && record.assetCode.trim())
    || (typeof record.e === 'string' && record.e.trim())
    || topicInfo?.assetCode
    || '';
  const spawnerCode = typeof record.spawnerCode === 'string' && record.spawnerCode.trim()
    ? record.spawnerCode.trim()
    : typeof record.s === 'string' && record.s.trim()
      ? record.s.trim()
      : undefined;

  const entries: Array<{ e: string; p: string; v: unknown; s?: string }> = [];
  const pushPoint = (key: string, value: unknown): void => {
    if (value === undefined || value === null || typeof value === 'object') return;
    entries.push({
      e: assetCode,
      p: key,
      v: value,
      ...(spawnerCode ? { s: spawnerCode } : {}),
    });
  };

  const ignoredMetaKeys = new Set(['ts', 'timestamp', 'seq', 'sequence', 'assetCode', 'spawnerCode', 'e', 's', 'localPose', 'position']);
  for (const [key, value] of Object.entries(record)) {
    if (ignoredMetaKeys.has(key)) continue;
    pushPoint(key, value);
  }
  const nestedPose = (record.localPose && typeof record.localPose === 'object' && !Array.isArray(record.localPose))
    ? (record.localPose as Record<string, unknown>)
    : (record.position && typeof record.position === 'object' && !Array.isArray(record.position))
      ? (record.position as Record<string, unknown>)
      : null;
  if (nestedPose) {
    if (nestedPose.x !== undefined && record.x === undefined) pushPoint('x', nestedPose.x);
    if (nestedPose.z !== undefined && record.y === undefined) pushPoint('y', nestedPose.z);
    if (nestedPose.y !== undefined && record.y === undefined && nestedPose.z === undefined) pushPoint('y', nestedPose.y);
    if (nestedPose.yaw !== undefined && record.r === undefined && record.yaw === undefined) pushPoint('r', nestedPose.yaw);
    if (nestedPose.heading !== undefined && record.heading === undefined) pushPoint('heading', nestedPose.heading);
  }
  if (entries.length === 0) return payloadText;

  return JSON.stringify({
    ...(record.ts !== undefined ? { ts: record.ts } : record.timestamp !== undefined ? { ts: record.timestamp } : {}),
    ...(record.seq !== undefined ? { seq: record.seq } : record.sequence !== undefined ? { seq: record.sequence } : {}),
    data: entries,
  });
}

function findGapAt(gaps: readonly HistoryCoverageGap[], timeMs: number): HistoryCoverageGap | undefined {
  return gaps.find((gap) => timeMs >= gap.from && timeMs < gap.to);
}

export function findNextAvailableAfter(
  range: HistoryTimeRange,
  queryableThrough: number,
  gaps: readonly HistoryCoverageGap[],
  startMs: number,
): number | null {
  let target = Math.max(range.from, startMs);
  const sorted = [...gaps].sort((a, b) => a.from - b.from || a.to - b.to);
  for (const gap of sorted) {
    if (gap.from > target) break;
    if (target < gap.to) target = gap.to;
  }
  const upper = Math.min(range.to, queryableThrough > 0 ? queryableThrough : range.to);
  if (target < range.from || target > upper) return null;
  return target;
}

/**
 * 轻量 60 FPS 时光回溯控制器：
 * - Seek：拉取 [T - preRoll] 关键帧 + 首段事件流 → 复位现有 Babylon 运行端 → 无渲染 50ms 固定步长快进至 T；
 * - 播放：挂入 Babylon 渲染帧循环，按虚拟时钟 60 FPS 消费内存双缓冲事件，余量不足 10s 自动异步预取；
 * - 返回实时：清空回放缓冲并恢复实时 MQTT 与全量 Fetch。
 */
export class HistoryReplayController {
  readonly #api: HistoryReadApi;
  readonly #host: HistoryReplayRuntimeHost;
  readonly #projectId: string;
  readonly #preRollMs: number;
  readonly #mqttAdapter: TelemetryAdapterConfig;
  readonly #onExitLive?: () => void;

  #generation = 0;
  #abort: AbortController | null = null;
  #prefetchAbort: AbortController | null = null;
  #prefetchInFlight = false;
  #disposed = false;
  #enteredReplay = false;

  #coverage: HistoryCoverageResponse | null = null;
  #buffer: HistoryStreamEvent[] = [];
  #bufferIndex = 0;
  #bufferedFrom = 0;
  #bufferedTo = 0;
  #resumeAfterBuffering = false;
  #resumeAfterScrub = false;

  #snapshot: HistoryReplaySnapshot;
  readonly #listeners = new Set<() => void>();

  constructor(options: HistoryReplayControllerOptions) {
    this.#api = options.api;
    this.#host = options.host;
    this.#projectId = options.projectId;
    this.#preRollMs = Math.max(0, Math.min(120, options.preRollSeconds ?? 15)) * 1000;
    this.#mqttAdapter = options.mqttAdapter ?? { kind: 'epv' };
    this.#onExitLive = options.onExitLive;
    this.#snapshot = {
      status: 'loading',
      range: null,
      currentTime: null,
      pendingTime: null,
      blockedTime: null,
      bufferedRange: null,
      speed: options.initialSpeed ?? 1,
      sourceName: '本平台持续录制',
      sourceQuality: null,
      versionLabel: null,
      queryableThrough: null,
      gaps: [],
      versionBoundaries: [],
      events: [],
      eventsKnown: false,
      error: null,
      nextAvailableTime: null,
      canSeek: false,
      canAdvance: false,
    };
  }

  getSnapshot = (): HistoryReplaySnapshot => this.#snapshot;

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  #emit(patch: Partial<HistoryReplaySnapshot>): void {
    this.#snapshot = { ...this.#snapshot, ...patch };
    for (const listener of this.#listeners) listener();
  }

  #beginOp(): { generation: number; signal: AbortSignal } {
    this.#abort?.abort();
    this.#prefetchAbort?.abort();
    this.#prefetchInFlight = false;
    const controller = new AbortController();
    this.#abort = controller;
    const generation = ++this.#generation;
    return { generation, signal: controller.signal };
  }

  #isCurrent(generation: number, signal: AbortSignal): boolean {
    return !this.#disposed && !signal.aborted && generation === this.#generation;
  }

  #ensureReplayEntered(initialTimeMs: number): void {
    if (!this.#enteredReplay) {
      this.#enteredReplay = true;
      this.#host.enterHistoryReplay(initialTimeMs, (realDeltaSec) => this.#onRenderFrame(realDeltaSec));
      this.#host.runtimeClock.setSpeed(this.#snapshot.speed);
    }
  }

  async openRange(range: HistoryTimeRange, initialTarget?: number): Promise<void> {
    if (this.#disposed) return;
    const { generation, signal } = this.#beginOp();
    this.#resumeAfterBuffering = false;
    this.#emit({
      status: 'loading',
      range,
      pendingTime: initialTarget ?? range.from,
      blockedTime: null,
      error: null,
      eventsKnown: false,
      canSeek: false,
      canAdvance: false,
    });

    try {
      const coverage = await this.#api.coverage(
        { projectId: this.#projectId, from: range.from, to: range.to },
        signal,
      );
      if (!this.#isCurrent(generation, signal)) return;

      this.#coverage = coverage;
      const versionLabel = coverage.publishedVersionId ? `v${coverage.publishedVersionId}` : null;
      const hasAnyData = coverage.queryableThrough > 0 && coverage.queryableThrough >= range.from;

      if (!hasAnyData) {
        this.#ensureReplayEntered(range.from);
        this.#emit({
          status: 'empty',
          range: coverage.range,
          pendingTime: null,
          sourceName: coverage.sourceName || '本平台持续录制',
          sourceQuality: coverage.sourceQuality,
          versionLabel,
          queryableThrough: coverage.queryableThrough,
          gaps: coverage.gaps,
          versionBoundaries: coverage.versionBoundaries,
          events: coverage.events,
          eventsKnown: true,
          error: null,
          nextAvailableTime: null,
          canSeek: false,
          canAdvance: false,
        });
        return;
      }

      const rawTarget = initialTarget ?? Math.min(range.to, coverage.queryableThrough);
      const effectiveTarget = findNextAvailableAfter(
        coverage.range,
        coverage.queryableThrough,
        coverage.gaps,
        Math.min(rawTarget, coverage.queryableThrough),
      );

      this.#emit({
        range: coverage.range,
        sourceName: coverage.sourceName || '本平台持续录制',
        sourceQuality: coverage.sourceQuality,
        versionLabel,
        queryableThrough: coverage.queryableThrough,
        gaps: coverage.gaps,
        versionBoundaries: coverage.versionBoundaries,
        events: coverage.events,
        eventsKnown: true,
        canSeek: true,
      });

      if (effectiveTarget === null) {
        this.#ensureReplayEntered(range.from);
        this.#emit({
          status: 'gap',
          pendingTime: null,
          blockedTime: rawTarget,
          nextAvailableTime: null,
          canAdvance: false,
          error: '所选时间范围全部位于数据缺口或超出可查询水位，请调整时间范围。',
        });
        return;
      }

      await this.#restoreAt(effectiveTarget, false, generation, signal);
    } catch (error) {
      if (!this.#isCurrent(generation, signal)) return;
      this.#emit({
        status: 'error',
        pendingTime: null,
        error: error instanceof Error ? error.message : '加载历史覆盖范围失败。',
      });
    }
  }

  async seek(targetMs: number, resumePlaying?: boolean): Promise<void> {
    if (this.#disposed || !this.#coverage) return;
    const coverage = this.#coverage;
    const clamped = Math.max(coverage.range.from, Math.min(coverage.range.to, Math.round(targetMs)));
    const shouldResume = resumePlaying ?? (this.#snapshot.status === 'playing' || this.#resumeAfterScrub);
    this.#resumeAfterScrub = false;
    this.#resumeAfterBuffering = false;

    const gap = findGapAt(coverage.gaps, clamped);
    if (gap) {
      this.#host.runtimeClock.setPaused(true);
      const nextAvail = findNextAvailableAfter(coverage.range, coverage.queryableThrough, coverage.gaps, gap.to);
      this.#emit({
        status: 'gap',
        pendingTime: null,
        blockedTime: clamped,
        nextAvailableTime: nextAvail,
        canAdvance: false,
        error: `目标时刻位于数据缺口（${gap.reason}），保留最后有效画面，不自动跨越。`,
      });
      return;
    }

    if (coverage.queryableThrough > 0 && clamped > coverage.queryableThrough) {
      this.#host.runtimeClock.setPaused(true);
      this.#emit({
        status: 'error',
        pendingTime: null,
        error: '目标时刻超出当前已录制可查询水位。',
      });
      return;
    }

    const { generation, signal } = this.#beginOp();
    this.#host.runtimeClock.setPaused(true);
    this.#emit({
      status: 'seeking',
      pendingTime: clamped,
      blockedTime: null,
      error: null,
    });

    try {
      await this.#restoreAt(clamped, shouldResume, generation, signal);
    } catch (error) {
      if (!this.#isCurrent(generation, signal)) return;
      this.#emit({
        status: 'error',
        pendingTime: null,
        error: error instanceof Error ? error.message : '定位目标时刻失败。',
      });
    }
  }

  async #restoreAt(
    targetMs: number,
    resumePlaying: boolean,
    generation: number,
    signal: AbortSignal,
  ): Promise<void> {
    const coverage = this.#coverage!;
    const preRollFrom = Math.max(coverage.range.from, targetMs - this.#preRollMs);
    const windowTo = Math.min(coverage.range.to, targetMs + PREFETCH_WINDOW_MS);

    const [keyframe, firstPage] = await Promise.all([
      this.#api.keyframe({ projectId: this.#projectId, at: preRollFrom }, signal),
      this.#fetchAllInWindow(preRollFrom, windowTo, signal),
    ]);
    if (!this.#isCurrent(generation, signal)) return;

    // 1. 进入回放模式并清空现场
    this.#ensureReplayEntered(preRollFrom);
    await this.#host.prepareHistoryReplay?.();
    if (!this.#isCurrent(generation, signal)) return;
    this.#host.resetHistoryReplayState();

    // 2. 注入 I 帧基线（设备最新帧 + 历史库存快照）
    const baseTime = keyframe.keyframeAt !== null ? Math.min(keyframe.keyframeAt, preRollFrom) : preRollFrom;
    this.#host.runtimeClock.setVirtualTime(baseTime);
    if (keyframe.inventoryRecords) {
      this.#host.applyHistoricalInventorySnapshot(keyframe.inventoryRecords as FetchContainerRecord[]);
    }
    for (const frame of keyframe.deviceFrames) {
      this.#applyStreamEvent(frame);
    }
    this.#host.stepHistoryReplayFrame(0, baseTime);

    // 3. 无渲染固定步长快进 [preRollFrom, targetMs]，还原在途货物、货叉动作与动态 AGV
    let cursorTime = preRollFrom;
    let idx = 0;
    let steps = 0;
    this.#host.runtimeClock.setVirtualTime(cursorTime);
    while (cursorTime < targetMs && steps < MAX_PRE_ROLL_STEPS) {
      const nextTime = Math.min(targetMs, cursorTime + PRE_ROLL_STEP_MS);
      while (idx < firstPage.length && firstPage[idx].at <= nextTime) {
        this.#applyStreamEvent(firstPage[idx]);
        idx += 1;
      }
      const stepSec = (nextTime - cursorTime) / 1000;
      this.#host.runtimeClock.setVirtualTime(nextTime);
      this.#host.stepHistoryReplayFrame(stepSec, nextTime);
      cursorTime = nextTime;
      steps += 1;
    }
    // 消费恰好落在 targetMs 的事件
    while (idx < firstPage.length && firstPage[idx].at <= targetMs) {
      this.#applyStreamEvent(firstPage[idx]);
      idx += 1;
    }
    this.#host.runtimeClock.setVirtualTime(targetMs);
    this.#host.stepHistoryReplayFrame(0, targetMs);

    // 4. 安装剩余预取缓冲供 60 FPS 播放直接消费
    this.#buffer = firstPage;
    this.#bufferIndex = idx;
    this.#bufferedFrom = preRollFrom;
    this.#bufferedTo = windowTo;

    const reachedEnd = targetMs >= coverage.range.to;
    const playing = resumePlaying && !reachedEnd;
    this.#host.runtimeClock.setSpeed(this.#snapshot.speed);
    this.#host.runtimeClock.setPaused(!playing);

    this.#emit({
      status: reachedEnd ? 'ended' : playing ? 'playing' : 'paused',
      currentTime: targetMs,
      pendingTime: null,
      blockedTime: null,
      bufferedRange: { from: this.#bufferedFrom, to: this.#bufferedTo },
      error: null,
      nextAvailableTime: null,
      canSeek: true,
      canAdvance: true,
    });
  }

  async #fetchAllInWindow(
    fromMs: number,
    toMs: number,
    signal: AbortSignal,
  ): Promise<HistoryStreamEvent[]> {
    if (toMs <= fromMs) return [];
    const items: HistoryStreamEvent[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < 32; page += 1) {
      const resp = await this.#api.streamEvents(
        { projectId: this.#projectId, from: fromMs, to: toMs, cursor, limit: 2000 },
        signal,
      );
      items.push(...resp.items);
      if (!resp.hasMore || !resp.nextCursor) break;
      cursor = resp.nextCursor;
    }
    return items;
  }

  #applyStreamEvent(event: HistoryStreamEvent): void {
    if (event.kind === 'mqtt') {
      try {
        const normalizedPayload = normalizeHistoryReplayMqttPayload(event.topic, event.payload, this.#mqttAdapter);
        ingestDeviceTelemetryMessage(event.topic, normalizedPayload, {
          adapter: this.#mqttAdapter,
          receivedAt: event.at,
          channel: 'replay',
        });
      } catch {
        // 忽略单条畸形报文，避免中断整场回放
      }
    } else if (event.kind === 'inventory') {
      this.#host.applyHistoricalInventorySnapshot(event.records as FetchContainerRecord[]);
    }
  }

  /** 由 Babylon 渲染循环每帧（60 FPS）驱动。 */
  #onRenderFrame(realDeltaSeconds: number): void {
    if (this.#disposed || !this.#coverage || this.#snapshot.status !== 'playing') return;
    const coverage = this.#coverage;
    const clock = this.#host.runtimeClock;
    const currentMs = clock.now();

    // 检查是否触达数据缺口
    const upcomingGap = coverage.gaps.find((g) => g.from >= currentMs && g.from <= currentMs + 250);
    const maxPlayable = Math.min(
      coverage.range.to,
      coverage.queryableThrough > 0 ? coverage.queryableThrough : coverage.range.to,
      upcomingGap ? upcomingGap.from : Number.MAX_SAFE_INTEGER,
    );

    // 若已播到当前已缓冲尾部且后面还有数据，平滑切入缓冲等待预取完成
    if (currentMs >= this.#bufferedTo && this.#bufferedTo < maxPlayable) {
      clock.setPaused(true);
      this.#resumeAfterBuffering = true;
      this.#emit({ status: 'buffering' });
      void this.#triggerPrefetch();
      return;
    }

    const advanceLimit = Math.min(maxPlayable, this.#bufferedTo);
    const prevTime = currentMs;
    const { steps, reachedMs } = clock.advanceFrame(realDeltaSeconds, advanceLimit);
    if (steps.length > 0) {
      let stepNow = prevTime;
      for (const subDt of steps) {
        stepNow = Math.min(reachedMs, Math.round(stepNow + subDt * 1000));
        while (this.#bufferIndex < this.#buffer.length && this.#buffer[this.#bufferIndex].at <= stepNow) {
          this.#applyStreamEvent(this.#buffer[this.#bufferIndex]);
          this.#bufferIndex += 1;
        }
        this.#host.stepHistoryReplayFrame(subDt, stepNow);
      }
    }

    // 缓冲余量不足阈值时后台静默预取下一 30s 窗口
    const remainingBufferMs = this.#bufferedTo - reachedMs;
    if (
      !this.#prefetchInFlight &&
      this.#bufferedTo < maxPlayable &&
      remainingBufferMs < PREFETCH_TRIGGER_SECONDS * 1000 * this.#snapshot.speed
    ) {
      void this.#triggerPrefetch();
    }

    // 检查是否撞上缺口或范围末尾
    if (upcomingGap && reachedMs >= upcomingGap.from) {
      clock.setPaused(true);
      const nextAvail = findNextAvailableAfter(
        coverage.range,
        coverage.queryableThrough,
        coverage.gaps,
        upcomingGap.to,
      );
      this.#emit({
        status: 'gap',
        currentTime: reachedMs,
        blockedTime: upcomingGap.from,
        nextAvailableTime: nextAvail,
        error: `播放抵达数据缺口（${upcomingGap.reason}），已停在最后有效画面。`,
      });
      return;
    }

    if (reachedMs >= coverage.range.to) {
      clock.setPaused(true);
      this.#emit({ status: 'ended', currentTime: coverage.range.to });
      return;
    }

    if (reachedMs !== this.#snapshot.currentTime) {
      this.#emit({ currentTime: reachedMs });
    }
  }

  async #triggerPrefetch(): Promise<void> {
    if (this.#prefetchInFlight || !this.#coverage || this.#disposed) return;
    const coverage = this.#coverage;
    const nextFrom = this.#bufferedTo;
    const nextTo = Math.min(coverage.range.to, nextFrom + PREFETCH_WINDOW_MS);
    if (nextTo <= nextFrom) return;

    const generation = this.#generation;
    const controller = new AbortController();
    this.#prefetchAbort = controller;
    this.#prefetchInFlight = true;
    try {
      const more = await this.#fetchAllInWindow(nextFrom, nextTo, controller.signal);
      if (this.#disposed || controller.signal.aborted || generation !== this.#generation) return;
      // 裁掉已经消费完的旧事件防止长时间播放内存增长
      if (this.#bufferIndex > 1000) {
        this.#buffer = this.#buffer.slice(this.#bufferIndex);
        this.#bufferIndex = 0;
      }
      this.#buffer.push(...more);
      this.#bufferedTo = nextTo;
      const shouldResume = this.#resumeAfterBuffering && this.#snapshot.status === 'buffering';
      this.#resumeAfterBuffering = false;
      if (shouldResume) {
        this.#host.runtimeClock.setPaused(false);
        this.#emit({
          status: 'playing',
          bufferedRange: { from: this.#bufferedFrom, to: this.#bufferedTo },
        });
      } else {
        this.#emit({
          bufferedRange: { from: this.#bufferedFrom, to: this.#bufferedTo },
        });
      }
    } catch {
      if (!controller.signal.aborted && generation === this.#generation && this.#snapshot.status === 'buffering') {
        this.#resumeAfterBuffering = false;
        this.#emit({ status: 'error', error: '预取后续历史事件失败，请点击重试。' });
      }
    } finally {
      this.#prefetchInFlight = false;
    }
  }

  togglePlayPause(): void {
    if (this.#disposed || !this.#coverage) return;
    if (this.#snapshot.status === 'playing' || this.#snapshot.status === 'buffering') {
      this.#resumeAfterBuffering = false;
      this.#host.runtimeClock.setPaused(true);
      this.#emit({ status: 'paused' });
      return;
    }
    if (this.#snapshot.status === 'ended') {
      const start = findNextAvailableAfter(
        this.#coverage.range,
        this.#coverage.queryableThrough,
        this.#coverage.gaps,
        this.#coverage.range.from,
      );
      if (start !== null) void this.seek(start, true);
      return;
    }
    if (this.#snapshot.status === 'paused' && this.#snapshot.currentTime !== null) {
      this.#host.runtimeClock.setSpeed(this.#snapshot.speed);
      this.#host.runtimeClock.setPaused(false);
      this.#emit({ status: 'playing', error: null });
    }
  }

  onScrubStart(): void {
    this.#resumeAfterScrub = this.#snapshot.status === 'playing' || this.#snapshot.status === 'buffering';
    this.#resumeAfterBuffering = false;
    this.#host.runtimeClock.setPaused(true);
    if (this.#snapshot.status === 'playing' || this.#snapshot.status === 'buffering') {
      this.#emit({ status: 'paused' });
    }
  }

  onScrubCancel(): void {
    const resume = this.#resumeAfterScrub;
    this.#resumeAfterScrub = false;
    if (resume && this.#snapshot.status === 'paused') {
      this.#host.runtimeClock.setPaused(false);
      this.#emit({ status: 'playing' });
    }
  }

  setSpeed(speed: HistoryReplaySpeed): void {
    this.#host.runtimeClock.setSpeed(speed);
    this.#emit({ speed });
  }

  retry(): void {
    if (!this.#snapshot.range) return;
    if (this.#coverage && this.#snapshot.currentTime !== null) {
      void this.seek(this.#snapshot.currentTime, false);
    } else {
      void this.openRange(this.#snapshot.range, this.#snapshot.pendingTime ?? this.#snapshot.range.from);
    }
  }

  async returnLive(): Promise<void> {
    if (this.#disposed) return;
    this.#beginOp();
    this.#resumeAfterBuffering = false;
    this.#resumeAfterScrub = false;
    this.#emit({ status: 'returning-live', pendingTime: null, error: null });
    try {
      if (this.#enteredReplay) {
        this.#enteredReplay = false;
        await this.#host.exitHistoryReplay();
      }
      this.#buffer = [];
      this.#bufferIndex = 0;
      this.#emit({ status: 'live', bufferedRange: null, error: null });
      this.#onExitLive?.();
    } catch (error) {
      this.#emit({
        status: 'error',
        error: error instanceof Error ? error.message : '返回实时视图失败，请重试。',
      });
    }
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#abort?.abort();
    this.#prefetchAbort?.abort();
    this.#listeners.clear();
    if (this.#enteredReplay) {
      this.#enteredReplay = false;
      void this.#host.exitHistoryReplay();
    }
  }
}
