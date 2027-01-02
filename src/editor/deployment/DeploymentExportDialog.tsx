import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react';
import { useEditorStore } from '../store/editorStore';
import { serializeScene } from '../project/SceneSerializer';
import type { LargeScenePerformanceProfileId } from '../../runtime/babylon/largeScenePerformanceProfile';
import {
  createDefaultDeploymentProjectName,
  createDeploymentSceneSummary,
  formatDeploymentByteCount,
  getDeploymentProjectNameError,
  getDeploymentStageLabel,
  type DeploymentExportOutputType,
  type DeploymentExportStatus,
} from './deploymentExport';
import type { DeploymentExportController } from './useDeploymentExport';
import { LightingBakePublishEngineCheck } from './LightingBakePublishEngineCheck';

type DeploymentExportDialogProps = {
  open: boolean;
  controller: DeploymentExportController;
  onClose: () => void;
};

const DEPLOYMENT_STATUS_MESSAGES: Record<DeploymentExportStatus, string> = {
  idle: '确认工程名称和输出形式后开始导出。',
  preparing: '正在捕获场景快照并等待系统输出位置。',
  exporting: '正在生成独立 Viewer、复制资源并发布结果。',
  success: '部署工程已生成，可打开结果位置继续部署。',
  error: '部署工程导出失败，请检查错误后重试。',
  canceled: '本次导出已取消，临时产物将由 worker 清理。',
};

/** 合并进度与完成结果中的警告，保持原有顺序并移除重复项。 */
function collectWarnings(controller: DeploymentExportController): string[] {
  const warnings = [
    ...(controller.state.progress?.warnings ?? []),
    ...(controller.state.result?.warnings ?? []),
  ];
  return Array.from(new Set(warnings));
}

/** 将文件进度格式化为“已完成/总数”，未知总数时只展示已完成数量。 */
function formatFileProgress(completedFiles: number, totalFiles: number): string {
  if (totalFiles > 0) return `${completedFiles} / ${totalFiles}`;
  return completedFiles > 0 ? `${completedFiles}` : '—';
}

/** 将字节进度格式化为“已完成/总量”，总量未知时保留当前已写入量。 */
function formatByteProgress(completedBytes: number, totalBytes: number | null): string {
  if (totalBytes !== null && totalBytes > 0) {
    return `${formatDeploymentByteCount(completedBytes)} / ${formatDeploymentByteCount(totalBytes)}`;
  }
  return completedBytes > 0 ? formatDeploymentByteCount(completedBytes) : '—';
}

/** 独立部署导出对话框，负责表单、场景摘要、进度、警告和终态操作。 */
export function DeploymentExportDialog(props: DeploymentExportDialogProps) {
  const scene = useEditorStore((state) => state.scene);
  const liveSummary = useMemo(() => createDeploymentSceneSummary(scene), [scene]);
  const [projectName, setProjectName] = useState(() => createDefaultDeploymentProjectName(scene.name));
  const [exportEngineTarget, setExportEngineTarget] = useState<'babylon' | 'ue5'>('babylon');
  const [outputType, setOutputType] = useState<DeploymentExportOutputType>('directory');
  const [viewerPerformanceProfile, setViewerPerformanceProfile] = useState<LargeScenePerformanceProfileId>('balanced');
  const [optimizeEnvironmentAssets, setOptimizeEnvironmentAssets] = useState(true);
  const [ue5SignalingUrl, setUe5SignalingUrl] = useState('');
  const [ue5Exporting, setUe5Exporting] = useState(false);
  const [ue5Progress, setUe5Progress] = useState<{ detail: string; percent: number } | null>(null);
  const [ue5Result, setUe5Result] = useState<{ requestId: string; outputPath: string; assetCount: number; totalBytes: number; warnings: string[] } | null>(null);
  const [ue5Error, setUe5Error] = useState<string | null>(null);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [isCancelPending, setCancelPending] = useState(false);
  const [isRevealPending, setRevealPending] = useState(false);
  const [isEngineConfigurationOpen, setEngineConfigurationOpen] = useState(false);
  const projectNameInputRef = useRef<HTMLInputElement>(null);
  const activeUe5RequestIdRef = useRef<string | null>(null);
  const wasOpenRef = useRef(false);
  const titleId = useId();
  const descriptionId = useId();
  const progressLabelId = useId();
  const warningsTitleId = useId();
  const resultTitleId = useId();
  const { controller } = props;
  const { state } = controller;
  const isBusy = controller.isBusy || ue5Exporting;

  useEffect(() => {
    const justOpened = props.open && !wasOpenRef.current;
    wasOpenRef.current = props.open;
    if (!justOpened) return;

    setProjectName(createDefaultDeploymentProjectName(scene.name));
    setExportEngineTarget('babylon');
    setOutputType('directory');
    setViewerPerformanceProfile('balanced');
    setOptimizeEnvironmentAssets(true);
    setUe5SignalingUrl('');
    setUe5Exporting(false);
    setUe5Progress(null);
    setUe5Result(null);
    setUe5Error(null);
    setValidationError(null);
    setCancelPending(false);
    setRevealPending(false);

    const focusFrame = window.requestAnimationFrame(() => projectNameInputRef.current?.focus());
    return () => window.cancelAnimationFrame(focusFrame);
  }, [props.open, scene.name]);

  useEffect(() => {
    if (!props.open) return;

    /** Esc 仅关闭非活动对话框，导出中必须显式取消以保持 worker 状态可见。 */
    function handleWindowKeyDown(event: KeyboardEvent): void {
      if (event.key !== 'Escape' || isBusy || isEngineConfigurationOpen) return;
      event.preventDefault();
      controller.reset();
      props.onClose();
    }

    window.addEventListener('keydown', handleWindowKeyDown);
    return () => window.removeEventListener('keydown', handleWindowKeyDown);
  }, [controller, isBusy, isEngineConfigurationOpen, props]);

  if (!props.open) return null;

  const summary = state.snapshot?.summary ?? liveSummary;
  const progress = state.progress;
  const result = state.result;
  const warnings = collectWarnings(controller);
  const stageLabel = getDeploymentStageLabel(progress?.stage ?? '', state.status);
  const percent = state.status === 'success' ? 100 : progress?.percent ?? 0;
  const completedFiles = result?.fileCount ?? progress?.completedFiles ?? 0;
  const totalFiles = result?.fileCount ?? progress?.totalFiles ?? 0;
  const completedBytes = result?.totalBytes ?? progress?.completedBytes ?? 0;
  const totalBytes = result?.totalBytes ?? progress?.totalBytes ?? null;
  const visibleError = validationError ?? state.error;
  const submitLabel = exportEngineTarget === 'ue5'
    ? (ue5Result ? '再次导出' : ue5Error ? '重试' : '开始导出')
    : (state.status === 'idle' ? '开始导出' : state.status === 'success' ? '再次导出' : '重试');

  /** 校验表单并启动一次全新的当前场景快照导出。 */
  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (isBusy) return;

    const projectNameError = getDeploymentProjectNameError(projectName);
    if (projectNameError) {
      setValidationError(projectNameError);
      projectNameInputRef.current?.focus();
      return;
    }

    setValidationError(null);
    setRevealPending(false);
    if (exportEngineTarget === 'ue5') {
      if (!window.editorApi?.exportUe5SceneBundle) {
        setUe5Error('导出 UE5 场景交换包需要 Electron 桌面环境。');
        return;
      }
      const requestId = crypto.randomUUID();
      activeUe5RequestIdRef.current = requestId;
      setUe5Exporting(true);
      setUe5Error(null);
      setUe5Result(null);
      setUe5Progress({ detail: '正在导出 UE5 Scene Bundle…', percent: 5 });
      const unsub = window.editorApi.onUe5SceneBundleExportProgress?.((p) => {
        if (p.requestId === requestId) setUe5Progress({ detail: p.detail, percent: p.percent });
      });
      try {
        const res = await window.editorApi.exportUe5SceneBundle({
          requestId,
          suggestedName: projectName.trim(),
          format: outputType,
          sceneContent: serializeScene(useEditorStore.getState().scene),
          ...(ue5SignalingUrl.trim() ? { signalingUrl: ue5SignalingUrl.trim() } : {}),
        });
        if (!res.canceled && res.outputPath) {
          setUe5Result({
            requestId,
            outputPath: res.outputPath,
            assetCount: res.assetCount,
            totalBytes: res.totalBytes,
            warnings: res.warnings,
          });
          setUe5Progress({ detail: 'UE5 场景包导出完成。', percent: 100 });
          useEditorStore.getState().pushLog(`UE5 Scene Bundle 已导出：${res.outputPath}`);
        } else {
          setUe5Progress(null);
        }
      } catch (err) {
        setUe5Error(err instanceof Error ? err.message : String(err));
      } finally {
        unsub?.();
        if (activeUe5RequestIdRef.current === requestId) activeUe5RequestIdRef.current = null;
        setUe5Exporting(false);
      }
      return;
    }
    await controller.start({
      projectName: projectName.trim(),
      outputType,
      viewerPerformanceProfile,
      optimizeEnvironmentAssets,
    });
  }

  /** 请求取消活动导出，并在 IPC 返回前锁定重复点击。 */
  async function handleCancel(): Promise<void> {
    if (!isBusy || isCancelPending) return;
    setCancelPending(true);
    try {
      if (ue5Exporting && activeUe5RequestIdRef.current) {
        await window.editorApi?.cancelUe5SceneBundleExport?.({ requestId: activeUe5RequestIdRef.current });
      } else {
        await controller.cancel();
      }
    } finally {
      setCancelPending(false);
    }
  }

  /** 打开完成结果所在位置，并避免用户重复触发系统文件管理器。 */
  async function handleReveal(): Promise<void> {
    if (!result?.outputPath || isRevealPending) return;
    setRevealPending(true);
    await controller.reveal();
    setRevealPending(false);
  }

  /** 关闭非活动对话框并清空终态，下一次打开重新读取当前场景。 */
  function handleClose(): void {
    if (isBusy) return;
    controller.reset();
    props.onClose();
  }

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
        className="deployment-export-dialog"
        onMouseDown={(event) => event.stopPropagation()}
        onSubmit={(event) => void handleSubmit(event)}
        role="dialog"
      >
        <div className="deployment-export-dialog-header">
          <div>
            <h2 id={titleId}>导出部署工程</h2>
            <p id={descriptionId}>生成不包含编辑器与 Electron 的独立静态 Web Viewer。</p>
          </div>
          <button
            aria-label="关闭导出部署工程对话框"
            className="deployment-export-dialog-close"
            disabled={isBusy}
            onClick={handleClose}
            title={isBusy ? '请先取消当前导出' : '关闭'}
            type="button"
          >
            ×
          </button>
        </div>

        <section className="deployment-export-dialog-section" aria-label="导出设置">
          <label className="deployment-export-dialog-field">
            <span>工程名称</span>
            <input
              aria-invalid={Boolean(validationError)}
              disabled={isBusy}
              maxLength={120}
              onChange={(event) => {
                setProjectName(event.target.value);
                if (validationError) setValidationError(null);
              }}
              ref={projectNameInputRef}
              spellCheck={false}
              value={projectName}
            />
          </label>

          <fieldset className="deployment-export-output-options" disabled={isBusy}>
            <legend>目标渲染引擎</legend>
            <label className={exportEngineTarget === 'babylon' ? 'deployment-export-output-option selected' : 'deployment-export-output-option'}>
              <input
                checked={exportEngineTarget === 'babylon'}
                name="deployment-engine-target"
                onChange={() => { setExportEngineTarget('babylon'); setUe5Error(null); }}
                type="radio"
                value="babylon"
              />
              <span><strong>Web Viewer（Babylon）</strong><small>纯浏览器零 GPU 成本运行，支持 4K 像素预算与核显稳帧</small></span>
            </label>
            <label className={exportEngineTarget === 'ue5' ? 'deployment-export-output-option selected' : 'deployment-export-output-option'}>
              <input
                checked={exportEngineTarget === 'ue5'}
                name="deployment-engine-target"
                onChange={() => { setExportEngineTarget('ue5'); setValidationError(null); }}
                type="radio"
                value="ue5"
              />
              <span><strong>UE5 场景交换包（UE5 Scene Bundle）</strong><small>零 UE5 环境可导出 Z-up 厘米清单 + 去重资产，供 UE5/像素流消费</small></span>
            </label>
          </fieldset>

          <fieldset className="deployment-export-output-options" disabled={isBusy}>
            <legend>输出形式</legend>
            <label className={outputType === 'directory' ? 'deployment-export-output-option selected' : 'deployment-export-output-option'}>
              <input
                checked={outputType === 'directory'}
                name="deployment-output-type"
                onChange={() => setOutputType('directory')}
                type="radio"
                value="directory"
              />
              <span><strong>部署目录</strong><small>直接生成可上传到静态服务器的工程目录</small></span>
            </label>
            <label className={outputType === 'zip' ? 'deployment-export-output-option selected' : 'deployment-export-output-option'}>
              <input
                checked={outputType === 'zip'}
                name="deployment-output-type"
                onChange={() => setOutputType('zip')}
                type="radio"
                value="zip"
              />
              <span><strong>ZIP 压缩包</strong><small>生成便于传输和归档的单个压缩文件</small></span>
            </label>
          </fieldset>

          {exportEngineTarget === 'babylon' ? (
            <details className="deployment-export-resource-detail" open>
              <summary>性能与 4K 优化选项</summary>
              <label className="deployment-export-dialog-field">
                <span>Viewer 默认运行档位</span>
                <select
                  aria-label="Viewer 默认运行档位"
                  disabled={isBusy}
                  onChange={(event) => setViewerPerformanceProfile(event.target.value as LargeScenePerformanceProfileId)}
                  value={viewerPerformanceProfile}
                >
                  <option value="balanced">平衡（默认 · 4K 像素预算封顶 + 不透明画布 + 智能保帧）</option>
                  <option value="performance">流畅（核显大屏机优先 · 4K 1080p 像素封顶 + 强力保帧）</option>
                  <option value="fidelity">高保真（原透明画布 + 最高 2x DPR，适合独显）</option>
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
                  <strong>启用导出期静态环境合批与无损资产优化</strong>
                  <small>对导出副本执行等价材质合并 + 20m 空间切块 + 可选 KTX2/Meshopt 压缩，不修改源工程。</small>
                </span>
              </label>
            </details>
          ) : (
            <details className="deployment-export-resource-detail" open>
              <summary>UE5 Pixel Streaming 2 预设（可选）</summary>
              <label className="deployment-export-dialog-field">
                <span>信令服务器地址（可选）</span>
                <input
                  disabled={isBusy}
                  onChange={(event) => setUe5SignalingUrl(event.target.value)}
                  placeholder="例如：ws://127.0.0.1:8888"
                  value={ue5SignalingUrl}
                />
              </label>
              <p>本机无需安装 UE5 引擎即可完整产出 <code>ue5-scene-manifest.json</code> 与去重资源包。</p>
            </details>
          )}
        </section>

        <LightingBakePublishEngineCheck open={props.open} scene={scene} error={state.error} disabled={isBusy}
          onDialogOpenChange={setEngineConfigurationOpen} />

        <section className="deployment-export-dialog-section" aria-labelledby={`${titleId}-summary`}>
          <div className="deployment-export-section-heading">
            <h3 id={`${titleId}-summary`}>场景快照摘要</h3>
            <span>{state.snapshot ? '已捕获' : '当前场景'}</span>
          </div>
          <div className="deployment-export-summary-grid">
            <div><strong>{summary.entityCount}</strong><span>场景实体</span></div>
            <div><strong>{summary.resourceCount}</strong><span>唯一资源</span></div>
          </div>
          <p className="deployment-export-resource-detail">
            模型 {summary.modelCount} · 环境 {summary.environmentCount} · 天空盒 {summary.skyboxCount} · CAD {summary.cadCount} · 脚本 {summary.scriptCount}
          </p>
        </section>

        {exportEngineTarget === 'babylon' ? (
          <section className={`deployment-export-dialog-section deployment-export-status deployment-export-status-${state.status}`} aria-labelledby={progressLabelId}>
            <div className="deployment-export-section-heading">
              <h3 id={progressLabelId}>导出进度</h3>
              <span aria-live="polite" role="status">{DEPLOYMENT_STATUS_MESSAGES[state.status]}</span>
            </div>
            <div className="deployment-export-progress-heading">
              <strong>{stageLabel}</strong>
              <span>{percent}%</span>
            </div>
            <div
              aria-label={`部署导出进度：${stageLabel}`}
              aria-valuemax={100}
              aria-valuemin={0}
              aria-valuenow={percent}
              aria-valuetext={`${stageLabel}，${percent}%`}
              className="deployment-export-progress-track"
              role="progressbar"
            >
              <div className="deployment-export-progress-fill" style={{ width: `${percent}%` }} />
            </div>
            <dl className="deployment-export-progress-metrics">
              <div><dt>文件</dt><dd>{formatFileProgress(completedFiles, totalFiles)}</dd></div>
              <div><dt>字节</dt><dd>{formatByteProgress(completedBytes, totalBytes)}</dd></div>
              {result ? <div><dt>外部资源包</dt><dd>{result.externalAssetCount}</dd></div> : null}
            </dl>
            <p className="deployment-export-progress-message">{progress?.message || DEPLOYMENT_STATUS_MESSAGES[state.status]}</p>
            {progress?.currentFile ? <p className="deployment-export-current-file" title={progress.currentFile}>{progress.currentFile}</p> : null}
          </section>
        ) : null}

        {exportEngineTarget === 'babylon' && warnings.length > 0 ? (
          <section className="deployment-export-dialog-section deployment-export-warnings" aria-labelledby={warningsTitleId}>
            <h3 id={warningsTitleId}>警告（{warnings.length}）</h3>
            <ul>{warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul>
          </section>
        ) : null}

        {exportEngineTarget === 'babylon' && result?.outputPath ? (
          <section className="deployment-export-dialog-section deployment-export-result" aria-labelledby={resultTitleId}>
            <h3 id={resultTitleId}>结果路径</h3>
            <output title={result.outputPath}>{result.outputPath}</output>
            {result.optimizationSummary ? (
              <p className="deployment-export-resource-detail">{result.optimizationSummary}</p>
            ) : null}
          </section>
        ) : null}

        {ue5Progress && exportEngineTarget === 'ue5' ? (
          <section className="deployment-export-dialog-section deployment-export-status" aria-label="UE5 导出进度">
            <div className="deployment-export-section-heading">
              <h3>{ue5Progress.detail}</h3>
              <span>{Math.round(ue5Progress.percent)}%</span>
            </div>
          </section>
        ) : null}

        {ue5Result && exportEngineTarget === 'ue5' ? (
          <section className="deployment-export-dialog-section deployment-export-result" aria-label="UE5 导出结果">
            <h3>UE5 场景交换包已生成</h3>
            <output title={ue5Result.outputPath}>{ue5Result.outputPath}</output>
            <p>已去重打包 {ue5Result.assetCount} 个资源，总计 {formatDeploymentByteCount(ue5Result.totalBytes)}。</p>
            {ue5Result.warnings.length > 0 ? (
              <ul>{ue5Result.warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul>
            ) : null}
            <button
              onClick={() => void window.editorApi?.revealUe5SceneBundleExport?.({ requestId: ue5Result.requestId })}
              type="button"
            >
              打开位置
            </button>
          </section>
        ) : null}

        {ue5Error && exportEngineTarget === 'ue5' ? <p className="deployment-export-error" role="alert">{ue5Error}</p> : null}

        {visibleError && exportEngineTarget === 'babylon' ? <p className="deployment-export-error" role="alert">{visibleError}</p> : null}

        <div className="deployment-export-dialog-actions">
          <button disabled={isBusy} onClick={handleClose} type="button">关闭</button>
          {isBusy ? (
            <button
              className="deployment-export-danger-button"
              disabled={isCancelPending}
              onClick={() => void handleCancel()}
              type="button"
            >
              {isCancelPending ? '正在取消…' : '取消导出'}
            </button>
          ) : null}
          {exportEngineTarget === 'babylon' && state.status === 'success' && result?.outputPath ? (
            <button
              disabled={isRevealPending}
              onClick={() => void handleReveal()}
              type="button"
            >
              {isRevealPending ? '正在打开…' : '打开位置'}
            </button>
          ) : null}
          {!isBusy ? <button className="deployment-export-primary-button" type="submit">{submitLabel}</button> : null}
        </div>
      </form>
    </div>
  );
}
