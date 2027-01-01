import { lazy, Suspense, useEffect, useId, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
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
import { HelpTip } from '../ui/HelpTip';
import './SceneGisPanel.css';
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

const GisBlenderModelingDialog = lazy(() => import('./GisBlenderModelingDialog'));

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

function GisSectionHeading({
  icon,
  title,
  tipLabel,
  tipTitle,
  tip,
}: {
  icon: ReactNode;
  title: ReactNode;
  tipLabel: string;
  tipTitle: string;
  tip: ReactNode;
}) {
  return (
    <div className="gis-section-heading">
      <span className="gis-section-heading-main">
        {icon}
        <span>{title}</span>
      </span>
      <HelpTip label={tipLabel} title={tipTitle}>
        {tip}
      </HelpTip>
    </div>
  );
}

function GisFieldRow({
  label,
  htmlFor,
  tipLabel,
  tipTitle,
  tip,
  children,
}: {
  label: string;
  htmlFor?: string;
  tipLabel?: string;
  tipTitle?: string;
  tip?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="inspector-row">
      <span className="gis-field-label">
        {htmlFor ? <label htmlFor={htmlFor}>{label}</label> : <span>{label}</span>}
        {tip ? (
          <HelpTip label={tipLabel ?? `${label}说明`} title={tipTitle ?? label}>
            {tip}
          </HelpTip>
        ) : null}
      </span>
      {children}
    </div>
  );
}

function GisUsageGuide() {
  return (
    <details className="gis-guide-details">
      <summary className="gis-guide-summary">
        <svg className="gis-guide-chevron" viewBox="0 0 12 12" aria-hidden="true" focusable="false">
          <path d="m3 4.5 3 3 3-3" />
        </svg>
        <svg className="gis-guide-book-icon" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
          <path d="M2.5 3.2A1.7 1.7 0 0 1 4.2 1.5H8v12H4.2a1.7 1.7 0 0 0-1.7 1.5V3.2Z" />
          <path d="M13.5 3.2a1.7 1.7 0 0 0-1.7-1.7H8v12h3.8a1.7 1.7 0 0 1 1.7 1.5V3.2Z" />
        </svg>
        <span>GIS 使用说明</span>
        <span className="gis-guide-badge">4 步上手</span>
      </summary>
      <div className="gis-guide-content">
        <div className="gis-guide-block">
          <div className="gis-guide-block-title">快速配置 4 步（所有操作支持 Ctrl+Z 撤销）</div>
          <ol className="gis-guide-steps">
            <li>
              <strong>钉地理锚点</strong>：勾选「启用 GIS 融合」，填写厂房原点 <code>(0,0,0)</code>{' '}
              的经纬度、海拔、正北偏角与坐标系（GPS/天地图选 <code>WGS-84</code>，高德选{' '}
              <code>GCJ-02</code>），可按时刻一键同步真实太阳光。
            </li>
            <li>
              <strong>铺瓦片底图</strong>：开启「显示瓦片底图」，选用内置预设、本地离线{' '}
              <code>{'{z}/{x}/{y}'}</code> 目录，或点「拉取中台 GIS 图层」一键填入；若底图穿透厂房地面，点「按环境包围盒地基挖洞」。
            </li>
            <li>
              <strong>叠 3D Tiles 倾斜摄影</strong>：添加中台/公网 URL 或本地{' '}
              <code>tileset.json</code>（支持 <code>.glb</code>/<code>.gltf</code>/
              <code>.b3dm</code>）；粗糙航拍网格遮挡厂房时点「按环境包围盒压平」。
            </li>
            <li>
              <strong>加 GeoJSON 矢量与围栏</strong>：导入 <code>.geojson</code>{' '}
              或添加园区围栏示例，支持贴地着色、3D 白模挤出与动态光墙围栏，可一键转为独立可编辑光墙实体。
            </li>
          </ol>
        </div>

        <div className="gis-guide-block">
          <div className="gis-guide-block-title">联动玩法与快捷入口</div>
          <ul className="gis-guide-list">
            <li>
              <strong>视口测量</strong>：使用下方拾取/测距/测面按钮在画面左键点选，按{' '}
              <code>Backspace</code> 或短右键撤销上一点，<code>Esc</code> 退出。
            </li>
            <li>
              <strong>室外 GPS / 北斗与电子围栏</strong>：选中车辆或设备产生器，在右侧 Inspector 的「室外 GPS / 北斗定位」切为{' '}
              <code>WGS-84</code> / <code>GCJ-02</code> 并开启轨迹与围栏告警；点击顶部「运行预览」后，可点下方「一键试跑 GPS 轨迹」免 MQTT 体验。
            </li>
            <li>
              <strong>地理飞行开场</strong>：在上方「开场动画」中切换为「动态地理飞行下钻（gis-fly-in）」，目标留空将自动飞向当前 GIS 锚点。
            </li>
            <li>
              <strong>中台图层与 AI 快捷配准</strong>：可在数据中台「GIS 图层」统一上传托管离线瓦片/3D Tiles/GeoJSON；若已授权内置智能体，可点「🌍 GIS 实景配准」自动完成全套配置。
            </li>
            <li>
              <strong>GIS + Blender 1:1 环境建模</strong>：点击下方「GIS + Blender 1:1 环境建模工作台…」打开工作台（先配置本机
              Blender 引擎，按页签 1→4 选址清洗、精修光照、一键构建并可做 360°/FPV 航拍；入口及工作台各步骤均提供{' '}
              <code>?</code> 图标详细用法）。
            </li>
          </ul>
        </div>

        <div className="gis-guide-warn">
          <strong>发布防踩坑：</strong>本地导入的轻量 GeoJSON（≤ 16 MiB）会自动打进发布包；大体积本机离线瓦片目录与本地{' '}
          <code>tileset.json</code> 不会塞入发布包，导出 Web 前请填写「发布态托管模板 / 发布态 URL」或直接选用中台托管图层。
        </div>
      </div>
    </details>
  );
}

export function SceneGisPanel({ readOnly = false }: SceneGisPanelProps) {
  const idPrefix = useId();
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
  const [blenderModelingOpen, setBlenderModelingOpen] = useState(false);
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
    tip?: ReactNode;
    tipTitle?: string;
    onCommit: (v: number) => void;
  }) {
    const inputId = `${idPrefix}-${options.keyId}`;
    return (
      <GisFieldRow
        key={options.keyId}
        htmlFor={inputId}
        label={options.label}
        tip={options.tip}
        tipTitle={options.tipTitle}
      >
        <input
          id={inputId}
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
      </GisFieldRow>
    );
  }

  return (
    <CollapsibleFieldset title="地理与 GIS（实景融合）" className="scene-gis-panel">
      <GisUsageGuide />

      <p className="muted">
        {gis.enabled
          ? 'GIS 地理融合已启用：原生接入 Babylon.js 米制坐标系与烘焙光照，支持公网在线与内网离线。'
          : '默认关闭且不写入旧场景文件；启用后可叠加瓦片底图、倾斜摄影 3D Tiles 与 GeoJSON 矢量图层。'}
      </p>

      <GisFieldRow
        htmlFor={`${idPrefix}-gis-enabled`}
        label="启用 GIS 融合"
        tip={
          <p>
            默认关闭且绝不改写旧场景文件。勾选后按需懒加载 GIS 运行时，并自动放宽大视距相机范围，适配广域厂区与周边实景；全部改动支持{' '}
            <code>Ctrl+Z</code> / <code>Ctrl+Y</code> 撤销重做。
          </p>
        }
      >
        <input
          id={`${idPrefix}-gis-enabled`}
          aria-label="启用 GIS 融合"
          type="checkbox"
          disabled={disabled}
          checked={gis.enabled}
          onChange={(e) => handleToggleEnabled(e.target.checked)}
        />
      </GisFieldRow>

      <div className="gis-toolbar-header">
        <span>视口地理测量工具</span>
        <HelpTip label="视口地理测量工具说明" title="视口经纬度拾取 / 测距 / 测面">
          <p>启用 GIS 后，点击按钮并在 3D 视口左键点击底图或模型：</p>
          <ul>
            <li>
              <strong>经纬度拾取</strong>：实时反算 WGS-84 / GCJ-02 经纬度、海拔与米制坐标。
            </li>
            <li>
              <strong>地理测距 / 面积量测</strong>：连续布点按地球球面公式计算分段距、总长或闭合面积（上限 64 点）。
            </li>
          </ul>
          <p>
            按 <code>Backspace</code> 或短右键撤销上一点，按 <code>Esc</code> 退出；测量覆盖层绝不污染场景文件。
          </p>
        </HelpTip>
      </div>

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

      <div className="gis-toolbar-header">
        <span>GIS + Blender 1:1 环境建模</span>
        <HelpTip
          variant="help"
          className="help-tip-wide"
          label="GIS + Blender 1:1 环境建模说明"
          title="GIS + Blender 1:1 环境建模使用方法"
        >
          <ol>
            <li>
              <strong>前置准备（桌面端）</strong>：打开下方工作台后，确认顶部 <code>Blender</code> 为绿色已就绪；未配置时先点「配置本机
              Blender 引擎」指定 <code>blender.exe</code>（4.0+ / 推荐 5.2+；无 Blender 也可先「仅生成标准技能工作区」）。
            </li>
            <li>
              <strong>页签 1（选址与清洗）</strong>：搜索地名或粘贴经纬度定原点，可点「同步锚点到场景
              GIS」；选择矢量/卫星底图源，点「预演采集与清洗统计」预览轮廓，并在 2D ENU 地图拉框排除拆迁旧房。
            </li>
            <li>
              <strong>页签 2（核心建筑与光照）</strong>：按需在地图点选添加核心精细建筑（Hero）和 3D
              立体招牌，选白天 / 蓝调夜景 / 昼夜双版与渲染预设。
            </li>
            <li>
              <strong>页签 3（一键建模与校核）</strong>：点底部「开始 GIS + Blender 1:1 建模」，查看{' '}
              <code>top_ortho.png</code> 零位移校核（<code>dx=0, dy=0 px</code>），完成后自动 1:1
              米制应用到场景并支持随时切换白天/蓝调夜景变体（<code>Ctrl+Z</code> 可撤销）。
            </li>
            <li>
              <strong>页签 4（无人机航拍）</strong>：生成 <code>.blend</code> 后选 360° 环绕或低空 FPV；FPV 务必先跑「14
              向净空碰撞预检（<code>--dry-check</code>）」通过后再渲染视频。
            </li>
          </ol>
        </HelpTip>
      </div>
      <div className="scene-settings-button-row">
        <button
          type="button"
          disabled={disabled}
          onClick={() => setBlenderModelingOpen(true)}
          title="基于当前 GIS 锚点与 Blender 4+/5.2+ 执行 1:1 米制真实地理环境建模"
        >
          GIS + Blender 1:1 环境建模工作台…
        </button>
      </div>
      {blenderModelingOpen ? (
        <Suspense fallback={null}>
          <GisBlenderModelingDialog
            open={blenderModelingOpen}
            gis={gis}
            readOnly={disabled}
            onClose={() => setBlenderModelingOpen(false)}
          />
        </Suspense>
      ) : null}

      {gis.enabled ? (
        <>
          <GisSectionHeading
            icon={
              <svg className="gis-section-icon" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
                <path d="M8 14s4.5-4.1 4.5-7.6a4.5 4.5 0 1 0-9 0C3.5 9.9 8 14 8 14Z" />
                <circle cx="8" cy="6.4" r="1.6" />
              </svg>
            }
            title="1. 地理锚点（场景原点 0,0,0）"
            tipLabel="地理锚点说明"
            tipTitle="1. 地理锚点（场景原点绑定）"
            tip={
              <p>
                把 3D 场景的原点 <code>(0, 0, 0)</code> 钉在地球真实经纬度上。所有瓦片底图、倾斜摄影、GeoJSON
                矢量与室外 GPS 遥测都会以该锚点为基准做高精度双精度 ENU 换算，避免大坐标抖动。
              </p>
            }
          />

          <div className="scene-settings-button-row">
            <button
              type="button"
              onClick={() => dispatchGisPanelRuntimeAction({ kind: 'focus-anchor' })}
            >
              聚焦到锚点
            </button>
            <div className="gis-inline-action-group">
              <button
                type="button"
                disabled={busyAction === 'geo-sim'}
                onClick={() => void handleToggleGeoSimulator()}
                title="在运行预览态零 MQTT Broker 模拟室外 GPS 设备沿锚点/围栏自动进出巡航"
              >
                {simStatus?.running ? '停止 GPS 轨迹试跑' : '一键试跑 GPS 轨迹'}
              </button>
              <HelpTip label="一键试跑 GPS 轨迹说明" title="零 Broker 室外 GPS 轨迹试跑器">
                <p>
                  先点击顶部 <strong>运行预览</strong>，再点此按钮，即可在不连接真实 MQTT Broker
                  的情况下，驱动场景中开启「室外 GPS / 北斗定位」的车辆绕锚点或围栏自动进出巡航，方便快速验证车头朝向、轨迹尾迹与电子围栏告警。
                </p>
              </HelpTip>
            </div>
          </div>
          {simStatus ? <p className="muted">{simStatus.summary}</p> : null}

          <GisFieldRow
            htmlFor={`${idPrefix}-anchor-crs`}
            label="锚点坐标系"
            tip={
              <ul>
                <li>
                  <code>WGS-84</code>：国际标准 GPS / 北斗 / 天地图 / OpenStreetMap 常用坐标系。
                </li>
                <li>
                  <code>GCJ-02</code>：高德 / 腾讯地图使用的火星坐标系。
                </li>
                <li>锚点与底图/矢量/设备坐标系不一致时，引擎会自动执行双向精确纠偏。</li>
              </ul>
            }
          >
            <select
              id={`${idPrefix}-anchor-crs`}
              aria-label="锚点坐标系"
              disabled={disabled}
              value={gis.anchor.crs}
              onChange={(e) => commitAnchor({ crs: e.target.value as GisCoordinateSystem })}
            >
              <option value="WGS84">WGS-84（国际 GPS / 天地图 / OSM）</option>
              <option value="GCJ02">GCJ-02（高德 / 腾讯火星坐标）</option>
            </select>
          </GisFieldRow>

          {renderNumberField({
            keyId: 'gis-anchor-lng',
            label: '经度 (°)',
            value: gis.anchor.longitude,
            min: -180,
            max: 180,
            step: 0.0001,
            tip: '厂房场景原点 (0, 0, 0) 对应的十进制度经度（东经为正，范围 -180 ~ 180）。',
            onCommit: (longitude) => commitAnchor({ longitude }),
          })}
          {renderNumberField({
            keyId: 'gis-anchor-lat',
            label: '纬度 (°)',
            value: gis.anchor.latitude,
            min: -85.05,
            max: 85.05,
            step: 0.0001,
            tip: '厂房场景原点 (0, 0, 0) 对应的十进制度纬度（北纬为正，范围 -85.05 ~ 85.05）。',
            onCommit: (latitude) => commitAnchor({ latitude }),
          })}
          {renderNumberField({
            keyId: 'gis-anchor-alt',
            label: '海拔 (m)',
            value: gis.anchor.altitudeMeters,
            min: -500,
            max: 9000,
            step: 1,
            tip: '场景地坪 Y = 0 对应的真实海拔高度（米），用于与 3D Tiles 倾斜摄影及室外 GPS 海拔高程对齐。',
            onCommit: (altitudeMeters) => commitAnchor({ altitudeMeters }),
          })}
          {renderNumberField({
            keyId: 'gis-anchor-yaw',
            label: '正北偏角 (°)',
            value: gis.anchor.northYawDegrees,
            min: -180,
            max: 180,
            step: 1,
            tip: '场景 +Z 轴相对地理正北顺时针偏转的角度（度）。0° 表示标准方位（+X 东、+Z 北、+Y 上）；厂房非正南北朝向时微调此值对齐底图。',
            onCommit: (northYawDegrees) => commitAnchor({ northYawDegrees }),
          })}

          <GisFieldRow
            htmlFor={`${idPrefix}-solar-time`}
            label="日照时刻"
            tip="选择需要模拟的日期与本地时间，配合下方按钮将场景主太阳光同步为该经纬度此刻的真实日照方向与高度角。"
          >
            <input
              id={`${idPrefix}-solar-time`}
              type="datetime-local"
              disabled={disabled}
              value={solarTimeText}
              onChange={(e) => setSolarTimeText(e.target.value)}
            />
          </GisFieldRow>
          <div className="scene-settings-button-row">
            <button type="button" disabled={disabled} onClick={handleSyncSolar}>
              按锚点同步真实太阳角
            </button>
          </div>

          <GisSectionHeading
            icon={
              <svg className="gis-section-icon" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
                <path d="M4.5 12h7.2a2.8 2.8 0 0 0 .4-5.57A4 4 0 0 0 4.4 5.5 2.7 2.7 0 0 0 4.5 12Z" />
              </svg>
            }
            title="从中台选择 GIS 图层"
            tipLabel="从中台选择 GIS 图层说明"
            tipTitle="对接数据中台 GIS 图层库"
            tip={
              <p>
                从已关联的数据中台「GIS 图层」（<code>/gis-layers</code>）一键拉取已发布的离线瓦片、3D Tiles 与
                GeoJSON 图层。点击「一键填入」后，桌面预览自动走中台地址，发布导出 Web 时自动保持站内相对路径且适配反代子路径。
              </p>
            }
          />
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

          <GisSectionHeading
            icon={
              <svg className="gis-section-icon" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
                <path d="M1.8 4.2 5.8 2.5l4.4 1.7 4-1.7v9.3l-4 1.7-4.4-1.7-4 1.7V4.2Z" />
                <path d="M5.8 2.5v9.3M10.2 4.2v9.3" />
              </svg>
            }
            title={
              <>
                2. 瓦片底图
                {gisMetrics
                  ? `（Z${gisMetrics.basemap.activeZoom} · 可见 ${gisMetrics.basemap.visibleTileCount} · 缓存 ${formatBytesMiB(gisMetrics.basemap.cachedBytes)}${gisMetrics.basemap.failedTileCount > 0 ? ` · 失败 ${gisMetrics.basemap.failedTileCount}` : ''}）`
                  : ''}
              </>
            }
            tipLabel="瓦片底图说明"
            tipTitle="2. 四叉树 LOD 瓦片底图"
            tip={
              <p>
                按相机高度自动切换清晰度的贴地实景地图，支持在线预设、内网/中台相对路径与本机离线 XYZ
                目录；网格默认不可拾取，不会干扰场景模型点选。
              </p>
            }
          />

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

          <GisFieldRow
            htmlFor={`${idPrefix}-basemap-preset`}
            label="底图预设"
            tip="快速套用常用公网地图模板（如暗色科技底图、OpenStreetMap、高德卫星、天地图等）；选用天地图时请把模板里的 YOUR_TIANDITU_TOKEN 替换为实际业务 tk。"
          >
            <select
              id={`${idPrefix}-basemap-preset`}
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
          </GisFieldRow>

          <GisFieldRow
            htmlFor={`${idPrefix}-basemap-provider`}
            label="瓦片来源模式"
            tip={
              <ul>
                <li>
                  <strong>在线 HTTP(S)</strong>：直接请求公网或内网完整 URL 瓦片服务。
                </li>
                <li>
                  <strong>内网 / 中台相对路径</strong>：使用以 <code>/</code> 开头的站内路径，发布后自动适配外网反代子路径。
                </li>
                <li>
                  <strong>本地离线 XYZ 目录</strong>：桌面端直读本机 <code>{'{z}/{x}/{y}'}</code> 文件夹（发布需填托管模板）。
                </li>
              </ul>
            }
          >
            <select
              id={`${idPrefix}-basemap-provider`}
              aria-label="瓦片来源模式"
              disabled={disabled}
              value={gis.basemap.providerKind}
              onChange={(e) => commitBasemap({ providerKind: e.target.value as GisBasemapProviderKind, presetId: 'custom' })}
            >
              <option value="online-xyz">在线 HTTP(S) XYZ 模板</option>
              <option value="platform-relative-xyz">内网 / 中台相对路径模板</option>
              <option value="offline-local-xyz">桌面端本地离线 XYZ 目录</option>
            </select>
          </GisFieldRow>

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
              <GisFieldRow
                htmlFor={`${idPrefix}-basemap-pub`}
                label="发布态托管模板"
                tip="本机离线瓦片目录体积较大，不会打进发布包。填写线上或中台托管地址后，导出 Web DIST 包时会自动替换为该模板；留空则会隐藏底图并给出告警。"
              >
                <input
                  id={`${idPrefix}-basemap-pub`}
                  key={`gis-basemap-pub-${gis.basemap.publishedUrlTemplate ?? ''}`}
                  type="text"
                  placeholder="/tiles/{z}/{x}/{y}.png 或 https://..."
                  defaultValue={gis.basemap.publishedUrlTemplate ?? ''}
                  disabled={disabled}
                  onBlur={(e) => commitBasemap({ publishedUrlTemplate: e.currentTarget.value.trim() || undefined })}
                />
              </GisFieldRow>
            </>
          ) : (
            <GisFieldRow
              htmlFor={`${idPrefix}-basemap-url`}
              label="瓦片 URL 模板"
              tip={
                <p>
                  支持 <code>{'{z}'}</code>（缩放级）、<code>{'{x}'}</code>、<code>{'{y}'}</code>、
                  <code>{'{-y}'}</code>（TMS 纵向翻转）与 <code>{'{s}'}</code>（子域轮询）占位符；仅允许安全{' '}
                  <code>http(s)://</code> 或站内相对路径。
                </p>
              }
            >
              <input
                id={`${idPrefix}-basemap-url`}
                key={`gis-basemap-url-${gis.basemap.urlTemplate}`}
                type="text"
                placeholder="https://.../{z}/{x}/{y}.png 或 /tiles/{z}/{x}/{y}.png"
                defaultValue={gis.basemap.urlTemplate}
                disabled={disabled}
                onBlur={(e) => commitBasemap({ urlTemplate: e.currentTarget.value.trim(), presetId: 'custom' })}
              />
            </GisFieldRow>
          )}

          <GisFieldRow
            htmlFor={`${idPrefix}-basemap-crs`}
            label="底图坐标系"
            tip="声明瓦片底图自身采用的坐标系。若与场景锚点坐标系不同，引擎会自动做 WGS-84 ↔ GCJ-02 双向纠偏对齐。"
          >
            <select
              id={`${idPrefix}-basemap-crs`}
              aria-label="底图坐标系"
              disabled={disabled}
              value={gis.basemap.crs}
              onChange={(e) => commitBasemap({ crs: e.target.value as GisCoordinateSystem })}
            >
              <option value="WGS84">WGS-84</option>
              <option value="GCJ02">GCJ-02（自动双向纠偏）</option>
            </select>
          </GisFieldRow>

          <GisFieldRow
            htmlFor={`${idPrefix}-basemap-filter`}
            label="工业色调滤镜"
            tip="实时着色器调色，无需重新切图即可将普通彩色卫星/街道底图转为暗夜、科技深蓝或工业灰阶，更好地衬托厂房与设备高亮。"
          >
            <select
              id={`${idPrefix}-basemap-filter`}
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
          </GisFieldRow>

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
            tip: '调节瓦片底图平面相对场景地坪 Y = 0 的高度偏移（米）。稍微下沉（如 -0.05 m）可避免与厂房地面闪烁重影。',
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
            tip: '以地理锚点为圆心铺设瓦片底图的半径（米），同时联动放宽大视距相机远裁剪距离（上限 50 km）。',
            onCommit: (radiusMeters) => commitBasemap({ radiusMeters }),
          })}
          {renderNumberField({
            keyId: 'gis-basemap-fade',
            label: '边缘淡出比例',
            value: gis.basemap.fadeEdgeRatio,
            min: 0,
            max: 0.6,
            step: 0.05,
            tip: '底图最外圈柔和渐隐融入背景的比例（0 为硬切边，建议 0.2 ~ 0.35 过渡更自然）。',
            onCommit: (fadeEdgeRatio) => commitBasemap({ fadeEdgeRatio }),
          })}

          <div className="scene-settings-button-row">
            <div className="gis-inline-action-group">
              <button type="button" disabled={disabled} onClick={handleGenerateEnvironmentCutout}>
                按环境包围盒地基挖洞 ({gis.basemap.cutoutPolygons?.length ?? 0})
              </button>
              <HelpTip label="底图地基挖洞说明" title="按环境包围盒地基挖洞">
                <p>
                  按当前已加载环境模型的占地范围，在底图着色器中精准“抠掉”厂房地基区域，彻底解决地图底图穿透厂房室内地板或地坑的问题。
                </p>
              </HelpTip>
            </div>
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

          <GisSectionHeading
            icon={
              <svg className="gis-section-icon" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
                <path d="M8 1.8 14 5v6l-6 3.2L2 11V5l6-3.2Z" />
                <path d="M2 5l6 3.2L14 5M8 8.2v6" />
              </svg>
            }
            title={`3. 倾斜摄影 / 3D Tiles 图层 (${gis.tilesetLayers.length})`}
            tipLabel="3D Tiles 倾斜摄影说明"
            tipTitle="3. OGC 3D Tiles 倾斜摄影图层"
            tip={
              <p>
                支持最多 16 个 OGC 3D Tiles 1.0 / 1.1 流式图层（兼容 <code>.glb</code>、<code>.gltf</code> 与{' '}
                <code>.b3dm</code>），按屏幕误差自动逐级细化，可叠放周边航拍实景并针对厂房地基压平。
              </p>
            }
          />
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
                  <GisFieldRow
                    htmlFor={`${idPrefix}-ts-pub-${layer.id}`}
                    label="发布态 URL"
                    tip="本地 tileset.json 体积较大不会打进发布包，请填写发布后可访问的中台或内网托管 tileset.json 地址。"
                  >
                    <input
                      id={`${idPrefix}-ts-pub-${layer.id}`}
                      key={`ts-pub-${layer.id}-${layer.publishedUrl ?? ''}`}
                      type="text"
                      placeholder="/tilesets/park/tileset.json"
                      defaultValue={layer.publishedUrl ?? ''}
                      disabled={disabled}
                      onBlur={(e) => updateLayer({ publishedUrl: e.currentTarget.value.trim() || undefined })}
                    />
                  </GisFieldRow>
                ) : null}

                <GisFieldRow
                  htmlFor={`${idPrefix}-ts-align-${layer.id}`}
                  label="对齐模式"
                  tip={
                    <ul>
                      <li>
                        <strong>按锚点地理配准（ECEF）</strong>：适合带真实经纬度/地球大坐标的倾斜摄影，自动按锚点归零消除抖动。
                      </li>
                      <li>
                        <strong>局部原点放置</strong>：适合已归零的局部坐标系模型，直接放在场景原点再微调位置。
                      </li>
                    </ul>
                  }
                >
                  <select
                    id={`${idPrefix}-ts-align-${layer.id}`}
                    disabled={disabled}
                    value={layer.geoAlignMode}
                    onChange={(e) => updateLayer({ geoAlignMode: e.target.value as 'auto-anchor' | 'local-origin' })}
                  >
                    <option value="auto-anchor">按锚点地理配准（ECEF）</option>
                    <option value="local-origin">局部原点放置</option>
                  </select>
                </GisFieldRow>

                <GisFieldRow
                  htmlFor={`${idPrefix}-ts-up-${layer.id}`}
                  label="源坐标系上轴"
                  tip="标准 OGC 航拍倾斜摄影通常为 Z-Up；如果加载后模型侧躺或翻转 90°，可切换为 Y-Up。"
                >
                  <select
                    id={`${idPrefix}-ts-up-${layer.id}`}
                    disabled={disabled}
                    value={layer.sourceUpAxis}
                    onChange={(e) => updateLayer({ sourceUpAxis: e.target.value as 'z-up' | 'y-up' })}
                  >
                    <option value="z-up">Z-Up（标准 OGC 倾斜摄影）</option>
                    <option value="y-up">Y-Up（glTF 局部直出）</option>
                  </select>
                </GisFieldRow>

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
                  tip: '屏幕空间误差（像素）阈值：数值越小画面越精细、显存开销越高；数值越大越流畅。建议保持在 8 ~ 32 之间。',
                  onCommit: (maxScreenSpaceError) => updateLayer({ maxScreenSpaceError }),
                })}
                {renderNumberField({
                  keyId: `ts-cache-${layer.id}`,
                  label: '显存缓存上限 (MiB)',
                  value: layer.maxCacheMiB,
                  min: 32,
                  max: 2048,
                  step: 32,
                  tip: '该倾斜摄影图层允许常驻 GPU 的显存预算上限，超限时自动按 LRU 淘汰视野外瓦片，支持即时生效无需重下。',
                  onCommit: (maxCacheMiB) => updateLayer({ maxCacheMiB }),
                })}

                <div className="scene-settings-button-row">
                  <div className="gis-inline-action-group">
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
                    <HelpTip label="倾斜摄影地基压平说明" title="按环境包围盒压平">
                      <p>
                        将厂房环境模型占地范围内的粗糙倾斜摄影顶点压平到地坪下方（-0.1 m），避免航拍杂物、旧屋顶顶穿精细建模厂房。
                      </p>
                    </HelpTip>
                  </div>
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

          <GisSectionHeading
            icon={
              <svg className="gis-section-icon" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
                <path d="M3 4.5 9.5 2.5 13.5 7l-3 6.5-7-2L3 4.5Z" />
                <circle cx="3" cy="4.5" r="1.2" fill="currentColor" />
                <circle cx="13.5" cy="7" r="1.2" fill="currentColor" />
              </svg>
            }
            title={`4. GeoJSON 矢量图层 (${gis.vectorLayers.length})`}
            tipLabel="GeoJSON 矢量图层说明"
            tipTitle="4. GeoJSON 矢量图层"
            tip={
              <p>
                支持最多 32 层点/线/面矢量数据（本地导入上限 16 MiB 并随发布包自动打包）。面要素可渲染为贴地区域、3D
                建筑白模或动态光墙围栏，并自动参与室外 GPS 电子围栏越界检测。
              </p>
            }
          />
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

                <GisFieldRow
                  htmlFor={`${idPrefix}-vec-pick-${layer.id}`}
                  label="允许点击查属性"
                  tip="开启后，在视口点击该图层的点/线/面要素会弹出只读属性卡片；关闭则保持穿透，不干扰 3D 业务模型选择。"
                >
                  <input
                    id={`${idPrefix}-vec-pick-${layer.id}`}
                    aria-label="允许点击查属性"
                    type="checkbox"
                    disabled={disabled}
                    checked={layer.pickable === true}
                    onChange={(e) => updateLayer({ pickable: e.target.checked ? true : undefined })}
                  />
                </GisFieldRow>

                <GisFieldRow
                  htmlFor={`${idPrefix}-vec-mode-${layer.id}`}
                  label="面渲染模式"
                  tip={
                    <ul>
                      <li>
                        <strong>贴地着色多边形</strong>：划分园区/库区/禁区等平面区域。
                      </li>
                      <li>
                        <strong>3D 建筑白模挤出</strong>：按高度属性或默认高度拉起周边建筑体块。
                      </li>
                      <li>
                        <strong>动态光墙围栏</strong>：用流光围栏着色器渲染园区或安全电子围栏边界。
                      </li>
                    </ul>
                  }
                >
                  <select
                    id={`${idPrefix}-vec-mode-${layer.id}`}
                    disabled={disabled}
                    value={layer.style.polygonMode}
                    onChange={(e) => updateStyle({ polygonMode: e.target.value as GisVectorPolygonMode })}
                  >
                    <option value="flat">贴地着色多边形</option>
                    <option value="extrude">3D 建筑白模挤出</option>
                    <option value="light-wall-fence">动态光墙围栏</option>
                  </select>
                </GisFieldRow>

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

                <GisFieldRow
                  htmlFor={`${idPrefix}-vec-hprop-${layer.id}`}
                  label="高度属性字段"
                  tip="填写 GeoJSON 要素 properties 中表示建筑高度（米）的属性键名（如 height）；要素缺少该字段时回退下方的默认挤出/光墙高。"
                >
                  <input
                    id={`${idPrefix}-vec-hprop-${layer.id}`}
                    key={`vec-hprop-${layer.id}-${layer.style.extrudeHeightProperty ?? ''}`}
                    type="text"
                    placeholder="默认 height"
                    defaultValue={layer.style.extrudeHeightProperty ?? ''}
                    disabled={disabled}
                    onBlur={(e) => updateStyle({ extrudeHeightProperty: e.currentTarget.value.trim() || undefined })}
                  />
                </GisFieldRow>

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
                <GisFieldRow
                  htmlFor={`${idPrefix}-vec-lprop-${layer.id}`}
                  label="标签属性字段"
                  tip="填写 GeoJSON 点要素 properties 中用于画面文字标牌的属性键名（默认读取 name）。"
                >
                  <input
                    id={`${idPrefix}-vec-lprop-${layer.id}`}
                    key={`vec-lprop-${layer.id}-${layer.style.labelProperty ?? ''}`}
                    type="text"
                    placeholder="默认 name"
                    defaultValue={layer.style.labelProperty ?? ''}
                    disabled={disabled}
                    onBlur={(e) => updateStyle({ labelProperty: e.currentTarget.value.trim() || undefined })}
                  />
                </GisFieldRow>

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
                  <div className="gis-inline-action-group">
                    <button
                      type="button"
                      disabled={disabled || busyAction === `convert-${layer.id}`}
                      onClick={() => void handleConvertLayerToLightWallFences(layer)}
                      title="将该 GeoJSON 中的闭合面要素提取并生成独立的 LightWallFence 可编辑实体"
                    >
                      {busyAction === `convert-${layer.id}` ? '转换中…' : '一键转为独立光墙围栏实体'}
                    </button>
                    <HelpTip label="转为独立光墙围栏说明" title="一键转为独立光墙围栏实体">
                      <p>
                        把该 GeoJSON 中的闭合多边形提取为独立的 <code>LightWallFence</code>{' '}
                        特效实体，方便在层级树中单独选中调整高度、流光颜色与电子围栏范围（支持单步撤销）。
                      </p>
                    </HelpTip>
                  </div>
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
