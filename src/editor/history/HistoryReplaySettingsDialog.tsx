import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type {
  HistoryCaptureConfigView,
  HistoryJsonObject,
  HistoryProbeResult,
  HistoryProjectContext,
} from '../../../electron/shared/historyServiceContract';
import {
  HISTORY_REPLAY_SPEEDS,
  normalizeHistoryReplaySettings,
  type HistoryReplaySettings,
  type HistoryReplaySpeed,
} from '../../runtime/history/historyReplayContract';
import { useEditorStore } from '../store/editorStore';
import {
  HistoryServiceError,
  invokeHistoryService,
  isHistoryRequestCancelled,
} from './historyServiceClient';
import './historyReplaySettings.css';

const RETENTION_PRESETS = [7, 30, 90, 180, 365] as const;
const KEYFRAME_INTERVAL_OPTIONS = [30, 60, 120, 300] as const;
const PRE_ROLL_OPTIONS = [5, 10, 15, 30] as const;
const RANGE_MINUTES_OPTIONS = [
  { value: 15, label: '近 15 分钟' },
  { value: 60, label: '近 1 小时' },
  { value: 360, label: '近 6 小时' },
  { value: 1440, label: '近 24 小时' },
] as const;
const TIMEZONE_OPTIONS = [
  { value: '', label: '跟随浏览器本地时区（推荐）' },
  { value: 'Asia/Shanghai', label: 'Asia/Shanghai (GMT+8)' },
  { value: 'UTC', label: 'UTC (GMT+0)' },
  { value: 'Asia/Tokyo', label: 'Asia/Tokyo (GMT+9)' },
  { value: 'America/New_York', label: 'America/New_York' },
  { value: 'Europe/London', label: 'Europe/London' },
] as const;

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let idx = 0;
  let value = bytes;
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024;
    idx += 1;
  }
  return `${value >= 100 ? value.toFixed(0) : value.toFixed(1)} ${units[idx]}`;
}

function formatLocalTime(epochMs: number | null | undefined): string {
  if (!epochMs || epochMs <= 0) return '尚无记录';
  try {
    return new Intl.DateTimeFormat('zh-CN', {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    })
      .format(epochMs)
      .replace(/\//gu, '-');
  } catch {
    return new Date(epochMs).toISOString();
  }
}

/** 极简 680px 单页 4 卡片时光回溯设置弹窗：场景草稿零密钥、自动继承 MQTT/Fetch、一键启停服务端录制。 */
export function HistoryReplaySettingsDialog({ onClose }: { onClose: () => void }) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const openedSession = useRef(useEditorStore.getState().sceneSessionId);
  const titleId = useId();

  const scene = useEditorStore((state) => state.scene);
  const [draft, setDraft] = useState<HistoryReplaySettings>(() =>
    normalizeHistoryReplaySettings(useEditorStore.getState().scene.sceneSettings.historyReplay),
  );
  const [context, setContext] = useState<HistoryProjectContext | null>(null);
  const [remoteConfig, setRemoteConfig] = useState<HistoryCaptureConfigView | null>(null);
  const [probeResult, setProbeResult] = useState<HistoryProbeResult | null>(null);
  // 只写服务端凭据：仅发送给中台 AES-256-GCM 加密存储，绝不写入场景文件。
  const [brokerUsername, setBrokerUsername] = useState('');
  const [brokerPassword, setBrokerPassword] = useState('');
  const [inventoryStorageKey, setInventoryStorageKey] = useState('');

  const [pauseConfirmOpen, setPauseConfirmOpen] = useState(false);
  const [retentionShortenConfirmed, setRetentionShortenConfirmed] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const controllers = useRef(new Set<AbortController>());

  const inheritedBroker = scene.mqttConfig.address.trim() || '（沿用中台项目配置）';
  const effectiveBrokerPreview = draft.serverBrokerOverride?.trim() || inheritedBroker;
  const inheritedTopics = scene.mqttConfig.subscriptions;
  const isRetentionShortened = Boolean(
    remoteConfig &&
      remoteConfig.retentionDays > 0 &&
      draft.recordPolicy.retentionDays < remoteConfig.retentionDays,
  );
  const canManageServer = Boolean(context?.platformOrigin && window.editorApi?.invokeHistoryService);

  const loadRemote = useCallback(async (project: HistoryProjectContext, signal: AbortSignal) => {
    const cfg = await invokeHistoryService(project.projectId, 'getConfig', {}, { signal });
    if (signal.aborted) return;
    setRemoteConfig(cfg);
    if (cfg.inventoryStorageKey) setInventoryStorageKey(cfg.inventoryStorageKey);
  }, []);

  useEffect(() => {
    const dialog = dialogRef.current;
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (dialog && !dialog.open) dialog.showModal();

    const activeControllers = controllers.current;
    const controller = new AbortController();
    activeControllers.add(controller);

    void (async () => {
      try {
        const ctx = (await window.editorApi?.getHistoryProjectContext?.()) ?? null;
        if (controller.signal.aborted) return;
        setContext(ctx);
        if (ctx?.platformOrigin && window.editorApi?.invokeHistoryService) {
          await loadRemote(ctx, controller.signal);
        }
      } catch (reason) {
        if (!isHistoryRequestCancelled(reason) && !controller.signal.aborted) {
          setError(
            reason instanceof HistoryServiceError
              ? reason.message
              : '暂未连接到中台历史服务，当前仍可编辑无密钥场景草稿。',
          );
        }
      } finally {
        activeControllers.delete(controller);
      }
    })();

    return () => {
      for (const item of activeControllers) item.abort();
      activeControllers.clear();
      dialog?.close();
      if (previousFocus?.isConnected) previousFocus.focus();
    };
  }, [loadRemote]);

  function buildServerConfigPayload(normalized: HistoryReplaySettings): HistoryJsonObject {
    const brokerUri = normalized.serverBrokerOverride?.trim() || scene.mqttConfig.address.trim() || '';
    const topics = scene.mqttConfig.subscriptions.map((sub) => ({
      topic: sub.topic,
      qos: sub.qos,
      adapterKind: sub.adapter.kind,
      ...(sub.adapter.sourceId ? { sourceId: sub.adapter.sourceId } : {}),
    }));
    const payload: HistoryJsonObject = {
      enabled: normalized.enabled,
      sourceMode: normalized.sourceMode,
      brokerUri,
      topics,
      inventoryStorageKey: inventoryStorageKey.trim() || null,
      inventoryUrl: scene.fetchConfig.url.trim() || null,
      retentionDays: normalized.recordPolicy.retentionDays,
      deduplicateUnchanged: normalized.recordPolicy.deduplicateUnchanged,
      keyframeIntervalSeconds: normalized.recordPolicy.keyframeIntervalSeconds,
      preRollSeconds: normalized.recordPolicy.preRollSeconds,
      publishedVersionId: context?.latestVersionId ?? null,
    };
    if (brokerUsername.trim()) payload.brokerUsername = brokerUsername.trim();
    if (brokerPassword) payload.brokerPassword = brokerPassword;
    return payload;
  }

  async function syncToServer(): Promise<HistoryCaptureConfigView | null> {
    if (!context || !canManageServer || busy) return null;
    if (isRetentionShortened && !retentionShortenConfirmed) {
      setError('您缩短了历史留存天数，请先勾选下方确认框后再同步到中台。');
      return null;
    }
    const controller = new AbortController();
    controllers.current.add(controller);
    setBusy('save');
    setError(null);
    setNotice(null);
    try {
      const normalized = normalizeHistoryReplaySettings(draft);
      const saved = await invokeHistoryService(
        context.projectId,
        'saveConfig',
        buildServerConfigPayload(normalized),
        { signal: controller.signal },
      );
      if (controller.signal.aborted) return null;
      setRemoteConfig(saved);
      setBrokerPassword('');
      setRetentionShortenConfirmed(false);
      setNotice('录制配置已安全同步至数据中台（凭据已服务端加密，未写入场景文件）。');
      return saved;
    } catch (reason) {
      if (!isHistoryRequestCancelled(reason) && !controller.signal.aborted) {
        setError(reason instanceof Error ? reason.message : '同步配置到中台失败。');
      }
      return null;
    } finally {
      controllers.current.delete(controller);
      if (!controller.signal.aborted) setBusy(null);
    }
  }

  async function handleToggleCapture(action: 'startCapture' | 'pauseCapture'): Promise<void> {
    if (!context || !canManageServer || busy) return;
    const controller = new AbortController();
    controllers.current.add(controller);
    setBusy(action);
    setError(null);
    setNotice(null);
    try {
      if (action === 'startCapture') {
        const normalized = normalizeHistoryReplaySettings({ ...draft, enabled: true });
        setDraft(normalized);
        await invokeHistoryService(
          context.projectId,
          'saveConfig',
          buildServerConfigPayload(normalized),
          { signal: controller.signal },
        );
      }
      const next = await invokeHistoryService(context.projectId, action, {}, { signal: controller.signal });
      if (controller.signal.aborted) return;
      setRemoteConfig(next);
      setPauseConfirmOpen(false);
      setNotice(
        action === 'startCapture'
          ? '服务端后台持续录制已启动，关闭编辑器后仍会持续运行。'
          : '服务端录制已暂停，已录制历史数据保留，暂停期间将在时间轴标记数据缺口。',
      );
    } catch (reason) {
      if (!isHistoryRequestCancelled(reason) && !controller.signal.aborted) {
        setError(reason instanceof Error ? reason.message : '操作服务端录制状态失败。');
      }
    } finally {
      controllers.current.delete(controller);
      if (!controller.signal.aborted) setBusy(null);
    }
  }

  async function handleProbe(): Promise<void> {
    if (!context || !canManageServer || busy) return;
    const controller = new AbortController();
    controllers.current.add(controller);
    setBusy('probe');
    setError(null);
    setProbeResult(null);
    try {
      const normalized = normalizeHistoryReplaySettings(draft);
      const result = await invokeHistoryService(
        context.projectId,
        'probeCapture',
        {
          brokerUri: normalized.serverBrokerOverride?.trim() || scene.mqttConfig.address.trim() || '',
          inventoryStorageKey: inventoryStorageKey.trim() || null,
          inventoryUrl: scene.fetchConfig.url.trim() || null,
          ...(brokerUsername.trim() ? { brokerUsername: brokerUsername.trim() } : {}),
          ...(brokerPassword ? { brokerPassword } : {}),
        },
        { signal: controller.signal },
      );
      if (!controller.signal.aborted) setProbeResult(result);
    } catch (reason) {
      if (!isHistoryRequestCancelled(reason) && !controller.signal.aborted) {
        setError(reason instanceof Error ? reason.message : '连通性检测失败。');
      }
    } finally {
      controllers.current.delete(controller);
      if (!controller.signal.aborted) setBusy(null);
    }
  }

  function applyToScene(): void {
    try {
      const current = useEditorStore.getState();
      if (current.sceneSessionId !== openedSession.current || current.runtimeMode === 'preview') {
        throw new Error('场景会话已切换或正在预览，请关闭后重新打开设置。');
      }
      const normalized = normalizeHistoryReplaySettings(draft);
      current.updateHistoryReplaySettings(normalized);
      setNotice('已应用到场景草稿（支持一步撤销）；请记得保存场景。');
      setError(null);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '应用到场景草稿失败。');
    }
  }

  const estimatedDailyBytes = useMemo(() => {
    if (remoteConfig && remoteConfig.estimatedDailyBytes > 0) return remoteConfig.estimatedDailyBytes;
    // 无实测统计时给出透明的经验估算：去重开启 ~120 MB/天，关闭 ~950 MB/天
    return draft.recordPolicy.deduplicateUnchanged ? 120 * 1024 * 1024 : 950 * 1024 * 1024;
  }, [remoteConfig, draft.recordPolicy.deduplicateUnchanged]);

  const estimatedTotalBytes = estimatedDailyBytes * draft.recordPolicy.retentionDays;
  const meterRatio = Math.max(
    4,
    Math.min(100, remoteConfig ? (remoteConfig.storedBytes / Math.max(1, estimatedTotalBytes)) * 100 : 12),
  );

  const captureStatus = remoteConfig?.status ?? 'STOPPED';
  const isRunning = captureStatus === 'RUNNING';
  const isPaused = captureStatus === 'PAUSED';

  return (
    <dialog
      ref={dialogRef}
      className="history-settings-dialog"
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <header className="history-ed-head">
        <div>
          <h2 id={titleId}>时光回溯设置</h2>
          <p>
            {context
              ? `当前项目：${context.projectName} · 场景草稿零密钥，凭据仅托管在中台`
              : '未绑定数据中台项目 · 可先配置无密钥场景草稿'}
          </p>
        </div>
        <button type="button" className="history-ed-close" aria-label="关闭" onClick={onClose}>
          ×
        </button>
      </header>

      <div className="history-ed-body">
        {error ? (
          <div className="history-ed-alert is-error" role="alert">
            {error}
          </div>
        ) : null}
        {notice ? (
          <div className="history-ed-alert is-notice" role="status">
            {notice}
          </div>
        ) : null}

        {/* 卡片 1：启用开关 + 服务端录制状态 */}
        <section className="history-ed-card">
          <div className="history-switch-row">
            <label className="history-switch-label">
              <input
                type="checkbox"
                checked={draft.enabled}
                onChange={(event) => {
                  setDraft((prev) => ({ ...prev, enabled: event.target.checked }));
                  setNotice(null);
                }}
              />
              <span>在发布的 Web Viewer 中启用时光回溯</span>
            </label>
            <span className="history-ed-sub">关闭编辑器不影响中台后台录制</span>
          </div>

          {canManageServer ? (
            <>
              <div
                className={`history-rec-banner${isRunning ? ' is-running' : isPaused ? ' is-paused' : ''}`}
              >
                <span className="history-rec-dot" aria-hidden="true" />
                <div className="history-rec-info">
                  <strong>
                    {isRunning
                      ? '后台持续录制中'
                      : isPaused
                        ? '录制已暂停'
                        : captureStatus === 'ERROR'
                          ? '录制异常'
                          : '尚未启动录制'}
                  </strong>
                  <span>
                    {remoteConfig
                      ? `已录至 ${formatLocalTime(remoteConfig.capturedThroughMs)} · ${remoteConfig.chunkCount} 分块 · ${remoteConfig.keyframeCount} 关键帧`
                      : '正在读取中台录制状态…'}
                  </span>
                  {remoteConfig?.lastError ? (
                    <span className="history-rec-err">最近错误：{remoteConfig.lastError}</span>
                  ) : null}
                </div>
                {isRunning ? (
                  <button
                    type="button"
                    className="history-btn-secondary"
                    disabled={Boolean(busy)}
                    onClick={() => setPauseConfirmOpen(true)}
                  >
                    暂停录制
                  </button>
                ) : (
                  <button
                    type="button"
                    className="history-btn-primary"
                    disabled={Boolean(busy)}
                    onClick={() => void handleToggleCapture('startCapture')}
                  >
                    {busy === 'startCapture' ? '启动中…' : isPaused ? '恢复录制' : '开启录制'}
                  </button>
                )}
              </div>

              {pauseConfirmOpen ? (
                <div className="history-confirm-inline" role="alert">
                  <span>暂停将在时间轴记为数据缺口，已录制数据不会丢失。确认暂停吗？</span>
                  <div className="history-confirm-actions">
                    <button
                      type="button"
                      className="history-btn-secondary"
                      onClick={() => setPauseConfirmOpen(false)}
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      className="history-btn-warn"
                      disabled={busy === 'pauseCapture'}
                      onClick={() => void handleToggleCapture('pauseCapture')}
                    >
                      {busy === 'pauseCapture' ? '暂停中…' : '确认暂停'}
                    </button>
                  </div>
                </div>
              ) : null}
            </>
          ) : (
            <p className="history-ed-offline-note">
              绑定数据中台项目后，可直接在此查看后台录制状态、测试 Broker 连通性与一键启停录制。
            </p>
          )}
        </section>

        {/* 卡片 2：数据来源（自动继承当前场景） */}
        <section className="history-ed-card">
          <div className="history-ed-card-head">
            <span className="history-ed-card-title">数据来源</span>
            <div className="history-seg-group" role="radiogroup" aria-label="历史数据来源模式">
              <button
                type="button"
                role="radio"
                aria-checked={draft.sourceMode === 'inherit'}
                className={`history-seg-btn${draft.sourceMode === 'inherit' ? ' active' : ''}`}
                onClick={() => setDraft((prev) => ({ ...prev, sourceMode: 'inherit' }))}
              >
                自动继承当前场景
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={draft.sourceMode === 'external-http'}
                className={`history-seg-btn${draft.sourceMode === 'external-http' ? ' active' : ''}`}
                onClick={() => setDraft((prev) => ({ ...prev, sourceMode: 'external-http' }))}
              >
                外部历史接口
              </button>
            </div>
          </div>

          <div className="history-inherit-list">
            <div className="history-inherit-row">
              <div>
                <strong>MQTT 遥测：{effectiveBrokerPreview}</strong>
                <small>
                  已自动继承 {inheritedTopics.length} 个订阅主题
                  {inheritedTopics[0] ? `（如 ${inheritedTopics[0].topic}）` : ''}
                </small>
              </div>
              <button
                type="button"
                className="history-btn-secondary"
                disabled={!canManageServer || Boolean(busy)}
                onClick={() => void handleProbe()}
              >
                {busy === 'probe' ? '探测中…' : '测试服务端连通'}
              </button>
            </div>
            <div className="history-inherit-row">
              <div>
                <strong>
                  库存快照：{inventoryStorageKey.trim() || scene.fetchConfig.url.trim() || '未配置（仅录 MQTT）'}
                </strong>
                <small>优先直读中台 V98 库存最新结果，兼容只读 HTTP 快照接口</small>
              </div>
              {probeResult ? (
                <span className={`history-probe-tag${probeResult.mqttOk ? ' is-ok' : ' is-err'}`}>
                  {probeResult.mqttOk
                    ? `MQTT 通畅 ${probeResult.mqttLatencyMs ?? 0}ms`
                    : probeResult.mqttMessage}
                </span>
              ) : null}
            </div>
          </div>

          <details className="history-ed-details">
            <summary>
              高级：服务端连接覆盖与加密凭据
              {remoteConfig?.credentialConfigured ? '（服务端已保存加密凭据）' : ''}
            </summary>
            <div className="history-ed-grid-2">
              <label className="history-ed-field">
                服务端 Broker 覆盖地址（不含账密）
                <input
                  type="text"
                  placeholder="例如 tcp://10.0.0.12:1883"
                  value={draft.serverBrokerOverride ?? ''}
                  onChange={(event) =>
                    setDraft((prev) => ({
                      ...prev,
                      serverBrokerOverride: event.target.value.trim() ? event.target.value : null,
                    }))
                  }
                />
              </label>
              <label className="history-ed-field">
                中台库存结果空间键（可选）
                <input
                  type="text"
                  placeholder="如 warehouse_a（直读 V98 结果）"
                  value={inventoryStorageKey}
                  onChange={(event) => setInventoryStorageKey(event.target.value)}
                />
              </label>
              <label className="history-ed-field">
                Broker 用户名（仅存中台加密库）
                <input
                  type="text"
                  autoComplete="off"
                  placeholder="留空则保持服务端现值"
                  value={brokerUsername}
                  onChange={(event) => setBrokerUsername(event.target.value)}
                />
              </label>
              <label className="history-ed-field">
                Broker 密码（只写，不写入场景）
                <input
                  type="password"
                  autoComplete="new-password"
                  placeholder="留空则保持服务端现值"
                  value={brokerPassword}
                  onChange={(event) => setBrokerPassword(event.target.value)}
                />
              </label>
            </div>
          </details>
        </section>

        {/* 卡片 3：留存与录制策略 */}
        <section className="history-ed-card">
          <div className="history-ed-card-head">
            <span className="history-ed-card-title">留存与录制策略</span>
            <span className="history-ed-sub">自动保留截止点前最后关键帧，保证边界可完整还原</span>
          </div>

          <div className="history-retention-pills" role="radiogroup" aria-label="留存天数">
            {RETENTION_PRESETS.map((days) => (
              <button
                key={days}
                type="button"
                role="radio"
                aria-checked={draft.recordPolicy.retentionDays === days}
                className={`history-r-pill${draft.recordPolicy.retentionDays === days ? ' active' : ''}`}
                onClick={() => {
                  setDraft((prev) => ({
                    ...prev,
                    recordPolicy: { ...prev.recordPolicy, retentionDays: days },
                  }));
                  setRetentionShortenConfirmed(false);
                }}
              >
                {days} 天
              </button>
            ))}
          </div>

          {isRetentionShortened ? (
            <label className="history-shorten-confirm">
              <input
                type="checkbox"
                checked={retentionShortenConfirmed}
                onChange={(event) => setRetentionShortenConfirmed(event.target.checked)}
              />
              <span>
                确认将留存期由 {remoteConfig?.retentionDays} 天缩短至{' '}
                {draft.recordPolicy.retentionDays} 天（超期历史数据将被后台清理任务移除）
              </span>
            </label>
          ) : null}

          <label className="history-check-row">
            <input
              type="checkbox"
              checked={draft.recordPolicy.deduplicateUnchanged}
              onChange={(event) =>
                setDraft((prev) => ({
                  ...prev,
                  recordPolicy: {
                    ...prev.recordPolicy,
                    deduplicateUnchanged: event.target.checked,
                  },
                }))
              }
            />
            <span>仅设备状态变化时落盘（字段级去重 + 60s 心跳保底，节省约 85% 磁盘空间）</span>
          </label>

          <div className="history-ed-grid-2">
            <label className="history-ed-field">
              关键帧间隔（影响拖动定位耗时）
              <select
                value={draft.recordPolicy.keyframeIntervalSeconds}
                onChange={(event) =>
                  setDraft((prev) => ({
                    ...prev,
                    recordPolicy: {
                      ...prev.recordPolicy,
                      keyframeIntervalSeconds: Number(event.target.value),
                    },
                  }))
                }
              >
                {KEYFRAME_INTERVAL_OPTIONS.map((sec) => (
                  <option key={sec} value={sec}>
                    每 {sec} 秒
                  </option>
                ))}
              </select>
            </label>
            <label className="history-ed-field">
              Seek 预热时长（还原在途货物与动态 AGV）
              <select
                value={draft.recordPolicy.preRollSeconds}
                onChange={(event) =>
                  setDraft((prev) => ({
                    ...prev,
                    recordPolicy: {
                      ...prev.recordPolicy,
                      preRollSeconds: Number(event.target.value),
                    },
                  }))
                }
              >
                {PRE_ROLL_OPTIONS.map((sec) => (
                  <option key={sec} value={sec}>
                    提前 {sec} 秒预热
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div className="history-storage-meter">
            <div className="history-meter-top">
              <span>
                当前已占 <b>{formatBytes(remoteConfig?.storedBytes ?? 0)}</b>
              </span>
              <span>
                {draft.recordPolicy.retentionDays} 天预估上限{' '}
                <b>约 {formatBytes(estimatedTotalBytes)}</b>
              </span>
            </div>
            <div className="history-meter-bar" aria-hidden="true">
              <div className="history-meter-fill" style={{ width: `${meterRatio}%` }} />
            </div>
          </div>
        </section>

        {/* 卡片 4：Web Viewer 默认体验 */}
        <section className="history-ed-card">
          <div className="history-ed-card-head">
            <span className="history-ed-card-title">Web Viewer 默认体验</span>
          </div>
          <div className="history-ed-grid-2">
            <label className="history-ed-field">
              默认回溯跨度
              <select
                value={draft.viewerDefaults.rangeMinutes}
                onChange={(event) =>
                  setDraft((prev) => ({
                    ...prev,
                    viewerDefaults: {
                      ...prev.viewerDefaults,
                      rangeMinutes: Number(event.target.value),
                    },
                  }))
                }
              >
                {RANGE_MINUTES_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="history-ed-field">
              默认播放倍速
              <select
                value={draft.viewerDefaults.speed}
                onChange={(event) =>
                  setDraft((prev) => ({
                    ...prev,
                    viewerDefaults: {
                      ...prev.viewerDefaults,
                      speed: Number(event.target.value) as HistoryReplaySpeed,
                    },
                  }))
                }
              >
                {HISTORY_REPLAY_SPEEDS.map((spd) => (
                  <option key={spd} value={spd}>
                    {spd}×
                  </option>
                ))}
              </select>
            </label>
            <label className="history-ed-field">
              显示时区
              <select
                value={draft.viewerDefaults.timeZone}
                onChange={(event) =>
                  setDraft((prev) => ({
                    ...prev,
                    viewerDefaults: { ...prev.viewerDefaults, timeZone: event.target.value },
                  }))
                }
              >
                {TIMEZONE_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="history-check-row history-align-end">
              <input
                type="checkbox"
                checked={draft.viewerDefaults.showEvents}
                onChange={(event) =>
                  setDraft((prev) => ({
                    ...prev,
                    viewerDefaults: { ...prev.viewerDefaults, showEvents: event.target.checked },
                  }))
                }
              />
              <span>默认显示关键事件标记</span>
            </label>
          </div>
        </section>
      </div>

      <footer className="history-ed-foot">
        <small>场景草稿零密钥 · 支持一步撤销</small>
        <div className="history-ed-foot-actions">
          <button type="button" className="history-btn-secondary" onClick={onClose}>
            关闭
          </button>
          {canManageServer ? (
            <button
              type="button"
              className="history-btn-secondary"
              disabled={Boolean(busy)}
              onClick={() => void syncToServer()}
            >
              {busy === 'save' ? '同步中…' : '同步至中台'}
            </button>
          ) : null}
          <button type="button" className="history-btn-primary" onClick={applyToScene}>
            应用到场景草稿
          </button>
        </div>
      </footer>
    </dialog>
  );
}
