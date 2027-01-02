import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react';
import { createDeploymentSceneSummary } from './deploymentExport';
import { analyzeDigitalTwinAssetCodes } from '../../shared/digitalTwinAssetCodes';
import { createDigitalTwinPublishAssetWarningView } from './digitalTwinPublishAssetWarnings';
import { validateDigitalTwinForceOverwrite } from './digitalTwinForceOverwrite';
import type { DigitalTwinPublishController } from './useDigitalTwinPublish';
import type { LargeScenePerformanceProfileId } from '../../runtime/babylon/largeScenePerformanceProfile';
import { serializeScene } from '../project/SceneSerializer';
import { useEditorStore } from '../store/editorStore';
import { normalizeDigitalTwinAllowedParentOrigins } from '../../../electron/shared/digitalTwinRuntimeConfig';
import { LightingBakePublishEngineCheck } from './LightingBakePublishEngineCheck';

export type DigitalTwinPublishDialogProps = {
  open: boolean;
  controller: DigitalTwinPublishController;
  onClose: () => void;
  onOpenHistoryReplay?: () => void;
};

/** 展示目标工程、版本与资源修订，并承接覆盖和缺失资源关联二次确认。 */
export function DigitalTwinPublishDialog(props: DigitalTwinPublishDialogProps) {
  const titleId = useId();
  const descriptionId = useId();
  const scene = useEditorStore((state) => state.scene);
  const sceneSessionId = useEditorStore((state) => state.sceneSessionId);
  const summary = useMemo(() => createDeploymentSceneSummary(scene), [scene]);
  const assetWarningView = useMemo(
    () => createDigitalTwinPublishAssetWarningView(analyzeDigitalTwinAssetCodes(scene)),
    [scene],
  );
  const [publishName, setPublishName] = useState('');
  const [remark, setRemark] = useState('');
  const [overwriteExisting, setOverwriteExisting] = useState(false);
  const [forceOverwrite, setForceOverwrite] = useState(false);
  const [confirmResourceBindings, setConfirmResourceBindings] = useState(false);
  const [confirmAssetWarnings, setConfirmAssetWarnings] = useState(false);
  const [viewerPerformanceProfile, setViewerPerformanceProfile] = useState<LargeScenePerformanceProfileId>('balanced');
  const [optimizeEnvironmentAssets, setOptimizeEnvironmentAssets] = useState(true);
  const [publishMode, setPublishMode] = useState<'babylon' | 'dual-track'>('babylon');
  const [ue5SignalingUrl, setUe5SignalingUrl] = useState('');
  const [ue5DualTrackExporting, setUe5DualTrackExporting] = useState(false);
  const [ue5DualTrackResult, setUe5DualTrackResult] = useState<{ requestId: string; outputPath: string; assetCount: number } | null>(null);
  const [ue5DualTrackError, setUe5DualTrackError] = useState<string | null>(null);
  const [allowedParentOrigins, setAllowedParentOrigins] = useState<string[]>([]);
  const [requiresProjectSelection, setRequiresProjectSelection] = useState(false);
  const [projects, setProjects] = useState<DataPlatformProjectEntry[]>([]);
  const [selectedProjectId, setSelectedProjectId] = useState('');
  const [isLoadingProjects, setIsLoadingProjects] = useState(false);
  const [projectListError, setProjectListError] = useState<string | null>(null);
  const projectListRequestRef = useRef(0);
  const [validationError, setValidationError] = useState<string | null>(null);
  const containsWildcard = allowedParentOrigins.some((value) => value.trim() === '*');
  const { state, isBusy: controllerBusy, loadContext, reset } = props.controller;
  const isBusy = controllerBusy || ue5DualTrackExporting;
  const context = state.context;
  const missingBindings = useMemo(() => readMissingBindings(state.result?.errorData), [state.result?.errorData]);
  const requiresOverwriteConfirmation = Boolean(
    context?.overwriteConfirmationRequired
    || state.result?.errorCode === 'DIGITAL_TWIN_OVERWRITE_CONFIRM_REQUIRED',
  );
  const requiresResourceConfirmation = state.result?.errorCode === 'DIGITAL_TWIN_RESOURCE_BINDING_CONFIRM_REQUIRED';

  useEffect(() => {
    projectListRequestRef.current += 1;
    if (!props.open) {
      reset();
      return;
    }
    setPublishName('');
    setOverwriteExisting(false);
    setForceOverwrite(false);
    setConfirmResourceBindings(false);
    setConfirmAssetWarnings(false);
    setViewerPerformanceProfile('balanced');
    setOptimizeEnvironmentAssets(true);
    setPublishMode('babylon');
    setUe5SignalingUrl('');
    setUe5DualTrackExporting(false);
    setUe5DualTrackResult(null);
    setUe5DualTrackError(null);
    setValidationError(null);
    setRequiresProjectSelection(false);
    setProjects([]);
    setSelectedProjectId('');
    setIsLoadingProjects(false);
    setProjectListError(null);
    void loadContext();
  }, [loadContext, reset, props.open, sceneSessionId]);

  useEffect(() => {
    if (!props.open || state.status === 'loading-context' || context === null || context.available || requiresProjectSelection) return;
    setRequiresProjectSelection(true);
    void loadProjectOptions();
  }, [context, props.open, requiresProjectSelection, state.status]);

  useEffect(() => {
    if (!props.open || publishName || !context?.projectName) return;
    const timestamp = new Date().toLocaleString('zh-CN', { hour12: false }).replace(/\//g, '-');
    setPublishName(`${context.projectName} · ${timestamp}`.slice(0, 256));
  }, [context?.projectName, props.open, publishName]);

  useEffect(() => {
    if (context?.overwriteConfirmationRequired) setOverwriteExisting(false);
  }, [context?.overwriteConfirmationRequired]);

  useEffect(() => {
    if (props.open) setForceOverwrite(false);
  }, [context?.projectId, context?.remoteLatestVersionId, props.open]);

  useEffect(() => {
    if (!props.open || !context?.available) return;
    setAllowedParentOrigins(context.allowedParentOrigins);
  }, [context?.allowedParentOrigins, context?.available, context?.projectId, props.open]);

  useEffect(() => {
    if (props.open) setConfirmAssetWarnings(false);
  }, [assetWarningView.generatedCount, assetWarningView.duplicateCount, props.open]);

  if (!props.open) return null;

  async function loadProjectOptions(): Promise<void> {
    if (!window.editorApi?.listDataPlatformProjects) {
      setProjectListError('读取数据中台项目列表需要 Electron 桌面环境。');
      return;
    }
    const requestId = projectListRequestRef.current + 1;
    projectListRequestRef.current = requestId;
    setIsLoadingProjects(true);
    setProjectListError(null);
    try {
      const result = await window.editorApi.listDataPlatformProjects({ projectName: '' });
      if (requestId !== projectListRequestRef.current) return;
      setProjects(result.records);
      if (result.records.length === 0) setProjectListError('当前数据中台没有可选择的业务项目。');
    } catch (error) {
      if (requestId !== projectListRequestRef.current) return;
      setProjects([]);
      setProjectListError(error instanceof Error ? error.message : String(error));
    } finally {
      if (requestId === projectListRequestRef.current) setIsLoadingProjects(false);
    }
  }

  function handleProjectChange(projectId: string): void {
    setSelectedProjectId(projectId);
    setPublishName('');
    setOverwriteExisting(false);
    setForceOverwrite(false);
    setConfirmResourceBindings(false);
    setAllowedParentOrigins([]);
    setValidationError(null);
    void props.controller.loadContext(projectId || null);
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (requiresProjectSelection && !selectedProjectId) {
      setValidationError('请选择要发布并绑定的业务项目。');
      return;
    }
    if (!context?.available) {
      setValidationError(requiresProjectSelection ? '所选业务项目发布上下文尚未就绪。' : '当前工程未绑定数据中台业务项目。');
      return;
    }
    const forceOverwriteError = validateDigitalTwinForceOverwrite(context.versionConflict, forceOverwrite);
    if (forceOverwriteError) {
      setValidationError(forceOverwriteError);
      return;
    }
    const normalizedName = publishName.trim();
    if (!normalizedName || normalizedName.length > 256) {
      setValidationError('发布名称必须是 1 到 256 个字符。');
      return;
    }
    if (requiresOverwriteConfirmation && !overwriteExisting) {
      setValidationError('目标项目已有当前数字孪生工程，请先确认覆盖。');
      return;
    }
    if (requiresResourceConfirmation && !confirmResourceBindings) {
      setValidationError('请确认仅补充缺失的项目资源关联。');
      return;
    }
    if (assetWarningView.requiresConfirmation && !confirmAssetWarnings) {
      setValidationError('请确认已知晓入口场景的资产编号发布提示。');
      return;
    }
    let normalizedParentOrigins: string[];
    try {
      normalizedParentOrigins = normalizeDigitalTwinAllowedParentOrigins(allowedParentOrigins);
    } catch (error) {
      setValidationError(error instanceof Error ? error.message : '父页面 Origin 配置无效。');
      return;
    }
    setValidationError(null);
    setUe5DualTrackResult(null);
    setUe5DualTrackError(null);
    const publishResult = await props.controller.start({
      projectId: requiresProjectSelection ? selectedProjectId : null,
      publishName: normalizedName,
      remark,
      overwriteExisting,
      forceOverwrite,
      confirmResourceBindings,
      allowedParentOrigins: normalizedParentOrigins,
      viewerPerformanceProfile,
      optimizeEnvironmentAssets,
    });
    if (publishResult?.status === 'completed' && publishMode === 'dual-track' && window.editorApi?.exportUe5SceneBundle) {
      const ue5RequestId = crypto.randomUUID();
      setUe5DualTrackExporting(true);
      try {
        const fallbackBabylonUrl = publishResult.stableUrl ?? publishResult.releaseUrl ?? undefined;
        const res = await window.editorApi.exportUe5SceneBundle({
          requestId: ue5RequestId,
          suggestedName: normalizedName,
          format: 'zip',
          sceneContent: serializeScene(useEditorStore.getState().scene),
          ...(ue5SignalingUrl.trim() ? { signalingUrl: ue5SignalingUrl.trim() } : {}),
          ...(fallbackBabylonUrl ? { fallbackBabylonUrl } : {}),
        });
        if (!res.canceled && res.outputPath) {
          setUe5DualTrackResult({ requestId: ue5RequestId, outputPath: res.outputPath, assetCount: res.assetCount });
          useEditorStore.getState().pushLog(`双轨发布已同步导出 UE5 Scene Bundle：${res.outputPath}`);
        }
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        setUe5DualTrackError(`双轨导出 UE5 场景包失败（Babylon 发布已成功）：${errMsg}`);
        useEditorStore.getState().pushLog(`双轨导出 UE5 场景包失败（Babylon 发布不受影响）：${errMsg}`);
      } finally {
        setUe5DualTrackExporting(false);
      }
    }
  }

  function handleClose(): void {
    if (isBusy) return;
    projectListRequestRef.current += 1;
    props.controller.reset();
    setPublishName('');
    setRemark('');
    setOverwriteExisting(false);
    setForceOverwrite(false);
    setConfirmResourceBindings(false);
    setConfirmAssetWarnings(false);
    setAllowedParentOrigins([]);
    setValidationError(null);
    props.onClose();
  }

  const progress = state.progress;
  const progressPercent = Math.round(progress?.percent ?? 0);
  const completed = state.result?.status === 'completed';

  return (
    <div
      className="deployment-export-dialog-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) handleClose();
      }}
    >
      <form
        aria-describedby={descriptionId}
        aria-labelledby={titleId}
        aria-modal="true"
        className="deployment-export-dialog digital-twin-publish-dialog"
        onMouseDown={(event) => event.stopPropagation()}
        onSubmit={(event) => void handleSubmit(event)}
        role="dialog"
      >
        <div className="deployment-export-dialog-header">
          <div>
            <h2 id={titleId}>发布到数据中台</h2>
            <p id={descriptionId}>保存源工程，并发布不可变、自包含的数字孪生 Viewer 快照。</p>
          </div>
          <button
            aria-label="关闭发布到数据中台对话框"
            className="deployment-export-dialog-close"
            disabled={isBusy}
            onClick={handleClose}
            type="button"
          >
            ×
          </button>
        </div>

        {state.status === 'loading-context' ? <p className="digital-twin-publish-message">正在读取项目绑定与远端版本…</p> : null}

        <section className="deployment-export-dialog-section" aria-label="发布目标">
          <div className="deployment-export-section-heading">
            <h3>发布目标</h3>
            <span>{context?.available ? context.projectId : requiresProjectSelection ? '请选择项目' : '未绑定'}</span>
          </div>
          {requiresProjectSelection ? (
            <div className="digital-twin-publish-project-selector">
              <label className="deployment-export-dialog-field">
                <span>业务项目</span>
                <select
                  aria-label="发布业务项目"
                  disabled={isBusy || isLoadingProjects || completed}
                  onChange={(event) => handleProjectChange(event.target.value)}
                  value={selectedProjectId}
                >
                  <option value="">{isLoadingProjects ? '正在加载项目…' : '请选择业务项目'}</option>
                  {projects.map((project) => (
                    <option key={project.id} value={project.id}>{project.projectName}（{project.id}）</option>
                  ))}
                </select>
              </label>
              <button disabled={isBusy || isLoadingProjects || completed} onClick={() => void loadProjectOptions()} type="button">刷新项目</button>
            </div>
          ) : null}
          {requiresProjectSelection ? (
            <p className="deployment-export-resource-detail">
              当前场景未绑定业务项目；选择后将发布到所选数据中台项目，发布成功后保存对应工程绑定。
            </p>
          ) : null}
          {projectListError ? <p className="deployment-export-error" role="alert">{projectListError}</p> : null}
          <dl className="digital-twin-publish-context-grid">
            <div className="digital-twin-publish-context-wide"><dt>数据中台地址</dt><dd>{context?.baseUrl ?? '等待读取发布目标'}</dd></div>
            <div><dt>业务项目</dt><dd>{context?.projectName ?? (requiresProjectSelection ? '请选择业务项目' : '当前工程未绑定数据中台项目')}</dd></div>
            <div><dt>本地基础版本</dt><dd>{context?.baseVersionNumber ? `v${context.baseVersionNumber}` : '首次发布'}</dd></div>
            <div><dt>远端最新版本</dt><dd>{context?.remoteLatestVersionNumber ? `v${context.remoteLatestVersionNumber}` : '暂无'}</dd></div>
            <div><dt>资源修订</dt><dd>{context?.resourceRevision ?? '-'}</dd></div>
            <div className="digital-twin-publish-context-wide"><dt>入口场景</dt><dd>{context?.entryScenePath ?? `${scene.name}.scene.json（发布时创建）`}</dd></div>
          </dl>
          {context?.projectRoot ? (
            <details className="deployment-export-resource-detail">
              <summary>本地发布工程目录</summary>
              <p>{context.projectRoot}</p>
            </details>
          ) : null}
          {context?.versionConflict ? (
            <p className="deployment-export-error" role="alert">远端工程已产生新版本。默认发布会保留冲突副本；确认强制覆盖后，可将当前本地内容创建为下一版本。</p>
          ) : null}
        </section>

        <section className="deployment-export-dialog-section" aria-label="大屏嵌入配置">
          <div className="deployment-export-section-heading">
            <h3>大屏嵌入配置</h3>
            <span>发布时同步到项目运行配置</span>
          </div>
          <p className="deployment-export-resource-detail">
            默认加入当前数据中台 Origin；可按实际部署地址增删修改。只填写协议、主机和端口，不要包含路径、Query 或 Fragment；填入 * 表示允许任意来源。
          </p>
          <div className="digital-twin-publish-origin-list">
            {allowedParentOrigins.map((origin, index) => (
              <div className="digital-twin-publish-origin-row" key={index}>
                <input
                  aria-label={`父页面 Origin ${index + 1}`}
                  disabled={isBusy}
                  maxLength={2048}
                  onChange={(event) => {
                    setAllowedParentOrigins((current) => current.map((item, itemIndex) => (
                      itemIndex === index ? event.target.value : item
                    )));
                    setValidationError(null);
                  }}
                  placeholder="例如：http://127.0.0.1:8001"
                  value={origin}
                />
                <button
                  aria-label={`删除父页面 Origin ${index + 1}`}
                  disabled={isBusy}
                  onClick={() => {
                    setAllowedParentOrigins((current) => current.filter((_, itemIndex) => itemIndex !== index));
                    setValidationError(null);
                  }}
                  type="button"
                >
                  删除
                </button>
              </div>
            ))}
            <button
              className="digital-twin-publish-origin-add"
              disabled={isBusy || allowedParentOrigins.length >= 64}
              onClick={() => {
                setAllowedParentOrigins((current) => [...current, '']);
                setValidationError(null);
              }}
              type="button"
            >
              + 添加父页面 Origin
            </button>
          </div>
          {containsWildcard ? (
            <p className="digital-twin-publish-origin-warning" role="status">
              已允许任意来源（*）：任何网站都可嵌入并控制此 Viewer，请仅在可信环境使用。
            </p>
          ) : null}
          {!containsWildcard && context?.dataPlatformOrigin && !containsParentOrigin(allowedParentOrigins, context.dataPlatformOrigin) ? (
            <p className="digital-twin-publish-origin-warning" role="status">
              当前数据中台 Origin（{context.dataPlatformOrigin}）不在列表中，跨域大屏将无法建立资产聚焦连接。
            </p>
          ) : null}
        </section>

        <section className="deployment-export-dialog-section" aria-label="工程包摘要">
          <div className="deployment-export-section-heading">
            <h3>工程包摘要</h3>
            <span>{summary.entityCount} 个实体</span>
          </div>
          <div className="deployment-export-summary-grid">
            <div><strong>{summary.resourceCount}</strong><span>当前场景资源</span></div>
            <div><strong>{summary.modelCount + summary.environmentCount}</strong><span>模型与环境</span></div>
          </div>
          <p className="deployment-export-resource-detail">
            源工程 ZIP：项目全部场景及实际引用资源（跳过 CAD/DXF）；dist ZIP：当前入口场景、自包含 Viewer 与 SHA-256 清单。
          </p>
        </section>

        {scene.sceneSettings.historyReplay?.enabled ? (() => {
          const replay = scene.sceneSettings.historyReplay;
          const hasLeakedCredential = Boolean(
            scene.fetchConfig.apiKey.trim() ||
            scene.mqttConfig.address.includes('@') ||
            replay.serverBrokerOverride?.includes('@'),
          );
          return (
            <section
              className={`deployment-export-dialog-section digital-twin-publish-history-card${hasLeakedCredential ? ' is-blocked' : ''}`}
              aria-label="时光回溯发布状态"
            >
              <div className="deployment-export-section-heading">
                <h3>时光回溯</h3>
                <span
                  className={`digital-twin-publish-history-badge${hasLeakedCredential ? ' is-err' : ' is-ok'}`}
                >
                  {hasLeakedCredential ? '✕ 检出残留密钥 · 需清理' : '✓ 已就绪 · 无密钥导出'}
                </span>
              </div>
              <div className="digital-twin-publish-history-kv">
                <span>录制来源</span>
                <b>
                  {replay.sourceMode === 'inherit' ? '自动继承场景 MQTT / 库存' : '外部历史接口'}
                </b>
                <span>留存策略</span>
                <b>
                  {replay.recordPolicy.retentionDays} 天 · 关键帧{' '}
                  {replay.recordPolicy.keyframeIntervalSeconds}s ·{' '}
                  {replay.recordPolicy.deduplicateUnchanged ? '字段去重已开启' : '全量落盘'}
                </b>
                <span>默认视角</span>
                <b>
                  近 {replay.viewerDefaults.rangeMinutes} 分钟 · {replay.viewerDefaults.speed}× ·{' '}
                  {replay.viewerDefaults.timeZone || '跟随浏览器本地时区'}
                </b>
              </div>
              {hasLeakedCredential ? (
                <p className="deployment-export-error" role="alert">
                  当前场景仍残留 Fetch API Key 或地址内嵌账密，发布前请先清空场景密钥并改用中台加密凭据；SOURCE 与 DIST 均不允许携带凭据。
                </p>
              ) : (
                <div className="digital-twin-publish-history-foot">
                  <span>发布后 Web Viewer 右上角自动提供只读回放入口。</span>
                  {props.onOpenHistoryReplay ? (
                    <button
                      type="button"
                      className="digital-twin-publish-history-link"
                      disabled={isBusy}
                      onClick={props.onOpenHistoryReplay}
                    >
                      调整回溯设置
                    </button>
                  ) : null}
                </div>
              )}
            </section>
          );
        })() : null}

        {assetWarningView.requiresConfirmation ? (
          <section className="deployment-export-dialog-section deployment-export-warnings" aria-label="资产编号发布提示">
            <div className="deployment-export-section-heading">
              <h3>资产编号提示</h3>
              <span>
                默认编号 {assetWarningView.generatedCount} 个 · 重复编号 {assetWarningView.duplicateCount} 组
              </span>
            </div>
            <p className="deployment-export-resource-detail">
              以下问题不会阻断发布，但会影响大屏按资产编号精确聚焦；重复编号在运行时会返回歧义错误。
            </p>
            <ul>
              {assetWarningView.detailLines.map((line) => <li key={line}>{line}</li>)}
            </ul>
            {assetWarningView.truncatedCount > 0 ? <p>另有 {assetWarningView.truncatedCount} 项未展开。</p> : null}
            <label className="digital-twin-publish-confirmation digital-twin-publish-confirmation-warning">
              <input
                checked={confirmAssetWarnings}
                disabled={isBusy}
                onChange={(event) => {
                  setConfirmAssetWarnings(event.target.checked);
                  setValidationError(null);
                }}
                type="checkbox"
              />
              <span>
                <strong>确认仍然发布</strong>
                <small>本次仅确认 warning，不会自动修改、去重或回退资产编号。</small>
              </span>
            </label>
          </section>
        ) : null}

        <section className="deployment-export-dialog-section" aria-label="发布设置">
          <label className="deployment-export-dialog-field">
            <span>发布名称</span>
            <input
              disabled={isBusy}
              maxLength={256}
              onChange={(event) => {
                setPublishName(event.target.value);
                setValidationError(null);
              }}
              value={publishName}
            />
          </label>
          <label className="deployment-export-dialog-field">
            <span>备注</span>
            <input disabled={isBusy} maxLength={512} onChange={(event) => setRemark(event.target.value)} value={remark} />
          </label>
          <details className="deployment-export-resource-detail" open>
            <summary>性能与 4K 优化选项</summary>
            <label className="deployment-export-dialog-field">
              <span>Viewer 默认运行档位</span>
              <select
                aria-label="发布 Viewer 默认运行档位"
                disabled={isBusy}
                onChange={(event) => setViewerPerformanceProfile(event.target.value as LargeScenePerformanceProfileId)}
                value={viewerPerformanceProfile}
              >
                <option value="balanced">平衡（默认 · 4K 像素预算封顶 + 不透明画布 + 智能保帧）</option>
                <option value="performance">流畅（核显大屏机优先 · 4K 1080p 封顶 + 强力保帧）</option>
                <option value="fidelity">高保真（原透明画布 + 2x DPR，适合独显展厅）</option>
              </select>
            </label>
            <label className="digital-twin-publish-confirmation">
              <input
                checked={optimizeEnvironmentAssets}
                disabled={isBusy}
                onChange={(event) => setOptimizeEnvironmentAssets(event.target.checked)}
                type="checkbox"
              />
              <span>
                <strong>启用 DIST 静态环境自动合批优化</strong>
                <small>仅作用于 DIST 包（等价材质去重 + 20m 空间切块 + 可选 KTX2/Meshopt），SOURCE 源工程 100% 保持原样。</small>
              </span>
            </label>
          </details>
          <details className="deployment-export-resource-detail">
            <summary>双轨发布与 UE5 像素流（可选）</summary>
            <label className="deployment-export-dialog-field">
              <span>发布模式</span>
              <select
                aria-label="数字孪生发布模式"
                disabled={isBusy}
                onChange={(event) => setPublishMode(event.target.value as 'babylon' | 'dual-track')}
                value={publishMode}
              >
                <option value="babylon">标准 Web（Babylon）</option>
                <option value="dual-track">双轨发布（Babylon + 同步导出 UE5 Scene Bundle ZIP）</option>
              </select>
            </label>
            {publishMode === 'dual-track' ? (
              <label className="deployment-export-dialog-field">
                <span>UE5 Pixel Streaming 2 信令地址（可选）</span>
                <input
                  disabled={isBusy}
                  onChange={(event) => setUe5SignalingUrl(event.target.value)}
                  placeholder="例如：ws://127.0.0.1:8888"
                  value={ue5SignalingUrl}
                />
              </label>
            ) : null}
          </details>
          {requiresOverwriteConfirmation ? (
            <label className="digital-twin-publish-confirmation">
              <input
                checked={overwriteExisting}
                disabled={isBusy}
                onChange={(event) => {
                  setOverwriteExisting(event.target.checked);
                  setValidationError(null);
                }}
                type="checkbox"
              />
              <span><strong>确认覆盖目标项目当前数字孪生工程</strong><small>沿用原 Editor 工程创建下一版本，不删除历史版本。</small></span>
            </label>
          ) : null}
          {context?.versionConflict ? (
            <label className="digital-twin-publish-confirmation digital-twin-publish-confirmation-warning">
              <input
                checked={forceOverwrite}
                disabled={isBusy}
                onChange={(event) => {
                  setForceOverwrite(event.target.checked);
                  setValidationError(null);
                }}
                type="checkbox"
              />
              <span>
                <strong>强制使用本地版本覆盖远端最新版本</strong>
                <small>本地内容将创建为下一版本，历史版本保留；项目资源修订仍会严格校验。</small>
              </span>
            </label>
          ) : null}
          {requiresResourceConfirmation ? (
            <label className="digital-twin-publish-confirmation digital-twin-publish-confirmation-warning">
              <input
                checked={confirmResourceBindings}
                disabled={isBusy}
                onChange={(event) => {
                  setConfirmResourceBindings(event.target.checked);
                  setValidationError(null);
                }}
                type="checkbox"
              />
              <span>
                <strong>确认补充缺失的项目资源关联</strong>
                <small>{formatMissingBindings(missingBindings)}；不会自动解绑任何已有关系。</small>
              </span>
            </label>
          ) : null}
        </section>

        <LightingBakePublishEngineCheck open={props.open} scene={scene} error={state.error} disabled={isBusy || completed} />

        {progress ? (
          <section className="deployment-export-dialog-section deployment-export-status" aria-label="发布进度">
            <div className="deployment-export-section-heading">
              <h3>{progress.detail}</h3>
              <span>{progressPercent}%</span>
            </div>
            <div className="deployment-export-progress-track"><span className="deployment-export-progress-fill" style={{ width: `${progressPercent}%` }} /></div>
            {progress.totalBytes > 0 ? <p>{formatBytes(progress.uploadedBytes)} / {formatBytes(progress.totalBytes)}</p> : null}
          </section>
        ) : null}

        {state.result?.message && state.result.status !== 'completed' ? (
          <p className={state.result.status === 'conflict' ? 'deployment-export-error' : 'digital-twin-publish-message'} role="status">
            {state.result.message}
            {state.result.conflictCopyPath ? ` 冲突副本：${state.result.conflictCopyPath}` : ''}
          </p>
        ) : null}
        {state.error || validationError ? <p className="deployment-export-error" role="alert">{validationError ?? state.error}</p> : null}
        {state.result?.warnings.length ? (
          <section className="deployment-export-dialog-section deployment-export-warnings" aria-label="发布提示">
            <h3>发布提示</h3>
            <ul>{state.result.warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul>
          </section>
        ) : null}
        {completed ? (
          <section className="deployment-export-dialog-section deployment-export-result" aria-label="发布结果">
            <h3>发布完成</h3>
            <p>工程版本：{state.result?.editorProjectVersionNumber ? `v${state.result.editorProjectVersionNumber}` : state.result?.editorProjectVersionId}</p>
            <p>稳定地址：{state.result?.stableUrl ?? '-'}</p>
            <p>历史地址：{state.result?.releaseUrl ?? '-'}</p>
            {state.result?.optimizationSummary ? (
              <p className="deployment-export-resource-detail">{state.result.optimizationSummary}</p>
            ) : null}
            {ue5DualTrackExporting ? <p>正在同步导出 UE5 Scene Bundle ZIP…</p> : null}
            {ue5DualTrackResult ? (
              <div>
                <p>UE5 场景包：{ue5DualTrackResult.outputPath}（{ue5DualTrackResult.assetCount} 个去重资源）</p>
                <button
                  onClick={() => void window.editorApi?.revealUe5SceneBundleExport?.({ requestId: ue5DualTrackResult.requestId })}
                  type="button"
                >
                  打开 UE5 场景包位置
                </button>
              </div>
            ) : null}
            {ue5DualTrackError ? <p className="deployment-export-error" role="alert">{ue5DualTrackError}</p> : null}
          </section>
        ) : null}

        <div className="deployment-export-dialog-actions">
          {state.status === 'publishing' ? (
            <button className="deployment-export-danger-button" onClick={() => void props.controller.cancel()} type="button">取消发布</button>
          ) : (
            <button disabled={isBusy} onClick={handleClose} type="button">{completed ? '关闭' : '取消'}</button>
          )}
          {!completed ? (
            <button
              className="deployment-export-primary-button"
              disabled={isBusy || !context?.available || (requiresProjectSelection && !selectedProjectId)}
              type="submit"
            >
              {state.status === 'publishing'
                ? '发布中…'
                : context?.versionConflict
                  ? '确认强制覆盖并发布'
                  : requiresResourceConfirmation
                    ? '确认关联并重试发布'
                    : '确认发布'}
            </button>
          ) : null}
        </div>
      </form>
    </div>
  );
}

function containsParentOrigin(values: readonly string[], targetOrigin: string): boolean {
  return values.some((value) => {
    try {
      return new URL(value.trim()).origin === targetOrigin;
    } catch {
      return false;
    }
  });
}

type MissingBindings = { modelIds: string[]; envModelIds: string[]; comboModelIds: string[] };

function readMissingBindings(value: unknown): MissingBindings {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { modelIds: [], envModelIds: [], comboModelIds: [] };
  const source = value as Record<string, unknown>;
  const read = (key: string): string[] => Array.isArray(source[key])
    ? source[key].map(String).filter((item) => /^\d+$/.test(item))
    : [];
  return { modelIds: read('modelIds'), envModelIds: read('envModelIds'), comboModelIds: read('comboModelIds') };
}

function formatMissingBindings(value: MissingBindings): string {
  const parts = [
    value.modelIds.length ? `模型 ${value.modelIds.length} 个` : '',
    value.envModelIds.length ? `环境模型 ${value.envModelIds.length} 个` : '',
    value.comboModelIds.length ? `组合模型 ${value.comboModelIds.length} 个` : '',
  ].filter(Boolean);
  return parts.length ? `缺失关联：${parts.join('、')}` : '服务端检测到缺失资源关联';
}

function formatBytes(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '0 B';
  const units = ['B', 'KiB', 'MiB', 'GiB'];
  const index = Math.min(units.length - 1, Math.floor(Math.log(value) / Math.log(1024)));
  return `${(value / 1024 ** index).toFixed(index === 0 ? 0 : 1)} ${units[index]}`;
}
