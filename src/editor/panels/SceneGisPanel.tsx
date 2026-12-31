import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import {
  DEFAULT_GIS_VECTOR_LAYER_STYLE,
  createDefaultSceneGisConfig,
  resolveGisRuntimeUrl,
  resolveSceneGisConfig,
  type GisBasemapConfig,
  type GisBasemapFilterPreset,
  type GisBasemapProviderKind,
  type GisCoordinateSystem,
  type GisGeoAnchor,
  type GisTilesetLayerConfig,
  type GisVectorLayerConfig,
  type GisVectorPolygonMode,
  type SceneGisConfig,
} from '../model/sceneGis';
import { GIS_BASEMAP_PRESETS } from '../model/sceneGisPresets';
import { extractGeoJsonPolygonsForLightWallFence } from '../model/sceneGisFenceExtract';
import {
  applyPlatformLayerOptionToSceneGis,
  classifyPlatformGisLayerType,
  parseGisPublicLayerOptionsResponse,
  type GisPublicLayerOptionDTO,
} from '../model/sceneGisPlatformLayers';
import { computeSolarAngles } from '../../../electron/shared/geoTransform.ts';
import { resolveRuntimeAssetUrl } from '../../runtime/assets/editorAssetUrl';
import type {
  GisGeoSimulatorStatus,
  GisGeoTelemetrySimulator,
} from '../../runtime/babylon/gis/GisGeoTelemetrySimulator';
import { useEditorStore } from '../store/editorStore';
import { CollapsibleFieldset } from '../ui/CollapsibleFieldset';
import {
  dispatchGisPanelRuntimeAction,
  getGisPlatformBaseUrlSnapshot,
  getGisRuntimeMetricsSnapshot,
  getGisViewportToolSnapshot,
  publishGisPlatformBaseUrl,
  readActiveGisGeoJsonFences,
  setGisViewportToolMode,
  stopGisViewportTool,
  subscribeGisRuntimeMetrics,
  subscribeGisViewportTool,
} from './gisViewportToolState';

type SceneGisPanelProps = {
  readOnly?: boolean;
};

const PLATFORM_LAYERS_WEB_TIMEOUT_MS = 10_000;

function formatDateTimeLocalInput(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function formatBytesMiB(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0.0 MiB';
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}

const SAMPLE_INLINE_GEOJSON = (anchor: GisGeoAnchor): string => {
  const dLng = 0.00045;
  const dLat = 0.00035;
  return JSON.stringify(
    {
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          properties: { name: '园区边界示例', height: 8 },
          geometry: {
            type: 'Polygon',
            coordinates: [[
              [anchor.longitude - dLng, anchor.latitude - dLat],
              [anchor.longitude + dLng, anchor.latitude - dLat],
              [anchor.longitude + dLng, anchor.latitude + dLat],
              [anchor.longitude - dLng, anchor.latitude + dLat],
              [anchor.longitude - dLng, anchor.latitude - dLat],
            ]],
          },
        },
      ],
    },
    null,
    2,
  );
};

export function SceneGisPanel({ readOnly = false }: SceneGisPanelProps) {
  const configured = useEditorStore((state) => state.scene.sceneSettings.gis);
  const runtimeMode = useEditorStore((state) => state.runtimeMode);
  const envSnapshot = useEditorStore((state) => state.environmentRuntimeSnapshot);
  const updateGis = useEditorStore((state) => state.updateSceneGisConfig);
  const syncSolarAngles = useEditorStore((state) => state.syncSceneGisSolarAngles);
  const createFencesFromPolygons = useEditorStore((state) => state.createLightWallFencesFromGisPolygons);
  const pushLog = useEditorStore((state) => state.pushLog);

  const gisMetrics = useSyncExternalStore(
    subscribeGisRuntimeMetrics,
    getGisRuntimeMetricsSnapshot,
    getGisRuntimeMetricsSnapshot,
  );
  const viewportTool = useSyncExternalStore(
    subscribeGisViewportTool,
    getGisViewportToolSnapshot,
    getGisViewportToolSnapshot,
  );

  const [solarTimeText, setSolarTimeText] = useState<string>(() => formatDateTimeLocalInput(new Date()));
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [platformLayers, setPlatformLayers] = useState<GisPublicLayerOptionDTO[]>([]);
  const [platformLayersLoaded, setPlatformLayersLoaded] = useState(false);
  const [inlineDrafts, setInlineDrafts] = useState<Record<string, string>>({});
  const [simStatus, setSimStatus] = useState<GisGeoSimulatorStatus | null>(null);
  const simulatorRef = useRef<GisGeoTelemetrySimulator | null>(null);

  const gis = resolveSceneGisConfig(configured);
  const disabled = readOnly || runtimeMode === 'preview';
  const hasExplicitConfig = configured !== undefined;
  const hasDesktopApi = typeof window !== 'undefined' && Boolean(window.editorApi);

  useEffect(() => {
    if (runtimeMode !== 'preview' && simulatorRef.current) {
      simulatorRef.current.dispose();
      simulatorRef.current = null;
      setSimStatus(null);
    }
  }, [runtimeMode]);

  useEffect(() => () => {
    simulatorRef.current?.dispose();
    simulatorRef.current = null;
  }, []);

  const commitGis = (next: SceneGisConfig, label: string): void => {
    if (disabled) return;
    updateGis(next, label);
  };

  const commitAnchor = (patch: Partial<GisGeoAnchor>, label = '修改 GIS 地理锚点'): void => {
    commitGis({ ...gis, anchor: { ...gis.anchor, ...patch } }, label);
  };

  const commitBasemap = (patch: Partial<GisBasemapConfig>, label = '修改 GIS 瓦片底图配置'): void => {
    commitGis({ ...gis, basemap: { ...gis.basemap, ...patch } }, label);
  };

  const commitTilesetLayers = (nextLayers: GisTilesetLayerConfig[], label = '修改 3D Tiles 倾斜摄影图层'): void => {
    commitGis({ ...gis, tilesetLayers: nextLayers }, label);
  };

  const commitVectorLayers = (nextLayers: GisVectorLayerConfig[], label = '修改 GeoJSON 矢量图层'): void => {
    commitGis({ ...gis, vectorLayers: nextLayers }, label);
  };

  const handleToggleEnabled = (checked: boolean): void => {
    if (disabled) return;
    if (!checked) stopGisViewportTool();
    const base = configured ? gis : createDefaultSceneGisConfig(checked);
    commitGis({ ...base, enabled: checked }, checked ? '启用 GIS 地理融合' : '停用 GIS 地理融合');
  };

  const handleClearGisConfig = (): void => {
    if (disabled || !hasExplicitConfig) return;
    stopGisViewportTool();
    updateGis(null, '清除场景 GIS 配置');
    setStatusMessage('已清除本场景 GIS 配置，场景文件恢复默认无 GIS 状态。');
  };

  const handleLoadPlatformGisLayers = async (): Promise<void> => {
    if (disabled) return;
    setBusyAction('platform-layers');
    try {
      let layers: GisPublicLayerOptionDTO[] = [];
      let baseUrlNote = '';
      if (window.editorApi?.listPlatformGisLayers) {
        const res = await window.editorApi.listPlatformGisLayers();
        layers = res.layers;
        if (res.baseUrl) {
          publishGisPlatformBaseUrl(res.baseUrl);
          baseUrlNote = `（桌面预览自动通过 ${res.baseUrl} 加载，导出 DIST 保持站内相对路径）`;
        }
      } else {
        const controller = new AbortController();
        const timer = window.setTimeout(() => controller.abort(), PLATFORM_LAYERS_WEB_TIMEOUT_MS);
        try {
          const response = await fetch(
            resolveGisRuntimeUrl('/api/v1/gis/public/layers/options', undefined, getGisPlatformBaseUrlSnapshot()),
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json; charset=utf-8', Accept: 'application/json' },
              body: JSON.stringify({}),
              signal: controller.signal,
            },
          );
          if (!response.ok) throw new Error(`拉取中台 GIS 图层失败（HTTP ${response.status}）`);
          const json: unknown = await response.json();
          layers = parseGisPublicLayerOptionsResponse(json);
        } catch (err) {
          if (err instanceof Error && err.name === 'AbortError') {
            throw new Error('拉取中台 GIS 图层请求超时（10s），请检查网络与中台地址。', { cause: err });
          }
          throw err;
        } finally {
          window.clearTimeout(timer);
        }
      }
      setPlatformLayers(layers);
      setPlatformLayersLoaded(true);
      setStatusMessage(
        layers.length > 0
          ? `已从中台拉取 ${layers.length} 个可用 GIS 图层，点击下方“一键填入”即可写入配置${baseUrlNote}。`
          : '数据中台暂无已发布的公共 GIS 图层。',
      );
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      setStatusMessage(`拉取中台 GIS 图层失败：${msg}`);
      pushLog(`拉取中台 GIS 图层失败：${msg}`);
    } finally {
      setBusyAction(null);
    }
  };

  const handleApplyPlatformLayer = (option: GisPublicLayerOptionDTO): void => {
    if (disabled) return;
    const applied = applyPlatformLayerOptionToSceneGis(gis, option);
    commitGis(applied.next, `从中台填入 GIS 图层：${option.name}`);
    setStatusMessage(applied.summary);
  };

  const handleToggleGeoSimulator = async (): Promise<void> => {
    if (!gis.enabled) {
      setStatusMessage('请先启用 GIS 地理融合后再启动 GPS 轨迹试跑。');
      return;
    }
    if (simulatorRef.current) {
      simulatorRef.current.dispose();
      simulatorRef.current = null;
      setSimStatus(null);
      setStatusMessage('已停止室外 GPS 轨迹试跑。');
      return;
    }
    if (runtimeMode !== 'preview') {
      setStatusMessage('请先点击顶部“运行预览”进入预览态，再点击一键试跑 GPS 轨迹。');
      return;
    }
    setBusyAction('geo-sim');
    try {
      const { GisGeoTelemetrySimulator: SimCtor } = await import(
        '../../runtime/babylon/gis/GisGeoTelemetrySimulator'
      );
      const state = useEditorStore.getState();
      const sim = new SimCtor({
        sceneDocument: state.scene,
        gisConfig: gis,
        geoJsonFences: readActiveGisGeoJsonFences(),
        pushLog,
        onStatusChange: (nextStatus) => setSimStatus(nextStatus),
      });
      const started = sim.start();
      if (started.running) {
        simulatorRef.current = sim;
      } else {
        sim.dispose();
      }
      setSimStatus(started);
      setStatusMessage(started.summary);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      setStatusMessage(`启动 GPS 轨迹试跑失败：${msg}`);
    } finally {
      setBusyAction(null);
    }
  };

  const handleSyncSolar = (): void => {
    const parsedDate = solarTimeText ? new Date(solarTimeText) : new Date();
    const dateUtc = Number.isFinite(parsedDate.getTime()) ? parsedDate : new Date();
    const solar = computeSolarAngles(
      gis.anchor.longitude,
      gis.anchor.latitude,
      dateUtc,
      gis.anchor.northYawDegrees,
      gis.anchor.crs,
    );
    const res = syncSolarAngles(solar);
    setStatusMessage(res.message);
  };

  const handlePresetChange = (presetId: string): void => {
    if (disabled) return;
    const preset = GIS_BASEMAP_PRESETS.find((item) => item.id === presetId);
    if (!preset) return;
    if (preset.id === 'custom') {
      commitBasemap({ presetId: 'custom' }, '切换自定义 GIS 底图');
      return;
    }
    commitBasemap(
      {
        presetId: preset.id,
        providerKind: preset.providerKind,
        crs: preset.crs,
        urlTemplate: preset.urlTemplate,
        minZoom: preset.minZoom,
        maxZoom: preset.maxZoom,
      },
      `切换 GIS 底图预设：${preset.label}`,
    );
  };

  const handlePickOfflineTileDir = async (): Promise<void> => {
    if (disabled || !window.editorApi?.pickGisOfflineTileDirectory) return;
    setBusyAction('offline-tiles');
    try {
      const result = await window.editorApi.pickGisOfflineTileDirectory();
      if (result.canceled || !result.localRootUrl) return;
      commitBasemap(
        {
          visible: true,
          providerKind: 'offline-local-xyz',
          presetId: 'custom',
          localRootUrl: result.localRootUrl,
          tileExtension: result.tileExtension,
          minZoom: result.minZoom,
          maxZoom: result.maxZoom,
        },
        '绑定本地离线 XYZ 瓦片目录',
      );
      setStatusMessage(
        `已绑定离线目录「${result.displayName}」：层级 Z${result.minZoom}–Z${result.maxZoom}（.${result.tileExtension}，抽样 ${result.sampledTileCount} 张）。`,
      );
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      setStatusMessage(msg);
      pushLog(`选择离线瓦片目录失败：${msg}`);
    } finally {
      setBusyAction(null);
    }
  };

  const handleGenerateEnvironmentCutout = (): void => {
    if (disabled) return;
    const bounds = envSnapshot.bounds;
    if (!bounds) {
      setStatusMessage('当前场景尚未加载环境模型包围盒，无法自动生成地基挖洞。');
      return;
    }
    const pad = 0.5;
    const minX = Math.round((bounds.minimum.x - pad) * 100) / 100;
    const maxX = Math.round((bounds.maximum.x + pad) * 100) / 100;
    const minZ = Math.round((bounds.minimum.z - pad) * 100) / 100;
    const maxZ = Math.round((bounds.maximum.z + pad) * 100) / 100;
    const rect = [
      { x: minX, z: minZ },
      { x: maxX, z: minZ },
      { x: maxX, z: maxZ },
      { x: minX, z: maxZ },
    ];
    commitBasemap(
      { cutoutPolygons: [rect] },
      '按环境模型包围盒生成 GIS 底图地基挖洞',
    );
    setStatusMessage(`已生成地基挖洞：X[${minX}, ${maxX}]m, Z[${minZ}, ${maxZ}]m。`);
  };

  const handleAddTilesetUrl = (): void => {
    if (disabled) return;
    const id = `tileset-${Date.now().toString(36)}`;
    const next: GisTilesetLayerConfig = {
      id,
      name: `倾斜摄影 ${gis.tilesetLayers.length + 1}`,
      visible: true,
      sourceKind: 'url',
      url: '',
      sourceUpAxis: 'z-up',
      geoAlignMode: 'auto-anchor',
      offsetMeters: { x: 0, y: 0, z: 0 },
      yawDegrees: 0,
      scale: 1,
      maxScreenSpaceError: 16,
      maxCacheMiB: 256,
    };
    commitTilesetLayers([...gis.tilesetLayers, next], '新增 3D Tiles 倾斜摄影图层');
  };

  const handlePickLocalTileset = async (): Promise<void> => {
    if (disabled || !window.editorApi?.pickGisTilesetFile) return;
    setBusyAction('pick-tileset');
    try {
      const result = await window.editorApi.pickGisTilesetFile();
      if (result.canceled || !result.sourceUrl) return;
      const id = `tileset-${Date.now().toString(36)}`;
      const next: GisTilesetLayerConfig = {
        id,
        name: result.displayName || `本地倾斜摄影 ${gis.tilesetLayers.length + 1}`,
        visible: true,
        sourceKind: 'local-file',
        url: result.sourceUrl,
        sourceUpAxis: 'z-up',
        geoAlignMode: result.boundingVolumeKind === 'region' || result.hasTransform ? 'auto-anchor' : 'local-origin',
        offsetMeters: { x: 0, y: 0, z: 0 },
        yawDegrees: 0,
        scale: 1,
        maxScreenSpaceError: 16,
        maxCacheMiB: 256,
      };
      commitTilesetLayers([...gis.tilesetLayers, next], '导入本地 3D Tiles 倾斜摄影');
      setStatusMessage(
        `已加载本地 3D Tiles（v${result.assetVersion}，包围体：${result.boundingVolumeKind}）；发布 Web 时请补充发布态 URL。`,
      );
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      setStatusMessage(msg);
      pushLog(`选择本地 tileset.json 失败：${msg}`);
    } finally {
      setBusyAction(null);
    }
  };

  const handleAddVectorUrl = (): void => {
    if (disabled) return;
    const id = `vector-${Date.now().toString(36)}`;
    const next: GisVectorLayerConfig = {
      id,
      name: `矢量图层 ${gis.vectorLayers.length + 1}`,
      visible: true,
      sourceKind: 'url',
      sourceUrl: '',
      crs: gis.anchor.crs,
      elevationOffsetMeters: 0,
      style: { ...DEFAULT_GIS_VECTOR_LAYER_STYLE },
    };
    commitVectorLayers([...gis.vectorLayers, next], '新增 URL GeoJSON 矢量图层');
  };

  const handleAddVectorInlineSample = (): void => {
    if (disabled) return;
    const id = `vector-${Date.now().toString(36)}`;
    const next: GisVectorLayerConfig = {
      id,
      name: `园区红线示例 ${gis.vectorLayers.length + 1}`,
      visible: true,
      sourceKind: 'inline',
      inlineGeoJson: SAMPLE_INLINE_GEOJSON(gis.anchor),
      crs: gis.anchor.crs,
      elevationOffsetMeters: 0,
      style: { ...DEFAULT_GIS_VECTOR_LAYER_STYLE, polygonMode: 'light-wall-fence', polygonColor: '#22d3ee' },
    };
    commitVectorLayers([...gis.vectorLayers, next], '新增内联 GeoJSON 矢量示例');
  };

  const handleImportLocalGeoJson = async (): Promise<void> => {
    if (disabled || !window.editorApi?.importGisGeoJsonFile) return;
    setBusyAction('import-geojson');
    try {
      const result = await window.editorApi.importGisGeoJsonFile();
      if (result.canceled || !result.sourceUrl) return;
      const id = `vector-${Date.now().toString(36)}`;
      const next: GisVectorLayerConfig = {
        id,
        name: result.fileName?.replace(/\.(geo)?json$/i, '') || `矢量图层 ${gis.vectorLayers.length + 1}`,
        visible: true,
        sourceKind: 'local-file',
        sourceUrl: result.sourceUrl,
        crs: gis.anchor.crs,
        elevationOffsetMeters: 0,
        style: { ...DEFAULT_GIS_VECTOR_LAYER_STYLE },
      };
      commitVectorLayers([...gis.vectorLayers, next], '导入本地 GeoJSON 矢量图层');
      setStatusMessage(
        `已导入「${result.fileName}」（${result.featureCount} 个要素，${(result.fileSizeBytes / 1024).toFixed(1)} KB），导出 SOURCE/DIST 时自动打包。`,
      );
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      setStatusMessage(msg);
      pushLog(`导入 GeoJSON 失败：${msg}`);
    } finally {
      setBusyAction(null);
    }
  };

  const handleConvertLayerToLightWallFences = async (layer: GisVectorLayerConfig): Promise<void> => {
    if (disabled) return;
    setBusyAction(`convert-${layer.id}`);
    try {
      let text = '';
      if (layer.sourceKind === 'inline') {
        text = layer.inlineGeoJson ?? '';
      } else if (layer.sourceUrl) {
        const resolved = resolveGisRuntimeUrl(
          resolveRuntimeAssetUrl(layer.sourceUrl),
          undefined,
          getGisPlatformBaseUrlSnapshot(),
        );
        const res = await fetch(resolved);
        if (!res.ok) throw new Error(`读取矢量文件失败（HTTP ${res.status}）`);
        text = await res.text();
      }
      if (!text.trim()) {
        setStatusMessage('该图层尚无有效的 GeoJSON 数据，无法生成光墙围栏。');
        return;
      }
      const polygons = extractGeoJsonPolygonsForLightWallFence(text, gis.anchor, layer.crs);
      if (polygons.length === 0) {
        setStatusMessage('未在该 GeoJSON 中提取到合法的闭合面要素（Polygon/MultiPolygon）。');
        return;
      }
      const count = createFencesFromPolygons(polygons, {
        height: layer.style.defaultExtrudeHeightMeters,
        color: layer.style.polygonColor,
        opacity: layer.style.polygonOpacity,
        elevation: layer.elevationOffsetMeters,
      });
      setStatusMessage(`已从「${layer.name}」生成 ${count} 个可独立编辑的光墙围栏实体（支持撤销）。`);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      setStatusMessage(msg);
    } finally {
      setBusyAction(null);
    }
  };

  function renderNumberField(options: {
    keyId: string;
    label: string;
    value: number;
    min: number;
    max: number;
    step: number;
    onCommit: (v: number) => void;
  }) {
    return (
      <label className="inspector-row" key={options.keyId}>
        <span>{options.label}</span>
        <input
          key={`${options.keyId}-${options.value}`}
          type="number"
          min={options.min}
          max={options.max}
          step={options.step}
          defaultValue={options.value}
          disabled={disabled}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur();
          }}
          onBlur={(e) => {
            const parsed = Number(e.currentTarget.value.trim());
            if (Number.isFinite(parsed)) {
              const clamped = Math.min(options.max, Math.max(options.min, parsed));
              options.onCommit(clamped);
              e.currentTarget.value = String(clamped);
            } else {
              e.currentTarget.value = String(options.value);
            }
          }}
        />
      </label>
    );
  }

  return (
    <CollapsibleFieldset title="地理与 GIS（实景融合）" className="scene-gis-panel">
      <p className="muted">
        {gis.enabled
          ? 'GIS 地理融合已启用：原生接入 Babylon.js 米制坐标系与烘焙光照，支持公网在线与内网离线。'
          : '默认关闭且不写入旧场景文件；启用后可叠加瓦片底图、倾斜摄影 3D Tiles 与 GeoJSON 矢量图层。'}
      </p>

      <label className="inspector-row">
        <span>启用 GIS 融合</span>
        <input
          aria-label="启用 GIS 融合"
          type="checkbox"
          disabled={disabled}
          checked={gis.enabled}
          onChange={(e) => handleToggleEnabled(e.target.checked)}
        />
      </label>

      <div className="scene-settings-button-row">
        <button
          type="button"
          disabled={!gis.enabled}
          onClick={() => setGisViewportToolMode(viewportTool.mode === 'pick' ? 'off' : 'pick')}
        >
          {viewportTool.mode === 'pick' ? '退出经纬度拾取' : '视口经纬度拾取'}
        </button>
        <button
          type="button"
          disabled={!gis.enabled}
          onClick={() => setGisViewportToolMode(viewportTool.mode === 'measure' ? 'off' : 'measure')}
        >
          {viewportTool.mode === 'measure' ? '退出地理测距' : '视口地理测距'}
        </button>
        <button
          type="button"
          disabled={!gis.enabled}
          onClick={() => setGisViewportToolMode(viewportTool.mode === 'area' ? 'off' : 'area')}
        >
          {viewportTool.mode === 'area' ? '退出面积量测' : '视口面积量测'}
        </button>
        {hasExplicitConfig ? (
          <button type="button" disabled={disabled} onClick={handleClearGisConfig}>
            清除配置
          </button>
        ) : null}
      </div>

      {statusMessage ? <p className="muted">{statusMessage}</p> : null}

      {gis.enabled ? (
        <>
          <span className="scene-effect-title">1. 地理锚点（场景原点 0,0,0）</span>

          <div className="scene-settings-button-row">
            <button
              type="button"
              onClick={() => dispatchGisPanelRuntimeAction({ kind: 'focus-anchor' })}
            >
              聚焦到锚点
            </button>
            <button
              type="button"
              disabled={busyAction === 'geo-sim'}
              onClick={() => void handleToggleGeoSimulator()}
              title="在运行预览态零 MQTT Broker 模拟室外 GPS 设备沿锚点/围栏自动进出巡航"
            >
              {simStatus?.running ? '停止 GPS 轨迹试跑' : '一键试跑 GPS 轨迹'}
            </button>
          </div>
          {simStatus ? <p className="muted">{simStatus.summary}</p> : null}

          <label className="inspector-row">
            <span>锚点坐标系</span>
            <select
              aria-label="锚点坐标系"
              disabled={disabled}
              value={gis.anchor.crs}
              onChange={(e) => commitAnchor({ crs: e.target.value as GisCoordinateSystem })}
            >
              <option value="WGS84">WGS-84（国际 GPS / 天地图 / OSM）</option>
              <option value="GCJ02">GCJ-02（高德 / 腾讯火星坐标）</option>
            </select>
          </label>

          {renderNumberField({
            keyId: 'gis-anchor-lng',
            label: '经度 (°)',
            value: gis.anchor.longitude,
            min: -180,
            max: 180,
            step: 0.0001,
            onCommit: (longitude) => commitAnchor({ longitude }),
          })}
          {renderNumberField({
            keyId: 'gis-anchor-lat',
            label: '纬度 (°)',
            value: gis.anchor.latitude,
            min: -85.05,
            max: 85.05,
            step: 0.0001,
            onCommit: (latitude) => commitAnchor({ latitude }),
          })}
          {renderNumberField({
            keyId: 'gis-anchor-alt',
            label: '海拔 (m)',
            value: gis.anchor.altitudeMeters,
            min: -500,
            max: 9000,
            step: 1,
            onCommit: (altitudeMeters) => commitAnchor({ altitudeMeters }),
          })}
          {renderNumberField({
            keyId: 'gis-anchor-yaw',
            label: '正北偏角 (°)',
            value: gis.anchor.northYawDegrees,
            min: -180,
            max: 180,
            step: 1,
            onCommit: (northYawDegrees) => commitAnchor({ northYawDegrees }),
          })}

          <label className="inspector-row">
            <span>日照时刻</span>
            <input
              type="datetime-local"
              disabled={disabled}
              value={solarTimeText}
              onChange={(e) => setSolarTimeText(e.target.value)}
            />
          </label>
          <div className="scene-settings-button-row">
            <button type="button" disabled={disabled} onClick={handleSyncSolar}>
              按锚点同步真实太阳角
            </button>
          </div>

          <span className="scene-effect-title">从中台选择 GIS 图层</span>
          <div className="scene-settings-button-row">
            <button
              type="button"
              disabled={disabled || busyAction === 'platform-layers'}
              onClick={() => void handleLoadPlatformGisLayers()}
            >
              {busyAction === 'platform-layers' ? '拉取中…' : '拉取中台 GIS 图层'}
            </button>
          </div>
          {platformLayersLoaded && platformLayers.length === 0 ? (
            <p className="muted">中台未返回可用 GIS 图层，请在中台 GIS 图层管理中先发布图层。</p>
          ) : null}
          {platformLayers.length > 0 ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginBottom: 8 }}>
              {platformLayers.map((option) => {
                const kind = classifyPlatformGisLayerType(option.layerType);
                const kindLabel = kind === 'basemap' ? '瓦片底图' : kind === 'tileset' ? '3D Tiles' : 'GeoJSON';
                return (
                  <div
                    key={option.id}
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: 6,
                      border: '1px solid rgba(148, 163, 184, 0.25)',
                      borderRadius: 6,
                      padding: '4px 8px',
                    }}
                  >
                    <div style={{ fontSize: 12, overflow: 'hidden' }}>
                      <div>
                        <strong>{option.name}</strong>
                        {' · '}
                        <span>{kindLabel}</span>
                      </div>
                      <div className="muted" style={{ fontSize: 11, wordBreak: 'break-all' }}>
                        {option.crs}
                        {option.minZoom !== null && option.maxZoom !== null ? ` · Z${option.minZoom}–Z${option.maxZoom}` : ''}
                        {option.tmsFlipY ? ' · TMS' : ''}
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={disabled}
                      onClick={() => handleApplyPlatformLayer(option)}
                    >
                      一键填入
                    </button>
                  </div>
                );
              })}
            </div>
          ) : null}

          <span className="scene-effect-title">
            2. 瓦片底图
            {gisMetrics
              ? `（Z${gisMetrics.basemap.activeZoom} · 可见 ${gisMetrics.basemap.visibleTileCount} · 缓存 ${formatBytesMiB(gisMetrics.basemap.cachedBytes)}${gisMetrics.basemap.failedTileCount > 0 ? ` · 失败 ${gisMetrics.basemap.failedTileCount}` : ''}）`
              : ''}
          </span>

          {gisMetrics && gisMetrics.basemap.failedTileCount > 0 ? (
            <p className="telemetry-runtime-error">
              当前有 {gisMetrics.basemap.failedTileCount} 张底图瓦片加载失败（404 冷却 120s，网络/5xx 自动退避重试）。
            </p>
          ) : null}

          <div className="scene-settings-button-row">
            <button
              type="button"
              disabled={!gis.basemap.visible}
              onClick={() => dispatchGisPanelRuntimeAction({ kind: 'retry-basemap' })}
            >
              重试失败瓦片
            </button>
            <button
              type="button"
              disabled={!gis.basemap.visible}
              onClick={() => dispatchGisPanelRuntimeAction({ kind: 'refresh-basemap' })}
            >
              刷新底图
            </button>
          </div>

          <label className="inspector-row">
            <span>显示瓦片底图</span>
            <input
              aria-label="显示瓦片底图"
              type="checkbox"
              disabled={disabled}
              checked={gis.basemap.visible}
              onChange={(e) => commitBasemap({ visible: e.target.checked })}
            />
          </label>

          <label className="inspector-row">
            <span>底图预设</span>
            <select
              aria-label="GIS 底图预设"
              disabled={disabled}
              value={gis.basemap.presetId ?? 'custom'}
              onChange={(e) => handlePresetChange(e.target.value)}
            >
              {GIS_BASEMAP_PRESETS.map((preset) => (
                <option key={preset.id} value={preset.id} title={preset.description}>
                  {preset.label}
                </option>
              ))}
            </select>
          </label>

          <label className="inspector-row">
            <span>瓦片来源模式</span>
            <select
              aria-label="瓦片来源模式"
              disabled={disabled}
              value={gis.basemap.providerKind}
              onChange={(e) => commitBasemap({ providerKind: e.target.value as GisBasemapProviderKind, presetId: 'custom' })}
            >
              <option value="online-xyz">在线 HTTP(S) XYZ 模板</option>
              <option value="platform-relative-xyz">内网 / 中台相对路径模板</option>
              <option value="offline-local-xyz">桌面端本地离线 XYZ 目录</option>
            </select>
          </label>

          {gis.basemap.providerKind === 'offline-local-xyz' ? (
            <>
              <div className="scene-settings-button-row">
                <button
                  type="button"
                  disabled={disabled || !hasDesktopApi || busyAction === 'offline-tiles'}
                  onClick={() => void handlePickOfflineTileDir()}
                >
                  {busyAction === 'offline-tiles' ? '扫描目录中…' : '选择本地离线 XYZ 目录'}
                </button>
              </div>
              <label className="inspector-row" title="导出 Web DIST 包时自动改写为此托管模板，避免泄露本机目录">
                <span>发布态托管模板</span>
                <input
                  key={`gis-basemap-pub-${gis.basemap.publishedUrlTemplate ?? ''}`}
                  type="text"
                  placeholder="/tiles/{z}/{x}/{y}.png 或 https://..."
                  defaultValue={gis.basemap.publishedUrlTemplate ?? ''}
                  disabled={disabled}
                  onBlur={(e) => commitBasemap({ publishedUrlTemplate: e.currentTarget.value.trim() || undefined })}
                />
              </label>
            </>
          ) : (
            <label className="inspector-row" title="支持 {z}/{x}/{y}、{-y}(TMS)、{s}(子域)">
              <span>瓦片 URL 模板</span>
              <input
                key={`gis-basemap-url-${gis.basemap.urlTemplate}`}
                type="text"
                placeholder="https://.../{z}/{x}/{y}.png 或 /tiles/{z}/{x}/{y}.png"
                defaultValue={gis.basemap.urlTemplate}
                disabled={disabled}
                onBlur={(e) => commitBasemap({ urlTemplate: e.currentTarget.value.trim(), presetId: 'custom' })}
              />
            </label>
          )}

          <label className="inspector-row">
            <span>底图坐标系</span>
            <select
              aria-label="底图坐标系"
              disabled={disabled}
              value={gis.basemap.crs}
              onChange={(e) => commitBasemap({ crs: e.target.value as GisCoordinateSystem })}
            >
              <option value="WGS84">WGS-84</option>
              <option value="GCJ02">GCJ-02（自动双向纠偏）</option>
            </select>
          </label>

          <label className="inspector-row">
            <span>工业色调滤镜</span>
            <select
              aria-label="工业色调滤镜"
              disabled={disabled}
              value={gis.basemap.filterPreset ?? 'original'}
              onChange={(e) => {
                const val = e.target.value as GisBasemapFilterPreset;
                commitBasemap(
                  { filterPreset: val === 'original' ? undefined : val },
                  '修改 GIS 底图色调滤镜',
                );
              }}
            >
              <option value="original">原图（默认）</option>
              <option value="dark-tech">工业暗夜（Dark Tech）</option>
              <option value="tech-blue">科技深蓝（Tech Blue）</option>
              <option value="grayscale">工业灰阶（Grayscale）</option>
            </select>
          </label>

          {renderNumberField({
            keyId: 'gis-basemap-brightness',
            label: '底图亮度',
            value: gis.basemap.brightness ?? 1,
            min: 0.2,
            max: 2.0,
            step: 0.05,
            onCommit: (v) => commitBasemap({ brightness: Math.abs(v - 1) <= 1e-4 ? undefined : v }),
          })}
          {renderNumberField({
            keyId: 'gis-basemap-contrast',
            label: '底图对比度',
            value: gis.basemap.contrast ?? 1,
            min: 0.2,
            max: 2.0,
            step: 0.05,
            onCommit: (v) => commitBasemap({ contrast: Math.abs(v - 1) <= 1e-4 ? undefined : v }),
          })}

          {renderNumberField({
            keyId: 'gis-basemap-elev',
            label: '高程偏移 (m)',
            value: gis.basemap.elevationOffsetMeters,
            min: -500,
            max: 500,
            step: 0.05,
            onCommit: (elevationOffsetMeters) => commitBasemap({ elevationOffsetMeters }),
          })}
          {renderNumberField({
            keyId: 'gis-basemap-opacity',
            label: '不透明度',
            value: gis.basemap.opacity,
            min: 0,
            max: 1,
            step: 0.05,
            onCommit: (opacity) => commitBasemap({ opacity }),
          })}
          {renderNumberField({
            keyId: 'gis-basemap-radius',
            label: '覆盖半径 (m)',
            value: gis.basemap.radiusMeters,
            min: 200,
            max: 50000,
            step: 200,
            onCommit: (radiusMeters) => commitBasemap({ radiusMeters }),
          })}
          {renderNumberField({
            keyId: 'gis-basemap-fade',
            label: '边缘淡出比例',
            value: gis.basemap.fadeEdgeRatio,
            min: 0,
            max: 0.6,
            step: 0.05,
            onCommit: (fadeEdgeRatio) => commitBasemap({ fadeEdgeRatio }),
          })}

          <div className="scene-settings-button-row">
            <button type="button" disabled={disabled} onClick={handleGenerateEnvironmentCutout}>
              按环境包围盒地基挖洞 ({gis.basemap.cutoutPolygons?.length ?? 0})
            </button>
            {(gis.basemap.cutoutPolygons?.length ?? 0) > 0 ? (
              <button
                type="button"
                disabled={disabled}
                onClick={() => commitBasemap({ cutoutPolygons: undefined }, '清除 GIS 底图地基挖洞')}
              >
                清除挖洞
              </button>
            ) : null}
          </div>

          <span className="scene-effect-title">
            3. 倾斜摄影 / 3D Tiles 图层 ({gis.tilesetLayers.length})
          </span>
          <div className="scene-settings-button-row">
            <button type="button" disabled={disabled} onClick={handleAddTilesetUrl}>
              + 添加 URL 图层
            </button>
            <button
              type="button"
              disabled={disabled || !hasDesktopApi || busyAction === 'pick-tileset'}
              onClick={() => void handlePickLocalTileset()}
            >
              {busyAction === 'pick-tileset' ? '预检中…' : '+ 本地 tileset.json'}
            </button>
          </div>

          {gis.tilesetLayers.map((layer, index) => {
            const layerStatus = gisMetrics?.tilesets.layers.find((s) => s.id === layer.id);
            const updateLayer = (patch: Partial<GisTilesetLayerConfig>): void => {
              const next = gis.tilesetLayers.map((item, idx) => (idx === index ? { ...item, ...patch } : item));
              commitTilesetLayers(next);
            };
            return (
              <div
                key={layer.id}
                style={{
                  border: '1px solid rgba(148, 163, 184, 0.25)',
                  borderRadius: 6,
                  padding: '6px 8px',
                  marginBottom: 8,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, marginBottom: 4 }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, flex: 1 }}>
                    <input
                      type="checkbox"
                      disabled={disabled}
                      checked={layer.visible}
                      onChange={(e) => updateLayer({ visible: e.target.checked })}
                    />
                    <input
                      key={`ts-name-${layer.id}-${layer.name}`}
                      aria-label="3D Tiles 图层名称"
                      type="text"
                      defaultValue={layer.name}
                      disabled={disabled}
                      style={{ flex: 1, minWidth: 80, fontWeight: 600 }}
                      onBlur={(e) => {
                        const nextName = e.currentTarget.value.trim();
                        if (nextName && nextName !== layer.name) updateLayer({ name: nextName });
                        else e.currentTarget.value = layer.name;
                      }}
                    />
                  </label>
                  <button
                    type="button"
                    onClick={() => dispatchGisPanelRuntimeAction({ kind: 'focus-tileset', layerId: layer.id })}
                    title="按已加载 3D Tiles 真实包围球聚焦视角"
                  >
                    聚焦
                  </button>
                  <button
                    type="button"
                    onClick={() => dispatchGisPanelRuntimeAction({ kind: 'retry-tileset', layerId: layer.id })}
                    title="重试失败瓦片或重新加载 tileset.json"
                  >
                    重试
                  </button>
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() => commitTilesetLayers(gis.tilesetLayers.filter((_, idx) => idx !== index), '删除 3D Tiles 图层')}
                  >
                    删除
                  </button>
                </div>

                {layerStatus ? (
                  <p className="muted" style={{ margin: '2px 0 6px' }}>
                    状态：{layerStatus.phase} · 瓦片 {layerStatus.visibleTiles}/{layerStatus.totalTiles}
                    {layerStatus.failedTileCount > 0 ? ` · 失败 ${layerStatus.failedTileCount}` : ''}
                    {' · '}显存 {formatBytesMiB(layerStatus.cachedBytes)}
                    {layerStatus.error ? ` · 错误：${layerStatus.error}` : ''}
                  </p>
                ) : null}

                <label className="inspector-row">
                  <span>tileset 地址</span>
                  <input
                    key={`ts-url-${layer.id}-${layer.url}`}
                    type="text"
                    placeholder="https://.../tileset.json 或 /tilesets/.../tileset.json"
                    defaultValue={layer.url}
                    disabled={disabled || layer.sourceKind === 'local-file'}
                    onBlur={(e) => updateLayer({ url: e.currentTarget.value.trim() })}
                  />
                </label>

                {layer.sourceKind === 'local-file' ? (
                  <label className="inspector-row" title="发布 Web 时替换本地 tileset.json 的托管 URL">
                    <span>发布态 URL</span>
                    <input
                      key={`ts-pub-${layer.id}-${layer.publishedUrl ?? ''}`}
                      type="text"
                      placeholder="/tilesets/park/tileset.json"
                      defaultValue={layer.publishedUrl ?? ''}
                      disabled={disabled}
                      onBlur={(e) => updateLayer({ publishedUrl: e.currentTarget.value.trim() || undefined })}
                    />
                  </label>
                ) : null}

                <label className="inspector-row">
                  <span>对齐模式</span>
                  <select
                    disabled={disabled}
                    value={layer.geoAlignMode}
                    onChange={(e) => updateLayer({ geoAlignMode: e.target.value as 'auto-anchor' | 'local-origin' })}
                  >
                    <option value="auto-anchor">按锚点地理配准（ECEF）</option>
                    <option value="local-origin">局部原点放置</option>
                  </select>
                </label>

                <label className="inspector-row">
                  <span>源坐标系上轴</span>
                  <select
                    disabled={disabled}
                    value={layer.sourceUpAxis}
                    onChange={(e) => updateLayer({ sourceUpAxis: e.target.value as 'z-up' | 'y-up' })}
                  >
                    <option value="z-up">Z-Up（标准 OGC 倾斜摄影）</option>
                    <option value="y-up">Y-Up（glTF 局部直出）</option>
                  </select>
                </label>

                {renderNumberField({
                  keyId: `ts-opacity-${layer.id}`,
                  label: '不透明度',
                  value: layer.opacity ?? 1,
                  min: 0.05,
                  max: 1,
                  step: 0.05,
                  onCommit: (v) => updateLayer({ opacity: v >= 0.9999 ? undefined : v }),
                })}
                {renderNumberField({
                  keyId: `ts-off-x-${layer.id}`,
                  label: '水平微调 X (m)',
                  value: layer.offsetMeters.x,
                  min: -100000,
                  max: 100000,
                  step: 0.5,
                  onCommit: (x) => updateLayer({ offsetMeters: { ...layer.offsetMeters, x } }),
                })}
                {renderNumberField({
                  keyId: `ts-off-y-${layer.id}`,
                  label: '高程微调 Y (m)',
                  value: layer.offsetMeters.y,
                  min: -10000,
                  max: 10000,
                  step: 0.5,
                  onCommit: (y) => updateLayer({ offsetMeters: { ...layer.offsetMeters, y } }),
                })}
                {renderNumberField({
                  keyId: `ts-off-z-${layer.id}`,
                  label: '水平微调 Z (m)',
                  value: layer.offsetMeters.z,
                  min: -100000,
                  max: 100000,
                  step: 0.5,
                  onCommit: (z) => updateLayer({ offsetMeters: { ...layer.offsetMeters, z } }),
                })}
                {renderNumberField({
                  keyId: `ts-yaw-${layer.id}`,
                  label: '旋转微调 (°)',
                  value: layer.yawDegrees,
                  min: -180,
                  max: 180,
                  step: 1,
                  onCommit: (yawDegrees) => updateLayer({ yawDegrees }),
                })}
                {renderNumberField({
                  keyId: `ts-scale-${layer.id}`,
                  label: '缩放倍率',
                  value: layer.scale,
                  min: 0.001,
                  max: 1000,
                  step: 0.1,
                  onCommit: (scale) => updateLayer({ scale }),
                })}
                {renderNumberField({
                  keyId: `ts-sse-${layer.id}`,
                  label: 'SSE 误差阈值',
                  value: layer.maxScreenSpaceError,
                  min: 1,
                  max: 256,
                  step: 2,
                  onCommit: (maxScreenSpaceError) => updateLayer({ maxScreenSpaceError }),
                })}
                {renderNumberField({
                  keyId: `ts-cache-${layer.id}`,
                  label: '显存缓存上限 (MiB)',
                  value: layer.maxCacheMiB,
                  min: 32,
                  max: 2048,
                  step: 32,
                  onCommit: (maxCacheMiB) => updateLayer({ maxCacheMiB }),
                })}

                <div className="scene-settings-button-row">
                  <button
                    type="button"
                    disabled={disabled || !envSnapshot.bounds}
                    onClick={() => {
                      const b = envSnapshot.bounds;
                      if (!b) return;
                      updateLayer({
                        flattenPolygons: [
                          {
                            targetElevationMeters: -0.1,
                            points: [
                              { x: b.minimum.x - 0.5, z: b.minimum.z - 0.5 },
                              { x: b.maximum.x + 0.5, z: b.minimum.z - 0.5 },
                              { x: b.maximum.x + 0.5, z: b.maximum.z + 0.5 },
                              { x: b.minimum.x - 0.5, z: b.maximum.z + 0.5 },
                            ],
                          },
                        ],
                      });
                    }}
                  >
                    按环境包围盒压平 ({layer.flattenPolygons?.length ?? 0})
                  </button>
                  {(layer.flattenPolygons?.length ?? 0) > 0 ? (
                    <button
                      type="button"
                      disabled={disabled}
                      onClick={() => updateLayer({ flattenPolygons: undefined })}
                    >
                      清空压平
                    </button>
                  ) : null}
                </div>
              </div>
            );
          })}

          <span className="scene-effect-title">
            4. GeoJSON 矢量图层 ({gis.vectorLayers.length})
          </span>
          <div className="scene-settings-button-row">
            <button
              type="button"
              disabled={disabled || !hasDesktopApi || busyAction === 'import-geojson'}
              onClick={() => void handleImportLocalGeoJson()}
            >
              {busyAction === 'import-geojson' ? '导入中…' : '+ 导入 .geojson'}
            </button>
            <button type="button" disabled={disabled} onClick={handleAddVectorUrl}>
              + 添加 URL
            </button>
            <button type="button" disabled={disabled} onClick={handleAddVectorInlineSample}>
              + 园区围栏示例
            </button>
          </div>

          {gis.vectorLayers.map((layer, index) => {
            const vStatus = gisMetrics?.vectors.layers.find((s) => s.id === layer.id);
            const updateLayer = (patch: Partial<GisVectorLayerConfig>): void => {
              const next = gis.vectorLayers.map((item, idx) => (idx === index ? { ...item, ...patch } : item));
              commitVectorLayers(next);
            };
            const updateStyle = (patch: Partial<GisVectorLayerConfig['style']>): void => {
              updateLayer({ style: { ...layer.style, ...patch } });
            };
            const inlineDraftValue = inlineDrafts[layer.id] ?? layer.inlineGeoJson ?? '';

            return (
              <div
                key={layer.id}
                style={{
                  border: '1px solid rgba(148, 163, 184, 0.25)',
                  borderRadius: 6,
                  padding: '6px 8px',
                  marginBottom: 8,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, marginBottom: 4 }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, flex: 1 }}>
                    <input
                      type="checkbox"
                      disabled={disabled}
                      checked={layer.visible}
                      onChange={(e) => updateLayer({ visible: e.target.checked })}
                    />
                    <input
                      key={`vec-name-${layer.id}-${layer.name}`}
                      aria-label="GeoJSON 图层名称"
                      type="text"
                      defaultValue={layer.name}
                      disabled={disabled}
                      style={{ flex: 1, minWidth: 80, fontWeight: 600 }}
                      onBlur={(e) => {
                        const nextName = e.currentTarget.value.trim();
                        if (nextName && nextName !== layer.name) updateLayer({ name: nextName });
                        else e.currentTarget.value = layer.name;
                      }}
                    />
                  </label>
                  <button
                    type="button"
                    onClick={() => dispatchGisPanelRuntimeAction({ kind: 'focus-vector', layerId: layer.id })}
                    title="聚焦到该矢量图层包围盒"
                  >
                    聚焦
                  </button>
                  <button
                    type="button"
                    onClick={() => dispatchGisPanelRuntimeAction({ kind: 'retry-vector', layerId: layer.id })}
                    title="重新加载并重建该矢量图层"
                  >
                    重试
                  </button>
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() => commitVectorLayers(gis.vectorLayers.filter((_, idx) => idx !== index), '删除 GeoJSON 矢量图层')}
                  >
                    删除
                  </button>
                </div>

                {vStatus ? (
                  <p className="muted" style={{ margin: '2px 0 6px' }}>
                    状态：{vStatus.phase} · 点 {vStatus.pointCount} / 线 {vStatus.lineCount} / 面 {vStatus.polygonCount}
                    {vStatus.truncatedLabelCount > 0 ? ` · 标签超限截断 ${vStatus.truncatedLabelCount} 个` : ''}
                    {vStatus.error ? ` · 错误：${vStatus.error}` : ''}
                  </p>
                ) : null}

                {layer.sourceKind === 'url' ? (
                  <label className="inspector-row">
                    <span>GeoJSON URL</span>
                    <input
                      key={`vec-url-${layer.id}-${layer.sourceUrl ?? ''}`}
                      type="text"
                      placeholder="https://.../park.geojson 或 /gis/park.geojson"
                      defaultValue={layer.sourceUrl ?? ''}
                      disabled={disabled}
                      onBlur={(e) => updateLayer({ sourceUrl: e.currentTarget.value.trim() || undefined })}
                    />
                  </label>
                ) : null}

                {layer.sourceKind === 'inline' ? (
                  <details style={{ marginBottom: 6 }}>
                    <summary style={{ cursor: 'pointer', fontSize: 12 }}>编辑内联 GeoJSON 数据</summary>
                    <textarea
                      aria-label="内联 GeoJSON 文本"
                      disabled={disabled}
                      rows={6}
                      style={{ width: '100%', fontFamily: 'monospace', fontSize: 11, marginTop: 4 }}
                      value={inlineDraftValue}
                      onChange={(e) => setInlineDrafts((prev) => ({ ...prev, [layer.id]: e.target.value }))}
                    />
                    <div className="scene-settings-button-row" style={{ marginTop: 4 }}>
                      <button
                        type="button"
                        disabled={disabled}
                        onClick={() => {
                          try {
                            const parsed: unknown = JSON.parse(inlineDraftValue);
                            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
                              throw new Error('根节点必须是 GeoJSON 对象');
                            }
                            updateLayer({ inlineGeoJson: inlineDraftValue });
                            setStatusMessage(`已保存内联 GeoJSON「${layer.name}」。`);
                          } catch (err) {
                            setStatusMessage(`内联 GeoJSON 语法无效：${err instanceof Error ? err.message : String(err)}`);
                          }
                        }}
                      >
                        校验并保存 JSON
                      </button>
                    </div>
                  </details>
                ) : null}

                <label className="inspector-row">
                  <span>矢量坐标系</span>
                  <select
                    disabled={disabled}
                    value={layer.crs}
                    onChange={(e) => updateLayer({ crs: e.target.value as GisCoordinateSystem })}
                  >
                    <option value="WGS84">WGS-84</option>
                    <option value="GCJ02">GCJ-02</option>
                  </select>
                </label>

                {renderNumberField({
                  keyId: `vec-elev-${layer.id}`,
                  label: '高程偏移 (m)',
                  value: layer.elevationOffsetMeters,
                  min: -500,
                  max: 500,
                  step: 0.1,
                  onCommit: (elevationOffsetMeters) => updateLayer({ elevationOffsetMeters }),
                })}

                <label className="inspector-row">
                  <span>允许点击查属性</span>
                  <input
                    aria-label="允许点击查属性"
                    type="checkbox"
                    disabled={disabled}
                    checked={layer.pickable === true}
                    onChange={(e) => updateLayer({ pickable: e.target.checked ? true : undefined })}
                  />
                </label>

                <label className="inspector-row">
                  <span>面渲染模式</span>
                  <select
                    disabled={disabled}
                    value={layer.style.polygonMode}
                    onChange={(e) => updateStyle({ polygonMode: e.target.value as GisVectorPolygonMode })}
                  >
                    <option value="flat">贴地着色多边形</option>
                    <option value="extrude">3D 建筑白模挤出</option>
                    <option value="light-wall-fence">动态光墙围栏</option>
                  </select>
                </label>

                <label className="inspector-row">
                  <span>面颜色</span>
                  <input
                    type="color"
                    disabled={disabled}
                    value={layer.style.polygonColor}
                    onChange={(e) => updateStyle({ polygonColor: e.target.value })}
                  />
                </label>

                {renderNumberField({
                  keyId: `vec-poly-opacity-${layer.id}`,
                  label: '面不透明度',
                  value: layer.style.polygonOpacity,
                  min: 0.05,
                  max: 1,
                  step: 0.05,
                  onCommit: (polygonOpacity) => updateStyle({ polygonOpacity }),
                })}

                <label className="inspector-row">
                  <span>高度属性字段</span>
                  <input
                    key={`vec-hprop-${layer.id}-${layer.style.extrudeHeightProperty ?? ''}`}
                    type="text"
                    placeholder="默认 height"
                    defaultValue={layer.style.extrudeHeightProperty ?? ''}
                    disabled={disabled}
                    onBlur={(e) => updateStyle({ extrudeHeightProperty: e.currentTarget.value.trim() || undefined })}
                  />
                </label>

                {renderNumberField({
                  keyId: `vec-height-${layer.id}`,
                  label: '默认挤出/光墙高 (m)',
                  value: layer.style.defaultExtrudeHeightMeters,
                  min: 0.5,
                  max: 1000,
                  step: 1,
                  onCommit: (defaultExtrudeHeightMeters) => updateStyle({ defaultExtrudeHeightMeters }),
                })}

                <label className="inspector-row">
                  <span>点颜色</span>
                  <input
                    type="color"
                    disabled={disabled}
                    value={layer.style.pointColor}
                    onChange={(e) => updateStyle({ pointColor: e.target.value })}
                  />
                </label>
                {renderNumberField({
                  keyId: `vec-pt-size-${layer.id}`,
                  label: '点尺寸 (m)',
                  value: layer.style.pointSizeMeters,
                  min: 0.2,
                  max: 200,
                  step: 0.5,
                  onCommit: (pointSizeMeters) => updateStyle({ pointSizeMeters }),
                })}
                <label className="inspector-row">
                  <span>显示点标签</span>
                  <input
                    type="checkbox"
                    disabled={disabled}
                    checked={layer.style.showPointLabel}
                    onChange={(e) => updateStyle({ showPointLabel: e.target.checked })}
                  />
                </label>
                <label className="inspector-row">
                  <span>标签属性字段</span>
                  <input
                    key={`vec-lprop-${layer.id}-${layer.style.labelProperty ?? ''}`}
                    type="text"
                    placeholder="默认 name"
                    defaultValue={layer.style.labelProperty ?? ''}
                    disabled={disabled}
                    onBlur={(e) => updateStyle({ labelProperty: e.currentTarget.value.trim() || undefined })}
                  />
                </label>

                <label className="inspector-row">
                  <span>线颜色</span>
                  <input
                    type="color"
                    disabled={disabled}
                    value={layer.style.lineColor}
                    onChange={(e) => updateStyle({ lineColor: e.target.value })}
                  />
                </label>
                {renderNumberField({
                  keyId: `vec-line-width-${layer.id}`,
                  label: '线宽 (m)',
                  value: layer.style.lineWidthMeters,
                  min: 0.1,
                  max: 100,
                  step: 0.2,
                  onCommit: (lineWidthMeters) => updateStyle({ lineWidthMeters }),
                })}
                {renderNumberField({
                  keyId: `vec-line-elev-${layer.id}`,
                  label: '线高程 (m)',
                  value: layer.style.lineElevationMeters,
                  min: -100,
                  max: 500,
                  step: 0.1,
                  onCommit: (lineElevationMeters) => updateStyle({ lineElevationMeters }),
                })}

                <div className="scene-settings-button-row">
                  <button
                    type="button"
                    disabled={disabled || busyAction === `convert-${layer.id}`}
                    onClick={() => void handleConvertLayerToLightWallFences(layer)}
                    title="将该 GeoJSON 中的闭合面要素提取并生成独立的 LightWallFence 可编辑实体"
                  >
                    {busyAction === `convert-${layer.id}` ? '转换中…' : '一键转为独立光墙围栏实体'}
                  </button>
                </div>
              </div>
            );
          })}
        </>
      ) : null}
    </CollapsibleFieldset>
  );
}

export default SceneGisPanel;
