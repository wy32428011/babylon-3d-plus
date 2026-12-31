import { useEffect, useId, useRef, useState } from 'react';
import {
  hasEditorAgentFeature,
  type ActionConfirmationCardPayload,
  type CadAlignmentAnchor,
  type CadAlignmentMode,
  type CadAlignmentPreviewCardPayload,
  type CadEnvPlanCardPayload,
  type CadEquipmentPlacementMode,
  type CadEquipmentPlacementPlanCardPayload,
  type CadSelectionRegionBoundsMeters,
  type CadSemanticRole,
  type CinematicsPatrolPreviewCardPayload,
  type EditorAgentUiCard,
  type ExecutionResultCardPayload,
  type GisSetupPreviewCardPayload,
  type LayoutArrayPreviewCardPayload,
  type ModelOptimizationReportCardPayload,
  type OptimizationFindingItem,
  type OptimizationSafeActionDescriptor,
  type OptimizationSeverity,
  type ParametricAdjustmentPreviewCardPayload,
  type PublishReadinessReportCardPayload,
  type SceneOptimizationReportCardPayload,
  type SpatialAnomalyReportCardPayload,
  type TwinWiringPreviewCardPayload,
  type ViewportVisionReportCardPayload,
  type WarehouseCadAuditReportCardPayload,
  type WorkbenchAuthoringPreviewCardPayload,
} from '../../../../../electron/shared/editorAgent';
import { useEditorStore } from '../../../store/editorStore';
import {
  clearCadRegionSelection,
  formatCadSelectionRegionText,
  requestCadRegionPlacement,
  resolveTargetCadEntityForSelection,
  setSelectedCadRegion,
  startCadRegionSelection,
} from '../../cadRegionSelectionState';
import { useAgentLicenseLiteStore } from '../../store/agentLicenseLiteStore';
import { useEditorAgentStore } from '../../store/editorAgentStore';
import {
  clearActiveCadPlacementRegionHighlight,
  getActiveCadPlacementHighlightKeySnapshot,
  getSceneViewportDiagnosticBridge,
  openAgentHostDialog,
  subscribeCadPlacementHighlightChange,
  triggerCadPlacementRegionHighlight,
  triggerFocusCadRegionBounds,
} from '../../ViewportDiagnosticBridge';
import {
  getRegisteredParametricWorkbenchSessionHook,
  subscribeParametricWorkbenchSession,
} from '../../workbenchSessionBridge';
import {
  buildEditorSceneContextSummary,
  computeRemainingSeconds,
  formatCountdownText,
} from '../agentUiUtils';
import styles from '../EditorAgentUi.module.css';

const SEVERITY_LABELS: Record<OptimizationSeverity, { text: string; className: string }> = {
  high: { text: '高优瓶颈', className: styles.cardTagDanger },
  medium: { text: '建议优化', className: styles.cardTagWarning },
  low: { text: '低优改进', className: styles.cardTag },
  info: { text: '信息提示', className: styles.cardTag },
};

const CAD_CATEGORY_LABELS: Record<string, string> = {
  floor: '地面基底',
  wall: '墙体隔断',
  column: '结构立柱',
  rack_storage: '货架库位',
  conveyor_path: '输送/通道',
  zone_annotation: '功能分区',
  door_opening: '门洞过梁',
  agv_network: 'AGV仿真路网',
  security_fence: '安全电子光墙',
};

const CAD_ROLE_OPTIONS: ReadonlyArray<{ value: CadSemanticRole; label: string }> = [
  { value: 'wall', label: '墙体 (wall)' },
  { value: 'column', label: '结构立柱 (column)' },
  { value: 'floor_boundary', label: '地面外框 (floor_boundary)' },
  { value: 'door_opening', label: '门洞切口 (door_opening)' },
  { value: 'rack_storage', label: '货架库位 (rack_storage)' },
  { value: 'conveyor_path', label: '输送线通道 (conveyor_path)' },
  { value: 'agv_network', label: 'AGV可仿真路网 (agv_network)' },
  { value: 'security_fence', label: '安全电子光墙 (security_fence)' },
  { value: 'zone_annotation', label: '功能分区标注 (zone_annotation)' },
  { value: 'unclassified', label: '忽略/未分类' },
];

function formatParamValue(value: unknown): string {
  if (value === null || value === undefined) return '—';
  if (typeof value === 'number') {
    return Number.isInteger(value) ? String(value) : Number(value.toFixed(4)).toString();
  }
  if (typeof value === 'boolean') return value ? '是 (true)' : '否 (false)';
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

function focusEntitiesInScene(entityIds: string[]): void {
  if (!entityIds.length) return;
  const store = useEditorStore.getState();
  const validIds = entityIds.filter((id) => Boolean(store.scene.entities[id]));
  if (!validIds.length) return;
  store.selectHierarchyEntities(validIds, validIds[0]);
  store.requestSceneFocusForSelection(validIds, { animate: true });
}

function FindingRow({ item }: { item: OptimizationFindingItem }) {
  const sev = SEVERITY_LABELS[item.severity] ?? SEVERITY_LABELS.info;
  return (
    <div className={styles.itemRow}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
        <strong style={{ color: '#e2e8f0' }}>{item.targetLabel}</strong>
        <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
          {item.metricText ? (
            <code style={{ fontSize: 10.5, color: '#7dd3fc' }}>{item.metricText}</code>
          ) : null}
          <span className={`${styles.cardTag} ${sev.className}`}>{sev.text}</span>
        </div>
      </div>
      <span style={{ color: '#cbd5e1' }}>{item.detail}</span>
      <span style={{ color: '#93c5fd' }}>建议：{item.recommendation}</span>
      {item.targetEntityIds.length > 0 ? (
        <div>
          <button
            className={styles.iconBtn}
            onClick={() => focusEntitiesInScene(item.targetEntityIds)}
            type="button"
          >
            定位选中 ({item.targetEntityIds.length})
          </button>
        </div>
      ) : null}
    </div>
  );
}

function SafeActionList({ actions }: { actions: OptimizationSafeActionDescriptor[] }) {
  const licenseStatus = useAgentLicenseLiteStore((s) => s.licenseStatus);
  const sceneSessionId = useEditorStore((s) => s.sceneSessionId);
  const issueConfirmationForSafeAction = useEditorAgentStore((s) => s.issueConfirmationForSafeAction);
  const canWrite = hasEditorAgentFeature(licenseStatus, 'agent.tools.write');

  if (!actions.length) return null;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <strong style={{ fontSize: 11.5, color: '#fde68a' }}>
        编辑器内受控修复动作（需 L2 二次确认 · 支持 Ctrl+Z 单步撤销）
      </strong>
      {actions.map((action) => (
        <div
          key={action.actionId}
          className={styles.itemRow}
          style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
            <strong style={{ color: '#f1f5f9' }}>{action.title}</strong>
            <span style={{ color: '#94a3b8' }}>
              {action.summary}（涉及 {action.targetCount} 项）
            </span>
          </div>
          <button
            className={styles.secondaryBtn}
            disabled={!canWrite}
            title={
              canWrite
                ? '生成一次性 confirmToken 确认单，确认后经 CommandHistory 安全执行'
                : '当前授权未开通 agent.tools.write 受控写操作功能包'
            }
            onClick={() => void issueConfirmationForSafeAction(action, sceneSessionId)}
            type="button"
          >
            生成确认单
          </button>
        </div>
      ))}
    </div>
  );
}

export function CadEnvPlanCard({ card }: { card: CadEnvPlanCardPayload }) {
  const licenseStatus = useAgentLicenseLiteStore((s) => s.licenseStatus);
  const sceneSessionId = useEditorStore((s) => s.sceneSessionId);
  const issueConfirmationForCadPlan = useEditorAgentStore((s) => s.issueConfirmationForCadPlan);
  const updateCadPlanCardInMessages = useEditorAgentStore((s) => s.updateCadPlanCardInMessages);
  const canExecute =
    hasEditorAgentFeature(licenseStatus, 'agent.tools.write') &&
    hasEditorAgentFeature(licenseStatus, 'agent.cad.build');

  const [showRemap, setShowRemap] = useState(false);
  const [isRecalculating, setRecalculating] = useState(false);
  const [wallHeight, setWallHeight] = useState(card.options.wallHeightMeters);
  const [elevationOffset, setElevationOffset] = useState(card.options.elevationOffsetMeters ?? 0);
  const [enableDoors, setEnableDoors] = useState(card.options.enableDoorCutouts ?? true);
  const [enableAgv, setEnableAgv] = useState(card.options.enableAgvSpawner ?? true);
  const [enableFences, setEnableFences] = useState(card.options.enableSecurityFences ?? true);
  const [layerOverrides, setLayerOverrides] = useState<Record<string, CadSemanticRole>>(
    () => card.layerRoleOverrides ?? {},
  );
  const [rackModelPath, setRackModelPath] = useState(
    card.roleModelAssetPaths?.rack_storage ?? '',
  );
  const [conveyorModelPath, setConveyorModelPath] = useState(
    card.roleModelAssetPaths?.conveyor_path ?? '',
  );

  const handleRecalculate = async () => {
    setRecalculating(true);
    try {
      const mod = await import('../../toolRegistry');
      const updated = await mod.recalculateCadEnvironmentPlanForCard({
        planId: card.planId,
        cadEntityId: card.cadEntityId,
        wallHeightMeters: wallHeight,
        wallThicknessMeters: card.options.wallThicknessMeters,
        generateFloor: card.options.generateFloor,
        elevationOffsetMeters: elevationOffset,
        enableDoorCutouts: enableDoors,
        enableAgvSpawner: enableAgv,
        enableSecurityFences: enableFences,
        layerRoleOverrides: layerOverrides,
        roleModelAssetPaths: {
          ...(rackModelPath ? { rack_storage: rackModelPath } : {}),
          ...(conveyorModelPath ? { conveyor_path: conveyorModelPath } : {}),
        },
      });
      if (updated) {
        updateCadPlanCardInMessages(card.planId, updated);
      }
    } finally {
      setRecalculating(false);
    }
  };

  return (
    <section className={styles.card} data-agent-card="cad_env_plan">
      <div className={styles.cardHeader}>
        <div>
          <div className={styles.cardTitle}>{card.title || `CAD 环境搭建方案 · ${card.drawingName}`}</div>
          <div style={{ fontSize: 11, color: '#94a3b8', marginTop: 2 }}>
            图纸：{card.drawingName} · 源单位：{card.sourceUnitName}（换算米 ×{card.unitScaleToMeters}）
            {card.options.elevationOffsetMeters ? ` · 楼层标高 +${card.options.elevationOffsetMeters}m` : ''}
          </div>
        </div>
        <span className={styles.cardTag}>L1 搭建方案 2.0</span>
      </div>

      <div className={styles.cardSummary}>{card.summary}</div>

      <div className={styles.metricGrid}>
        <div className={styles.metricCell}>
          <span className={styles.metricLabel}>空间跨度 (m)</span>
          <span className={styles.metricValue}>
            {card.boundsMeters.width.toFixed(1)} × {card.boundsMeters.depth.toFixed(1)} m
          </span>
        </div>
        <div className={styles.metricCell}>
          <span className={styles.metricLabel}>墙高 / 标高 (m)</span>
          <span className={styles.metricValue}>
            {card.options.wallHeightMeters}m / +{card.options.elevationOffsetMeters ?? 0}m
          </span>
        </div>
        <div className={styles.metricCell}>
          <span className={styles.metricLabel}>预计生成实体</span>
          <span className={styles.metricValue}>{card.counts.totalEntities} 个</span>
        </div>
        <div className={styles.metricCell}>
          <span className={styles.metricLabel}>地 / 墙 / 柱 / 门</span>
          <span className={styles.metricValue}>
            {card.counts.floors} / {card.counts.walls} / {card.counts.columns} / {card.counts.doorOpenings ?? 0}
          </span>
        </div>
        <div className={styles.metricCell}>
          <span className={styles.metricLabel}>货架 / 输送</span>
          <span className={styles.metricValue}>
            {card.counts.racks} / {card.counts.conveyors}
          </span>
        </div>
        <div className={styles.metricCell}>
          <span className={styles.metricLabel}>AGV网 / 光墙</span>
          <span className={styles.metricValue}>
            {card.counts.agvSpawners ?? 0} / {card.counts.securityFences ?? 0}
          </span>
        </div>
      </div>

      {card.availableLayers && card.availableLayers.length > 0 ? (
        <div className={styles.itemRow}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <strong style={{ color: '#bae6fd' }}>图层语义重映射、楼层标高与真模配型</strong>
            <button
              className={styles.iconBtn}
              onClick={() => setShowRemap((v) => !v)}
              type="button"
            >
              {showRemap ? '收起微调' : '展开交互微调'}
            </button>
          </div>
          {showRemap ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 6 }}>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6, fontSize: 11 }}>
                <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <span>墙高 (m)</span>
                  <input
                    min="1"
                    max="40"
                    step="0.5"
                    style={{ width: 64, background: '#090e17', color: '#f8fafc', border: '1px solid #334155', borderRadius: 4, padding: '2px 4px' }}
                    type="number"
                    value={wallHeight}
                    onChange={(e) => setWallHeight(Number(e.target.value) || 6)}
                  />
                </label>
                <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <span>楼层标高偏移 (m)</span>
                  <input
                    min="-20"
                    max="100"
                    step="0.5"
                    style={{ width: 64, background: '#090e17', color: '#f8fafc', border: '1px solid #334155', borderRadius: 4, padding: '2px 4px' }}
                    type="number"
                    value={elevationOffset}
                    onChange={(e) => setElevationOffset(Number(e.target.value) || 0)}
                  />
                </label>
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, fontSize: 11 }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                  <input checked={enableDoors} onChange={(e) => setEnableDoors(e.target.checked)} type="checkbox" />
                  <span>门洞过梁自动切分</span>
                </label>
                <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                  <input checked={enableAgv} onChange={(e) => setEnableAgv(e.target.checked)} type="checkbox" />
                  <span>可仿真 AGV 路网</span>
                </label>
                <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                  <input checked={enableFences} onChange={(e) => setEnableFences(e.target.checked)} type="checkbox" />
                  <span>安全流光围栏</span>
                </label>
              </div>
              {card.availableLayers.slice(0, 10).map((layer) => (
                <div
                  key={layer.layerName}
                  style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, fontSize: 11 }}
                >
                  <span style={{ color: '#cbd5e1' }}>
                    {layer.layerName} <code style={{ color: '#64748b' }}>({layer.elementCount})</code>
                  </span>
                  <select
                    style={{ background: '#090e17', color: '#e0f2fe', border: '1px solid #334155', borderRadius: 4, padding: '2px 4px', fontSize: 11 }}
                    value={layerOverrides[layer.layerName] ?? layer.role}
                    onChange={(e) =>
                      setLayerOverrides((prev) => ({
                        ...prev,
                        [layer.layerName]: e.target.value as CadSemanticRole,
                      }))
                    }
                  >
                    {CAD_ROLE_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>
              ))}
              {card.availableModelAssets && card.availableModelAssets.length > 0 ? (
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6, fontSize: 11 }}>
                  <label style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                    <span>货架绑定本地真模</span>
                    <select
                      style={{ background: '#090e17', color: '#e0f2fe', border: '1px solid #334155', borderRadius: 4, padding: '2px 4px' }}
                      value={rackModelPath}
                      onChange={(e) => setRackModelPath(e.target.value)}
                    >
                      <option value="">自动匹配 / 标准库位</option>
                      {card.availableModelAssets.map((a) => (
                        <option key={a.assetPath} value={a.assetPath}>
                          {a.displayName}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                    <span>输送线绑定本地真模</span>
                    <select
                      style={{ background: '#090e17', color: '#e0f2fe', border: '1px solid #334155', borderRadius: 4, padding: '2px 4px' }}
                      value={conveyorModelPath}
                      onChange={(e) => setConveyorModelPath(e.target.value)}
                    >
                      <option value="">自动匹配 / 标准通道体</option>
                      {card.availableModelAssets.map((a) => (
                        <option key={a.assetPath} value={a.assetPath}>
                          {a.displayName}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
              ) : null}
              <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                <button
                  className={styles.secondaryBtn}
                  disabled={isRecalculating}
                  onClick={() => void handleRecalculate()}
                  type="button"
                >
                  {isRecalculating ? '重算预览中…' : '刷新搭建预览'}
                </button>
              </div>
            </div>
          ) : null}
        </div>
      ) : null}

      {card.items.length > 0 ? (
        <div className={styles.itemList}>
          {card.items.map((item) => (
            <div key={item.id} className={styles.itemRow}>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6 }}>
                <strong style={{ color: '#e0f2fe' }}>
                  [{CAD_CATEGORY_LABELS[item.category] ?? item.category}] {item.label}
                </strong>
                <code style={{ color: '#7dd3fc' }}>×{item.count}</code>
              </div>
              <div style={{ color: '#94a3b8', display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                <span>图层：{item.layerName}</span>
                {item.dimensionsMeters ? <span>米制尺寸：{item.dimensionsMeters}</span> : null}
                {item.assetMapping ? <span>映射：{item.assetMapping}</span> : null}
              </div>
            </div>
          ))}
        </div>
      ) : null}

      {card.warnings.length > 0 ? (
        <div className={styles.warningBox}>
          {card.warnings.map((w, idx) => (
            <span key={idx}>• {w}</span>
          ))}
        </div>
      ) : null}

      <div className={styles.cardActions}>
        <span style={{ fontSize: 11, color: '#94a3b8' }}>
          {card.confirmToken
            ? '已在下方附带 L2 二次确认卡片，点击确认即可执行（支持 Ctrl+Z 一步撤销）'
            : '预览阶段未改动场景；执行后支持 Ctrl+Z 一键撤销'}
        </span>
        <button
          className={styles.primaryBtn}
          disabled={!canExecute || card.counts.totalEntities <= 0}
          title={
            canExecute
              ? '签发一次性 L2 确认单并核对搭建'
              : '需开通 agent.tools.write 与 agent.cad.build 功能包'
          }
          onClick={() => void issueConfirmationForCadPlan(card, sceneSessionId)}
          type="button"
        >
          {card.confirmToken ? '重新生成确认单' : '申请搭建确认单'}
        </button>
      </div>
    </section>
  );
}

export function ModelOptimizationReportCard({
  card,
}: {
  card: ModelOptimizationReportCardPayload;
}) {
  return (
    <section className={styles.card} data-agent-card="model_optimization_report">
      <div className={styles.cardHeader}>
        <div>
          <div className={styles.cardTitle}>{card.title}</div>
          <div style={{ fontSize: 11, color: '#94a3b8', marginTop: 2 }}>
            范围：{card.scope === 'selected' ? '当前选中模型' : '全场景模型资产'} · 审计模型：{card.auditedModelCount} 个
          </div>
        </div>
        <span className={styles.cardTag}>模型量化诊断</span>
      </div>

      <div className={styles.cardSummary}>{card.summary}</div>

      <div className={styles.metricGrid}>
        {card.metrics.totalTriangles !== undefined ? (
          <div className={styles.metricCell}>
            <span className={styles.metricLabel}>总三角面</span>
            <span className={styles.metricValue}>
              {card.metrics.totalTriangles.toLocaleString('zh-CN')}
            </span>
          </div>
        ) : null}
        <div className={styles.metricCell}>
          <span className={styles.metricLabel}>重复资产组</span>
          <span className={styles.metricValue}>{card.metrics.duplicateAssetGroups}</span>
        </div>
        <div className={styles.metricCell}>
          <span className={styles.metricLabel}>实例化候选</span>
          <span className={styles.metricValue}>{card.metrics.thinInstanceCandidates}</span>
        </div>
        <div className={styles.metricCell}>
          <span className={styles.metricLabel}>米制缩放异常</span>
          <span className={styles.metricValue}>{card.metrics.unitScaleAnomalies}</span>
        </div>
        {card.metrics.totalMaterials !== undefined ? (
          <div className={styles.metricCell}>
            <span className={styles.metricLabel}>材质 / 贴图</span>
            <span className={styles.metricValue}>
              {card.metrics.totalMaterials} / {card.metrics.totalTextures ?? '—'}
            </span>
          </div>
        ) : null}
        {card.metrics.estimatedDrawCallReduction !== undefined ? (
          <div className={styles.metricCell}>
            <span className={styles.metricLabel}>预计可减批次</span>
            <span className={styles.metricValue}>
              -{card.metrics.estimatedDrawCallReduction} DC
            </span>
          </div>
        ) : null}
      </div>

      {card.findings.length > 0 ? (
        <div className={styles.itemList}>
          {card.findings.map((item) => (
            <FindingRow key={item.id} item={item} />
          ))}
        </div>
      ) : null}

      <SafeActionList actions={card.inEditorActions} />

      {card.pipelineRecommendations.length > 0 ? (
        <div className={styles.itemRow}>
          <strong style={{ color: '#bae6fd' }}>资产与 DIST 发布管线优化建议</strong>
          {card.pipelineRecommendations.map((rec, idx) => (
            <span key={idx} style={{ color: '#cbd5e1' }}>
              • {rec}
            </span>
          ))}
        </div>
      ) : null}
    </section>
  );
}

export function SceneOptimizationReportCard({
  card,
}: {
  card: SceneOptimizationReportCardPayload;
}) {
  return (
    <section className={styles.card} data-agent-card="scene_optimization_report">
      <div className={styles.cardHeader}>
        <div className={styles.cardTitle}>{card.title}</div>
        <span className={styles.cardTag}>场景渲染与光照审计</span>
      </div>

      <div className={styles.cardSummary}>{card.summary}</div>

      <div className={styles.metricGrid}>
        <div className={styles.metricCell}>
          <span className={styles.metricLabel}>总实体 / 模型</span>
          <span className={styles.metricValue}>
            {card.metrics.totalEntities} / {card.metrics.modelEntities}
          </span>
        </div>
        <div className={styles.metricCell}>
          <span className={styles.metricLabel}>动态光 / 阴影光</span>
          <span className={styles.metricValue}>
            {card.metrics.dynamicLights} / {card.metrics.shadowCastingLights}
          </span>
        </div>
        <div className={styles.metricCell}>
          <span className={styles.metricLabel}>浮标与特效</span>
          <span className={styles.metricValue}>
            {card.metrics.markerAndOverlayCount ?? 0}
          </span>
        </div>
        {card.metrics.totalShadowMapBudgetPx !== undefined ? (
          <div className={styles.metricCell}>
            <span className={styles.metricLabel}>阴影贴图预算</span>
            <span className={styles.metricValue}>
              {(card.metrics.totalShadowMapBudgetPx / 1_000_000).toFixed(2)} MP
            </span>
          </div>
        ) : null}
        {card.metrics.drawCalls != null ? (
          <div className={styles.metricCell}>
            <span className={styles.metricLabel}>实时 DrawCalls</span>
            <span className={styles.metricValue}>{card.metrics.drawCalls}</span>
          </div>
        ) : null}
        {card.metrics.fps != null ? (
          <div className={styles.metricCell}>
            <span className={styles.metricLabel}>实时 FPS</span>
            <span className={styles.metricValue}>{Math.round(card.metrics.fps)}</span>
          </div>
        ) : null}
      </div>

      {card.findings.length > 0 ? (
        <div className={styles.itemList}>
          {card.findings.map((item) => (
            <FindingRow key={item.id} item={item} />
          ))}
        </div>
      ) : null}

      <SafeActionList actions={card.inEditorActions} />

      {card.hybridLightingGuidance.length > 0 ? (
        <div className={styles.itemRow}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <strong style={{ color: '#fde68a' }}>混合光照与 Cycles 离线烘焙指引</strong>
            <button
              className={styles.iconBtn}
              onClick={() => useEditorStore.getState().openLightingManager({ tab: 'overview' })}
              type="button"
            >
              打开光照与烘焙管理器
            </button>
          </div>
          {card.hybridLightingGuidance.map((guide, idx) => (
            <span key={idx} style={{ color: '#cbd5e1' }}>
              • {guide}
            </span>
          ))}
        </div>
      ) : null}

      {card.warnings && card.warnings.length > 0 ? (
        <div className={styles.warningBox}>
          {card.warnings.map((w, idx) => (
            <span key={idx}>• {w}</span>
          ))}
        </div>
      ) : null}
    </section>
  );
}

export function ParametricAdjustmentPreviewCard({
  card,
}: {
  card: ParametricAdjustmentPreviewCardPayload;
}) {
  const licenseStatus = useAgentLicenseLiteStore((s) => s.licenseStatus);
  const sceneSessionId = useEditorStore((s) => s.sceneSessionId);
  const issueConfirmationForParametricPreview = useEditorAgentStore(
    (s) => s.issueConfirmationForParametricPreview,
  );
  const canExecute =
    hasEditorAgentFeature(licenseStatus, 'agent.tools.write') &&
    hasEditorAgentFeature(licenseStatus, 'agent.parametric');

  return (
    <section className={styles.card} data-agent-card="parametric_adjustment_preview">
      <div className={styles.cardHeader}>
        <div>
          <div className={styles.cardTitle}>{card.title}</div>
          <div style={{ fontSize: 11, color: '#94a3b8', marginTop: 2 }}>
            目标系统：
            {card.targetSystem === 'parametric_workbench'
              ? '参数化建模工作台'
              : card.targetSystem === 'mixed'
                ? '场景实体 + 工作台'
                : '场景参数化实体'}
          </div>
        </div>
        <span
          className={`${styles.cardTag} ${
            card.valid ? styles.cardTagSuccess : styles.cardTagDanger
          }`}
        >
          {card.valid ? '参数校验通过' : '含越界或无效项'}
        </span>
      </div>

      <div className={styles.cardSummary}>{card.summary}</div>

      <div className={styles.itemList}>
        {card.changes.map((change, idx) => (
          <div
            key={`${change.entityId}-${change.parameterKey}-${idx}`}
            className={styles.itemRow}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6 }}>
              <strong style={{ color: '#e0f2fe' }}>
                {change.entityName} · {change.parameterLabel}
              </strong>
              <code style={{ fontSize: 10.5, color: change.valid ? '#6ee7b7' : '#fca5a5' }}>
                {change.parameterKey} ({change.parameterType}
                {change.unit ? `, ${change.unit}` : ''})
              </code>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              <code style={{ color: '#94a3b8' }}>{formatParamValue(change.oldValue)}</code>
              <span style={{ color: '#38bdf8' }}>→</span>
              <code style={{ color: '#fef08a', fontWeight: 700 }}>
                {formatParamValue(change.newValue)}
                {change.unit ? ` ${change.unit}` : ''}
              </code>
              {change.convertedFromUnit ? (
                <span style={{ fontSize: 10.5, color: '#38bdf8' }}>
                  （已由 {change.convertedFromUnit} 自动换算为米制）
                </span>
              ) : null}
            </div>
            {change.cadBasisText ? (
              <span style={{ fontSize: 11, color: '#7dd3fc' }}>
                CAD 尺寸依据：{change.cadBasisText}
              </span>
            ) : null}
            {!change.valid && change.validationMessage ? (
              <span style={{ color: '#fca5a5' }}>校验提示：{change.validationMessage}</span>
            ) : null}
          </div>
        ))}
      </div>

      {card.warnings.length > 0 ? (
        <div className={styles.warningBox}>
          {card.warnings.map((w, idx) => (
            <span key={idx}>• {w}</span>
          ))}
        </div>
      ) : null}

      <div className={styles.cardActions}>
        <span style={{ fontSize: 11, color: '#94a3b8' }}>
          {card.confirmToken
            ? '已在下方附带 L2 二次确认卡片，点击确认即可应用（支持 Ctrl+Z 一步撤销）'
            : '米制契约校验通过后方可提交 L2 确认执行'}
        </span>
        <button
          className={styles.primaryBtn}
          disabled={!canExecute || !card.valid || card.changes.length === 0}
          onClick={() => void issueConfirmationForParametricPreview(card, sceneSessionId)}
          type="button"
        >
          {card.confirmToken ? '重新生成确认单' : '申请参数修改确认单'}
        </button>
      </div>
    </section>
  );
}

export function WorkbenchAuthoringPreviewCard({
  card,
}: {
  card: WorkbenchAuthoringPreviewCardPayload;
}) {
  const licenseStatus = useAgentLicenseLiteStore((s) => s.licenseStatus);
  const issueConfirmationForPreviewCard = useEditorAgentStore(
    (s) => s.issueConfirmationForPreviewCard,
  );
  const canExecute =
    hasEditorAgentFeature(licenseStatus, 'agent.tools.write') &&
    hasEditorAgentFeature(licenseStatus, 'agent.parametric');

  return (
    <section className={styles.card} data-agent-card="workbench_authoring_preview">
      <div className={styles.cardHeader}>
        <div>
          <div className={styles.cardTitle}>{card.title}</div>
          <div style={{ fontSize: 11, color: '#94a3b8', marginTop: 2 }}>
            工作台工程：{card.projectName} · 识别部件组：{card.recognizedParts.length} 类
          </div>
        </div>
        <span
          className={`${styles.cardTag} ${
            card.valid ? styles.cardTagSuccess : styles.cardTagDanger
          }`}
        >
          {card.valid ? 'validateProject 通过' : '规则校验未通过'}
        </span>
      </div>

      <div className={styles.cardSummary}>{card.summary}</div>

      <div className={styles.metricGrid}>
        <div className={styles.metricCell}>
          <span className={styles.metricLabel}>几何部件分类</span>
          <span className={styles.metricValue}>{card.recognizedParts.length} 类</span>
        </div>
        <div className={styles.metricCell}>
          <span className={styles.metricLabel}>起草米制参数</span>
          <span className={styles.metricValue}>{card.draftParameters.length} 项</span>
        </div>
        <div className={styles.metricCell}>
          <span className={styles.metricLabel}>起草几何规则</span>
          <span className={styles.metricValue}>{card.draftRules.length} 条</span>
        </div>
      </div>

      {card.draftParameters.length > 0 ? (
        <div className={styles.itemList}>
          {card.draftParameters.map((p) => (
            <div key={p.key} className={styles.itemRow}>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6 }}>
                <strong style={{ color: '#e0f2fe' }}>{p.label}</strong>
                <code style={{ color: '#7dd3fc', fontSize: 10.5 }}>
                  {p.key} ({p.type}
                  {p.unit ? `, ${p.unit}` : ''})
                </code>
              </div>
              <span style={{ color: '#94a3b8' }}>
                默认值：{String(p.defaultValue)}
                {p.min !== undefined && p.max !== undefined ? ` · 约束范围 [${p.min}, ${p.max}]` : ''}
              </span>
            </div>
          ))}
        </div>
      ) : null}

      {card.draftRules.length > 0 ? (
        <div className={styles.itemList}>
          {card.draftRules.map((r) => (
            <div key={r.id} className={styles.itemRow}>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6 }}>
                <strong style={{ color: '#fef08a' }}>
                  [{r.ruleType.toUpperCase()} · {r.axis.toUpperCase()}轴] {r.label}
                </strong>
                <code style={{ color: '#93c5fd', fontSize: 10.5 }}>
                  {r.targetNodeNames.join(', ')}
                </code>
              </div>
              <code style={{ color: '#cbd5e1', fontSize: 11 }}>{r.expressionSummary}</code>
            </div>
          ))}
        </div>
      ) : null}

      {card.validationIssues.length > 0 ? (
        <div className={styles.warningBox}>
          {card.validationIssues.map((issue, idx) => (
            <span key={idx}>• {issue}</span>
          ))}
        </div>
      ) : null}

      <div className={styles.cardActions}>
        <span style={{ fontSize: 11, color: '#94a3b8' }}>
          {card.confirmToken
            ? '已在下方附带 L2 二次确认卡片，确认后单步写入工作台（支持 Ctrl+Z 撤销）'
            : '确认后单步写入工作台工程，按 Ctrl+Z 可撤销'}
        </span>
        <button
          className={styles.primaryBtn}
          disabled={!canExecute || !card.valid}
          onClick={() => void issueConfirmationForPreviewCard(card, null)}
          type="button"
        >
          {card.confirmToken ? '重新生成确认单' : '申请写入工作台确认单'}
        </button>
      </div>
    </section>
  );
}

export function SpatialAnomalyReportCard({
  card,
}: {
  card: SpatialAnomalyReportCardPayload;
}) {
  return (
    <section className={styles.card} data-agent-card="spatial_anomaly_report">
      <div className={styles.cardHeader}>
        <div className={styles.cardTitle}>{card.title}</div>
        <span className={styles.cardTag}>三维空间几何体检</span>
      </div>

      <div className={styles.cardSummary}>{card.summary}</div>

      <div className={styles.metricGrid}>
        <div className={styles.metricCell}>
          <span className={styles.metricLabel}>审计实体 / 地面Y</span>
          <span className={styles.metricValue}>
            {card.metrics.auditedCount} / {card.metrics.groundYMeters.toFixed(2)}m
          </span>
        </div>
        <div className={styles.metricCell}>
          <span className={styles.metricLabel}>浮空悬置设备</span>
          <span className={styles.metricValue}>{card.metrics.floatingCount}</span>
        </div>
        <div className={styles.metricCell}>
          <span className={styles.metricLabel}>原位重叠幽灵</span>
          <span className={styles.metricValue}>{card.metrics.duplicateGhostCount}</span>
        </div>
        <div className={styles.metricCell}>
          <span className={styles.metricLabel}>AGV 通道穿模</span>
          <span className={styles.metricValue}>{card.metrics.aisleCollisionCount}</span>
        </div>
      </div>

      {card.anomalies.length > 0 ? (
        <div className={styles.itemList}>
          {card.anomalies.map((item) => {
            const sev = SEVERITY_LABELS[item.severity] ?? SEVERITY_LABELS.info;
            return (
              <div key={item.id} className={styles.itemRow}>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6 }}>
                  <strong style={{ color: '#e2e8f0' }}>{item.label}</strong>
                  <div style={{ display: 'flex', gap: 5, alignItems: 'center' }}>
                    <code style={{ fontSize: 10.5, color: '#7dd3fc' }}>{item.metricText}</code>
                    <span className={`${styles.cardTag} ${sev.className}`}>{sev.text}</span>
                  </div>
                </div>
                <span style={{ color: '#cbd5e1' }}>{item.detail}</span>
                {item.entityIds.length > 0 ? (
                  <div>
                    <button
                      className={styles.iconBtn}
                      onClick={() => focusEntitiesInScene(item.entityIds)}
                      type="button"
                    >
                      定位选中 ({item.entityIds.length})
                    </button>
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      ) : null}

      <SafeActionList actions={card.inEditorActions} />
    </section>
  );
}

export function LayoutArrayPreviewCard({ card }: { card: LayoutArrayPreviewCardPayload }) {
  const licenseStatus = useAgentLicenseLiteStore((s) => s.licenseStatus);
  const sceneSessionId = useEditorStore((s) => s.sceneSessionId);
  const issueConfirmationForPreviewCard = useEditorAgentStore(
    (s) => s.issueConfirmationForPreviewCard,
  );
  const canExecute =
    hasEditorAgentFeature(licenseStatus, 'agent.tools.write') &&
    hasEditorAgentFeature(licenseStatus, 'agent.layout.array');

  return (
    <section className={styles.card} data-agent-card="layout_array_preview">
      <div className={styles.cardHeader}>
        <div className={styles.cardTitle}>{card.title}</div>
        <span className={styles.cardTag}>L1 空间阵列预览</span>
      </div>

      <div className={styles.cardSummary}>{card.summary}</div>

      <div className={styles.metricGrid}>
        <div className={styles.metricCell}>
          <span className={styles.metricLabel}>源实体数</span>
          <span className={styles.metricValue}>{card.metrics.sourceCount}</span>
        </div>
        <div className={styles.metricCell}>
          <span className={styles.metricLabel}>新增阵列实体</span>
          <span className={styles.metricValue}>{card.metrics.createdCount}</span>
        </div>
        <div className={styles.metricCell}>
          <span className={styles.metricLabel}>位姿/层级更新</span>
          <span className={styles.metricValue}>{card.metrics.updatedCount}</span>
        </div>
        {card.metrics.columns && card.metrics.rows ? (
          <div className={styles.metricCell}>
            <span className={styles.metricLabel}>行列矩阵</span>
            <span className={styles.metricValue}>
              {card.metrics.columns} 列 × {card.metrics.rows} 排
            </span>
          </div>
        ) : null}
        {card.metrics.stepXMeters !== undefined && card.metrics.stepZMeters !== undefined ? (
          <div className={styles.metricCell}>
            <span className={styles.metricLabel}>中心步距 (m)</span>
            <span className={styles.metricValue}>
              {card.metrics.stepXMeters}m / {card.metrics.stepZMeters}m
            </span>
          </div>
        ) : null}
      </div>

      {card.sampleAssetCodes.length > 0 ? (
        <div className={styles.itemRow}>
          <strong style={{ color: '#bae6fd' }}>自动递增唯一资产编码预览</strong>
          <code style={{ color: '#6ee7b7', fontSize: 11 }}>
            {card.sampleAssetCodes.join(' · ')}
          </code>
        </div>
      ) : null}

      {card.itemSummaries.length > 0 ? (
        <div className={styles.itemList}>
          {card.itemSummaries.map((s, idx) => (
            <div key={idx} className={styles.itemRow}>
              <strong style={{ color: '#e0f2fe' }}>{s.label}</strong>
              <span style={{ color: '#cbd5e1' }}>{s.detail}</span>
            </div>
          ))}
        </div>
      ) : null}

      {card.warnings.length > 0 ? (
        <div className={styles.warningBox}>
          {card.warnings.map((w, idx) => (
            <span key={idx}>• {w}</span>
          ))}
        </div>
      ) : null}

      <div className={styles.cardActions}>
        <span style={{ fontSize: 11, color: '#94a3b8' }}>
          {card.confirmToken
            ? '已在下方附带 L2 二次确认卡片（已绑定 ThinInstance 渲染源并校验编码唯一性）'
            : '已自动绑定 ThinInstance 渲染源并校验全场编码唯一性'}
        </span>
        <button
          className={styles.primaryBtn}
          disabled={!canExecute || !card.valid}
          onClick={() => void issueConfirmationForPreviewCard(card, sceneSessionId)}
          type="button"
        >
          {card.confirmToken ? '重新生成确认单' : '申请空间布局确认单'}
        </button>
      </div>
    </section>
  );
}

export function TwinWiringPreviewCard({ card }: { card: TwinWiringPreviewCardPayload }) {
  const licenseStatus = useAgentLicenseLiteStore((s) => s.licenseStatus);
  const sceneSessionId = useEditorStore((s) => s.sceneSessionId);
  const issueConfirmationForPreviewCard = useEditorAgentStore(
    (s) => s.issueConfirmationForPreviewCard,
  );
  const canExecute =
    hasEditorAgentFeature(licenseStatus, 'agent.tools.write') &&
    hasEditorAgentFeature(licenseStatus, 'agent.twin.wiring');

  return (
    <section className={styles.card} data-agent-card="twin_wiring_preview">
      <div className={styles.cardHeader}>
        <div className={styles.cardTitle}>{card.title}</div>
        <span className={styles.cardTag}>L1 产线遥测与大屏装配</span>
      </div>

      <div className={styles.cardSummary}>{card.summary}</div>

      <div className={styles.metricGrid}>
        <div className={styles.metricCell}>
          <span className={styles.metricLabel}>专用仿真设备</span>
          <span className={styles.metricValue}>{card.metrics.specializedDevices} 台</span>
        </div>
        <div className={styles.metricCell}>
          <span className={styles.metricLabel}>补齐复合子部件</span>
          <span className={styles.metricValue}>{card.metrics.compositePartsAdded}</span>
        </div>
        <div className={styles.metricCell}>
          <span className={styles.metricLabel}>巷道号空间配对</span>
          <span className={styles.metricValue}>{card.metrics.aislePairsMatched}</span>
        </div>
        <div className={styles.metricCell}>
          <span className={styles.metricLabel}>遥测驱动挂载</span>
          <span className={styles.metricValue}>{card.metrics.telemetryBindingsAdded}</span>
        </div>
        <div className={styles.metricCell}>
          <span className={styles.metricLabel}>离线大屏点击绑定</span>
          <span className={styles.metricValue}>{card.metrics.screenClicksBound}</span>
        </div>
        <div className={styles.metricCell}>
          <span className={styles.metricLabel}>告警 / 跟随看板</span>
          <span className={styles.metricValue}>{card.metrics.alarmAndEffectsAdded}</span>
        </div>
      </div>

      {card.actionsSummary.length > 0 ? (
        <div className={styles.itemList}>
          {card.actionsSummary.map((act, idx) => (
            <div key={idx} className={styles.itemRow}>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6 }}>
                <strong style={{ color: '#e0f2fe' }}>
                  [{act.category}] {act.targetLabel}
                </strong>
                {act.entityIds && act.entityIds.length > 0 ? (
                  <button
                    className={styles.iconBtn}
                    onClick={() => focusEntitiesInScene(act.entityIds!)}
                    type="button"
                  >
                    定位 ({act.entityIds.length})
                  </button>
                ) : null}
              </div>
              <span style={{ color: '#cbd5e1' }}>{act.detail}</span>
            </div>
          ))}
        </div>
      ) : null}

      {card.warnings.length > 0 ? (
        <div className={styles.warningBox}>
          {card.warnings.map((w, idx) => (
            <span key={idx}>• {w}</span>
          ))}
        </div>
      ) : null}

      <div className={styles.cardActions}>
        <span style={{ fontSize: 11, color: '#94a3b8' }}>
          {card.confirmToken
            ? '已在下方附带 L2 二次确认卡片（保留中台雪花 Long ID 字符串，支持 Ctrl+Z 撤销）'
            : '严格保留中台雪花 Long ID 字符串，按 Ctrl+Z 可一步撤销'}
        </span>
        <button
          className={styles.primaryBtn}
          disabled={!canExecute || !card.valid}
          onClick={() => void issueConfirmationForPreviewCard(card, sceneSessionId)}
          type="button"
        >
          {card.confirmToken ? '重新生成确认单' : '申请产线装配确认单'}
        </button>
      </div>
    </section>
  );
}

export function CinematicsPatrolPreviewCard({
  card,
}: {
  card: CinematicsPatrolPreviewCardPayload;
}) {
  const licenseStatus = useAgentLicenseLiteStore((s) => s.licenseStatus);
  const sceneSessionId = useEditorStore((s) => s.sceneSessionId);
  const issueConfirmationForPreviewCard = useEditorAgentStore(
    (s) => s.issueConfirmationForPreviewCard,
  );
  const canExecute =
    hasEditorAgentFeature(licenseStatus, 'agent.tools.write') &&
    hasEditorAgentFeature(licenseStatus, 'agent.cinematics.patrol');

  const handleTestPlay = () => {
    getSceneViewportDiagnosticBridge()?.startPatrolPreview?.(card.routeEntityId ?? null);
  };

  return (
    <section className={styles.card} data-agent-card="cinematics_patrol_preview">
      <div className={styles.cardHeader}>
        <div className={styles.cardTitle}>{card.title}</div>
        <span className={styles.cardTag}>L1 镜头巡检与漫游</span>
      </div>

      <div className={styles.cardSummary}>{card.summary}</div>

      <div className={styles.metricGrid}>
        <div className={styles.metricCell}>
          <span className={styles.metricLabel}>黄金区域视角</span>
          <span className={styles.metricValue}>{card.metrics.regionViewsCount} 个</span>
        </div>
        <div className={styles.metricCell}>
          <span className={styles.metricLabel}>自动巡检航点</span>
          <span className={styles.metricValue}>{card.metrics.patrolWaypointsCount} 站</span>
        </div>
        <div className={styles.metricCell}>
          <span className={styles.metricLabel}>预计单圈时长</span>
          <span className={styles.metricValue}>{card.metrics.estimatedPatrolDurationSec} 秒</span>
        </div>
        <div className={styles.metricCell}>
          <span className={styles.metricLabel}>漫游安全出生点</span>
          <span className={styles.metricValue}>
            {card.metrics.roamSpawnStatus === 'created'
              ? '自动新建'
              : card.metrics.roamSpawnStatus === 'relocated'
                ? '碰撞脱困移位'
                : '安全无遮挡'}
          </span>
        </div>
      </div>

      {card.waypointsPreview.length > 0 ? (
        <div className={styles.itemList}>
          {card.waypointsPreview.map((wp) => (
            <div
              key={wp.index}
              className={styles.itemRow}
              style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}
            >
              <div>
                <strong style={{ color: '#e0f2fe' }}>
                  #{wp.index} {wp.label}
                </strong>
                <div style={{ fontSize: 11, color: '#94a3b8' }}>观察点：{wp.targetText}</div>
              </div>
              <code style={{ color: '#7dd3fc', fontSize: 11 }}>驻留 {wp.dwellSeconds}s</code>
            </div>
          ))}
        </div>
      ) : null}

      <div className={styles.cardActions}>
        <button className={styles.secondaryBtn} onClick={handleTestPlay} type="button">
          试播现有巡检路线
        </button>
        <button
          className={styles.primaryBtn}
          disabled={!canExecute || !card.valid}
          onClick={() => void issueConfirmationForPreviewCard(card, sceneSessionId)}
          type="button"
        >
          {card.confirmToken ? '重新生成确认单' : '申请布设视角与巡检确认单'}
        </button>
      </div>
    </section>
  );
}

export function PublishReadinessReportCard({
  card,
}: {
  card: PublishReadinessReportCardPayload;
}) {
  return (
    <section className={styles.card} data-agent-card="publish_readiness_report">
      <div className={styles.cardHeader}>
        <div className={styles.cardTitle}>{card.title}</div>
        <span
          className={`${styles.cardTag} ${
            card.readyToPublish ? styles.cardTagSuccess : styles.cardTagDanger
          }`}
        >
          {card.readyToPublish ? '绿灯就绪 · 可发布' : `存在 ${card.metrics.blockerCount} 项阻断`}
        </span>
      </div>

      <div className={styles.cardSummary}>{card.summary}</div>

      <div className={styles.metricGrid}>
        <div className={styles.metricCell}>
          <span className={styles.metricLabel}>阻断 / 预警 / 通过</span>
          <span className={styles.metricValue}>
            {card.metrics.blockerCount} / {card.metrics.warningCount} / {card.metrics.passedCount}
          </span>
        </div>
        <div className={styles.metricCell}>
          <span className={styles.metricLabel}>烘焙动静错标</span>
          <span className={styles.metricValue}>{card.metrics.misclassifiedMobilityCount}</span>
        </div>
        <div className={styles.metricCell}>
          <span className={styles.metricLabel}>空缺/重复编码</span>
          <span className={styles.metricValue}>{card.metrics.duplicateOrEmptyAssetCodes}</span>
        </div>
        <div className={styles.metricCell}>
          <span className={styles.metricLabel}>断链资源路径</span>
          <span className={styles.metricValue}>{card.metrics.brokenResourceLinks}</span>
        </div>
      </div>

      <div className={styles.itemList}>
        {card.checks.map((chk) => (
          <div key={chk.id} className={styles.itemRow}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6 }}>
              <strong style={{ color: '#e2e8f0' }}>{chk.title}</strong>
              <span
                className={`${styles.cardTag} ${
                  chk.status === 'blocker'
                    ? styles.cardTagDanger
                    : chk.status === 'warn'
                      ? styles.cardTagWarning
                      : styles.cardTagSuccess
                }`}
              >
                {chk.status === 'blocker' ? '阻断项' : chk.status === 'warn' ? '建议复核' : '合规通过'}
              </span>
            </div>
            <span style={{ color: '#cbd5e1' }}>{chk.detail}</span>
            {chk.entityIds && chk.entityIds.length > 0 ? (
              <div>
                <button
                  className={styles.iconBtn}
                  onClick={() => focusEntitiesInScene(chk.entityIds!)}
                  type="button"
                >
                  定位实体 ({chk.entityIds.length})
                </button>
              </div>
            ) : null}
          </div>
        ))}
      </div>

      <SafeActionList actions={card.inEditorActions} />

      <div className={styles.cardActions}>
        <span style={{ fontSize: 11, color: '#94a3b8' }}>
          L3 红线保障：智能体绝不代点生产发布，请人工核验后在向导中提交
        </span>
        <div style={{ display: 'flex', gap: 6 }}>
          <button
            className={styles.secondaryBtn}
            onClick={() => openAgentHostDialog('deployment-export')}
            type="button"
          >
            打开工程导出
          </button>
          <button
            className={styles.primaryBtn}
            onClick={() => openAgentHostDialog('digital-twin-publish')}
            type="button"
          >
            打开数字孪生发布向导
          </button>
        </div>
      </div>
    </section>
  );
}

export function ViewportVisionReportCard({ card }: { card: ViewportVisionReportCardPayload }) {
  return (
    <section className={styles.card} data-agent-card="viewport_vision_report">
      <div className={styles.cardHeader}>
        <div className={styles.cardTitle}>{card.title}</div>
        <span className={styles.cardTag}>
          {card.analysisSource === 'multimodal_vlm' ? '视口快照 + 几何联合诊断' : '场景拓扑视觉特征诊断'}
        </span>
      </div>

      {card.screenshotDataUrl ? (
        <div
          style={{
            borderRadius: 6,
            overflow: 'hidden',
            border: '1px solid rgb(148 179 219 / 22%)',
            background: '#05080f',
            maxHeight: 180,
            display: 'flex',
            justifyContent: 'center',
          }}
        >
          <img
            alt="3D 视口采样快照"
            src={card.screenshotDataUrl}
            style={{ maxWidth: '100%', maxHeight: 180, objectFit: 'contain' }}
          />
        </div>
      ) : null}

      <div className={styles.cardSummary}>{card.summary}</div>

      <div className={styles.metricGrid}>
        <div className={styles.metricCell}>
          <span className={styles.metricLabel}>相机视角 / 选中</span>
          <span className={styles.metricValue}>
            {card.viewportMeta.cameraOrientation ?? 'orbit'} / {card.viewportMeta.selectedCount}
          </span>
        </div>
        {card.viewportMeta.width && card.viewportMeta.height ? (
          <div className={styles.metricCell}>
            <span className={styles.metricLabel}>采样分辨率</span>
            <span className={styles.metricValue}>
              {card.viewportMeta.width}×{card.viewportMeta.height}
            </span>
          </div>
        ) : null}
        {card.viewportMeta.fps != null ? (
          <div className={styles.metricCell}>
            <span className={styles.metricLabel}>实时 FPS / DC</span>
            <span className={styles.metricValue}>
              {Math.round(card.viewportMeta.fps)} / {card.viewportMeta.drawCalls ?? '—'}
            </span>
          </div>
        ) : null}
      </div>

      {card.findings.length > 0 ? (
        <div className={styles.itemList}>
          {card.findings.map((f) => (
            <FindingRow key={f.id} item={f} />
          ))}
        </div>
      ) : null}

      {card.recommendations.length > 0 ? (
        <div className={styles.itemRow}>
          {card.recommendations.map((rec, idx) => (
            <span key={idx} style={{ color: '#cbd5e1' }}>
              • {rec}
            </span>
          ))}
        </div>
      ) : null}
    </section>
  );
}

export function ActionConfirmationCard({ card }: { card: ActionConfirmationCardPayload }) {
  const localState = useEditorAgentStore((s) => s.confirmationStates[card.confirmationId]);
  const localError = useEditorAgentStore((s) => s.confirmationErrors[card.confirmationId]);
  const confirmAndExecute = useEditorAgentStore((s) => s.confirmAndExecute);
  const cancelConfirmationCard = useEditorAgentStore((s) => s.cancelConfirmationCard);

  const [nowMs, setNowMs] = useState(() => Date.now());
  const remainingSec = computeRemainingSeconds(card.expiresAt, nowMs);
  const effectiveStatus =
    localState ??
    (card.status === 'PENDING' && remainingSec !== null && remainingSec <= 0
      ? 'EXPIRED'
      : card.status);

  useEffect(() => {
    if (effectiveStatus !== 'PENDING' || !card.expiresAt) return undefined;
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [card.expiresAt, effectiveStatus]);

  return (
    <section
      className={`${styles.card} ${styles.cardConfirm}`}
      data-agent-card="action_confirmation"
      data-confirm-status={effectiveStatus}
    >
      <div className={styles.cardHeader}>
        <div className={styles.cardTitle}>{card.title}</div>
        <span className={`${styles.cardTag} ${styles.cardTagWarning}`}>L2 受控操作确认</span>
      </div>

      <div className={styles.cardSummary}>{card.summary}</div>

      {card.previewItems.length > 0 ? (
        <div className={styles.itemList}>
          {card.previewItems.map((item, idx) => (
            <div
              key={idx}
              className={styles.itemRow}
              style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 8 }}
            >
              <span style={{ color: '#94a3b8' }}>{item.label}</span>
              <strong style={{ color: '#f8fafc', textAlign: 'right' }}>{item.value}</strong>
            </div>
          ))}
        </div>
      ) : null}

      <div className={styles.undoBanner}>
        <span>撤销保障：{card.undoHint || '执行后记入 CommandHistory，可按 Ctrl+Z 单步完整撤销。'}</span>
      </div>

      {localError ? (
        <div className={styles.warningBox} role="alert">
          {localError}
        </div>
      ) : null}

      {effectiveStatus === 'PENDING' || effectiveStatus === 'EXECUTING' ? (
        <div className={styles.cardActions}>
          <div style={{ display: 'flex', gap: 8 }}>
            <button
              className={`${styles.primaryBtn} ${styles.confirmBtn}`}
              disabled={effectiveStatus === 'EXECUTING' || !card.confirmToken}
              onClick={() => void confirmAndExecute(card)}
              type="button"
            >
              {effectiveStatus === 'EXECUTING' ? '正在核销并执行…' : '确认执行'}
            </button>
            <button
              className={styles.secondaryBtn}
              disabled={effectiveStatus === 'EXECUTING'}
              onClick={() => void cancelConfirmationCard(card)}
              type="button"
            >
              取消
            </button>
          </div>
          {remainingSec !== null ? (
            <span style={{ fontSize: 11, color: '#fde68a' }}>
              有效期：{formatCountdownText(remainingSec)}
            </span>
          ) : null}
        </div>
      ) : (
        <div
          style={{
            fontSize: 12,
            fontWeight: 600,
            color:
              effectiveStatus === 'CONFIRMED'
                ? '#6ee7b7'
                : effectiveStatus === 'CANCELLED'
                  ? '#94a3b8'
                  : '#fca5a5',
          }}
        >
          {effectiveStatus === 'CONFIRMED'
            ? '已确认并通过一次性 confirmToken 执行完毕'
            : effectiveStatus === 'CANCELLED'
              ? '已取消本次受控写操作'
              : effectiveStatus === 'EXPIRED'
                ? '确认单已超过有效期自动失效，请重新生成预览方案'
                : '本次受控写操作未完成'}
        </div>
      )}
    </section>
  );
}

export function ExecutionResultCard({ card }: { card: ExecutionResultCardPayload }) {
  const editorCanUndo = useEditorStore(
    (s) => s.history.undoStack.length > 0 && s.runtimeMode !== 'preview',
  );
  const sceneEntities = useEditorStore((s) => s.scene.entities);
  const editorUndo = useEditorStore((s) => s.undo);
  const [, setWbTick] = useState(0);
  useEffect(() => subscribeParametricWorkbenchSession(() => setWbTick((v) => v + 1)), []);

  const wbHook = getRegisteredParametricWorkbenchSessionHook();
  const isWorkbenchExecution =
    card.toolName === 'apply_workbench_authoring_plan' ||
    Boolean(
      wbHook?.getProject() &&
        card.toolName === 'apply_parametric_adjustments' &&
        !(card.affectedEntityIds ?? []).some((id) => Boolean(sceneEntities[id])),
    );
  const canUndo = isWorkbenchExecution
    ? Boolean(wbHook && (wbHook.canUndo ? wbHook.canUndo() : true))
    : editorCanUndo;
  const handleUndo = () => {
    if (isWorkbenchExecution) {
      wbHook?.undo?.();
    } else {
      editorUndo();
    }
  };

  return (
    <section
      className={`${styles.card} ${card.ok ? styles.cardResultOk : styles.cardResultFail}`}
      data-agent-card="execution_result"
    >
      <div className={styles.cardHeader}>
        <div className={styles.cardTitle}>{card.title}</div>
        <span
          className={`${styles.cardTag} ${
            card.ok ? styles.cardTagSuccess : styles.cardTagDanger
          }`}
        >
          {card.ok ? '已写入场景' : '执行未完成'}
        </span>
      </div>

      <div className={styles.cardSummary}>{card.summary}</div>

      {card.metrics && card.metrics.length > 0 ? (
        <div className={styles.metricGrid}>
          {card.metrics.map((m, idx) => (
            <div key={idx} className={styles.metricCell}>
              <span className={styles.metricLabel}>{m.label}</span>
              <span className={styles.metricValue}>{m.value}</span>
            </div>
          ))}
        </div>
      ) : null}

      {card.undoAvailable ? (
        <div className={styles.undoBanner}>
          <span>{card.undoHint || '已记入编辑器命令栈，支持 Ctrl+Z 单步完整撤销 / Ctrl+Y 重做。'}</span>
          <button
            className={styles.iconBtn}
            disabled={!canUndo}
            onClick={handleUndo}
            title="立即执行单步撤销 (Ctrl+Z)"
            type="button"
          >
            撤销 (Ctrl+Z)
          </button>
        </div>
      ) : null}

      {card.affectedEntityIds && card.affectedEntityIds.length > 0 ? (
        <div className={styles.cardActions}>
          <span style={{ fontSize: 11, color: '#94a3b8' }}>
            共变更 {card.affectedEntityIds.length} 个场景对象
          </span>
          <button
            className={styles.secondaryBtn}
            onClick={() => focusEntitiesInScene(card.affectedEntityIds!)}
            type="button"
          >
            在视口选中并聚焦
          </button>
        </div>
      ) : null}
    </section>
  );
}

export function CadAlignmentPreviewCard({
  card,
}: {
  card: CadAlignmentPreviewCardPayload;
}) {
  const licenseStatus = useAgentLicenseLiteStore((s) => s.licenseStatus);
  const sceneSessionId = useEditorStore((s) => s.sceneSessionId);
  const issueConfirmationForCadAlignment = useEditorAgentStore(
    (s) => s.issueConfirmationForCadAlignment,
  );
  const updateCadAlignmentCardInMessages = useEditorAgentStore(
    (s) => s.updateCadAlignmentCardInMessages,
  );
  const canExecute =
    hasEditorAgentFeature(licenseStatus, 'agent.tools.write') &&
    hasEditorAgentFeature(licenseStatus, 'agent.cad.build');

  const [showTune, setShowTune] = useState(false);
  const [isRecalculating, setRecalculating] = useState(false);
  const [mode, setMode] = useState<CadAlignmentMode>(card.mode);
  const [anchor, setAnchor] = useState<CadAlignmentAnchor>(card.anchor);
  const [alignGround, setAlignGround] = useState(card.options.alignGround);
  const [autoMatchOrientation, setAutoMatchOrientation] = useState(
    card.options.autoMatchOrientation,
  );
  const [rotationOffsetDeg, setRotationOffsetDeg] = useState(card.options.rotationOffsetDeg);
  const [elevationOffset, setElevationOffset] = useState(card.options.elevationOffsetMeters);
  const [fitParametric, setFitParametric] = useState(card.options.fitParametricOnAlign);
  const [allowScale, setAllowScale] = useState(card.options.applyScaleToMatchCad);
  const [maxSnapDistance, setMaxSnapDistance] = useState(card.options.maxSnapDistanceMeters);

  const handleRecalculate = async () => {
    setRecalculating(true);
    try {
      const mod = await import('../../toolRegistry');
      const updated = await mod.recalculateCadAlignmentPreviewForCard({
        previewId: card.previewId,
        cadEntityId: card.cadEntityId,
        mode,
        anchor,
        alignGround,
        autoMatchOrientation,
        rotationOffsetDeg,
        elevationOffsetMeters: elevationOffset,
        fitParametricOnAlign: fitParametric,
        applyScaleToMatchCad: allowScale,
        maxSnapDistanceMeters: maxSnapDistance,
        targetZoneName: card.options.targetZoneName,
      });
      if (updated) {
        updateCadAlignmentCardInMessages(card.previewId, updated);
      }
    } finally {
      setRecalculating(false);
    }
  };

  return (
    <section className={styles.card} data-agent-card="cad_alignment_preview">
      <div className={styles.cardHeader}>
        <div>
          <div className={styles.cardTitle}>{card.title}</div>
          <div style={{ fontSize: 11, color: '#94a3b8', marginTop: 2 }}>
            参考图纸：{card.drawingName} · 锚点：{card.anchor} · 标高偏移：
            {card.options.elevationOffsetMeters >= 0 ? '+' : ''}
            {card.options.elevationOffsetMeters}m
          </div>
        </div>
        <span className={styles.cardTag}>L1 模型对齐 CAD</span>
      </div>

      <div className={styles.cardSummary}>{card.summary}</div>

      <div className={styles.metricGrid}>
        <div className={styles.metricCell}>
          <span className={styles.metricLabel}>待对齐实体</span>
          <span className={styles.metricValue}>{card.metrics.alignedCount} 个</span>
        </div>
        <div className={styles.metricCell}>
          <span className={styles.metricLabel}>平均位移</span>
          <span className={styles.metricValue}>{card.metrics.avgShiftMeters.toFixed(2)} m</span>
        </div>
        <div className={styles.metricCell}>
          <span className={styles.metricLabel}>联动拟合参数</span>
          <span className={styles.metricValue}>{card.metrics.parametricAdjustedCount} 台</span>
        </div>
        <div className={styles.metricCell}>
          <span className={styles.metricLabel}>尺寸差异提示</span>
          <span className={styles.metricValue}>{card.metrics.scaleMismatchCount} 台</span>
        </div>
      </div>

      <div className={styles.itemRow}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <strong style={{ color: '#bae6fd' }}>对齐模式、90° 朝向偏置与尺寸策略微调</strong>
          <button
            className={styles.iconBtn}
            onClick={() => setShowTune((v) => !v)}
            type="button"
          >
            {showTune ? '收起微调' : '展开参数微调'}
          </button>
        </div>
        {showTune ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 6, fontSize: 11 }}>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                <span>对齐模式</span>
                <select
                  style={{ background: '#090e17', color: '#e0f2fe', colorScheme: 'dark', border: '1px solid #334155', borderRadius: 4, padding: '2px 4px' }}
                  value={mode}
                  onChange={(e) => setMode(e.target.value as CadAlignmentMode)}
                >
                  <option value="snap_models_to_cad_features">设备一对一吸附 CAD 轮廓</option>
                  <option value="align_building_to_cad">主体外框对齐 CAD 边界</option>
                  <option value="align_to_cad_zone">按 CAD 功能分区对齐</option>
                  <option value="align_cad_to_model">反向：CAD 图纸对齐主模型</option>
                </select>
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                <span>额外朝向偏置 (度)</span>
                <select
                  style={{ background: '#090e17', color: '#e0f2fe', colorScheme: 'dark', border: '1px solid #334155', borderRadius: 4, padding: '2px 4px' }}
                  value={rotationOffsetDeg}
                  onChange={(e) => setRotationOffsetDeg(Number(e.target.value))}
                >
                  <option value={0}>0°（按主轴默认）</option>
                  <option value={90}>+90°</option>
                  <option value={-90}>-90°</option>
                  <option value={180}>180°（掉头反转）</option>
                </select>
              </label>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 6 }}>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                <span>外框锚点</span>
                <select
                  style={{ background: '#090e17', color: '#e0f2fe', colorScheme: 'dark', border: '1px solid #334155', borderRadius: 4, padding: '2px 4px' }}
                  value={anchor}
                  onChange={(e) => setAnchor(e.target.value as CadAlignmentAnchor)}
                >
                  <option value="center">中心 (center)</option>
                  <option value="nw">西北角 (nw)</option>
                  <option value="ne">东北角 (ne)</option>
                  <option value="sw">西南角 (sw)</option>
                  <option value="se">东南角 (se)</option>
                  <option value="north">北边 (north)</option>
                  <option value="south">南边 (south)</option>
                  <option value="west">西边 (west)</option>
                  <option value="east">东边 (east)</option>
                </select>
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                <span>标高偏移 (m)</span>
                <input
                  step="0.1"
                  style={{ background: '#090e17', color: '#f8fafc', border: '1px solid #334155', borderRadius: 4, padding: '2px 4px' }}
                  type="number"
                  value={elevationOffset}
                  onChange={(e) => setElevationOffset(Number(e.target.value) || 0)}
                />
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                <span>吸附半径 (m)</span>
                <input
                  min="1"
                  max="200"
                  step="1"
                  style={{ background: '#090e17', color: '#f8fafc', border: '1px solid #334155', borderRadius: 4, padding: '2px 4px' }}
                  type="number"
                  value={maxSnapDistance}
                  onChange={(e) => setMaxSnapDistance(Number(e.target.value) || 12)}
                />
              </label>
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                <input checked={alignGround} onChange={(e) => setAlignGround(e.target.checked)} type="checkbox" />
                <span>底面自动贴齐 CAD 标高</span>
              </label>
              <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                <input checked={autoMatchOrientation} onChange={(e) => setAutoMatchOrientation(e.target.checked)} type="checkbox" />
                <span>自动匹配长短边朝向</span>
              </label>
              <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                <input checked={fitParametric} onChange={(e) => setFitParametric(e.target.checked)} type="checkbox" />
                <span>优先拟合参数化尺寸</span>
              </label>
              <label style={{ display: 'flex', alignItems: 'center', gap: 4, color: '#fde68a' }}>
                <input checked={allowScale} onChange={(e) => setAllowScale(e.target.checked)} type="checkbox" />
                <span>非参数化模型允许等比缩放贴齐</span>
              </label>
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <button
                className={styles.secondaryBtn}
                disabled={isRecalculating}
                onClick={() => void handleRecalculate()}
                type="button"
              >
                {isRecalculating ? '重算对齐中…' : '刷新对齐预览'}
              </button>
            </div>
          </div>
        ) : null}
      </div>

      {card.items.length > 0 ? (
        <div className={styles.itemList}>
          {card.items.map((item) => (
            <div key={item.entityId} className={styles.itemRow}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                <strong style={{ color: '#e0f2fe' }}>{item.entityName}</strong>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <code style={{ fontSize: 10.5, color: '#7dd3fc' }}>
                    位移 {item.distanceMovedMeters.toFixed(2)}m · 旋转 {item.deltaRotationYDeg >= 0 ? '+' : ''}
                    {item.deltaRotationYDeg.toFixed(0)}°
                  </code>
                  <button
                    className={styles.iconBtn}
                    onClick={() => focusEntitiesInScene([item.entityId])}
                    type="button"
                  >
                    定位
                  </button>
                </div>
              </div>
              <span style={{ color: '#94a3b8' }}>
                目标：{item.matchedFeatureLabel} · 精度：
                {item.boundsSource === 'babylon_world_bounds' ? 'Babylon 实时包围盒' : '变换估算'}
              </span>
              {item.parametricSummary ? (
                <span style={{ color: '#6ee7b7' }}>联动调参：{item.parametricSummary}</span>
              ) : null}
              {item.sizeMismatchWarning ? (
                <span style={{ color: '#fde68a' }}>尺寸提示：{item.sizeMismatchWarning}</span>
              ) : null}
            </div>
          ))}
        </div>
      ) : null}

      {card.warnings.length > 0 ? (
        <div className={styles.warningBox}>
          {card.warnings.map((w, idx) => (
            <span key={idx}>• {w}</span>
          ))}
        </div>
      ) : null}

      <div className={styles.cardActions}>
        <span style={{ fontSize: 11, color: '#94a3b8' }}>
          {card.confirmToken
            ? '已在下方附带 L2 二次确认卡片，点击确认即可执行（支持 Ctrl+Z 一步撤销）'
            : '核对无误后点击生成确认单写入场景'}
        </span>
        <button
          className={styles.primaryBtn}
          disabled={!canExecute || card.items.length === 0}
          onClick={() => void issueConfirmationForCadAlignment(card, sceneSessionId)}
          type="button"
        >
          {card.confirmToken ? '重新生成确认单' : '申请执行对齐确认单'}
        </button>
      </div>
    </section>
  );
}

export function CadEquipmentPlacementPlanCard({
  card,
}: {
  card: CadEquipmentPlacementPlanCardPayload;
}) {
  const licenseStatus = useAgentLicenseLiteStore((s) => s.licenseStatus);
  const sceneSessionId = useEditorStore((s) => s.sceneSessionId);
  const streaming = useEditorAgentStore((s) => s.streaming);
  const runQuickWorkflow = useEditorAgentStore((s) => s.runQuickWorkflow);
  const issueConfirmationForCadEquipmentPlacement = useEditorAgentStore(
    (s) => s.issueConfirmationForCadEquipmentPlacement,
  );
  const updateCadEquipmentPlacementCardInMessages = useEditorAgentStore(
    (s) => s.updateCadEquipmentPlacementCardInMessages,
  );
  const canExecute =
    hasEditorAgentFeature(licenseStatus, 'agent.tools.write') &&
    hasEditorAgentFeature(licenseStatus, 'agent.cad.build');
  const canRunWarehouseAudit =
    hasEditorAgentFeature(licenseStatus, 'agent.chat') &&
    hasEditorAgentFeature(licenseStatus, 'agent.cad.build');
  const canFixHandoffBaffles =
    canRunWarehouseAudit && hasEditorAgentFeature(licenseStatus, 'agent.parametric');

  const searchInputId = useId();
  const [isRecalculating, setRecalculating] = useState(false);
  const [selectedRegionFilterId, setSelectedRegionFilterId] = useState<string | null>(null);
  const [assetSearchQuery, setAssetSearchQuery] = useState('');
  const [activeHighlightKey, setActiveHighlightKey] = useState<string | null>(() =>
    getActiveCadPlacementHighlightKeySnapshot(),
  );
  const recalcSeqRef = useRef(0);

  type GroupOverrideEntry = {
    placementMode: CadEquipmentPlacementMode;
    assetPath: string | null;
    rotationOffsetDeg: number;
    autoFitParameters: boolean;
  };

  const [groupOverrides, setGroupOverrides] = useState<Record<string, GroupOverrideEntry>>(() => {
    const initial: Record<string, GroupOverrideEntry> = {};
    for (const g of card.groups) {
      initial[g.groupKey] = {
        placementMode: g.placementMode,
        assetPath: g.selectedAssetPath,
        rotationOffsetDeg: g.rotationOffsetDeg,
        autoFitParameters: g.autoFitParameters,
      };
    }
    return initial;
  });

  useEffect(() => {
    return subscribeCadPlacementHighlightChange((nextKey) => {
      setActiveHighlightKey(nextKey);
    });
  }, []);

  useEffect(() => {
    setGroupOverrides((prev) => {
      const next: Record<string, GroupOverrideEntry> = { ...prev };
      for (const g of card.groups) {
        next[g.groupKey] = {
          placementMode: g.placementMode,
          assetPath: g.selectedAssetPath,
          rotationOffsetDeg: g.rotationOffsetDeg,
          autoFitParameters: g.autoFitParameters,
        };
      }
      return next;
    });
  }, [card.groups]);

  useEffect(() => {
    setSelectedRegionFilterId((prev) => {
      if (!prev) return null;
      return (card.regions ?? []).some((reg) => reg.regionId === prev) ? prev : null;
    });
  }, [card.regions]);

  const runRecalculate = async (
    nextOverrides: Record<string, GroupOverrideEntry>,
    extra?: {
      regionBoundsOverride?: CadSelectionRegionBoundsMeters | null;
      ignoreActiveRegionSelection?: boolean;
    },
  ) => {
    const seq = ++recalcSeqRef.current;
    setRecalculating(true);
    try {
      const mod = await import('../../toolRegistry');
      const scopeChanged = Boolean(extra && 'regionBoundsOverride' in extra);
      const effectiveRegionBounds = scopeChanged
        ? (extra?.regionBoundsOverride ?? null)
        : (card.options.regionBounds ?? null);
      const updated = await mod.recalculateCadEquipmentPlacementForCard({
        ...(scopeChanged ? {} : { planId: card.planId }),
        cadEntityId: card.cadEntityId,
        elevationOffsetMeters: card.elevationOffsetMeters,
        autoFitParameters: card.options.autoFitParameters,
        skipExistingWithinMeters: card.options.skipExistingWithinMeters,
        zoneNameFilter: card.options.zoneNameFilter,
        layerFilter: card.options.layerFilter,
        ...(!scopeChanged && card.options.categoryFilter?.length
          ? { categoryFilter: card.options.categoryFilter }
          : {}),
        ...(!scopeChanged && card.options.preferredAssetPath
          ? { preferredAssetPath: card.options.preferredAssetPath }
          : {}),
        ...(!scopeChanged && card.options.preferredPlacementMode
          ? { preferredPlacementMode: card.options.preferredPlacementMode }
          : {}),
        ...(!scopeChanged && typeof card.options.preferredRotationOffsetDeg === 'number'
          ? { preferredRotationOffsetDeg: card.options.preferredRotationOffsetDeg }
          : {}),
        regionBounds: effectiveRegionBounds,
        ignoreActiveRegionSelection:
          extra?.ignoreActiveRegionSelection ?? !effectiveRegionBounds,
        groupOverrides: nextOverrides,
      });
      if (updated && seq === recalcSeqRef.current) {
        if (scopeChanged) {
          setSelectedRegionFilterId(null);
          clearActiveCadPlacementRegionHighlight();
        }
        updateCadEquipmentPlacementCardInMessages(card.planId, updated);
      }
    } finally {
      if (seq === recalcSeqRef.current) {
        setRecalculating(false);
      }
    }
  };

  const handleStartRegionSelectionFromCard = () => {
    const editorState = useEditorStore.getState();
    const target = resolveTargetCadEntityForSelection(editorState.scene, card.cadEntityId);
    if (!target) return;
    if (useEditorAgentStore.getState().panelMaximized) {
      useEditorAgentStore.getState().setPanelMaximized(false);
    }
    startCadRegionSelection({
      cadEntityId: target.cadEntityId,
      drawingName: target.drawingName,
      groundYMeters: target.groundYMeters,
      autoLaunchPlacementOnComplete: true,
    });
  };

  const applyGroupOverridePatch = (
    groupKey: string,
    current: GroupOverrideEntry,
    patch: Partial<GroupOverrideEntry>,
  ) => {
    const mergedEntry: GroupOverrideEntry = { ...current, ...patch };
    const nextOverrides: Record<string, GroupOverrideEntry> = {
      ...groupOverrides,
      [groupKey]: mergedEntry,
    };
    setGroupOverrides(nextOverrides);
    void runRecalculate(nextOverrides);
  };

  const regions = card.regions ?? [];
  const trimmedAssetQuery = assetSearchQuery.trim().toLowerCase();
  const visibleGroups = selectedRegionFilterId
    ? card.groups.filter((g) => g.regionId === selectedRegionFilterId)
    : card.groups;

  const totalToCreate = card.counts.totalPlannedModels + card.counts.totalPlannedPlaceholders;

  return (
    <section className={styles.card} data-agent-card="cad_equipment_placement_plan">
      <div className={styles.cardHeader}>
        <div>
          <div className={styles.cardTitle}>{card.title}</div>
          <div style={{ fontSize: 11, color: '#94a3b8', marginTop: 2 }}>
            图纸：{card.drawingName} · 单位：{card.sourceUnitName}（×{card.unitScaleToMeters}）
            {regions.length > 0 ? ` · 共划分 ${regions.length} 个空间区域` : ''}
            {card.options.zoneNameFilter ? ` · 分区筛选：${card.options.zoneNameFilter}` : ''}
            {card.referenceSceneName
              ? ` · 参考样板：${card.referenceSceneName}${card.referenceSceneCalibratedCount ? `（已校准 ${card.referenceSceneCalibratedCount} 台）` : ''}`
              : ''}
          </div>
        </div>
        <span className={styles.cardTag}>
          {isRecalculating ? '同步重算中…' : 'L1 CAD 设备摆放'}
        </span>
      </div>

      <div className={styles.cardSummary}>{card.summary}</div>

      {card.options.regionBounds ? (
        <div
          className={styles.itemRow}
          data-cad-card-region-bounds="true"
          style={{
            background: 'rgba(6, 78, 59, 0.28)',
            border: '1px solid rgba(16, 185, 129, 0.48)',
          }}
        >
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: 6,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              <strong style={{ color: '#a7f3d0', fontSize: 11.5 }}>
                📐 框选 CAD 范围：{formatCadSelectionRegionText(card.options.regionBounds)}
              </strong>
              {card.options.preferredAssetName ? (
                <span className={`${styles.cardTag} ${styles.cardTagSuccess}`}>
                  指定模型：{card.options.preferredAssetName}
                </span>
              ) : card.options.preferredPlacementMode === 'placeholder' ? (
                <span className={`${styles.cardTag} ${styles.cardTagWarning}`}>
                  指定方式：3D 占位体块
                </span>
              ) : null}
            </div>
            <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
              <button
                className={styles.iconBtn}
                data-cad-card-pick-model="true"
                disabled={isRecalculating}
                onClick={() => {
                  const targetBounds = card.options.regionBounds;
                  if (targetBounds) {
                    setSelectedCadRegion(targetBounds);
                  }
                  requestCadRegionPlacement('drawer_button', targetBounds);
                }}
                type="button"
              >
                换选模型
              </button>
              <button
                className={styles.iconBtn}
                onClick={() => triggerFocusCadRegionBounds(card.options.regionBounds!)}
                type="button"
              >
                聚焦选区
              </button>
              <button
                className={styles.iconBtn}
                data-cad-card-reselect-region="true"
                disabled={isRecalculating}
                onClick={handleStartRegionSelectionFromCard}
                type="button"
              >
                重新框选区域
              </button>
              <button
                className={styles.iconBtn}
                data-cad-card-reset-full-drawing="true"
                disabled={isRecalculating}
                onClick={() => {
                  clearCadRegionSelection();
                  void runRecalculate(groupOverrides, {
                    regionBoundsOverride: null,
                    ignoreActiveRegionSelection: true,
                  });
                }}
                type="button"
              >
                切回全图摆放
              </button>
            </div>
          </div>
        </div>
      ) : (
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 6,
            flexWrap: 'wrap',
          }}
        >
          <span style={{ fontSize: 11, color: '#94a3b8' }}>
            当前按整张 CAD 图纸规划；如需仅在局部区域摆放，可直接到图纸上框选：
          </span>
          <button
            className={styles.iconBtn}
            data-cad-card-start-region-select="true"
            disabled={isRecalculating}
            onClick={handleStartRegionSelectionFromCard}
            type="button"
          >
            📐 在 CAD 上框选局部区域
          </button>
        </div>
      )}

      <div className={styles.metricGrid}>
        <div className={styles.metricCell}>
          <span className={styles.metricLabel}>空间区域 / 设备组</span>
          <span className={styles.metricValue}>
            {Math.max(1, regions.length)} 区 / {card.counts.totalGroups} 类
          </span>
        </div>
        <div className={styles.metricCell}>
          <span className={styles.metricLabel}>已选真模 / 跳过</span>
          <span className={styles.metricValue}>
            {card.counts.matchedGroups} / {card.counts.unmatchedGroups}
          </span>
        </div>
        <div className={styles.metricCell}>
          <span className={styles.metricLabel}>待摆真模 / 占位</span>
          <span className={styles.metricValue}>
            {card.counts.totalPlannedModels} / {card.counts.totalPlannedPlaceholders}
          </span>
        </div>
        <div className={styles.metricCell}>
          <span className={styles.metricLabel}>自动参数拟合</span>
          <span className={styles.metricValue}>{card.counts.totalParametricFitted} 台</span>
        </div>
      </div>

      {card.warehouseSummary &&
      (card.warehouseSummary.rackRowCount > 0 ||
        card.warehouseSummary.stackerCount > 0 ||
        card.warehouseSummary.chainConveyorCount > 0 ||
        card.warehouseSummary.handoffStationCount > 0 ||
        card.warehouseSummary.unresolvedCount > 0) ? (
        <div
          className={styles.itemRow}
          data-cad-warehouse-summary="true"
          style={{
            background: 'rgba(15, 23, 42, 0.55)',
            border: '1px solid rgba(56, 189, 248, 0.25)',
            fontSize: 11,
            color: '#cbd5e1',
          }}
        >
          <strong style={{ color: '#bae6fd' }}>立库 CAD 专项识别摘要：</strong>
          <span>
            横梁式货架排 {card.warehouseSummary.rackRowCount} 排
            {card.warehouseSummary.doubleDeepRackRowCount > 0
              ? `（含双深 ${card.warehouseSummary.doubleDeepRackRowCount} 排）`
              : ''}
            {' · '}双立柱堆垛机 {card.warehouseSummary.stackerCount} 台
            {' · '}链条机 {card.warehouseSummary.chainConveyorCount} 台
            {card.warehouseSummary.handoffStationCount > 0
              ? `（其中堆垛机交接站台 ${card.warehouseSummary.handoffStationCount} 台，已自动预设关闭挡板A/B ${card.warehouseSummary.autoClosedBaffleCount} 台，生成后请逐台复核）`
              : ''}
            {card.warehouseSummary.unresolvedCount > 0
              ? ` · 未匹配证据项 ${card.warehouseSummary.unresolvedCount} 处`
              : ''}
          </span>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
            <button
              className={styles.iconBtn}
              data-cad-warehouse-audit-btn="true"
              disabled={!canRunWarehouseAudit || streaming}
              onClick={() => {
                const st = useEditorStore.getState();
                const ctx = buildEditorSceneContextSummary(st.scene, st.hierarchySelectionIds, {
                  sceneSessionId: st.sceneSessionId,
                  runtimeMode: st.runtimeMode,
                });
                void runQuickWorkflow(
                  'cad_warehouse_audit',
                  '请按立库 CAD 建模规范复核当前场景、堆垛机交接站台挡板 A/B 及待运行预览实测项。',
                  { cadEntityId: card.cadEntityId },
                  ctx,
                );
              }}
              title={
                canRunWarehouseAudit
                  ? '一键复核场景中堆垛机交接站台挡板 A/B、货架点击绑定、立标与生成器引用'
                  : '需开通 agent.chat 与 agent.cad.build 功能包'
              }
              type="button"
            >
              立库 CAD 复核
            </button>
            <button
              className={styles.iconBtn}
              data-cad-fix-handoff-baffles-btn="true"
              disabled={!canFixHandoffBaffles || streaming}
              onClick={() => {
                const st = useEditorStore.getState();
                const ctx = buildEditorSceneContextSummary(st.scene, st.hierarchySelectionIds, {
                  sceneSessionId: st.sceneSessionId,
                  runtimeMode: st.runtimeMode,
                });
                void runQuickWorkflow(
                  'cad_fix_handoff_baffles',
                  '请扫描场景中堆垛机上下架交接站台链条机，生成批量关闭「显示挡板A/B」(showPlateA/showPlateB) 的可撤销预览方案。',
                  {},
                  ctx,
                );
              }}
              title={
                canFixHandoffBaffles
                  ? '扫描已摆放的堆垛机交接站台链条机，一键预览关闭显示挡板A/B（普通输送段不变）'
                  : '需开通 agent.chat、agent.cad.build 与 agent.parametric 功能包'
              }
              type="button"
            >
              关闭交接站台挡板 A/B
            </button>
          </div>
        </div>
      ) : null}

      {regions.length > 0 ? (
        <div
          className={styles.itemRow}
          data-cad-region-navigator="true"
          style={{
            background: 'rgba(14, 116, 144, 0.12)',
            border: '1px solid rgba(56, 189, 248, 0.28)',
          }}
        >
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: 6,
              flexWrap: 'wrap',
            }}
          >
            <strong style={{ color: '#bae6fd', fontSize: 11.5 }}>
              图纸空间区域导览（点击即可在 3D 场景高亮显示并飞往该区域核对模型）
            </strong>
            {activeHighlightKey ? (
              <button
                className={styles.iconBtn}
                data-cad-clear-highlight="true"
                onClick={() => clearActiveCadPlacementRegionHighlight()}
                type="button"
              >
                清除场景高亮
              </button>
            ) : null}
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
            <button
              className={styles.iconBtn}
              onClick={() => {
                setSelectedRegionFilterId(null);
                clearActiveCadPlacementRegionHighlight();
              }}
              style={
                selectedRegionFilterId === null
                  ? {
                      borderColor: '#38bdf8',
                      background: 'rgba(56, 189, 248, 0.2)',
                      color: '#f0f9ff',
                    }
                  : undefined
              }
              type="button"
            >
              全部区域 ({card.groups.length}组)
            </button>
            {regions.map((reg) => {
              const isSelected = selectedRegionFilterId === reg.regionId;
              const isHighlighted = activeHighlightKey === reg.highlightPayload.highlightKey;
              return (
                <button
                  key={reg.regionId}
                  className={styles.iconBtn}
                  data-cad-region-chip={reg.regionId}
                  onClick={() => {
                    const nextFilter = isSelected ? null : reg.regionId;
                    setSelectedRegionFilterId(nextFilter);
                    triggerCadPlacementRegionHighlight(reg.highlightPayload, {
                      focusCamera: true,
                      toggleIfSame: isSelected && isHighlighted,
                    });
                  }}
                  style={
                    isHighlighted || isSelected
                      ? {
                          borderColor: '#38bdf8',
                          background: isHighlighted
                            ? 'rgba(14, 165, 233, 0.32)'
                            : 'rgba(56, 189, 248, 0.16)',
                          color: '#f0f9ff',
                        }
                      : undefined
                  }
                  title={`范围：${reg.boundsText}（点击在 3D 视口高亮整片区域并聚焦相机）`}
                  type="button"
                >
                  {isHighlighted ? '✦ ' : '📍 '}
                  {reg.regionName} ({reg.groupCount}组·{reg.featureCount}处)
                </button>
              );
            })}
          </div>
        </div>
      ) : null}

      {card.availableModelAssets && card.availableModelAssets.length > 6 ? (
        <search style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
          <label
            htmlFor={searchInputId}
            style={{ fontSize: 11, color: '#94a3b8', fontWeight: 500 }}
          >
            快速检索替换模型库（共 {card.availableModelAssets.length} 个可用模型，切换下拉即自动生效）
          </label>
          <input
            autoCapitalize="none"
            autoCorrect="off"
            id={searchInputId}
            onChange={(e) => setAssetSearchQuery(e.target.value)}
            placeholder="输入关键字（如：输送、货架、堆垛机、提升机、CV）过滤下方可选模型…"
            spellCheck={false}
            style={{
              background: '#090e17',
              color: '#f8fafc',
              border: '1px solid #334155',
              borderRadius: 4,
              padding: '4px 8px',
              fontSize: 11.5,
            }}
            type="search"
            value={assetSearchQuery}
          />
        </search>
      ) : null}

      {visibleGroups.length > 0 ? (
        <div className={styles.itemList}>
          {visibleGroups.map((g) => {
            const ov = groupOverrides[g.groupKey] ?? {
              placementMode: g.placementMode,
              assetPath: g.selectedAssetPath,
              rotationOffsetDeg: g.rotationOffsetDeg,
              autoFitParameters: g.autoFitParameters,
            };
            const selectVal =
              ov.placementMode === 'skip'
                ? '__skip__'
                : ov.placementMode === 'placeholder'
                  ? '__placeholder__'
                  : ov.assetPath || '__skip__';

            const isGroupHighlighted =
              Boolean(g.highlightPayload) &&
              activeHighlightKey === g.highlightPayload?.highlightKey;
            const confidence = g.recommendationConfidence ?? 'none';

            const recommendedPathSet = new Set(g.recommendedAssets.map((r) => r.assetPath));
            const filteredLibraryAssets = (card.availableModelAssets ?? []).filter((asset) => {
              if (asset.assetPath === ov.assetPath) return true;
              if (!trimmedAssetQuery) return !recommendedPathSet.has(asset.assetPath);
              const hay = `${asset.displayName} ${asset.deviceType ?? ''} ${asset.assetPath}`.toLowerCase();
              return hay.includes(trimmedAssetQuery);
            });

            let badgeText = '暂不摆放(跳过)';
            let badgeClass = styles.cardTag;
            if (ov.placementMode === 'placeholder') {
              badgeText = '3D 占位体块';
              badgeClass = `${styles.cardTag} ${styles.cardTagWarning}`;
            } else if (ov.placementMode === 'model_asset') {
              if (confidence === 'manual') {
                badgeText = '✎ 已手动替换';
                badgeClass = `${styles.cardTag} ${styles.cardTagSuccess}`;
              } else if (confidence === 'low') {
                badgeText = '⚠ 近似推荐 · 请高亮核对';
                badgeClass = `${styles.cardTag} ${styles.cardTagWarning}`;
              } else {
                const topScore = g.recommendedAssets.find(
                  (r) => r.assetPath === ov.assetPath,
                )?.matchScore;
                badgeText = topScore ? `★ 智能推荐 (${topScore}分)` : '★ 智能推荐';
                badgeClass = `${styles.cardTag} ${styles.cardTagSuccess}`;
              }
            }

            return (
              <div
                key={g.groupKey}
                className={styles.itemRow}
                style={
                  isGroupHighlighted
                    ? {
                        borderColor: '#38bdf8',
                        boxShadow: '0 0 0 1px rgba(56, 189, 248, 0.35)',
                        background: 'rgba(14, 116, 144, 0.16)',
                      }
                    : undefined
                }
              >
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: 6,
                    flexWrap: 'wrap',
                  }}
                >
                  <span
                    style={{
                      fontSize: 10.5,
                      color: '#7dd3fc',
                      background: 'rgba(15, 23, 42, 0.75)',
                      border: '1px solid rgba(56, 189, 248, 0.25)',
                      borderRadius: 4,
                      padding: '1px 6px',
                    }}
                  >
                    区域：{g.regionLabel || '图纸核心区'}
                  </span>
                  {g.highlightPayload ? (
                    <button
                      className={styles.iconBtn}
                      data-cad-group-highlight={g.groupKey}
                      onClick={() =>
                        triggerCadPlacementRegionHighlight(g.highlightPayload!, {
                          focusCamera: true,
                          toggleIfSame: true,
                        })
                      }
                      style={
                        isGroupHighlighted
                          ? {
                              borderColor: '#38bdf8',
                              background: 'rgba(14, 165, 233, 0.32)',
                              color: '#f0f9ff',
                            }
                          : undefined
                      }
                      title="在 3D 视口内高亮圈出这组设备所在区域与每一处轮廓朝向，并将镜头聚焦过去核对"
                      type="button"
                    >
                      {isGroupHighlighted
                        ? '✦ 场景高亮中（再点取消）'
                        : `📍 在场景高亮定位 (${g.featureCount}处)`}
                    </button>
                  ) : null}
                </div>

                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    gap: 6,
                    flexWrap: 'wrap',
                    marginTop: 2,
                  }}
                >
                  <strong style={{ color: '#e0f2fe' }}>{g.displayName}</strong>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                    {g.handoffStationCount && g.handoffStationCount > 0 ? (
                      <span
                        className={styles.badgeWarn}
                        title="堆垛机上下架交接站台默认关闭「显示挡板A/B」，生成后请逐台复核"
                      >
                        {g.autoDisabledBaffles
                          ? `交接站台(${g.handoffStationCount})·已预设关挡板A/B`
                          : `交接站台(${g.handoffStationCount})·请查挡板A/B`}
                      </span>
                    ) : null}
                    {g.selectedAssetRevision ? (
                      <code style={{ fontSize: 10, color: '#94a3b8' }}>
                        rev:{g.selectedAssetRevision.slice(0, 12)}
                      </code>
                    ) : null}
                    <code style={{ fontSize: 10.5, color: '#cbd5e1' }}>
                      {g.featureCount} 处 · {g.avgDimensionsMeters}
                    </code>
                    <span className={badgeClass}>{badgeText}</span>
                  </div>
                </div>

                {g.recommendationReason && ov.placementMode === 'model_asset' ? (
                  <div style={{ fontSize: 10.5, color: confidence === 'low' ? '#fde68a' : '#94a3b8' }}>
                    推荐依据：{g.recommendationReason}
                  </div>
                ) : null}

                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: '1fr 90px',
                    gap: 6,
                    marginTop: 4,
                    fontSize: 11,
                  }}
                >
                  <select
                    aria-label={`为 ${g.displayName} 选择或替换模型`}
                    style={{
                      background: '#090e17',
                      color: '#e0f2fe',
                      colorScheme: 'dark',
                      border: '1px solid #334155',
                      borderRadius: 4,
                      padding: '4px 6px',
                    }}
                    value={selectVal}
                    onChange={(e) => {
                      const val = e.target.value;
                      applyGroupOverridePatch(g.groupKey, ov, {
                        placementMode:
                          val === '__skip__'
                            ? 'skip'
                            : val === '__placeholder__'
                              ? 'placeholder'
                              : 'model_asset',
                        assetPath:
                          val === '__skip__' || val === '__placeholder__' ? null : val,
                      });
                    }}
                  >
                    {g.recommendedAssets.length > 0 ? (
                      <optgroup label="★ 智能推荐真实模型（按匹配度排序）">
                        {g.recommendedAssets.map((rec) => (
                          <option key={`rec_${rec.assetPath}`} value={rec.assetPath}>
                            ★ {rec.displayName} ({rec.matchScore}分 · {rec.matchReason})
                          </option>
                        ))}
                      </optgroup>
                    ) : null}
                    {filteredLibraryAssets.length > 0 ? (
                      <optgroup
                        label={
                          trimmedAssetQuery
                            ? `搜索匹配模型 (${filteredLibraryAssets.length})`
                            : '项目模型库其他可用模型'
                        }
                      >
                        {filteredLibraryAssets.map((asset) => (
                          <option key={`all_${asset.assetPath}`} value={asset.assetPath}>
                            {asset.displayName}
                            {asset.deviceType ? ` [${asset.deviceType}]` : ''}
                          </option>
                        ))}
                      </optgroup>
                    ) : null}
                    <optgroup label="占位或跳过选项">
                      <option value="__placeholder__">生成带尺寸 3D 占位体块</option>
                      <option value="__skip__">暂不摆放此组设备（跳过）</option>
                    </optgroup>
                  </select>

                  <select
                    aria-label={`${g.displayName} 朝向偏置`}
                    style={{
                      background: '#090e17',
                      color: '#e0f2fe',
                      colorScheme: 'dark',
                      border: '1px solid #334155',
                      borderRadius: 4,
                      padding: '4px 4px',
                    }}
                    value={ov.rotationOffsetDeg}
                    onChange={(e) =>
                      applyGroupOverridePatch(g.groupKey, ov, {
                        rotationOffsetDeg: Number(e.target.value),
                      })
                    }
                  >
                    <option value={0}>朝向 0°</option>
                    <option value={90}>+90°</option>
                    <option value={-90}>-90°</option>
                    <option value={180}>180°</option>
                  </select>
                </div>

                {g.recommendedAssets.length > 1 ? (
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      flexWrap: 'wrap',
                      gap: 4,
                      marginTop: 2,
                      fontSize: 10.5,
                    }}
                  >
                    <span style={{ color: '#94a3b8' }}>一键换为候选：</span>
                    {g.recommendedAssets
                      .filter((rec) => rec.assetPath !== ov.assetPath || ov.placementMode !== 'model_asset')
                      .slice(0, 3)
                      .map((rec) => (
                        <button
                          key={`quick_${rec.assetPath}`}
                          className={styles.iconBtn}
                          onClick={() =>
                            applyGroupOverridePatch(g.groupKey, ov, {
                              placementMode: 'model_asset',
                              assetPath: rec.assetPath,
                            })
                          }
                          style={{ padding: '1px 6px', fontSize: 10.5 }}
                          title={rec.matchReason}
                          type="button"
                        >
                          {rec.displayName} ({rec.matchScore}分)
                        </button>
                      ))}
                  </div>
                ) : null}

                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    flexWrap: 'wrap',
                    gap: 6,
                    fontSize: 11,
                    color: '#94a3b8',
                  }}
                >
                  <span>
                    图层：{g.layerName}
                    {g.sampleAssetCodes.length > 0
                      ? ` · 编码样例：${g.sampleAssetCodes.slice(0, 3).join(', ')}`
                      : ''}
                  </span>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 4, color: '#cbd5e1' }}>
                    <input
                      checked={ov.autoFitParameters}
                      onChange={(e) =>
                        applyGroupOverridePatch(g.groupKey, ov, {
                          autoFitParameters: e.target.checked,
                        })
                      }
                      type="checkbox"
                    />
                    <span>按 CAD 自动调参</span>
                  </label>
                </div>

                {g.parameterPreviewText ? (
                  <span style={{ fontSize: 11, color: '#6ee7b7' }}>
                    参数适配预览：{g.parameterPreviewText}
                  </span>
                ) : null}
              </div>
            );
          })}
        </div>
      ) : null}

      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
        <span style={{ fontSize: 10.5, color: '#94a3b8' }}>
          提示：切换上方下拉框或候选模型会自动更新方案；可先点「在场景高亮定位」核对图纸区域。
        </span>
        <button
          className={styles.secondaryBtn}
          disabled={isRecalculating}
          onClick={() => void runRecalculate(groupOverrides)}
          type="button"
        >
          {isRecalculating ? '重算中…' : '重新核对刷新'}
        </button>
      </div>

      {card.unresolvedEvidence && card.unresolvedEvidence.length > 0 ? (
        <div
          className={styles.itemRow}
          data-cad-unresolved-evidence="true"
          style={{
            background: 'rgba(120, 53, 15, 0.16)',
            border: '1px solid rgba(251, 191, 36, 0.32)',
            fontSize: 11,
            color: '#fde68a',
          }}
        >
          <strong>
            未匹配 CAD 证据项（{card.unresolvedEvidence.length} 处，先保留为待复核项，未静默丢弃）：
          </strong>
          {card.unresolvedEvidence.slice(0, 6).map((item, idx) => (
            <span key={`${item.kind}_${idx}`} style={{ color: '#fef3c7' }}>
              • [{item.label}] {item.detail}
            </span>
          ))}
          {card.unresolvedEvidence.length > 6 ? (
            <span style={{ color: '#fcd34d' }}>
              … 另有 {card.unresolvedEvidence.length - 6} 处未匹配证据项
            </span>
          ) : null}
        </div>
      ) : null}

      {card.warnings.length > 0 ? (
        <div className={styles.warningBox}>
          {card.warnings.map((w, idx) => (
            <span key={idx}>• {w}</span>
          ))}
        </div>
      ) : null}

      <div className={styles.cardActions}>
        <span style={{ fontSize: 11, color: '#94a3b8' }}>
          {card.confirmToken
            ? '已在下方附带 L2 二次确认卡片，确认后单步写入场景（支持 Ctrl+Z 撤销）'
            : totalToCreate > 0
              ? '确认后将按 createModelEntity 规范完整创建并保留遥测与货格能力'
              : '当前无待创建设备，请先为上方设备组挑选真实模型或 3D 占位体块'}
        </span>
        <button
          className={styles.primaryBtn}
          disabled={!canExecute || totalToCreate === 0 || isRecalculating}
          onClick={() => void issueConfirmationForCadEquipmentPlacement(card, sceneSessionId)}
          type="button"
        >
          {card.confirmToken ? '重新生成确认单' : '申请设备摆放确认单'}
        </button>
      </div>
    </section>
  );
}

export function WarehouseCadAuditReportCard({
  card,
}: {
  card: WarehouseCadAuditReportCardPayload;
}) {
  const licenseStatus = useAgentLicenseLiteStore((s) => s.licenseStatus);
  const streaming = useEditorAgentStore((s) => s.streaming);
  const runQuickWorkflow = useEditorAgentStore((s) => s.runQuickWorkflow);
  const canFixHandoffBaffles =
    hasEditorAgentFeature(licenseStatus, 'agent.chat') &&
    hasEditorAgentFeature(licenseStatus, 'agent.cad.build') &&
    hasEditorAgentFeature(licenseStatus, 'agent.parametric');

  const triggerFixHandoffBaffles = () => {
    const st = useEditorStore.getState();
    const ctx = buildEditorSceneContextSummary(st.scene, st.hierarchySelectionIds, {
      sceneSessionId: st.sceneSessionId,
      runtimeMode: st.runtimeMode,
    });
    void runQuickWorkflow(
      'cad_fix_handoff_baffles',
      '请扫描场景中堆垛机上下架交接站台链条机，生成批量关闭「显示挡板A/B」(showPlateA/showPlateB) 的可撤销预览方案。',
      card.nonCompliantHandoffEntityIds.length > 0
        ? { entityIds: card.nonCompliantHandoffEntityIds }
        : {},
      ctx,
    );
  };

  const nonCompliantStations = card.handoffStations.filter((st) => !st.compliant);

  return (
    <section className={styles.card} data-agent-card="warehouse_cad_audit_report">
      <div className={styles.cardHeader}>
        <div>
          <div className={styles.cardTitle}>{card.title}</div>
          <div style={{ fontSize: 11, color: '#94a3b8', marginTop: 2 }}>
            场景：{card.sceneName}
            {card.cadDrawingName ? ` · 图纸：${card.cadDrawingName}` : ''}
          </div>
        </div>
        <span
          className={`${styles.cardTag} ${
            card.metrics.blockerCount > 0
              ? styles.cardTagDanger
              : card.metrics.warningCount > 0
                ? styles.cardTagWarning
                : styles.cardTagSuccess
          }`}
        >
          {card.metrics.blockerCount > 0
            ? `存在 ${card.metrics.blockerCount} 项必查阻断`
            : '静态复核无阻断'}
        </span>
      </div>

      <div className={styles.cardSummary}>{card.summary}</div>

      <div className={styles.metricGrid}>
        <div className={styles.metricCell}>
          <span className={styles.metricLabel}>阻断 / 提醒 / 通过</span>
          <span className={styles.metricValue}>
            {card.metrics.blockerCount} / {card.metrics.warningCount} / {card.metrics.passedCount}
          </span>
        </div>
        <div className={styles.metricCell}>
          <span className={styles.metricLabel}>交接站台未关挡板</span>
          <span className={styles.metricValue}>
            {card.metrics.handoffNonCompliantCount} / {card.metrics.handoffTotalCount}
          </span>
        </div>
        <div className={styles.metricCell}>
          <span className={styles.metricLabel}>未匹配 CAD 证据</span>
          <span className={styles.metricValue}>{card.metrics.unresolvedEvidenceCount}</span>
        </div>
        <div className={styles.metricCell}>
          <span className={styles.metricLabel}>待运行预览实测</span>
          <span className={styles.metricValue}>{card.metrics.pendingManualCount} 项</span>
        </div>
      </div>

      {nonCompliantStations.length > 0 ? (
        <div
          className={styles.itemRow}
          data-warehouse-audit-handoffs="true"
          style={{
            background: 'rgba(127, 29, 29, 0.18)',
            border: '1px solid rgba(248, 113, 113, 0.35)',
          }}
        >
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: 6,
            }}
          >
            <strong style={{ color: '#fecaca' }}>
              未关闭挡板 A/B 的堆垛机交接站台（{nonCompliantStations.length} 台）
            </strong>
            <button
              className={styles.secondaryBtn}
              data-warehouse-audit-fix-baffles-btn="true"
              disabled={!canFixHandoffBaffles || streaming}
              onClick={triggerFixHandoffBaffles}
              title={
                canFixHandoffBaffles
                  ? '一键生成关闭全部不合规交接站台「显示挡板A/B」的可撤销预览与 L2 确认单'
                  : '需开通 agent.chat、agent.cad.build 与 agent.parametric 功能包'
              }
              type="button"
            >
              一键关闭交接站台挡板 A/B
            </button>
          </div>
          {nonCompliantStations.slice(0, 8).map((st) => (
            <div
              key={st.entityId}
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: 6,
                flexWrap: 'wrap',
                fontSize: 11.5,
              }}
            >
              <span style={{ color: '#fee2e2' }}>
                • <strong>{st.entityName}</strong>
                {st.assetCode ? ` [${st.assetCode}]` : ''}：未关{' '}
                {st.openBaffleLabels.join(' / ') || '显示挡板A/B'}（{st.reason}）
              </span>
              <button
                className={styles.iconBtn}
                onClick={() => focusEntitiesInScene([st.entityId])}
                type="button"
              >
                定位
              </button>
            </div>
          ))}
          {nonCompliantStations.length > 8 ? (
            <span style={{ color: '#fecaca', fontSize: 11 }}>
              … 另有 {nonCompliantStations.length - 8} 台未关闭挡板的堆垛机交接站台（点击下方按钮可一次性全部预览关闭）
            </span>
          ) : null}
        </div>
      ) : null}

      <div className={styles.itemList}>
        {card.checks.map((chk) => (
          <div key={chk.id} className={styles.itemRow}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6 }}>
              <strong style={{ color: '#e2e8f0' }}>{chk.title}</strong>
              <span
                className={`${styles.cardTag} ${
                  chk.severity === 'blocker'
                    ? styles.cardTagDanger
                    : chk.severity === 'warn'
                      ? styles.cardTagWarning
                      : styles.cardTagSuccess
                }`}
              >
                {chk.severity === 'blocker'
                  ? '必查阻断'
                  : chk.severity === 'warn'
                    ? '建议复核'
                    : '复核通过'}
              </span>
            </div>
            <span style={{ color: '#cbd5e1' }}>{chk.detail}</span>
            {chk.entityIds.length > 0 ? (
              <div>
                <button
                  className={styles.iconBtn}
                  onClick={() => focusEntitiesInScene(chk.entityIds)}
                  type="button"
                >
                  定位实体 ({chk.entityIds.length})
                </button>
              </div>
            ) : null}
          </div>
        ))}
      </div>

      {card.unresolvedEvidence.length > 0 ? (
        <div
          className={styles.itemRow}
          data-warehouse-audit-unresolved="true"
          style={{
            background: 'rgba(120, 53, 15, 0.16)',
            border: '1px solid rgba(251, 191, 36, 0.32)',
            fontSize: 11,
            color: '#fde68a',
          }}
        >
          <strong>未匹配 CAD 证据项（{card.unresolvedEvidence.length} 处，未静默丢弃）：</strong>
          {card.unresolvedEvidence.slice(0, 6).map((item, idx) => (
            <span key={`${item.kind}_${idx}`} style={{ color: '#fef3c7' }}>
              • [{item.label}] {item.detail}
            </span>
          ))}
          {card.unresolvedEvidence.length > 6 ? (
            <span style={{ color: '#fcd34d' }}>
              … 另有 {card.unresolvedEvidence.length - 6} 处未匹配证据项
            </span>
          ) : null}
        </div>
      ) : null}

      {card.pendingManualVerifications.length > 0 ? (
        <div
          className={styles.itemRow}
          data-warehouse-audit-manual-checks="true"
          style={{
            background: 'rgba(15, 23, 42, 0.55)',
            border: '1px solid rgba(148, 163, 184, 0.25)',
            fontSize: 11,
            color: '#cbd5e1',
          }}
        >
          <strong style={{ color: '#bae6fd' }}>
            待人工/运行预览实测清单（静态检查不可替代）：
          </strong>
          {card.pendingManualVerifications.map((item, idx) => (
            <span key={idx}>• {item}</span>
          ))}
        </div>
      ) : null}

      {card.nonCompliantHandoffEntityIds.length > 0 ? (
        <div className={styles.cardActions}>
          <span style={{ fontSize: 11, color: '#94a3b8' }}>
            仅关闭堆垛机上下架交接站台挡板 A/B，普通输送段不受影响（支持 Ctrl+Z 撤销）
          </span>
          <button
            className={styles.primaryBtn}
            disabled={!canFixHandoffBaffles || streaming}
            onClick={triggerFixHandoffBaffles}
            type="button"
          >
            预览关闭交接站台挡板 A/B ({card.nonCompliantHandoffEntityIds.length})
          </button>
        </div>
      ) : null}
    </section>
  );
}

export function GisSetupPreviewCard({ card }: { card: GisSetupPreviewCardPayload }) {
  const licenseStatus = useAgentLicenseLiteStore((s) => s.licenseStatus);
  const sceneSessionId = useEditorStore((s) => s.sceneSessionId);
  const issueConfirmationForPreviewCard = useEditorAgentStore(
    (s) => s.issueConfirmationForPreviewCard,
  );
  const canExecute =
    hasEditorAgentFeature(licenseStatus, 'agent.tools.write') &&
    hasEditorAgentFeature(licenseStatus, 'agent.twin.wiring');

  const anchorSourceLabel: Record<GisSetupPreviewCardPayload['anchorSource'], string> = {
    explicit: '显式经纬度配准',
    platform_project_geo: '同步中台项目坐标',
    existing_scene: '沿用场景既有锚点',
    default_fallback: '默认参考锚点',
  };

  return (
    <section className={styles.card} data-agent-card="gis_setup_preview">
      <div className={styles.cardHeader}>
        <div className={styles.cardTitle}>{card.title}</div>
        <span className={`${styles.cardTag} ${card.valid ? styles.cardTagSuccess : styles.cardTagWarning}`}>
          {anchorSourceLabel[card.anchorSource]}
        </span>
      </div>

      <div className={styles.cardSummary}>{card.summary}</div>

      <div className={styles.metricGrid}>
        <div className={styles.metricCell}>
          <span className={styles.metricLabel}>地理锚点 ({card.anchor.crs})</span>
          <span className={styles.metricValue}>
            {card.anchor.longitude.toFixed(5)}°, {card.anchor.latitude.toFixed(5)}°
          </span>
        </div>
        <div className={styles.metricCell}>
          <span className={styles.metricLabel}>底图 / 倾斜摄影 / 矢量</span>
          <span className={styles.metricValue}>
            1 / {card.metrics.tilesetLayerCount} / {card.metrics.vectorLayerCount}
          </span>
        </div>
        <div className={styles.metricCell}>
          <span className={styles.metricLabel}>地基挖洞 / 3D Tiles 压平</span>
          <span className={styles.metricValue}>
            {card.metrics.cutoutPolygonCount} 处 / {card.metrics.flattenPolygonCount} 处
          </span>
        </div>
        <div className={styles.metricCell}>
          <span className={styles.metricLabel}>太阳角 / 提取光墙实体</span>
          <span className={styles.metricValue}>
            {card.metrics.solarAzimuthDeg !== null && card.metrics.solarAzimuthDeg !== undefined
              ? `${card.metrics.solarAzimuthDeg}°/${card.metrics.solarElevationDeg}°`
              : '不变'}{' '}
            · {card.metrics.extractedFenceCount} 个
          </span>
        </div>
      </div>

      {card.actionsSummary.length > 0 ? (
        <div className={styles.itemList}>
          {card.actionsSummary.map((item, idx) => (
            <div key={`${item.category}_${idx}`} className={styles.itemRow}>
              <strong style={{ color: '#e0f2fe' }}>{item.label}</strong>
              <span style={{ color: '#cbd5e1' }}>{item.detail}</span>
            </div>
          ))}
        </div>
      ) : null}

      {card.coordinateConversions && card.coordinateConversions.length > 0 ? (
        <div className={styles.itemList}>
          {card.coordinateConversions.map((conv, idx) => (
            <div key={`conv_${idx}`} className={styles.itemRow}>
              <strong style={{ color: '#bae6fd' }}>
                坐标换算：{conv.label}（{conv.direction === 'geo_to_local' ? '经纬度 → 场景米制' : '场景米制 → 经纬度'}）
              </strong>
              <span style={{ color: '#cbd5e1', fontSize: 11.5 }}>
                WGS-84: ({conv.wgs84.longitude}, {conv.wgs84.latitude}) · GCJ-02: ({conv.gcj02.longitude},{' '}
                {conv.gcj02.latitude}) ↔ 局部米制: ({conv.localMeters.x}m, {conv.localMeters.y}m,{' '}
                {conv.localMeters.z}m)
              </span>
            </div>
          ))}
        </div>
      ) : null}

      {card.warnings.length > 0 ? (
        <div className={styles.warningBox}>
          {card.warnings.map((w, idx) => (
            <span key={idx}>• {w}</span>
          ))}
        </div>
      ) : null}

      <div className={styles.cardActions}>
        <span style={{ fontSize: 11, color: '#94a3b8' }}>
          {card.confirmToken
            ? '已在下方生成 L2 二次确认卡片，确认后按单条原子 Command 写入（一次 Ctrl+Z 全部回滚）'
            : '核对无误后点击申请确认单写入场景'}
        </span>
        <button
          className={styles.primaryBtn}
          disabled={!canExecute || !card.valid || !card.frozenPlan}
          onClick={() => void issueConfirmationForPreviewCard(card, sceneSessionId)}
          type="button"
        >
          {card.confirmToken ? '重新生成确认单' : '申请 GIS 配准确认单'}
        </button>
      </div>
    </section>
  );
}

/** 统一分发渲染全部 17 种结构化智能体业务卡片。 */
export function EditorAgentCardRenderer({ card }: { card: EditorAgentUiCard }) {
  switch (card.cardType) {
    case 'cad_env_plan':
      return <CadEnvPlanCard card={card} />;
    case 'cad_alignment_preview':
      return <CadAlignmentPreviewCard card={card} />;
    case 'cad_equipment_placement_plan':
      return <CadEquipmentPlacementPlanCard card={card} />;
    case 'warehouse_cad_audit_report':
      return <WarehouseCadAuditReportCard card={card} />;
    case 'model_optimization_report':
      return <ModelOptimizationReportCard card={card} />;
    case 'scene_optimization_report':
      return <SceneOptimizationReportCard card={card} />;
    case 'parametric_adjustment_preview':
      return <ParametricAdjustmentPreviewCard card={card} />;
    case 'workbench_authoring_preview':
      return <WorkbenchAuthoringPreviewCard card={card} />;
    case 'spatial_anomaly_report':
      return <SpatialAnomalyReportCard card={card} />;
    case 'layout_array_preview':
      return <LayoutArrayPreviewCard card={card} />;
    case 'twin_wiring_preview':
      return <TwinWiringPreviewCard card={card} />;
    case 'gis_setup_preview':
      return <GisSetupPreviewCard card={card} />;
    case 'cinematics_patrol_preview':
      return <CinematicsPatrolPreviewCard card={card} />;
    case 'publish_readiness_report':
      return <PublishReadinessReportCard card={card} />;
    case 'viewport_vision_report':
      return <ViewportVisionReportCard card={card} />;
    case 'action_confirmation':
      return <ActionConfirmationCard card={card} />;
    case 'execution_result':
      return <ExecutionResultCard card={card} />;
  }
}
