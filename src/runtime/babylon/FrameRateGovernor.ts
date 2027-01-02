export type FrameRateGovernorEngine = {
  getHardwareScalingLevel(): number;
  setHardwareScalingLevel(level: number): void;
};

export type FrameRateGovernorOptions = {
  /** 目标帧率（默认 45 FPS；常见 30 / 45 / 60）。 */
  targetFps?: number;
  /** 允许相对基线缩放的最大倍率（默认 1.65，范围 1.0–2.5）。 */
  maxScaleMultiplier?: number;
  /** 相机移动时瞬时降分辨率倍率（默认 1 表示关闭；例如 1.5 / 1.75 可在首帧立即降采样保持旋转丝滑）。 */
  motionScale?: number;
  /** 相机停止移动后保持运动降分辨率的恢复缓冲时长（毫秒，默认 500）。 */
  motionIdleRestoreMs?: number;
  /** 每次降档/升档的步进倍率（默认 0.15）。 */
  scaleStep?: number;
  /** 帧耗时 EMA 平滑系数（默认 0.12）。 */
  smoothingAlpha?: number;
  /** 连续超预算多久才降档（毫秒，默认 1200）。 */
  downgradeHoldMs?: number;
  /** 连续充裕多久才升档（毫秒，默认 2500）。 */
  upgradeHoldMs?: number;
  /** 两次调整之间的最短冷却时间（毫秒，默认 1500）。 */
  cooldownMs?: number;
  /** 联动动态阴影刷新分频回调（1=逐帧，2=隔帧，3=每3帧）；缺省仅调节分辨率。 */
  onShadowRefreshIntervalChange?: (interval: number) => void;
  /** 正常档位下的基准阴影分频（默认 1）。 */
  baseShadowRefreshInterval?: number;
  /** 重载时允许提升到的最大阴影分频（默认 3）。 */
  maxShadowRefreshInterval?: number;
  /** 4K 重载且缩放/阴影触顶时，联动降载 SSAO2/SSR 采样倍率（0=正常，1=轻度降载，2=深度降载/暂停 SSR）。 */
  onPostProcessTierDegrade?: (level: 0 | 1 | 2) => void;
  onError?: (error: unknown) => void;
};

export type FrameRateGovernorUpdate = {
  enabled: boolean;
  /** 本帧真实耗时（毫秒）；<=0 或 >250ms 的切页/加载尖峰会被忽略，不误触发降档。 */
  frameDeltaMs: number;
  cameraMoving: boolean;
  now: number;
};

export type FrameRateGovernorSnapshot = {
  enabled: boolean;
  targetFps: number;
  smoothedFrameMs: number;
  estimatedFps: number;
  baselineLevel: number;
  currentLevel: number;
  maxLevel: number;
  scaleMultiplier: number;
  steadyScaleMultiplier: number;
  motionReduced: boolean;
  shadowRefreshInterval: number;
  postProcessDegradeLevel: 0 | 1 | 2;
  status: 'idle' | 'holding' | 'degraded' | 'yielded' | 'disposed';
  adjustmentCount: number;
};

const MAX_VALID_FRAME_DELTA_MS = 250;
const DOWNGRADE_BUDGET_RATIO = 1.15;
const UPGRADE_BUDGET_RATIO = 0.78;

/**
 * 闭环 FPS 目标自适应调速器：
 * - 基于真实帧耗时 EMA 平滑统计与滞回防抖（Hysteresis + Cooldown），在重载时平缓提高
 *   hardwareScalingLevel 并按需拉大原生动态阴影刷新分频，充裕且静止时平缓恢复；
 * - 绝不干扰业务逻辑、脚本、MQTT 节拍或场景序列化；
 * - 外部主动修改 hardwareScalingLevel 时优雅让权，关闭或释放时 100% 恢复基线。
 */
export class FrameRateGovernor {
  private readonly engine: FrameRateGovernorEngine;
  private readonly targetFps: number;
  private readonly targetFrameMs: number;
  private readonly maxScaleMultiplier: number;
  private readonly motionScale: number;
  private readonly motionIdleRestoreMs: number;
  private readonly scaleStep: number;
  private readonly smoothingAlpha: number;
  private readonly downgradeHoldMs: number;
  private readonly upgradeHoldMs: number;
  private readonly cooldownMs: number;
  private readonly onShadowRefreshIntervalChange?: (interval: number) => void;
  private readonly baseShadowRefreshInterval: number;
  private readonly maxShadowRefreshInterval: number;
  private readonly onPostProcessTierDegrade?: (level: 0 | 1 | 2) => void;
  private readonly onError?: (error: unknown) => void;

  private baselineLevel: number;
  private ownedLevel: number | null = null;
  private steadyScaleMultiplier = 1;
  private currentScaleMultiplier = 1;
  private motionReduced = false;
  private lastMotionAtMs: number | null = null;
  private currentShadowInterval: number;
  private currentPostProcessDegradeLevel: 0 | 1 | 2 = 0;
  private smoothedFrameMs: number;
  private enabled = false;
  private yielded = false;
  private disposed = false;
  private overBudgetSinceMs: number | null = null;
  private underBudgetSinceMs: number | null = null;
  private lastAdjustAtMs = -Infinity;
  private lastNowMs: number | null = null;
  private adjustmentCount = 0;
  private status: FrameRateGovernorSnapshot['status'] = 'idle';
  private cachedSnapshot: Readonly<FrameRateGovernorSnapshot> | null = null;

  constructor(engine: FrameRateGovernorEngine, options: FrameRateGovernorOptions = {}) {
    const targetFps = options.targetFps ?? 45;
    const maxScaleMultiplier = options.maxScaleMultiplier ?? 1.65;
    const motionScale = options.motionScale ?? 1;
    const motionIdleRestoreMs = options.motionIdleRestoreMs ?? 500;
    const scaleStep = options.scaleStep ?? 0.15;
    const smoothingAlpha = options.smoothingAlpha ?? 0.12;
    const downgradeHoldMs = options.downgradeHoldMs ?? 1200;
    const upgradeHoldMs = options.upgradeHoldMs ?? 2500;
    const cooldownMs = options.cooldownMs ?? 1500;
    const baseShadowInterval = Math.max(1, Math.min(8, Math.floor(options.baseShadowRefreshInterval ?? 1)));
    const maxShadowInterval = Math.max(baseShadowInterval, Math.min(8, Math.floor(options.maxShadowRefreshInterval ?? 3)));

    if (!Number.isFinite(targetFps) || targetFps < 15 || targetFps > 120) {
      throw new RangeError('targetFps 必须为 15 至 120 之间的有限数值。');
    }
    if (!Number.isFinite(maxScaleMultiplier) || maxScaleMultiplier < 1 || maxScaleMultiplier > 2.5) {
      throw new RangeError('maxScaleMultiplier 必须为 1 至 2.5 之间的有限数值。');
    }
    if (!Number.isFinite(motionScale) || motionScale < 1 || motionScale > 2.5) {
      throw new RangeError('motionScale 必须为 1 至 2.5 之间的有限数值。');
    }
    if (!Number.isFinite(motionIdleRestoreMs) || motionIdleRestoreMs < 0 || motionIdleRestoreMs > 5000) {
      throw new RangeError('motionIdleRestoreMs 必须为 0 至 5000 之间的有限数值。');
    }
    if (!Number.isFinite(scaleStep) || scaleStep <= 0 || scaleStep > 1) {
      throw new RangeError('scaleStep 必须为 (0, 1] 之间的有限数值。');
    }

    this.engine = engine;
    this.targetFps = targetFps;
    this.targetFrameMs = 1000 / targetFps;
    this.maxScaleMultiplier = maxScaleMultiplier;
    this.motionScale = motionScale;
    this.motionIdleRestoreMs = motionIdleRestoreMs;
    this.scaleStep = scaleStep;
    this.smoothingAlpha = Math.max(0.02, Math.min(0.5, smoothingAlpha));
    this.downgradeHoldMs = Math.max(200, downgradeHoldMs);
    this.upgradeHoldMs = Math.max(400, upgradeHoldMs);
    this.cooldownMs = Math.max(200, cooldownMs);
    this.onShadowRefreshIntervalChange = options.onShadowRefreshIntervalChange;
    this.baseShadowRefreshInterval = baseShadowInterval;
    this.maxShadowRefreshInterval = maxShadowInterval;
    this.onPostProcessTierDegrade = options.onPostProcessTierDegrade;
    this.onError = options.onError;

    this.baselineLevel = this.readValidLevel();
    this.currentShadowInterval = baseShadowInterval;
    this.smoothedFrameMs = this.targetFrameMs;
  }

  /** 宿主更新基础像素比后同步基线，避免误判为外部抢占。 */
  setBaselineLevel(level: number): void {
    if (this.disposed) return;
    if (!Number.isFinite(level) || level <= 0) {
      throw new RangeError('基础渲染缩放等级无效。');
    }
    this.baselineLevel = level;
    this.ownedLevel = null;
    this.steadyScaleMultiplier = 1;
    this.currentScaleMultiplier = 1;
    this.motionReduced = false;
    this.lastMotionAtMs = null;
    this.yielded = false;
    this.overBudgetSinceMs = null;
    this.underBudgetSinceMs = null;
    if (this.currentShadowInterval !== this.baseShadowRefreshInterval) {
      this.currentShadowInterval = this.baseShadowRefreshInterval;
      this.onShadowRefreshIntervalChange?.(this.baseShadowRefreshInterval);
    }
    if (this.currentPostProcessDegradeLevel !== 0) {
      this.currentPostProcessDegradeLevel = 0;
      this.onPostProcessTierDegrade?.(0);
    }
    this.refreshStatus();
    this.cachedSnapshot = null;
  }

  update(input: FrameRateGovernorUpdate): Readonly<FrameRateGovernorSnapshot> {
    if (this.disposed) return this.getSnapshot();
    try {
      if (
        typeof input.enabled !== 'boolean'
        || !Number.isFinite(input.now)
        || input.now < 0
        || (this.lastNowMs !== null && input.now < this.lastNowMs)
      ) {
        return this.getSnapshot();
      }
      this.lastNowMs = input.now;

      if (!input.enabled) {
        if (this.enabled) {
          this.restoreBaseline();
          this.enabled = false;
          this.yielded = false;
          this.overBudgetSinceMs = null;
          this.underBudgetSinceMs = null;
          this.status = 'idle';
          this.cachedSnapshot = null;
        }
        return this.getSnapshot();
      }

      if (!this.enabled) {
        this.enabled = true;
        this.yielded = false;
        this.baselineLevel = this.readValidLevel();
        this.ownedLevel = null;
        this.steadyScaleMultiplier = 1;
        this.currentScaleMultiplier = 1;
        this.motionReduced = false;
        this.lastMotionAtMs = null;
        this.smoothedFrameMs = this.targetFrameMs;
        this.overBudgetSinceMs = null;
        this.underBudgetSinceMs = null;
        this.status = 'holding';
        this.cachedSnapshot = null;
      }

      if (this.yielded) return this.getSnapshot();

      const actualLevel = this.readValidLevel();
      const expectedLevel = this.ownedLevel ?? this.baselineLevel;
      if (Math.abs(actualLevel - expectedLevel) > 0.002) {
        this.yielded = true;
        this.ownedLevel = null;
        this.motionReduced = false;
        this.status = 'yielded';
        this.cachedSnapshot = null;
        return this.getSnapshot();
      }

      // 相机移动时首帧立即协同降分辨率，静止超过 motionIdleRestoreMs 后平缓回落至稳态保帧倍率。
      if (this.motionScale > 1.001) {
        if (input.cameraMoving) {
          this.lastMotionAtMs = input.now;
          if (!this.motionReduced) {
            this.motionReduced = true;
            this.syncEffectiveScaleMultiplier();
            if (this.yielded) {
              this.cachedSnapshot = null;
              return this.getSnapshot();
            }
          }
        } else if (
          this.motionReduced
          && this.lastMotionAtMs !== null
          && input.now - this.lastMotionAtMs >= this.motionIdleRestoreMs
        ) {
          this.motionReduced = false;
          this.syncEffectiveScaleMultiplier();
          if (this.yielded) {
            this.cachedSnapshot = null;
            return this.getSnapshot();
          }
        }
      }

      // 忽略首次切页、弹窗阻塞或资源加载造成的离群尖峰帧
      if (
        !Number.isFinite(input.frameDeltaMs)
        || input.frameDeltaMs <= 0
        || input.frameDeltaMs > MAX_VALID_FRAME_DELTA_MS
      ) {
        this.cachedSnapshot = null;
        return this.getSnapshot();
      }

      this.smoothedFrameMs =
        this.smoothedFrameMs * (1 - this.smoothingAlpha) + input.frameDeltaMs * this.smoothingAlpha;

      const overBudget = this.smoothedFrameMs > this.targetFrameMs * DOWNGRADE_BUDGET_RATIO;
      const underBudget = this.smoothedFrameMs < this.targetFrameMs * UPGRADE_BUDGET_RATIO;
      const cooldownElapsed = input.now - this.lastAdjustAtMs >= this.cooldownMs;

      if (overBudget) {
        this.underBudgetSinceMs = null;
        this.overBudgetSinceMs ??= input.now;
        if (cooldownElapsed && input.now - this.overBudgetSinceMs >= this.downgradeHoldMs) {
          this.stepDowngrade(input.now);
        }
      } else if (underBudget && !input.cameraMoving && !this.motionReduced) {
        this.overBudgetSinceMs = null;
        this.underBudgetSinceMs ??= input.now;
        if (cooldownElapsed && input.now - this.underBudgetSinceMs >= this.upgradeHoldMs) {
          this.stepUpgrade(input.now);
        }
      } else {
        this.overBudgetSinceMs = null;
        this.underBudgetSinceMs = null;
      }

      this.refreshStatus();
      this.cachedSnapshot = null;
    } catch (error) {
      this.onError?.(error);
    }
    return this.getSnapshot();
  }

  onContextRestored(): void {
    if (this.disposed) return;
    this.lastNowMs = null;
    this.overBudgetSinceMs = null;
    this.underBudgetSinceMs = null;
    this.restoreBaseline();
  }

  dispose(): void {
    if (this.disposed) return;
    this.restoreBaseline();
    this.disposed = true;
    this.enabled = false;
    this.status = 'disposed';
    this.cachedSnapshot = null;
  }

  getSnapshot(): Readonly<FrameRateGovernorSnapshot> {
    if (this.cachedSnapshot) return this.cachedSnapshot;
    const currentLevel = this.ownedLevel ?? this.baselineLevel;
    const estimatedFps = this.smoothedFrameMs > 0 ? Math.min(240, 1000 / this.smoothedFrameMs) : this.targetFps;
    this.cachedSnapshot = Object.freeze({
      enabled: this.enabled,
      targetFps: this.targetFps,
      smoothedFrameMs: Math.round(this.smoothedFrameMs * 100) / 100,
      estimatedFps: Math.round(estimatedFps * 10) / 10,
      baselineLevel: this.baselineLevel,
      currentLevel,
      maxLevel: Math.round(this.baselineLevel * Math.max(this.maxScaleMultiplier, this.motionScale) * 1000) / 1000,
      scaleMultiplier: Math.round(this.currentScaleMultiplier * 1000) / 1000,
      steadyScaleMultiplier: Math.round(this.steadyScaleMultiplier * 1000) / 1000,
      motionReduced: this.motionReduced,
      shadowRefreshInterval: this.currentShadowInterval,
      postProcessDegradeLevel: this.currentPostProcessDegradeLevel,
      status: this.status,
      adjustmentCount: this.adjustmentCount,
    });
    return this.cachedSnapshot;
  }

  private refreshStatus(): void {
    if (this.disposed) {
      this.status = 'disposed';
      return;
    }
    if (!this.enabled) {
      this.status = 'idle';
      return;
    }
    if (this.yielded) {
      this.status = 'yielded';
      return;
    }
    this.status =
      this.currentScaleMultiplier > 1.001
      || this.currentShadowInterval > this.baseShadowRefreshInterval
      || this.currentPostProcessDegradeLevel > 0
        ? 'degraded'
        : 'holding';
  }

  private syncEffectiveScaleMultiplier(): boolean {
    const desiredMultiplier = this.motionReduced
      ? Math.max(this.steadyScaleMultiplier, this.motionScale)
      : this.steadyScaleMultiplier;
    if (Math.abs(desiredMultiplier - this.currentScaleMultiplier) <= 0.001) {
      return false;
    }
    return this.applyScaleMultiplier(desiredMultiplier);
  }

  private stepDowngrade(now: number): void {
    let changed = false;
    if (this.steadyScaleMultiplier < this.maxScaleMultiplier - 0.001) {
      const nextMultiplier = Math.min(
        this.maxScaleMultiplier,
        Math.round((this.steadyScaleMultiplier + this.scaleStep) * 1000) / 1000,
      );
      this.steadyScaleMultiplier = nextMultiplier;
      if (this.syncEffectiveScaleMultiplier() || !this.yielded) {
        changed = true;
      }
      if (this.yielded) return;
    }
    // 分辨率降档过半后仍超预算，则平滑拉大原生动态阴影刷新分频进一步释放 GPU
    if (
      this.onShadowRefreshIntervalChange
      && this.currentShadowInterval < this.maxShadowRefreshInterval
      && (!changed || this.steadyScaleMultiplier >= 1 + (this.maxScaleMultiplier - 1) * 0.5)
    ) {
      this.currentShadowInterval += 1;
      this.onShadowRefreshIntervalChange(this.currentShadowInterval);
      changed = true;
    }
    // 4K 重载且单纯降分辨率/阴影分频仍未达标时，平滑下调 SSAO2/SSR 后处理采样倍率
    if (
      !changed
      && this.onPostProcessTierDegrade
      && this.currentPostProcessDegradeLevel < 2
    ) {
      this.currentPostProcessDegradeLevel = (this.currentPostProcessDegradeLevel + 1) as 0 | 1 | 2;
      this.onPostProcessTierDegrade(this.currentPostProcessDegradeLevel);
      changed = true;
    }
    if (changed) {
      this.lastAdjustAtMs = now;
      this.overBudgetSinceMs = null;
      this.adjustmentCount += 1;
      this.refreshStatus();
    }
  }

  private stepUpgrade(now: number): void {
    let changed = false;
    if (this.currentPostProcessDegradeLevel > 0) {
      this.currentPostProcessDegradeLevel = (this.currentPostProcessDegradeLevel - 1) as 0 | 1 | 2;
      this.onPostProcessTierDegrade?.(this.currentPostProcessDegradeLevel);
      changed = true;
    } else if (this.currentShadowInterval > this.baseShadowRefreshInterval) {
      this.currentShadowInterval -= 1;
      this.onShadowRefreshIntervalChange?.(this.currentShadowInterval);
      changed = true;
    } else if (this.steadyScaleMultiplier > 1.001) {
      const nextMultiplier = Math.max(
        1,
        Math.round((this.steadyScaleMultiplier - this.scaleStep) * 1000) / 1000,
      );
      this.steadyScaleMultiplier = nextMultiplier;
      if (this.syncEffectiveScaleMultiplier() || !this.yielded) {
        changed = true;
      }
      if (this.yielded) return;
    }
    if (changed) {
      this.lastAdjustAtMs = now;
      this.underBudgetSinceMs = null;
      this.adjustmentCount += 1;
      this.refreshStatus();
    }
  }

  private applyScaleMultiplier(multiplier: number): boolean {
    const nextLevel = Math.round(this.baselineLevel * multiplier * 1000) / 1000;
    this.engine.setHardwareScalingLevel(nextLevel);
    const actual = this.readValidLevel();
    if (Math.abs(actual - nextLevel) > 0.002) {
      this.yielded = true;
      this.ownedLevel = null;
      this.motionReduced = false;
      this.status = 'yielded';
      return false;
    }
    this.currentScaleMultiplier = multiplier;
    this.ownedLevel = Math.abs(nextLevel - this.baselineLevel) <= 0.001 ? null : nextLevel;
    return true;
  }

  private restoreBaseline(): void {
    try {
      if (this.ownedLevel !== null) {
        const current = this.readValidLevel();
        if (Math.abs(current - this.ownedLevel) <= 0.002 && Math.abs(current - this.baselineLevel) > 0.001) {
          this.engine.setHardwareScalingLevel(this.baselineLevel);
        }
      }
      this.ownedLevel = null;
      this.steadyScaleMultiplier = 1;
      this.currentScaleMultiplier = 1;
      this.motionReduced = false;
      this.lastMotionAtMs = null;
      if (this.currentShadowInterval !== this.baseShadowRefreshInterval) {
        this.currentShadowInterval = this.baseShadowRefreshInterval;
        this.onShadowRefreshIntervalChange?.(this.baseShadowRefreshInterval);
      }
      if (this.currentPostProcessDegradeLevel !== 0) {
        this.currentPostProcessDegradeLevel = 0;
        this.onPostProcessTierDegrade?.(0);
      }
    } catch (error) {
      this.onError?.(error);
    }
  }

  private readValidLevel(): number {
    const level = this.engine.getHardwareScalingLevel();
    if (!Number.isFinite(level) || level <= 0) {
      throw new RangeError('Engine 返回了无效的 hardwareScalingLevel。');
    }
    return level;
  }
}
