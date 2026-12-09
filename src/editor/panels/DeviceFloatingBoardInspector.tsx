import { useEffect, useId, useMemo, useState, type DragEvent } from 'react';
import type { Entity } from '../model/Entity';
import type { ChartMarkerThemeScreen } from '../model/components';
import {
  DEVICE_FLOATING_BOARD_MAX_ACTIVE_IFRAMES,
  DEVICE_FLOATING_BOARD_MAX_ROWS,
  createDeviceFloatingBoardRow,
  matchesDeviceFloatingBoardDeviceType,
  normalizeDeviceFloatingBoard,
  type DeviceFloatingBoardCardRow,
  type DeviceFloatingBoardComponent,
} from '../model/deviceFloatingBoard';
import { SPECIALIZED_TELEMETRY_DEVICE_TYPES } from '../model/telemetryBinding';
import {
  DATA_PLATFORM_SCREEN_ASSET_DRAG_MIME_TYPE,
  decodeDataPlatformScreenDragPayload,
} from '../assets/dataPlatformScreenDrag';
import type { DataPlatformChartAssetEntry } from '../assets/dataPlatformChartLibrary';
import { useEditorStore } from '../store/editorStore';

type BoardChartApi = {
  listDataPlatformCharts?: () => Promise<{ charts: DataPlatformChartAssetEntry[] }>;
  onDataPlatformChartSyncProgress?: (listener: (progress: { phase: string }) => void) => () => void;
};

/** 设备跟随立标属性面板：按设备类型一次配置，运行态自动派生到全部静态与动态设备。 */
export function DeviceFloatingBoardInspector({
  entity,
  disabled,
}: {
  entity: Entity;
  disabled: boolean;
}) {
  const board = entity.components.deviceFloatingBoard!;
  const update = useEditorStore((state) => state.updateDeviceFloatingBoard);
  const entities = useEditorStore((state) => state.scene.entities);
  const entityIds = useEditorStore((state) => state.scene.entityIds);
  const sessionId = useEditorStore((state) => state.sceneSessionId);
  const deviceTypeListId = useId();
  const [charts, setCharts] = useState<DataPlatformChartAssetEntry[]>([]);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    let generation = 0;
    const api = (window.editorApi ?? {}) as BoardChartApi;
    const load = async () => {
      const request = ++generation;
      try {
        const result = await api.listDataPlatformCharts?.();
        if (active && generation === request) {
          setCharts(result?.charts ?? []);
        }
      } catch {
        if (active && generation === request) {
          setError('图表库读取失败，请在图表库重新同步。');
        }
      }
    };
    setCharts([]);
    void load();
    const unsubscribe = api.onDataPlatformChartSyncProgress?.((progress) => {
      if (progress.phase === 'completed') void load();
    });
    return () => {
      active = false;
      unsubscribe?.();
    };
  }, [sessionId]);

  const { suggestedDeviceTypes, matchedStaticCount, matchedSpawnerCount } = useMemo(() => {
    const types = new Set<string>(SPECIALIZED_TELEMETRY_DEVICE_TYPES);
    let staticCount = 0;
    let spawnerCount = 0;
    for (const id of entityIds) {
      const item = entities[id];
      if (!item) continue;
      const modelType = (
        item.components.telemetryBinding?.deviceType
        || item.components.modelAsset?.dataDrivenConfig?.device.devType
        || item.components.modelAsset?.deviceType
        || ''
      ).trim().toLowerCase();
      if (modelType) types.add(modelType);
      if (item.components.modelAsset && matchesDeviceFloatingBoardDeviceType(board.deviceType, modelType)) {
        staticCount += 1;
      }
      const spawner = item.components.deviceSpawner;
      if (spawner) {
        const template = spawner.templateEntityId ? entities[spawner.templateEntityId] : undefined;
        const templateType = (
          template?.components.telemetryBinding?.deviceType
          || template?.components.modelAsset?.dataDrivenConfig?.device.devType
          || template?.components.modelAsset?.deviceType
          || ''
        ).trim().toLowerCase();
        if (templateType) types.add(templateType);
        if (
          matchesDeviceFloatingBoardDeviceType(board.deviceType, templateType)
          && (!board.spawnerCode || spawner.spawnerCode === board.spawnerCode)
        ) {
          spawnerCount += 1;
        }
      }
    }
    return {
      suggestedDeviceTypes: [...types].sort(),
      matchedStaticCount: staticCount,
      matchedSpawnerCount: spawnerCount,
    };
  }, [board.deviceType, board.spawnerCode, entities, entityIds]);

  function commit(patch: Partial<DeviceFloatingBoardComponent>): void {
    if (disabled) return;
    try {
      normalizeDeviceFloatingBoard({ ...board, ...patch });
      update(entity.id, patch);
      setError('');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '设备跟随立标配置无效');
    }
  }

  function updateRow(index: number, patch: Partial<DeviceFloatingBoardCardRow>): void {
    const nextRows = board.rows.map((row, rowIndex) => (
      rowIndex === index ? { ...row, ...patch } : row
    ));
    commit({ rows: nextRows });
  }

  function addRow(): void {
    if (board.rows.length >= DEVICE_FLOATING_BOARD_MAX_ROWS) return;
    commit({ rows: [...board.rows, createDeviceFloatingBoardRow()] });
  }

  function removeRow(index: number): void {
    commit({ rows: board.rows.filter((_, rowIndex) => rowIndex !== index) });
  }

  function commitNumber(
    key: keyof DeviceFloatingBoardComponent,
    raw: string,
    integer = false,
  ): void {
    const parsed = Number(raw);
    if (!raw.trim() || !Number.isFinite(parsed)) return;
    commit({ [key]: integer ? Math.round(parsed) : parsed } as Partial<DeviceFloatingBoardComponent>);
  }

  function handleScreenDrop(event: DragEvent<HTMLElement>): void {
    event.preventDefault();
    event.stopPropagation();
    if (disabled) return;
    const screen = decodeDataPlatformScreenDragPayload(
      event.dataTransfer.getData(DATA_PLATFORM_SCREEN_ASSET_DRAG_MIME_TYPE),
    );
    if (!screen?.screenUrl) {
      setError('请拖入具有有效地址的图表库大屏。');
      return;
    }
    const nextScreen: ChartMarkerThemeScreen = {
      projectId: screen.projectId,
      screenId: screen.screenId,
      name: screen.name,
      screenUrl: screen.screenUrl,
      ...(screen.thumbnailUrl ? { thumbnailUrl: screen.thumbnailUrl } : {}),
    };
    commit({ screen: nextScreen });
  }

  const availableCharts = charts.filter((chart) => Boolean(chart.screenUrl));
  const selectedScreenKey = board.screen ? `${board.screen.projectId}:${board.screen.screenId}` : '';
  const showCardConfig = board.displayMode === 'card' || board.displayMode === 'hybrid';
  const showScreenConfig = board.displayMode === 'screen' || board.displayMode === 'hybrid';
  const usesHttpData = board.dataMode !== 'mqtt';

  return (
    <>
      <fieldset className="transform-fieldset model-generator-fieldset" disabled={disabled}>
        <legend>设备类型绑定</legend>
        <p className="muted model-generator-global-note">
          此标记仅用于保存规则配置；运行态会自动为所有匹配该设备类型的静态与动态设备挂载悬浮面板。
        </p>
        <label className="inspector-row">
          <span>启用跟随立标</span>
          <input
            type="checkbox"
            checked={board.enabled}
            onChange={(event) => commit({ enabled: event.target.checked })}
          />
        </label>
        <label className="inspector-row">
          <span>设备类型</span>
          <input
            aria-label="跟随立标设备类型"
            list={deviceTypeListId}
            maxLength={64}
            placeholder="例如 agv / shuttle / rgv"
            value={board.deviceType}
            onChange={(event) => commit({ deviceType: event.target.value })}
          />
          <datalist id={deviceTypeListId}>
            {suggestedDeviceTypes.map((type) => (
              <option key={type} value={type} />
            ))}
          </datalist>
        </label>
        <label className="inspector-row">
          <span>设备来源</span>
          <select
            aria-label="设备来源"
            value={board.instanceSource}
            onChange={(event) => commit({
              instanceSource: event.target.value as DeviceFloatingBoardComponent['instanceSource'],
            })}
          >
            <option value="all">全部（静态 + 动态产生器）</option>
            <option value="scene">仅场景静态设备</option>
            <option value="generated">仅运行时动态产生器</option>
          </select>
        </label>
        {board.instanceSource !== 'scene' ? (
          <label className="inspector-row">
            <span>限定产生器码</span>
            <input
              aria-label="限定产生器码"
              maxLength={128}
              placeholder="留空匹配全部同类型产生器"
              value={board.spawnerCode}
              onChange={(event) => commit({ spawnerCode: event.target.value })}
            />
          </label>
        ) : null}
        <p className="muted">
          当前场景预览命中：{matchedStaticCount} 台静态设备，{matchedSpawnerCount} 个动态产生器模板。
        </p>
      </fieldset>

      <fieldset className="transform-fieldset model-generator-fieldset" disabled={disabled}>
        <legend>展示形态与悬浮布局</legend>
        <label className="inspector-row">
          <span>展示模式</span>
          <select
            aria-label="展示模式"
            value={board.displayMode}
            onChange={(event) => commit({
              displayMode: event.target.value as DeviceFloatingBoardComponent['displayMode'],
            })}
          >
            <option value="hybrid">混合分级（远中卡片 · 近景/点击大屏）</option>
            <option value="card">轻量 3D 卡片（全车队合批）</option>
            <option value="screen">中台显示大屏（池化限量）</option>
          </select>
        </label>
        <label className="inspector-row">
          <span>车顶悬浮高度 (m)</span>
          <input
            aria-label="车顶悬浮高度"
            type="number"
            min={0}
            max={50}
            step="0.1"
            value={board.floatHeight}
            onChange={(event) => commitNumber('floatHeight', event.target.value)}
          />
        </label>
        <label className="inspector-row">
          <span>面板宽度 (m)</span>
          <input
            aria-label="面板世界宽度"
            type="number"
            min={0.2}
            max={20}
            step="0.1"
            value={board.worldWidthMeters}
            onChange={(event) => commitNumber('worldWidthMeters', event.target.value)}
          />
        </label>
        <label className="inspector-row">
          <span>内容像素宽</span>
          <input
            aria-label="内容像素宽"
            type="number"
            min={120}
            max={1024}
            step="10"
            value={board.width}
            onChange={(event) => commitNumber('width', event.target.value, true)}
          />
        </label>
        <label className="inspector-row">
          <span>内容像素高</span>
          <input
            aria-label="内容像素高"
            type="number"
            min={64}
            max={1024}
            step="10"
            value={board.height}
            onChange={(event) => commitNumber('height', event.target.value, true)}
          />
        </label>
        <label className="inspector-row">
          <span>朝向相机</span>
          <select
            aria-label="朝向相机"
            value={board.faceCamera}
            onChange={(event) => commit({
              faceCamera: event.target.value as DeviceFloatingBoardComponent['faceCamera'],
            })}
          >
            <option value="all">全向面向相机</option>
            <option value="y">仅水平面向相机</option>
          </select>
        </label>
        <label className="inspector-row">
          <span>底部引线外观</span>
          <select
            aria-label="底部引线外观"
            value={board.appearance}
            onChange={(event) => commit({
              appearance: event.target.value as DeviceFloatingBoardComponent['appearance'],
            })}
          >
            <option value="line">引导竖线</option>
            <option value="none">无引线</option>
          </select>
        </label>
        <label className="inspector-row">
          <span>强调色</span>
          <input
            aria-label="强调色"
            type="color"
            value={board.appearanceColor === 'transparent' ? '#00cbe6' : board.appearanceColor}
            onChange={(event) => commit({ appearanceColor: event.target.value })}
          />
        </label>
        <label className="inspector-row">
          <span>近景升级距离 (m)</span>
          <input
            aria-label="近景升级距离"
            type="number"
            min={1}
            max={500}
            step="1"
            value={board.lodNearMeters}
            onChange={(event) => commitNumber('lodNearMeters', event.target.value)}
          />
        </label>
        <label className="inspector-row">
          <span>远景简化距离 (m)</span>
          <input
            aria-label="远景简化距离"
            type="number"
            min={2}
            max={2000}
            step="1"
            value={board.lodFarMeters}
            onChange={(event) => commitNumber('lodFarMeters', event.target.value)}
          />
        </label>
      </fieldset>

      <fieldset className="transform-fieldset model-generator-fieldset" disabled={disabled}>
        <legend>数据中台同步</legend>
        <label className="inspector-row">
          <span>数据来源</span>
          <select
            aria-label="数据来源"
            value={board.dataMode}
            onChange={(event) => commit({
              dataMode: event.target.value as DeviceFloatingBoardComponent['dataMode'],
            })}
          >
            <option value="hybrid">实时 MQTT + 中台定时融合</option>
            <option value="data-source">中台托管数据源 / 流程 API</option>
            <option value="mqtt-latest">中台 MQTT 持久化最新值</option>
            <option value="mqtt">仅实时 MQTT 内存数据</option>
          </select>
        </label>
        {usesHttpData ? (
          <>
            <label className="inspector-row">
              <span>刷新间隔 (ms)</span>
              <input
                aria-label="刷新间隔"
                type="number"
                min={500}
                max={3600000}
                step="500"
                value={board.pollIntervalMs}
                onChange={(event) => commitNumber('pollIntervalMs', event.target.value, true)}
              />
            </label>
            <label className="inspector-row">
              <span>编号传参方式</span>
              <select
                aria-label="编号传参方式"
                value={board.idParamKind}
                onChange={(event) => commit({
                  idParamKind: event.target.value as DeviceFloatingBoardComponent['idParamKind'],
                })}
              >
                <option value="both">同时传 assetCode 与 deviceNo</option>
                <option value="assetCode">仅传资产编号 (assetCode)</option>
                <option value="deviceNo">仅传设备编号 (deviceNo)</option>
              </select>
            </label>
            <label className="inspector-row">
              <span>拉取模式</span>
              <select
                aria-label="拉取模式"
                value={board.batchMode}
                onChange={(event) => commit({
                  batchMode: event.target.value as DeviceFloatingBoardComponent['batchMode'],
                })}
              >
                <option value="batch">按设备类型批量拉取（推荐）</option>
                <option value="single">单设备错峰队列</option>
              </select>
            </label>
            {board.dataMode !== 'mqtt-latest' ? (
              <label className="inspector-row">
                <span>中台数据源 ID</span>
                <input
                  aria-label="中台数据源 ID"
                  maxLength={64}
                  placeholder="正整数字符串 ID"
                  value={board.dataSourceId}
                  onChange={(event) => commit({ dataSourceId: event.target.value })}
                />
              </label>
            ) : null}
            {board.dataMode !== 'data-source' ? (
              <label className="inspector-row">
                <span>MQTT 存储空间</span>
                <input
                  aria-label="MQTT 存储空间"
                  maxLength={64}
                  placeholder="例如 logistics_latest"
                  value={board.namespace}
                  onChange={(event) => commit({ namespace: event.target.value })}
                />
              </label>
            ) : null}
            {board.batchMode === 'batch' && board.dataMode !== 'mqtt-latest' ? (
              <label className="inspector-row">
                <span>批量参数字段名</span>
                <input
                  aria-label="批量参数字段名"
                  maxLength={64}
                  placeholder="默认 assetCodes"
                  value={board.batchParamName}
                  onChange={(event) => commit({ batchParamName: event.target.value })}
                />
              </label>
            ) : null}
          </>
        ) : null}
        <label className="inspector-row">
          <span>数据过期时长 (ms)</span>
          <input
            aria-label="数据过期时长"
            type="number"
            min={1000}
            max={3600000}
            step="1000"
            value={board.staleAfterMs}
            onChange={(event) => commitNumber('staleAfterMs', event.target.value, true)}
          />
        </label>
      </fieldset>

      {showCardConfig ? (
        <fieldset className="transform-fieldset model-generator-fieldset" disabled={disabled}>
          <legend>轻量卡片内容（{board.rows.length}/{DEVICE_FLOATING_BOARD_MAX_ROWS}）</legend>
          <label className="inspector-row">
            <span>标题字段</span>
            <input
              aria-label="卡片标题字段"
              maxLength={256}
              placeholder="默认 assetCode"
              value={board.titleField}
              onChange={(event) => commit({ titleField: event.target.value })}
            />
          </label>
          <label className="inspector-row">
            <span>背景色</span>
            <input
              aria-label="卡片背景色"
              type="color"
              value={board.backgroundColor === 'transparent' ? '#071b2e' : board.backgroundColor}
              onChange={(event) => commit({ backgroundColor: event.target.value })}
            />
          </label>
          {board.rows.map((row, index) => (
            <div key={row.id} style={{ borderTop: '1px solid rgba(255,255,255,0.08)', paddingTop: 6, marginTop: 6 }}>
              <label className="inspector-row">
                <span>指标 {index + 1} 名称</span>
                <input
                  aria-label={`指标 ${index + 1} 名称`}
                  maxLength={64}
                  value={row.label}
                  onChange={(event) => updateRow(index, { label: event.target.value })}
                />
              </label>
              <label className="inspector-row">
                <span>字段路径</span>
                <input
                  aria-label={`指标 ${index + 1} 字段`}
                  maxLength={256}
                  placeholder="例如 battery 或 task.code"
                  value={row.field}
                  onChange={(event) => updateRow(index, { field: event.target.value })}
                />
              </label>
              <label className="inspector-row">
                <span>单位 / 样式</span>
                <div style={{ display: 'flex', gap: 4, width: '100%' }}>
                  <input
                    aria-label={`指标 ${index + 1} 单位`}
                    maxLength={32}
                    placeholder="单位"
                    style={{ width: 64 }}
                    value={row.unit}
                    onChange={(event) => updateRow(index, { unit: event.target.value })}
                  />
                  <select
                    aria-label={`指标 ${index + 1} 样式`}
                    value={row.format}
                    onChange={(event) => updateRow(index, {
                      format: event.target.value as DeviceFloatingBoardCardRow['format'],
                    })}
                  >
                    <option value="text">文本</option>
                    <option value="percent">百分比条</option>
                    <option value="badge">状态徽标</option>
                  </select>
                  <button
                    type="button"
                    disabled={disabled}
                    aria-label={`删除指标 ${index + 1}`}
                    onClick={() => removeRow(index)}
                  >
                    ×
                  </button>
                </div>
              </label>
            </div>
          ))}
          <button
            type="button"
            disabled={disabled || board.rows.length >= DEVICE_FLOATING_BOARD_MAX_ROWS}
            onClick={addRow}
          >
            + 添加指标行
          </button>
        </fieldset>
      ) : null}

      {showScreenConfig ? (
        <fieldset className="transform-fieldset model-generator-fieldset" disabled={disabled}>
          <legend>中台显示大屏</legend>
          <label
            className="inspector-row"
            onDragOver={(event) => {
              if (!disabled && event.dataTransfer.types.includes(DATA_PLATFORM_SCREEN_ASSET_DRAG_MIME_TYPE)) {
                event.preventDefault();
                event.stopPropagation();
              }
            }}
            onDrop={handleScreenDrop}
          >
            <span>绑定大屏</span>
            <select
              aria-label="绑定中台显示大屏"
              value={selectedScreenKey}
              onChange={(event) => {
                const selected = availableCharts.find(
                  (chart) => `${chart.projectId}:${chart.screenId}` === event.target.value,
                );
                commit({
                  screen: selected?.screenUrl
                    ? {
                        projectId: selected.projectId,
                        screenId: selected.screenId,
                        name: selected.name,
                        screenUrl: selected.screenUrl,
                        ...(selected.thumbnailUrl ? { thumbnailUrl: selected.thumbnailUrl } : {}),
                      }
                    : null,
                });
              }}
            >
              <option value="">未绑定（支持从图表库拖入）</option>
              {board.screen && !availableCharts.some(
                (chart) => `${chart.projectId}:${chart.screenId}` === selectedScreenKey,
              ) ? (
                <option value={selectedScreenKey}>{board.screen.name}（已保存）</option>
              ) : null}
              {availableCharts.map((chart) => (
                <option key={chart.id} value={`${chart.projectId}:${chart.screenId}`}>
                  {chart.name}
                </option>
              ))}
            </select>
          </label>
          <label className="inspector-row">
            <span>最大同时大屏数</span>
            <input
              aria-label="最大同时大屏数"
              type="number"
              min={1}
              max={DEVICE_FLOATING_BOARD_MAX_ACTIVE_IFRAMES}
              step="1"
              value={board.maxActiveIframes}
              onChange={(event) => commitNumber('maxActiveIframes', event.target.value, true)}
            />
          </label>
          <label className="inspector-row">
            <span>交互模式</span>
            <select
              aria-label="大屏交互模式"
              value={board.screenInteractionMode}
              onChange={(event) => commit({
                screenInteractionMode: event.target.value as DeviceFloatingBoardComponent['screenInteractionMode'],
              })}
            >
              <option value="click-popup">点击后弹出清晰交互大屏（推荐）</option>
              <option value="display-only">仅头顶悬浮展示</option>
            </select>
          </label>
        </fieldset>
      ) : null}

      {error ? <p role="alert" className="chart-marker-error">{error}</p> : null}
    </>
  );
}
