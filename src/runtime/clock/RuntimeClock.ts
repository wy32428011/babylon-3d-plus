export type RuntimeClockMode = 'live' | 'replay';

/** 高倍速下每子步不超过 50ms，避免设备插值穿模或跳过关键交接点。 */
export const MAX_REPLAY_SUBSTEP_SECONDS = 0.05;
/** 单渲染帧最多推进 2 秒虚拟时间（例如 8× 下 250ms 真实帧），防止主线程卡死。 */
export const MAX_REPLAY_VIRTUAL_FRAME_SECONDS = 2;

export type RuntimeClockAdvanceResult = {
  /** 本帧需要顺序执行的逻辑子步列表（秒），暂停态为空数组。 */
  readonly steps: readonly number[];
  /** 推进结束后的业务时间戳（UTC 毫秒）。 */
  readonly reachedMs: number;
};

/**
 * 统一运行端时钟：
 * - 实时模式（默认）：返回真实 Date.now() 与单步引擎 delta，零开销、不改变现有行为；
 * - 回放模式：按虚拟时间、暂停状态与播放倍速推进，高倍速自动拆分子步防穿模。
 */
export class RuntimeClock {
  private mode: RuntimeClockMode = 'live';
  private virtualTimeMs = 0;
  private paused = true;
  private speed = 1;

  getMode(): RuntimeClockMode {
    return this.mode;
  }

  isReplay(): boolean {
    return this.mode === 'replay';
  }

  isPaused(): boolean {
    return this.mode === 'replay' && this.paused;
  }

  getSpeed(): number {
    return this.speed;
  }

  /** 当前业务时间（UTC 毫秒）。实时态返回系统时间，回放态返回虚拟时间。 */
  now(): number {
    return this.mode === 'live' ? Date.now() : this.virtualTimeMs;
  }

  enterReplay(initialTimeMs: number, paused = true, speed = 1): void {
    this.mode = 'replay';
    this.virtualTimeMs = Math.max(0, Math.round(initialTimeMs));
    this.paused = paused;
    this.speed = this.clampSpeed(speed);
  }

  exitReplay(): void {
    this.mode = 'live';
    this.paused = false;
  }

  setPaused(paused: boolean): void {
    this.paused = paused;
  }

  setSpeed(speed: number): void {
    this.speed = this.clampSpeed(speed);
  }

  setVirtualTime(timeMs: number): void {
    this.virtualTimeMs = Math.max(0, Math.round(timeMs));
  }

  /**
   * 渲染帧驱动接口：
   * - live 态直接透传 realDeltaSeconds；
   * - replay 暂停态返回空子步，冻结运动/自驱/TTL/告警求值但不锁相机；
   * - replay 播放态按 speed 放大并拆分为 <= MAX_REPLAY_SUBSTEP_SECONDS 的确定性子步。
   */
  advanceFrame(realDeltaSeconds: number, maxTargetMs?: number): RuntimeClockAdvanceResult {
    const safeRealDt = Math.min(0.25, Math.max(0, Number.isFinite(realDeltaSeconds) ? realDeltaSeconds : 0));
    if (this.mode === 'live') {
      return { steps: [safeRealDt], reachedMs: Date.now() };
    }
    if (this.paused || safeRealDt <= 0) {
      return { steps: [], reachedMs: this.virtualTimeMs };
    }

    let virtualDeltaSec = Math.min(MAX_REPLAY_VIRTUAL_FRAME_SECONDS, safeRealDt * this.speed);
    if (maxTargetMs !== undefined) {
      const remainingSec = Math.max(0, (maxTargetMs - this.virtualTimeMs) / 1000);
      virtualDeltaSec = Math.min(virtualDeltaSec, remainingSec);
    }
    if (virtualDeltaSec <= 0) {
      return { steps: [], reachedMs: this.virtualTimeMs };
    }

    const steps = splitSubsteps(virtualDeltaSec);
    this.virtualTimeMs = Math.round(this.virtualTimeMs + virtualDeltaSec * 1000);
    if (maxTargetMs !== undefined && this.virtualTimeMs > maxTargetMs) {
      this.virtualTimeMs = Math.round(maxTargetMs);
    }
    return { steps, reachedMs: this.virtualTimeMs };
  }

  /** Seek 预热阶段无渲染固定步长快进，返回新虚拟时间戳。 */
  stepFixed(stepMs: number): number {
    const safeMs = Math.max(0, Math.round(stepMs));
    this.virtualTimeMs += safeMs;
    return this.virtualTimeMs;
  }

  private clampSpeed(speed: number): number {
    if (!Number.isFinite(speed) || speed <= 0) return 1;
    return Math.min(16, Math.max(0.1, speed));
  }
}

export function splitSubsteps(
  totalSeconds: number,
  maxSubstepSeconds = MAX_REPLAY_SUBSTEP_SECONDS,
): number[] {
  if (!Number.isFinite(totalSeconds) || totalSeconds <= 0) return [];
  const count = Math.max(1, Math.ceil(totalSeconds / maxSubstepSeconds));
  const step = totalSeconds / count;
  return Array.from({ length: count }, () => step);
}
