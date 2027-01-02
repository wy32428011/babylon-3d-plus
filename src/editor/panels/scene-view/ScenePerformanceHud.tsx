import { memo, useCallback, useSyncExternalStore, type Dispatch, type SetStateAction } from 'react';
import type { ScenePerformanceSnapshot } from '../../../runtime/babylon/ScenePerformanceMonitor';
import {
  describeEffectiveBackbuffer,
  LARGE_SCENE_PERFORMANCE_PRESETS,
  recommendPerformanceProfileForGpu,
  type LargeScenePerformanceProfileId,
} from '../../../runtime/babylon/largeScenePerformanceProfile.ts';
import type { FrameRateGovernorSnapshot } from '../../../runtime/babylon/FrameRateGovernor.ts';
import type { SceneSsaoQualityBudget } from '../../../runtime/babylon/SceneSsaoRuntime.ts';
import type { SceneSsrMode } from '../../../../electron/shared/sceneLightingConfig.ts';
import type { EditorPerformanceRunSnapshot } from '../../runtime/editorPerformanceRunSession';
import type {
  ScenePerformanceHudStore,
  ScenePerformanceHudStoreSnapshot,
} from './scenePerformanceHudStore';

export type ScenePerformanceHudViewportDiagnostics = {
  cssWidth: number;
  cssHeight: number;
  backend: 'webgl' | 'webgpu';
  governor: Readonly<FrameRateGovernorSnapshot> | null;
  ssaoBudget: Readonly<SceneSsaoQualityBudget> | null;
  ssrState: Readonly<{ active: boolean; requested: boolean; mode: SceneSsrMode; reason: string }> | null;
  staticDeviceDtxManagedCount: number;
  webGpuSnapshotEligible: boolean;
  webGpuShowcaseEligible: boolean;
  webGpuBlockers: readonly string[];
};

type Props = {
  /** 外部性能监控存储；提供时由本叶组件门控订阅，阻断 1Hz 采样引发 SceneViewPanel 顶层重绘。 */
  store?: ScenePerformanceHudStore;
  performanceHudVisible?: boolean;
  /** 兼容直传快照的单测与旧调用方；传入 store 时由 store 自动派生。 */
  showPerformanceHud?: boolean;
  hasStoppedPerformanceReport?: boolean;
  isPerformanceHudExpanded: boolean;
  performanceSnapshot?: ScenePerformanceSnapshot | null;
  isPerformanceRun: boolean;
  setPerformanceRunHudExpanded: Dispatch<SetStateAction<boolean>>;
  setPerformanceHudExpanded: Dispatch<SetStateAction<boolean>>;
  performanceRunSnapshot?: EditorPerformanceRunSnapshot | null;
  handleCopyPerformanceRunReport: () => Promise<void>;
  handleCopyPerformanceReport: () => Promise<void>;
  adaptiveResolutionEnabled?: boolean;
  onAdaptiveResolutionChange?: (enabled: boolean) => void;
  performanceProfile?: LargeScenePerformanceProfileId;
  onPerformanceProfileChange?: (profile: LargeScenePerformanceProfileId) => void;
  /** 仅在展开 HUD 时按需读取当前实际绘图缓冲、保帧调速器、SSAO/SSR 与 WebGPU 体检诊断。 */
  readViewportDiagnostics?: () => ScenePerformanceHudViewportDiagnostics;
};

const EMPTY_HUD_STORE_SNAPSHOT: ScenePerformanceHudStoreSnapshot = Object.freeze({
  performanceSnapshot: null,
  performanceRunSnapshot: null,
});

const NOOP_SUBSCRIBE = (): (() => void) => () => {};

/** HUD 只展示两位以内的稳定数字，原始报告仍保留完整精度。 */
function formatPerformanceMetric(value: number | null, digits = 1): string {
  return value !== null && Number.isFinite(value) ? value.toFixed(digits) : 'N/A';
}

function formatSafeCount(value: number | null | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.round(value) : 0;
}

function formatSafeMiB(bytes: number | null | undefined): string {
  const safeBytes = typeof bytes === 'number' && Number.isFinite(bytes) && bytes > 0 ? bytes : 0;
  return `${(safeBytes / (1024 * 1024)).toFixed(1)} MiB`;
}

/** 性能 HUD 叶组件：通过门控外部订阅承接 1Hz 采样更新，未打开 HUD 且无停止报告时零重绘。 */
export const ScenePerformanceHud = memo(function ScenePerformanceHud({
  store,
  performanceHudVisible = false,
  showPerformanceHud: explicitShowPerformanceHud,
  hasStoppedPerformanceReport: explicitHasStoppedPerformanceReport,
  isPerformanceHudExpanded,
  performanceSnapshot: explicitPerformanceSnapshot,
  isPerformanceRun,
  setPerformanceRunHudExpanded,
  setPerformanceHudExpanded,
  performanceRunSnapshot: explicitPerformanceRunSnapshot,
  handleCopyPerformanceRunReport,
  handleCopyPerformanceReport,
  adaptiveResolutionEnabled,
  onAdaptiveResolutionChange,
  performanceProfile = 'fidelity',
  onPerformanceProfileChange,
  readViewportDiagnostics,
}: Props) {
  const subscribe = store ? store.subscribe : NOOP_SUBSCRIBE;
  const getEffectiveStoreSnapshot = useCallback((): ScenePerformanceHudStoreSnapshot => {
    if (!store) return EMPTY_HUD_STORE_SNAPSHOT;
    const current = store.getSnapshot();
    const hudRequested = performanceHudVisible || isPerformanceRun;
    if (!hudRequested) {
      // HUD 隐藏时：若无已停止报告返回全局空快照；若仅展示已停止报告按钮返回剥离 1Hz 采样的稳定快照。
      return current.performanceRunSnapshot?.phase === 'stopped'
        ? store.getStoppedReportOnlySnapshot()
        : EMPTY_HUD_STORE_SNAPSHOT;
    }
    return current;
  }, [store, performanceHudVisible, isPerformanceRun]);

  const storeSnapshot = useSyncExternalStore(
    subscribe,
    getEffectiveStoreSnapshot,
    getEffectiveStoreSnapshot,
  );

  const performanceSnapshot = store
    ? storeSnapshot.performanceSnapshot
    : (explicitPerformanceSnapshot ?? null);
  const performanceRunSnapshot = store
    ? storeSnapshot.performanceRunSnapshot
    : (explicitPerformanceRunSnapshot ?? null);
  const showPerformanceHud = store
    ? Boolean(performanceSnapshot && (performanceHudVisible || isPerformanceRun))
    : Boolean(explicitShowPerformanceHud);
  const hasStoppedPerformanceReport = store
    ? (!isPerformanceRun && performanceRunSnapshot?.phase === 'stopped')
    : Boolean(explicitHasStoppedPerformanceReport);
  const rawGisMetrics = performanceSnapshot?.gis !== undefined
    ? performanceSnapshot.gis
    : performanceSnapshot?.runtime?.gis;
  const activeGisMetrics = rawGisMetrics?.enabled ? rawGisMetrics : null;
  const gisVectorFeatureCount = activeGisMetrics
    ? formatSafeCount(activeGisMetrics.vectors?.totalPoints)
      + formatSafeCount(activeGisMetrics.vectors?.totalLines)
      + formatSafeCount(activeGisMetrics.vectors?.totalPolygons)
    : 0;
  const viewportDiagnostics = showPerformanceHud && isPerformanceHudExpanded && readViewportDiagnostics
    ? readViewportDiagnostics()
    : null;
  const activePreset = LARGE_SCENE_PERFORMANCE_PRESETS[performanceProfile];
  const backbufferSummary = performanceSnapshot?.renderSurface
    ? describeEffectiveBackbuffer(
        performanceSnapshot.renderSurface.width,
        performanceSnapshot.renderSurface.height,
        viewportDiagnostics?.cssWidth,
        viewportDiagnostics?.cssHeight,
        typeof window !== 'undefined' ? window.devicePixelRatio : 1,
        activePreset,
      )
    : null;

  return <>
        {showPerformanceHud || hasStoppedPerformanceReport ? (
          <div className={showPerformanceHud && isPerformanceHudExpanded ? 'scene-performance-hud expanded' : 'scene-performance-hud'}>
            {performanceSnapshot && showPerformanceHud ? <>
            <button
              aria-expanded={isPerformanceHudExpanded}
              className="scene-performance-summary"
              onClick={() => isPerformanceRun
                ? setPerformanceRunHudExpanded((expanded) => !expanded)
                : setPerformanceHudExpanded((expanded) => !expanded)}
              title="展开或收起 Scene View 性能指标"
              type="button"
            >
              <strong>{formatPerformanceMetric(performanceSnapshot.fps, 0)} FPS</strong>
              <span>{formatPerformanceMetric(performanceSnapshot.frameTimeMs)} ms</span>
              <span>{formatPerformanceMetric(performanceSnapshot.drawCalls, 0)} DC</span>
            </button>
            {isPerformanceHudExpanded ? (
              <div className="scene-performance-details" role="status">
                {isPerformanceRun ? (
                  <p className="scene-performance-run-status">
                    {performanceRunSnapshot?.phase === 'running'
                      ? `性能运行 · 已保留 ${performanceRunSnapshot!.sampleCount} 个样本`
                      : '性能运行 · 等待完整采样窗口（约 2 秒）'}
                  </p>
                ) : null}
                <dl>
                  <div><dt>Frame / Render</dt><dd>{formatPerformanceMetric(performanceSnapshot.frameTimeMs)} / {formatPerformanceMetric(performanceSnapshot.renderTimeMs)} ms</dd></div>
                  <div><dt>GPU frame</dt><dd>{performanceSnapshot.gpuFrameTimeMs === null ? 'N/A' : `${formatPerformanceMetric(performanceSnapshot.gpuFrameTimeMs)} ms`}</dd></div>
                  <div><dt>Active eval</dt><dd>{formatPerformanceMetric(performanceSnapshot.activeMeshesEvaluationMs)} ms</dd></div>
                  <div><dt>Draw Calls</dt><dd>{formatPerformanceMetric(performanceSnapshot.drawCalls, 0)}</dd></div>
                  {performanceSnapshot.renderPasses ? <>
                    <div><dt>阴影 / 其余 DC</dt><dd>{formatPerformanceMetric(performanceSnapshot.renderPasses.shadowDrawCallsPerFrame, 0)} / {formatPerformanceMetric(performanceSnapshot.renderPasses.otherDrawCallsPerFrame, 0)}</dd></div>
                    <div><dt>RTT / 绘制 CPU</dt><dd>{formatPerformanceMetric(performanceSnapshot.renderPasses.cpuMs.renderTargets)} / {formatPerformanceMetric(performanceSnapshot.renderPasses.cpuMs.draw)} ms</dd></div>
                    <div><dt>动画 / 粒子 CPU</dt><dd>{formatPerformanceMetric(performanceSnapshot.renderPasses.cpuMs.animations)} / {formatPerformanceMetric(performanceSnapshot.renderPasses.cpuMs.particles)} ms</dd></div>
                  </> : null}
                  {performanceSnapshot.gpuParticles ? <div><dt>POI 系统 GPU / CPU</dt><dd title={performanceSnapshot.gpuParticles.reason ?? performanceSnapshot.gpuParticles.backend}>{performanceSnapshot.gpuParticles.activeGpuSystems} / {performanceSnapshot.gpuParticles.activeCpuSystems}</dd></div> : null}
                  <div><dt>Meshes</dt><dd>{performanceSnapshot.activeMeshes} / {performanceSnapshot.totalMeshes}</dd></div>
                  <div><dt>Vertices</dt><dd>{performanceSnapshot.totalVertices.toLocaleString()}</dd></div>
                  <div><dt>Thin instances</dt><dd>{performanceSnapshot.thinInstances.toLocaleString()}</dd></div>
                  <div><dt>Active thin</dt><dd>{performanceSnapshot.activeThinInstances.toLocaleString()}</dd></div>
                  <div><dt>GPU vertex calls</dt><dd>{performanceSnapshot.estimatedActiveVertexInvocations.toLocaleString()}</dd></div>
                  <div><dt>GPU triangle calls</dt><dd>{performanceSnapshot.estimatedActiveTriangleInvocations.toLocaleString()}</dd></div>
                  <div><dt>双面顶点</dt><dd>{performanceSnapshot.gpuMaterialTotals.doubleSidedVertexInvocations.toLocaleString()}</dd></div>
                  <div><dt>Alpha test / blend</dt><dd>{performanceSnapshot.gpuMaterialTotals.alphaTestedVertexInvocations.toLocaleString()} / {performanceSnapshot.gpuMaterialTotals.alphaBlendedVertexInvocations.toLocaleString()}</dd></div>
                  <div><dt>原模型 / 代理</dt><dd>{performanceSnapshot.runtime.modelArrayDetailedEntityCount.toLocaleString()} / {performanceSnapshot.runtime.modelArrayProxyEntityCount.toLocaleString()}</dd></div>
                  <div><dt>完整同步</dt><dd>{formatPerformanceMetric(performanceSnapshot.runtime.lastFullSyncDurationMs)} ms</dd></div>
                  <div><dt>选择同步</dt><dd>{formatPerformanceMetric(performanceSnapshot.runtime.lastSelectionSyncDurationMs)} ms / {performanceSnapshot.runtime.lastSelectionChangedEntityCount} 个</dd></div>
                  <div><dt>编辑态分组</dt><dd>{formatPerformanceMetric(performanceSnapshot.editThinInstancePlan.lastDurationMs)} ms / {performanceSnapshot.editThinInstancePlan.entityCount.toLocaleString()} 个</dd></div>
                  <div><dt>Long Task</dt><dd>{performanceSnapshot.longTaskCount} / {formatPerformanceMetric(performanceSnapshot.longTaskDurationMs)} ms</dd></div>
                  <div><dt>GPU 档位</dt><dd>{performanceSnapshot.gpuCapabilityProfile?.status === 'measured' && performanceSnapshot.gpuCapabilityProfile.tier ? performanceSnapshot.gpuCapabilityProfile.tier : 'N/A'}</dd></div>
                  {backbufferSummary ? (
                    <div><dt>绘图缓冲</dt><dd>{backbufferSummary.label}</dd></div>
                  ) : null}
                  {viewportDiagnostics ? <>
                    <div>
                      <dt>智能保帧</dt>
                      <dd>
                        {viewportDiagnostics.governor
                          ? `${viewportDiagnostics.governor.status} · ${viewportDiagnostics.governor.scaleMultiplier.toFixed(2)}× · 阴影1/${viewportDiagnostics.governor.shadowRefreshInterval}${viewportDiagnostics.governor.postProcessDegradeLevel > 0 ? ` · 后期降档L${viewportDiagnostics.governor.postProcessDegradeLevel}` : ''}`
                          : '关闭'}
                      </dd>
                    </div>
                    <div>
                      <dt>SSAO / SSR</dt>
                      <dd>
                        {viewportDiagnostics.ssaoBudget?.postProcessMaxHeight
                          ? `≤${viewportDiagnostics.ssaoBudget.postProcessMaxHeight}p`
                          : '默认'}
                        {' / '}
                        {viewportDiagnostics.ssrState?.active
                          ? viewportDiagnostics.ssrState.mode
                          : viewportDiagnostics.ssrState?.reason === 'suspended-by-budget'
                            ? '预算暂停'
                            : '关闭'}
                      </dd>
                    </div>
                    {viewportDiagnostics.staticDeviceDtxManagedCount > 0 ? (
                      <div><dt>静态 DTX 合批</dt><dd>{viewportDiagnostics.staticDeviceDtxManagedCount} 台设备</dd></div>
                    ) : null}
                    <div>
                      <dt>WebGPU 体检</dt>
                      <dd title={viewportDiagnostics.webGpuBlockers.join('；') || '支持 ?backend=webgpu&snapshotRendering=fast'}>
                        {viewportDiagnostics.backend === 'webgpu'
                          ? '已运行 WebGPU'
                          : viewportDiagnostics.webGpuSnapshotEligible
                            ? '就绪（支持 Fast 快照）'
                            : viewportDiagnostics.webGpuShowcaseEligible
                              ? '展厅模式可启（需允许阴影）'
                              : `受阻（${viewportDiagnostics.webGpuBlockers[0] ?? '含 WebGL 专属特性'}）`}
                      </dd>
                    </div>
                  </> : null}
                  {activeGisMetrics ? <>
                    <div>
                      <dt>GIS 底图</dt>
                      <dd>
                        Z{formatSafeCount(activeGisMetrics.basemap?.activeZoom)}
                        {activeGisMetrics.basemap?.visible === false ? '（隐藏）' : ''}
                        {' · '}
                        {formatSafeCount(activeGisMetrics.basemap?.visibleTileCount)}/{formatSafeCount(activeGisMetrics.basemap?.desiredTileCount)} 瓦片
                        {' · '}
                        {formatSafeMiB(activeGisMetrics.basemap?.cachedBytes)}
                      </dd>
                    </div>
                    <div>
                      <dt>GIS 3D Tiles</dt>
                      <dd>
                        {formatSafeCount(activeGisMetrics.tilesets?.visibleTiles)}/{formatSafeCount(activeGisMetrics.tilesets?.loadedTiles)} 瓦片
                        {' · '}
                        {formatSafeMiB(activeGisMetrics.tilesets?.cachedBytes)}
                      </dd>
                    </div>
                    <div>
                      <dt>GIS GeoJSON</dt>
                      <dd>{`${gisVectorFeatureCount.toLocaleString()} 要素（点 ${formatSafeCount(activeGisMetrics.vectors?.totalPoints)} / 线 ${formatSafeCount(activeGisMetrics.vectors?.totalLines)} / 面 ${formatSafeCount(activeGisMetrics.vectors?.totalPolygons)}）`}</dd>
                    </div>
                  </> : null}
                  {isPerformanceRun && performanceRunSnapshot ? <>
                    <div><dt>遥测帧 / 峰值</dt><dd>{performanceRunSnapshot.telemetry.lastFrameTimeMs === null ? 'N/A' : formatPerformanceMetric(performanceRunSnapshot.telemetry.lastFrameTimeMs, 2)} / {performanceRunSnapshot.telemetry.maxFrameTimeMs === null ? 'N/A' : formatPerformanceMetric(performanceRunSnapshot.telemetry.maxFrameTimeMs, 2)} ms</dd></div>
                    <div><dt>候选重建（本次）</dt><dd>{performanceRunSnapshot.telemetry.candidateRebuilds.toLocaleString()}</dd></div>
                    <div><dt>签名计算（本次）</dt><dd>{performanceRunSnapshot.telemetry.contextSignatureBuilds.toLocaleString()}</dd></div>
                    <div><dt>诊断写入（本次）</dt><dd>{performanceRunSnapshot.telemetry.diagnosticWrites.toLocaleString()}</dd></div>
                  </> : null}
                </dl>
                {onPerformanceProfileChange ? (
                  <div className="scene-performance-profile-option">
                    <label title="仅本次编辑器会话生效，不写入场景文件。">
                      <span>大场景性能档位（本次会话）</span>
                      <select
                        aria-label="大场景性能档位"
                        value={performanceProfile}
                        onChange={event => onPerformanceProfileChange(event.target.value as LargeScenePerformanceProfileId)}
                      >
                        {Object.values(LARGE_SCENE_PERFORMANCE_PRESETS).map(preset => (
                          <option key={preset.id} value={preset.id}>{preset.label}</option>
                        ))}
                      </select>
                    </label>
                    <p className="scene-performance-run-note">
                      {LARGE_SCENE_PERFORMANCE_PRESETS[performanceProfile].description}
                    </p>
                    {recommendPerformanceProfileForGpu(performanceSnapshot.gpuCapabilityProfile) === 'performance' && performanceProfile === 'fidelity' ? (
                      <p className="scene-performance-run-note">
                        检测到 T0 核显/保守档位，建议切换为流畅档。
                        <button
                          className="scene-performance-copy"
                          onClick={() => onPerformanceProfileChange('performance')}
                          type="button"
                        >
                          一键切至流畅档
                        </button>
                      </p>
                    ) : null}
                  </div>
                ) : null}
                {onAdaptiveResolutionChange ? <label className="scene-performance-adaptive-option"
                  title="相机移动时临时降低分辨率，静止0.5秒后恢复；仅本次编辑器会话，不修改场景文件。">
                  <input type="checkbox" checked={adaptiveResolutionEnabled === true}
                    onChange={event => onAdaptiveResolutionChange(event.target.checked)} />
                  移动时降低分辨率（本次会话）
                </label> : null}
                {performanceSnapshot.renderPasses ? <p className="scene-performance-run-note">阶段 CPU 为完整帧均值，包含嵌套工作，不可相加；其余 DC 包括主通道和后处理。</p> : null}
                {isPerformanceRun ? <p className="scene-performance-run-note">1 Hz 采样，CPU 为秒级均值；报告保留本次最近一分钟。</p> : null}
                <button className="scene-performance-copy" onClick={() => void (isPerformanceRun ? handleCopyPerformanceRunReport() : handleCopyPerformanceReport())} type="button">
                  {isPerformanceRun ? '复制本次性能运行报告' : '复制最近一分钟报告'}
                </button>
              </div>
            ) : null}
            </> : null}
            {hasStoppedPerformanceReport ? (
              <button className="scene-performance-copy scene-performance-retained-report" onClick={() => void handleCopyPerformanceRunReport()} type="button">
                复制上次性能运行报告（{performanceRunSnapshot!.sampleCount} 个样本）
              </button>
            ) : null}
          </div>
        ) : null}
  </>;
});
