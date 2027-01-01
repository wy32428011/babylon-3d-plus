import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  computeGisEnvironmentModelYawRadians,
  createDefaultGisBlenderDroneVideoConfig,
  createDefaultGisBlenderModelingConfig,
  sanitizeGisModelingSlug,
  selectGisEnvironmentVariant,
  type GisBlenderDroneVideoConfig,
  type GisBlenderDroneVideoResult,
  type GisBlenderExcludeBox,
  type GisBlenderHeroBuildingSpec,
  type GisBlenderHeroFacadeKind,
  type GisBlenderHeroRoofKind,
  type GisBlenderImageryProvider,
  type GisBlenderLightingMode,
  type GisBlenderModelingConfig,
  type GisBlenderModelingProgress,
  type GisBlenderModelingRunResult,
  type GisBlenderModelingSourceMode,
  type GisBlenderOrthoCheckResult,
  type GisBlenderPreviewFeedResult,
  type GisBlenderRenderPreset,
  type GisBlenderSceneVectorInput,
  type GisBlenderSignSide,
  type GisBlenderSignSpec,
  type GisBlenderSiteSearchCandidate,
  type GisBlenderToolchainStatus,
} from '../../../electron/shared/gisBlenderModelingContract';
import { createId } from '../../shared/ids';
import { loadEnvironmentFromAsset } from '../assets/environmentAssets';
import type { GisCoordinateSystem, SceneGisConfig } from '../model/sceneGis';
import { useEditorStore } from '../store/editorStore';
import { GisBlenderEnuMapPreview, type GisEnuMapPickMode } from './GisBlenderEnuMapPreview';
import {
  GisBlenderBuildOutputHelpTip,
  GisBlenderDroneHelpTip,
  GisBlenderFooterBuildHelpTip,
  GisBlenderHeroHelpTip,
  GisBlenderLightingPresetHelpTip,
  GisBlenderOrthoCheckHelpTip,
  GisBlenderOverviewHelpTip,
  GisBlenderSignHelpTip,
  GisBlenderStep1HelpTip,
  GisBlenderStep2HelpTip,
  GisBlenderStep3HelpTip,
  GisBlenderToolchainHelpTip,
} from './gisBlenderHelpTips';
import { LightingBakeEngineDialog } from './LightingBakeEngineDialog';
import './GisBlenderModelingDialog.css';

type DialogTab = 'setup' | 'hero' | 'build' | 'drone';

type Props = {
  open: boolean;
  gis: SceneGisConfig;
  readOnly?: boolean;
  initialTab?: DialogTab;
  onClose: () => void;
};

export function GisBlenderModelingDialog({ open, ...props }: Props) {
  if (!open) return null;
  const content = <GisBlenderModelingDialogSession {...props} />;
  return typeof document === 'undefined' ? content : createPortal(content, document.body);
}

function GisBlenderModelingDialogSession({
  gis,
  readOnly = false,
  initialTab = 'setup',
  onClose,
}: Omit<Props, 'open'>) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const sceneName = useEditorStore((s) => s.scene.name);
  const requestEnvironmentApply = useEditorStore((s) => s.requestEnvironmentApply);
  const updateSceneGisConfig = useEditorStore((s) => s.updateSceneGisConfig);
  const pushLog = useEditorStore((s) => s.pushLog);

  const [tab, setTab] = useState<DialogTab>(initialTab);
  const [engineDialogOpen, setEngineDialogOpen] = useState(false);
  const [toolchain, setToolchain] = useState<GisBlenderToolchainStatus | null>(null);
  const [toolchainLoading, setToolchainLoading] = useState(true);

  const [config, setConfig] = useState<GisBlenderModelingConfig>(() => {
    const base = createDefaultGisBlenderModelingConfig(gis.anchor, sceneName || '数字孪生园区');
    return {
      ...base,
      slug: sanitizeGisModelingSlug(sceneName || 'gis_site', 'gis_site'),
      sceneBasemapUrlTemplate:
        gis.basemap.providerKind === 'online-xyz' ? gis.basemap.urlTemplate : undefined,
      sceneBasemapCrs: gis.basemap.crs,
      sceneBasemapLocalRootUrl:
        gis.basemap.providerKind === 'offline-local-xyz' ? gis.basemap.localRootUrl : undefined,
      sceneBasemapTileExtension: gis.basemap.tileExtension ?? 'png',
    };
  });
  const [slugDraft, setSlugDraft] = useState<string>(() => config.slug);
  const [anchorEditedLocally, setAnchorEditedLocally] = useState(false);
  const [siteSearchQuery, setSiteSearchQuery] = useState('');
  const [siteSearchCandidates, setSiteSearchCandidates] = useState<GisBlenderSiteSearchCandidate[]>([]);
  const [siteSearching, setSiteSearching] = useState(false);

  const [mapPickMode, setMapPickMode] = useState<GisEnuMapPickMode>('inspect');
  const [mapExpanded, setMapExpanded] = useState(true);
  const [orthoImageDataUrl, setOrthoImageDataUrl] = useState<string | null>(null);
  const [auditImageDataUrl, setAuditImageDataUrl] = useState<string | null>(null);
  const [topOrthoImageDataUrl, setTopOrthoImageDataUrl] = useState<string | null>(null);
  const [contactSheetImageDataUrl, setContactSheetImageDataUrl] = useState<string | null>(null);
  const [activePreviewImageKey, setActivePreviewImageKey] = useState<'audit' | 'ortho' | 'sheet'>('audit');
  const [preferredApplyVariant, setPreferredApplyVariant] = useState<'day' | 'night'>('day');

  const [droneCfg, setDroneCfg] = useState<GisBlenderDroneVideoConfig>(() =>
    createDefaultGisBlenderDroneVideoConfig(),
  );

  const [previewFeed, setPreviewFeed] = useState<GisBlenderPreviewFeedResult | null>(null);
  const [runResult, setRunResult] = useState<GisBlenderModelingRunResult | null>(null);
  const [orthoCheck, setOrthoCheck] = useState<GisBlenderOrthoCheckResult | null>(null);
  const [droneResult, setDroneResult] = useState<GisBlenderDroneVideoResult | null>(null);

  const [activeJobId, setActiveJobId] = useState<string | null>(null);
  const [progress, setProgress] = useState<GisBlenderModelingProgress | null>(null);
  const [busyLabel, setBusyLabel] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [noticeMessage, setNoticeMessage] = useState<string | null>(null);

  const hasApi = Boolean(window.editorApi?.startGisBlenderModeling);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return undefined;
    dialog.showModal();
    dialog.focus({ preventScroll: true });
    return () => {
      dialog.close();
    };
  }, []);

  useEffect(() => {
    setConfig((prev) => ({
      ...prev,
      ...(anchorEditedLocally ? {} : { anchor: gis.anchor }),
      sceneBasemapUrlTemplate:
        gis.basemap.providerKind === 'online-xyz' ? gis.basemap.urlTemplate : undefined,
      sceneBasemapCrs: gis.basemap.crs,
      sceneBasemapLocalRootUrl:
        gis.basemap.providerKind === 'offline-local-xyz' ? gis.basemap.localRootUrl : undefined,
      sceneBasemapTileExtension: gis.basemap.tileExtension ?? 'png',
    }));
  }, [gis.anchor, gis.basemap, anchorEditedLocally]);

  const refreshToolchain = async () => {
    if (!window.editorApi?.inspectGisBlenderToolchain) {
      setToolchainLoading(false);
      return;
    }
    setToolchainLoading(true);
    try {
      const status = await window.editorApi.inspectGisBlenderToolchain();
      setToolchain(status);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setToolchainLoading(false);
    }
  };

  useEffect(() => {
    void refreshToolchain();
  }, []);

  useEffect(() => {
    if (!window.editorApi?.onGisBlenderModelingProgress) return undefined;
    return window.editorApi.onGisBlenderModelingProgress((ev) => {
      setProgress(ev);
    });
  }, []);

  /** 自动读取当前场景已启用的 GeoJSON 矢量图层，零手工复制即可直接参与 1:1 建模。 */
  async function collectSceneVectorInputs(): Promise<GisBlenderSceneVectorInput[]> {
    const visibleLayers = gis.vectorLayers.filter((l) => l.visible);
    if (visibleLayers.length === 0) return [];
    const urlsToRead = visibleLayers
      .filter((l) => l.sourceKind !== 'inline' && l.sourceUrl)
      .map((l) => l.sourceUrl!);

    let fetchedMap: Record<string, string> = {};
    if (urlsToRead.length > 0 && window.editorApi?.readGisGeoJsonTexts) {
      try {
        const res = await window.editorApi.readGisGeoJsonTexts({ urls: urlsToRead });
        fetchedMap = res.texts ?? {};
      } catch {
        fetchedMap = {};
      }
    }

    const inputs: GisBlenderSceneVectorInput[] = [];
    for (const layer of visibleLayers) {
      let text = '';
      if (layer.sourceKind === 'inline') {
        text = layer.inlineGeoJson ?? '';
      } else if (layer.sourceUrl) {
        text = fetchedMap[layer.sourceUrl] ?? '';
      }
      if (!text.trim()) continue;
      inputs.push({
        id: layer.id,
        name: layer.name,
        crs: layer.crs,
        geoJsonText: text,
        defaultHeightMeters: layer.style.defaultExtrudeHeightMeters,
        heightProperty: layer.style.extrudeHeightProperty,
        polygonMode: layer.style.polygonMode,
      });
    }
    return inputs;
  }

  async function applyImportedEnvironmentToScene(
    asset: NonNullable<GisBlenderModelingRunResult['importedEnvironmentAsset']>,
    yawRadians: number,
    variantPreference: 'day' | 'night' = preferredApplyVariant,
  ): Promise<void> {
    const expectedSceneSessionId = useEditorStore.getState().sceneSessionId;
    const envConfig = await loadEnvironmentFromAsset(asset);
    if (!envConfig) {
      throw new Error('环境模型配置无效，未能应用到当前场景。');
    }
    const chosenVariant = selectGisEnvironmentVariant(envConfig.variants, variantPreference);
    const activeVariantUrl = chosenVariant?.sourceUrl ?? envConfig.activeVariantUrl;
    const variantLabel = variantPreference === 'night' ? '蓝调夜景' : '白天';
    const alignedEnv = {
      ...envConfig,
      activeVariantUrl,
      lengthUnit: 'meter' as const,
      unitScaleToMeters: 1,
      placementMode: 'scene-base' as const,
      transform: {
        position: { x: 0, y: 0, z: 0 },
        rotation: { x: 0, y: yawRadians, z: 0 },
        scale: 1,
      },
    };
    const requestId = requestEnvironmentApply(alignedEnv, {
      autoAlign: false,
      focusAfterLoad: true,
      commandLabel: `应用 GIS + Blender 1:1 真实地理环境模型（${variantLabel}）`,
      successMessage: `已按 1:1 米制与地理锚点对齐应用环境模型（${variantLabel}）：${alignedEnv.displayName ?? asset.name}`,
      runtimeEnvironment: alignedEnv,
      expectedSceneSessionId,
    });
    if (!requestId) {
      throw new Error('环境模型加载请求未能启动，请查看控制台日志。');
    }
    useEditorStore.setState((s) => ({
      projectAssetsRefreshVersion: s.projectAssetsRefreshVersion + 1,
    }));
    pushLog(
      `GIS + Blender 1:1 环境模型（${variantLabel}）已按米制 1:1 原点对齐应用（yaw=${((yawRadians * 180) / Math.PI).toFixed(1)}°）。`,
    );
  }

  async function handleSearchSite(): Promise<void> {
    if (!window.editorApi?.searchGisModelingSite || siteSearching || isBusy) return;
    const q = siteSearchQuery.trim();
    if (!q) return;
    setSiteSearching(true);
    setErrorMessage(null);
    try {
      const res = await window.editorApi.searchGisModelingSite(q);
      setSiteSearchCandidates(res.candidates);
      if (res.warnings.length > 0 && res.candidates.length === 0) {
        setNoticeMessage(res.warnings[0]);
      } else if (res.candidates.length > 0) {
        setNoticeMessage(`已检索到 ${res.candidates.length} 个候选地点，点击条目即可锁定 ENU 原点。`);
      }
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setSiteSearching(false);
    }
  }

  function clearStalePreviewImages(): void {
    setOrthoImageDataUrl(null);
    setAuditImageDataUrl(null);
    setTopOrthoImageDataUrl(null);
    setContactSheetImageDataUrl(null);
  }

  function handleTabSwitch(nextTab: DialogTab): void {
    setTab(nextTab);
    if (nextTab === 'hero' && mapPickMode === 'inspect') {
      setMapPickMode('hero');
    } else if (nextTab === 'drone' && mapPickMode === 'inspect') {
      setMapPickMode(droneCfg.mode === 'fpv-flythrough' ? 'drone-waypoint' : 'drone-target');
    }
  }

  function handleSelectSearchCandidate(cand: GisBlenderSiteSearchCandidate): void {
    const shortName = cand.source === 'coordinate-parse'
      ? config.siteName
      : cand.displayName.split(',')[0].trim().slice(0, 40) || config.siteName;
    setAnchorEditedLocally(true);
    clearStalePreviewImages();
    setPreviewFeed(null);
    setConfig((prev) => ({
      ...prev,
      siteName: shortName,
      anchor: {
        ...prev.anchor,
        longitude: Math.round(cand.longitude * 1e6) / 1e6,
        latitude: Math.round(cand.latitude * 1e6) / 1e6,
        crs: cand.crs,
      },
    }));
    setSiteSearchCandidates([]);
    setNoticeMessage(
      `已定位至 (${cand.longitude.toFixed(6)}, ${cand.latitude.toFixed(6)} · ${cand.crs})；如需同步当前 3D 场景 GIS 锚点，可点击「同步锚点到场景」。`,
    );
  }

  function handleSyncAnchorToScene(): void {
    if (readOnly) return;
    updateSceneGisConfig(
      {
        ...gis,
        enabled: true,
        anchor: { ...config.anchor },
      },
      '同步 GIS + Blender 1:1 建模地理锚点',
    );
    setAnchorEditedLocally(false);
    setNoticeMessage('已将当前经纬度锚点同步至场景 GIS 配置并启用 GIS 融合（支持 Ctrl+Z 撤销）。');
  }

  async function handlePickLocalOvertureGeoJson(): Promise<void> {
    if (!window.editorApi?.pickLocalOvertureGeoJson || isBusy) return;
    setErrorMessage(null);
    try {
      const res = await window.editorApi.pickLocalOvertureGeoJson();
      if (res.canceled || !res.input) return;
      setConfig((prev) => ({
        ...prev,
        overtureGeoJsonInputs: [...(prev.overtureGeoJsonInputs ?? []), res.input!],
      }));
      setNoticeMessage(`已挂载本地 Overture / 外部 GeoJSON：${res.input.name}`);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err));
    }
  }

  function handleMapPickPoint(x: number, y: number, mode: GisEnuMapPickMode): void {
    if (readOnly) return;
    if (mode === 'hero') {
      setConfig((prev) => {
        const next: GisBlenderHeroBuildingSpec = {
          id: createId('hero'),
          name: `核心建筑 ${prev.heroBuildings.length + 1}`,
          cx: x,
          cy: y,
          lengthMeters: 80,
          widthMeters: 36,
          yawDegrees: 0,
          eaveHeightMeters: 12,
          ridgeHeightMeters: 15,
          roofKind: 'gable',
          hasSolarArrays: true,
          facadeKind: 'industrial',
          signText: prev.siteName.slice(0, 12),
          signSide: 'south',
        };
        return { ...prev, heroBuildings: [...prev.heroBuildings, next] };
      });
      return;
    }
    if (mode === 'sign') {
      const next: GisBlenderSignSpec = {
        id: createId('sign'),
        text: config.siteName.slice(0, 12),
        x,
        y,
        z: 6,
        yawDegrees: -90,
        sizeMeters: 2.4,
        extrudeMeters: 0.18,
        colorHex: '#f8fafc',
      };
      setConfig((prev) => ({ ...prev, signs: [...prev.signs, next] }));
      return;
    }
    if (mode === 'drone-target') {
      setDroneCfg((prev) => ({ ...prev, mode: 'orbit-360', targetX: x, targetY: y }));
      return;
    }
    if (mode === 'drone-waypoint') {
      setDroneCfg((prev) => ({
        ...prev,
        mode: 'fpv-flythrough',
        fpvWaypoints: [...prev.fpvWaypoints, { x, y, z: 18 }],
      }));
    }
  }

  function handleMapPickExcludeBox(x0: number, y0: number, x1: number, y1: number): void {
    if (readOnly) return;
    const next: GisBlenderExcludeBox = {
      id: createId('ex'),
      label: `拆迁排除区 ${config.excludeBoxes.length + 1}`,
      x0,
      y0,
      x1,
      y1,
    };
    setConfig((prev) => ({ ...prev, excludeBoxes: [...prev.excludeBoxes, next] }));
  }

  function resolveCommittedConfig(): GisBlenderModelingConfig {
    const committedSlug = sanitizeGisModelingSlug(slugDraft, config.slug || 'gis_site');
    if (committedSlug !== slugDraft) setSlugDraft(committedSlug);
    if (committedSlug !== config.slug) {
      setConfig((prev) => ({ ...prev, slug: committedSlug }));
    }
    return { ...config, slug: committedSlug };
  }

  async function handlePreviewFeed(): Promise<void> {
    if (!window.editorApi?.previewGisBlenderSiteFeed || busyLabel) return;
    setErrorMessage(null);
    setNoticeMessage(null);
    setBusyLabel('正在采集并预演清洗 GIS 矢量数据（Step 1–3）…');
    try {
      const committed = resolveCommittedConfig();
      const sceneVectorInputs = await collectSceneVectorInputs();
      const result = await window.editorApi.previewGisBlenderSiteFeed({
        ...committed,
        sceneVectorInputs,
      });
      setPreviewFeed(result);
      setNoticeMessage(
        `Step 1–3 预演完成：保留 ${result.stats.buildingCount} 栋建筑 + ${result.stats.heroBuildingCount} 栋核心建筑、${result.stats.roadCount} 条道路、${result.stats.waterCount} 处水体、${result.stats.treeCount} 棵防穿模乔木（已剔除 ${result.stats.excludedByBoxCount} 个拆迁幽灵框、${result.stats.deduplicatedFragmentCount} 个重叠碎片）。`,
      );
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyLabel(null);
    }
  }

  async function handleStartBuild(scaffoldOnly: boolean): Promise<void> {
    if (!window.editorApi?.startGisBlenderModeling || busyLabel) return;
    setErrorMessage(null);
    setNoticeMessage(null);
    setTab('build');
    const committed = resolveCommittedConfig();
    const jobId = `gis_build_${Date.now()}`;
    setActiveJobId(jobId);
    setBusyLabel(scaffoldOnly ? '正在生成标准技能工作区与清洗数据…' : '正在执行 GIS + Blender 1:1 环境建模…');
    setProgress({ jobId, phase: 'preflight', progress: 0.02, message: '任务已启动…' });
    try {
      const sceneVectorInputs = await collectSceneVectorInputs();
      const result = await window.editorApi.startGisBlenderModeling({
        jobId,
        config: {
          ...committed,
          sceneVectorInputs,
        },
        scaffoldOnly,
      });
      setRunResult(result);
      setOrthoCheck(result.orthoCheck);
      setDroneResult(null);
      clearStalePreviewImages();
      if (window.editorApi?.readGisModelingWorkspaceImageDataUrl) {
        const reader = window.editorApi.readGisModelingWorkspaceImageDataUrl;
        if (result.groundImagePath) {
          void reader(result.groundImagePath)
            .then((url) => setOrthoImageDataUrl(url ?? null))
            .catch(() => undefined);
        }
        if (result.auditGridPath) {
          void reader(result.auditGridPath)
            .then((url) => setAuditImageDataUrl(url ?? null))
            .catch(() => undefined);
        }
        if (result.topOrthoPath) {
          void reader(result.topOrthoPath)
            .then((url) => setTopOrthoImageDataUrl(url ?? null))
            .catch(() => undefined);
        }
        if (result.contactSheetPath) {
          void reader(result.contactSheetPath)
            .then((url) => setContactSheetImageDataUrl(url ?? null))
            .catch(() => undefined);
        }
        setActivePreviewImageKey(
          result.topOrthoPath ? 'ortho' : result.auditGridPath ? 'audit' : 'sheet',
        );
      }
      if (!result.blendNightPath && droneCfg.night) {
        setDroneCfg((prev) => ({ ...prev, night: false }));
      }
      const autoVariant: 'day' | 'night' =
        result.glbDayPath && result.glbNightPath
          ? preferredApplyVariant
          : result.glbNightPath
            ? 'night'
            : 'day';
      if (!scaffoldOnly && committed.autoImportToEnvironment && result.importedEnvironmentAsset) {
        await applyImportedEnvironmentToScene(
          result.importedEnvironmentAsset,
          result.environmentYawRadians,
          autoVariant,
        );
        setNoticeMessage(
          `1:1 环境建模完成，并已自动按米制原点对齐应用到当前场景（当前激活：${autoVariant === 'night' ? '蓝调夜景' : '白天'}${result.glbDayPath && result.glbNightPath ? '，可在下方随时切换昼夜变体' : ''}，支持 Ctrl+Z 撤销）。`,
        );
      } else if (scaffoldOnly) {
        setNoticeMessage(`标准技能工作区、ENU 网格审计图与 Site Feed 已生成至：${result.workspaceDir}`);
      } else {
        setNoticeMessage('GIS + Blender 1:1 建模已完成，可点击下方按钮应用白天/夜景变体到当前场景或导出项目包。');
      }
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setActiveJobId(null);
      setBusyLabel(null);
    }
  }

  async function handleCancelJob(): Promise<void> {
    if (!activeJobId || !window.editorApi?.cancelGisBlenderModeling) return;
    await window.editorApi.cancelGisBlenderModeling(activeJobId);
  }

  async function handleReRunOrthoCheck(): Promise<void> {
    if (
      !runResult?.topOrthoPath
      || !runResult.groundMetaPath
      || !window.editorApi?.runGisOrthoZeroShiftCheck
      || busyLabel
    ) {
      return;
    }
    setBusyLabel('正在复核正射零位移相关系数…');
    setErrorMessage(null);
    try {
      const res = await window.editorApi.runGisOrthoZeroShiftCheck({
        renderPath: runResult.topOrthoPath,
        groundMetaPath: runResult.groundMetaPath,
      });
      setOrthoCheck(res);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyLabel(null);
    }
  }

  async function handleManualApplyToScene(variant: 'day' | 'night' = preferredApplyVariant): Promise<void> {
    if (!runResult || busyLabel) return;
    const primaryGlb = runResult.glbDayPath ?? runResult.glbNightPath;
    if (!primaryGlb) return;
    const effectiveVariant: 'day' | 'night' =
      variant === 'night' && runResult.glbNightPath
        ? 'night'
        : runResult.glbDayPath
          ? 'day'
          : 'night';
    setPreferredApplyVariant(effectiveVariant);
    setBusyLabel(`正在导入并应用 1:1 环境模型（${effectiveVariant === 'night' ? '蓝调夜景' : '白天'}）到当前场景…`);
    setErrorMessage(null);
    try {
      let asset = runResult.importedEnvironmentAsset ?? null;
      if (!asset && window.editorApi?.importGisBlenderGlbToEnvironment) {
        const res = await window.editorApi.importGisBlenderGlbToEnvironment({
          primaryGlbPath: primaryGlb,
          nightGlbPath: runResult.glbDayPath && runResult.glbNightPath ? runResult.glbNightPath : null,
          thumbnailPath: runResult.topOrthoPath ?? runResult.renderPaths[0] ?? null,
          displayName: `${runResult.siteName} (GIS 1:1)`,
          slug: runResult.slug,
        });
        asset = res.importedAsset;
        setRunResult({ ...runResult, importedEnvironmentAsset: asset });
      }
      if (!asset) throw new Error('未获得可用的环境模型资产。');
      await applyImportedEnvironmentToScene(asset, runResult.environmentYawRadians, effectiveVariant);
      setNoticeMessage(
        `已按 1:1 米制与地理锚点对齐应用「${effectiveVariant === 'night' ? '蓝调夜景' : '白天'}」环境变体（支持 Ctrl+Z 撤销）。`,
      );
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyLabel(null);
    }
  }

  async function handleExportWorkspace(): Promise<void> {
    if (!runResult || !window.editorApi?.exportGisModelingWorkspace || busyLabel) return;
    setBusyLabel('正在导出标准技能项目目录…');
    setErrorMessage(null);
    try {
      const res = await window.editorApi.exportGisModelingWorkspace({
        workspaceDir: runResult.workspaceDir,
        slug: runResult.slug,
      });
      if (!res.canceled && res.exportedPath) {
        setNoticeMessage(`标准技能项目包已导出至：${res.exportedPath}`);
      }
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyLabel(null);
    }
  }

  async function handleRunDrone(dryCheckOnly: boolean): Promise<void> {
    if (!runResult || !window.editorApi?.runGisBlenderDroneVideo || busyLabel) return;
    if (droneCfg.night && !runResult.blendNightPath) {
      setErrorMessage('当前构建未生成蓝调夜景 .blend 工程；请先在页签 2 选择「蓝调时刻夜景」或「昼夜双版」完成构建，或取消勾选夜景渲染。');
      return;
    }
    const blendPath = droneCfg.night ? runResult.blendNightPath : runResult.blendPath;
    if (!blendPath) {
      setErrorMessage('请先完成建模生成 .blend 文件后再运行无人机航拍漫游或净空预检。');
      return;
    }
    const jobId = `gis_drone_${Date.now()}`;
    setActiveJobId(jobId);
    setErrorMessage(null);
    setNoticeMessage(null);
    setBusyLabel(dryCheckOnly ? '正在执行 FPV 14 向净空碰撞预检（--dry-check）…' : '正在渲染无人机航拍漫游视频…');
    setProgress({
      jobId,
      phase: dryCheckOnly ? 'drone-dry-check' : 'drone-render',
      progress: 0.03,
      message: dryCheckOnly ? '已启动 FPV 14 向净空碰撞预检…' : '已启动无人机航拍序列帧渲染…',
    });
    try {
      const res = await window.editorApi.runGisBlenderDroneVideo({
        jobId,
        workspaceDir: runResult.workspaceDir,
        blendPath,
        slug: runResult.slug,
        config: {
          ...droneCfg,
          dryCheckOnly,
        },
      });
      setDroneResult(res);
      if (res.dryCheckOnly && res.dryCheck) {
        if (res.dryCheck.passed) {
          setNoticeMessage(
            `FPV 净空预检通过：已检 ${res.dryCheck.framesChecked} 帧，段间碰撞 0 次，最小净空 ${res.dryCheck.minClearanceMeters} m (>= 2.0 m)。`,
          );
        } else {
          setErrorMessage(
            `FPV 净空预检未通过：段间碰撞 ${res.dryCheck.segmentCollisions} 次，最小净空 ${res.dryCheck.minClearanceMeters} m (< 2.0 m)，已阻止渲染。请参考下方问题帧调整航点。`,
          );
        }
      } else {
        setNoticeMessage(
          res.mp4Path
            ? `航拍视频已压制完成：${res.mp4Path}`
            : `已渲染 ${res.frameCountRendered} 帧高清 JPEG 序列至 ${res.framesDir ?? 'renders/'}。`,
        );
      }
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setActiveJobId(null);
      setBusyLabel(null);
    }
  }

  function addSign(): void {
    const next: GisBlenderSignSpec = {
      id: createId('sign'),
      text: config.siteName.slice(0, 12),
      x: 0,
      y: -30,
      z: 6,
      yawDegrees: -90,
      sizeMeters: 2.4,
      extrudeMeters: 0.18,
      colorHex: '#f8fafc',
    };
    setConfig((prev) => ({ ...prev, signs: [...prev.signs, next] }));
  }

  function addExcludeBox(): void {
    const next: GisBlenderExcludeBox = {
      id: createId('ex'),
      label: `拆迁排除区 ${config.excludeBoxes.length + 1}`,
      x0: -60,
      y0: -40,
      x1: 60,
      y1: 40,
    };
    setConfig((prev) => ({ ...prev, excludeBoxes: [...prev.excludeBoxes, next] }));
  }

  function addHeroBuilding(): void {
    const next: GisBlenderHeroBuildingSpec = {
      id: createId('hero'),
      name: `核心厂房 ${config.heroBuildings.length + 1}`,
      cx: 0,
      cy: 0,
      lengthMeters: 96,
      widthMeters: 42,
      yawDegrees: 0,
      eaveHeightMeters: 12,
      ridgeHeightMeters: 15.2,
      roofKind: 'gable',
      hasSolarArrays: true,
      facadeKind: 'industrial',
      signText: config.siteName.slice(0, 12),
      signSide: 'south',
    };
    setConfig((prev) => ({ ...prev, heroBuildings: [...prev.heroBuildings, next] }));
  }

  const isBusy = Boolean(busyLabel);
  const yawPreviewDeg = Math.round(
    (computeGisEnvironmentModelYawRadians(config.anchor.northYawDegrees) * 180) / Math.PI,
  );

  return (
    <>
      <dialog
        ref={dialogRef}
        tabIndex={-1}
        className="gis-blender-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onCancel={(e) => {
          e.preventDefault();
          e.stopPropagation();
          if (!isBusy) onClose();
        }}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.stopPropagation()}
      >
        <div className="gis-blender-shell">
          <header className="gis-blender-header">
            <div>
              <div className="gis-blender-title-row">
                <h2 id={titleId}>GIS + Blender 1:1 真实地理环境建模工作台</h2>
                <GisBlenderOverviewHelpTip />
              </div>
              <p>
                遵循 <code>gis-blender-1to1-modeling</code> 7 步闭环规程：统一 ENU 切平面米制原点 → 多源采集与脏数据清洗 →
                程序化昼夜贴图与无头合批建模 → 正射零位移校核 → 1:1 米制导入场景与无人机航拍漫游（点击各处 <code>?</code> 图标可随时查看详细用法）。
              </p>
            </div>
            <button
              type="button"
              className="gis-blender-close"
              disabled={isBusy}
              onClick={onClose}
            >
              关闭
            </button>
          </header>

          {/* 工具链状态栏 */}
          <div className="gis-blender-toolchain-bar">
            {toolchainLoading ? (
              <span className="gis-blender-pill">正在探测本机 Blender / Python / FFmpeg…</span>
            ) : (
              <>
                <span
                  className={`gis-blender-pill ${
                    toolchain?.blender.available
                      ? toolchain.blender.meetsRecommended52
                        ? 'is-ok'
                        : 'is-warn'
                      : 'is-err'
                  }`}
                >
                  Blender:{' '}
                  {toolchain?.blender.available
                    ? `${toolchain.blender.version ?? '已就绪'}${
                        toolchain.blender.meetsRecommended52 ? ' (5.2+)' : ' (4.x 兼容)'
                      }`
                    : '未配置'}
                </span>
                <span
                  className={`gis-blender-pill ${toolchain?.python.available ? 'is-ok' : 'is-warn'}`}
                >
                  Python:{' '}
                  {toolchain?.python.available
                    ? `${toolchain.python.version ?? '可用'}${toolchain.python.packages.duckdb ? ' · DuckDB(Overture) 就绪' : '（主流程零三方依赖）'}`
                    : '未检出（主流程内嵌运行不受影响）'}
                </span>
                <span
                  className={`gis-blender-pill ${toolchain?.ffmpeg.available ? 'is-ok' : 'is-warn'}`}
                >
                  FFmpeg: {toolchain?.ffmpeg.available ? '已就绪（支持 MP4 压制）' : '未安装（输出 JPEG 帧序列）'}
                </span>
              </>
            )}
            <div className="gis-blender-toolchain-actions">
              <GisBlenderToolchainHelpTip />
              <button
                type="button"
                className="gis-blender-btn"
                disabled={isBusy}
                onClick={() => setEngineDialogOpen(true)}
              >
                配置本机 Blender 引擎
              </button>
              <button
                type="button"
                className="gis-blender-btn"
                disabled={isBusy || toolchainLoading}
                onClick={() => void refreshToolchain()}
              >
                重新检测
              </button>
            </div>
          </div>

          {/* 页签切换 */}
          <nav className="gis-blender-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'setup'}
              className={`gis-blender-tab${tab === 'setup' ? ' is-active' : ''}`}
              onClick={() => handleTabSwitch('setup')}
            >
              1. 选址采集与清洗（Step 1–3）
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'hero'}
              className={`gis-blender-tab${tab === 'hero' ? ' is-active' : ''}`}
              onClick={() => handleTabSwitch('hero')}
            >
              2. 核心建筑与材质（Step 4–5）
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'build'}
              className={`gis-blender-tab${tab === 'build' ? ' is-active' : ''}`}
              onClick={() => handleTabSwitch('build')}
            >
              3. 建模产物与正射校核（Step 6）
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'drone'}
              className={`gis-blender-tab${tab === 'drone' ? ' is-active' : ''}`}
              onClick={() => handleTabSwitch('drone')}
            >
              4. 无人机航拍漫游（Step 7）
            </button>
          </nav>

          {/* 主内容 */}
          <div className="gis-blender-body">
            {!hasApi ? (
              <div className="gis-blender-alert is-error">
                当前运行环境未挂载桌面端 GIS + Blender 建模 IPC 桥接（仅 Electron 桌面编辑器支持无头调用本机 Blender）。
              </div>
            ) : null}

            {errorMessage ? <div className="gis-blender-alert is-error">{errorMessage}</div> : null}
            {noticeMessage ? <div className="gis-blender-alert is-success">{noticeMessage}</div> : null}
            {progress ? (
              <div className="gis-blender-card">
                <div className="gis-blender-card-title">
                  <span>执行进度（{progress.phase}）</span>
                  <span>{Math.round(progress.progress * 100)}%</span>
                </div>
                <div className="gis-blender-progress-bar">
                  <div
                    className="gis-blender-progress-fill"
                    style={{ width: `${Math.round(progress.progress * 100)}%` }}
                  />
                </div>
                <div style={{ color: '#cbd5e1', fontSize: 12 }}>{progress.message}</div>
              </div>
            ) : null}

            {tab === 'setup' ? (
              <>
                <div className="gis-blender-card">
                  <div className="gis-blender-card-title">
                    <span className="gis-blender-heading-with-tip">
                      <span>Step 1：选址检索与局部 ENU 原点锁定</span>
                      <GisBlenderStep1HelpTip />
                    </span>
                    <div className="gis-blender-actions">
                      <span className="gis-blender-pill is-ok">
                        1:1 米制 · 导入旋转对齐 {yawPreviewDeg}°
                      </span>
                      <button
                        type="button"
                        className="gis-blender-btn"
                        disabled={readOnly || isBusy}
                        onClick={handleSyncAnchorToScene}
                        title="将工作台当前的经纬度锚点写回 SceneDocument.sceneSettings.gis（支持 Ctrl+Z 撤销）"
                      >
                        同步锚点到场景 GIS
                      </button>
                      {anchorEditedLocally ? (
                        <button
                          type="button"
                          className="gis-blender-btn"
                          disabled={isBusy}
                          onClick={() => {
                            setAnchorEditedLocally(false);
                            setConfig((p) => ({ ...p, anchor: gis.anchor }));
                          }}
                        >
                          恢复场景锚点
                        </button>
                      ) : null}
                    </div>
                  </div>

                  {/* Step 1 地名/坐标检索定位 */}
                  <div className="gis-blender-field">
                    <label>地名 / 园区 / 高校检索（或直接粘贴经纬度，如 31.525, 120.285）</label>
                    <div className="gis-blender-search-row">
                      <input
                        type="text"
                        disabled={readOnly || isBusy || siteSearching}
                        placeholder="输入园区、高校、地标名称或经纬度坐标…"
                        value={siteSearchQuery}
                        onChange={(e) => setSiteSearchQuery(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            void handleSearchSite();
                          }
                        }}
                      />
                      <button
                        type="button"
                        className="gis-blender-btn"
                        disabled={!hasApi || readOnly || isBusy || siteSearching || !siteSearchQuery.trim()}
                        onClick={() => void handleSearchSite()}
                      >
                        {siteSearching ? '检索中…' : '检索定位'}
                      </button>
                    </div>
                  </div>
                  {siteSearchCandidates.length > 0 ? (
                    <div className="gis-blender-search-results">
                      {siteSearchCandidates.map((cand) => (
                        <button
                          key={cand.id}
                          type="button"
                          className="gis-blender-search-item"
                          onClick={() => handleSelectSearchCandidate(cand)}
                        >
                          <span>{cand.displayName}</span>
                          <span className="gis-blender-search-coord">
                            {cand.longitude.toFixed(5)}, {cand.latitude.toFixed(5)}
                          </span>
                        </button>
                      ))}
                    </div>
                  ) : null}

                  <div className="gis-blender-grid-2">
                    <div className="gis-blender-field">
                      <label>园区/场地名称</label>
                      <input
                        type="text"
                        disabled={readOnly || isBusy}
                        value={config.siteName}
                        onChange={(e) => setConfig((p) => ({ ...p, siteName: e.target.value }))}
                      />
                    </div>
                    <div className="gis-blender-field">
                      <label>工程目录标识 (slug，仅 ASCII 字母/数字/短横线/下划线)</label>
                      <input
                        type="text"
                        disabled={readOnly || isBusy}
                        value={slugDraft}
                        onChange={(e) => {
                          const raw = e.target.value.toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 48);
                          setSlugDraft(raw);
                        }}
                        onBlur={() => {
                          const cleaned = sanitizeGisModelingSlug(slugDraft, 'gis_site');
                          setSlugDraft(cleaned);
                          setConfig((p) => ({ ...p, slug: cleaned }));
                        }}
                      />
                    </div>
                    <div className="gis-blender-field">
                      <label>经度 / 纬度 / 坐标系</label>
                      <div style={{ display: 'flex', gap: 6 }}>
                        <input
                          type="number"
                          step="0.0001"
                          min={-180}
                          max={180}
                          title="经度 (Longitude)"
                          disabled={readOnly || isBusy}
                          value={config.anchor.longitude}
                          onChange={(e) => {
                            const val = Number(e.target.value);
                            if (!Number.isFinite(val)) return;
                            setAnchorEditedLocally(true);
                            clearStalePreviewImages();
                            setConfig((p) => ({ ...p, anchor: { ...p.anchor, longitude: val } }));
                          }}
                        />
                        <input
                          type="number"
                          step="0.0001"
                          min={-85}
                          max={85}
                          title="纬度 (Latitude)"
                          disabled={readOnly || isBusy}
                          value={config.anchor.latitude}
                          onChange={(e) => {
                            const val = Number(e.target.value);
                            if (!Number.isFinite(val)) return;
                            setAnchorEditedLocally(true);
                            clearStalePreviewImages();
                            setConfig((p) => ({ ...p, anchor: { ...p.anchor, latitude: val } }));
                          }}
                        />
                        <select
                          style={{ width: 96, flexShrink: 0 }}
                          disabled={readOnly || isBusy}
                          value={config.anchor.crs}
                          onChange={(e) => {
                            setAnchorEditedLocally(true);
                            setConfig((p) => ({
                              ...p,
                              anchor: { ...p.anchor, crs: e.target.value as GisCoordinateSystem },
                            }));
                          }}
                        >
                          <option value="WGS84">WGS-84</option>
                          <option value="GCJ02">GCJ-02</option>
                        </select>
                      </div>
                    </div>
                    <div className="gis-blender-field">
                      <label>建图半径 (m) / 海拔 (m) / 正北偏角 (°)</label>
                      <div style={{ display: 'flex', gap: 6 }}>
                        <input
                          type="number"
                          min={80}
                          max={2500}
                          step={20}
                          title="建图半径 (80–2500m)"
                          disabled={readOnly || isBusy}
                          value={config.radiusMeters}
                          onChange={(e) =>
                            setConfig((p) => ({ ...p, radiusMeters: Number(e.target.value) || 400 }))
                          }
                        />
                        <input
                          type="number"
                          step={1}
                          title="原点海拔 (m)"
                          disabled={readOnly || isBusy}
                          value={config.anchor.altitudeMeters}
                          onChange={(e) => {
                            const val = Number(e.target.value);
                            if (!Number.isFinite(val)) return;
                            setAnchorEditedLocally(true);
                            setConfig((p) => ({ ...p, anchor: { ...p.anchor, altitudeMeters: val } }));
                          }}
                        />
                        <input
                          type="number"
                          step={1}
                          min={-180}
                          max={180}
                          title="正北偏角 (°)"
                          disabled={readOnly || isBusy}
                          value={config.anchor.northYawDegrees}
                          onChange={(e) => {
                            const val = Number(e.target.value);
                            if (!Number.isFinite(val)) return;
                            setAnchorEditedLocally(true);
                            setConfig((p) => ({ ...p, anchor: { ...p.anchor, northYawDegrees: val } }));
                          }}
                        />
                      </div>
                    </div>
                  </div>
                </div>

                <div className="gis-blender-card">
                  <div className="gis-blender-card-title">
                    <span className="gis-blender-heading-with-tip">
                      <span>Step 2：多源 GIS 矢量与高分正射卫星底图采集</span>
                      <GisBlenderStep2HelpTip />
                    </span>
                    <span className="gis-blender-pill">
                      当前场景可见 GeoJSON 图层：{gis.vectorLayers.filter((l) => l.visible).length} 个
                    </span>
                  </div>
                  <div className="gis-blender-grid-2">
                    <div className="gis-blender-field">
                      <label>矢量数据来源模式</label>
                      <select
                        disabled={readOnly || isBusy}
                        value={config.sourceMode}
                        onChange={(e) =>
                          setConfig((p) => ({
                            ...p,
                            sourceMode: e.target.value as GisBlenderModelingSourceMode,
                          }))
                        }
                      >
                        <option value="hybrid">混合模式（场景已有 GeoJSON 优先 + OSM 实时补全周边）</option>
                        <option value="osm-overpass">仅在线 OSM Overpass 采集（建筑/道路/水系/围墙）</option>
                        <option value="scene-vectors">仅纯离线模式（仅消费当前场景 GeoJSON 与核心建筑）</option>
                      </select>
                    </div>
                    <div className="gis-blender-field">
                      <label>正射卫星底图源（自动反算精确 ENU 边界）</label>
                      <select
                        disabled={readOnly || isBusy}
                        value={config.imageryProvider}
                        onChange={(e) =>
                          setConfig((p) => ({
                            ...p,
                            imageryProvider: e.target.value as GisBlenderImageryProvider,
                          }))
                        }
                      >
                        <option value="esri-imagery">Esri World Imagery（WGS-84 无偏移，国内稳定）</option>
                        <option value="google-satellite">Google Satellite z19/z20（WGS-84 无偏移）</option>
                        <option value="amap-satellite">高德最新卫星图 z18（自动 GCJ-02 纠偏，国内极速）</option>
                        <option value="amap-vector">高德中文标注图 z18（自动 GCJ-02 纠偏，测绘核对）</option>
                        <option value="scene-basemap">复用当前场景 GIS 面板底图（含本地离线目录）</option>
                        <option value="none">不抓取卫星图（使用程序化园区地表网格）</option>
                      </select>
                    </div>
                    <div className="gis-blender-field">
                      <label>正射瓦片缩放级别 (17–20)</label>
                      <input
                        type="number"
                        min={17}
                        max={20}
                        step={1}
                        disabled={readOnly || isBusy || config.imageryProvider === 'none'}
                        value={config.imageryZoom}
                        onChange={(e) =>
                          setConfig((p) => ({ ...p, imageryZoom: Number(e.target.value) || 19 }))
                        }
                      />
                    </div>
                    <div className="gis-blender-field">
                      <label>默认建筑高度 / 水体下切深度 (m)</label>
                      <div style={{ display: 'flex', gap: 6 }}>
                        <input
                          type="number"
                          min={2.5}
                          max={200}
                          step={0.5}
                          title="默认建筑高度 (m)"
                          disabled={readOnly || isBusy}
                          value={config.defaultBuildingHeightMeters}
                          onChange={(e) =>
                            setConfig((p) => ({
                              ...p,
                              defaultBuildingHeightMeters: Number(e.target.value) || 10,
                            }))
                          }
                        />
                        <input
                          type="number"
                          min={0.4}
                          max={2.5}
                          step={0.1}
                          title="河湖负高程下切深度 (m)"
                          disabled={readOnly || isBusy}
                          value={config.waterDepthMeters}
                          onChange={(e) =>
                            setConfig((p) => ({
                              ...p,
                              waterDepthMeters: Number(e.target.value) || 1.1,
                            }))
                          }
                        />
                      </div>
                    </div>
                  </div>

                  <div className="gis-blender-checkbox-row">
                    <label title={toolchain?.python.packages.duckdb ? '本机已安装 DuckDB，可直接按 BBOX 检索 Overture Maps STAC 建筑与水体' : '需本机系统 Python 安装 duckdb；未安装时仍可导入本地 Overture GeoJSON'}>
                      <input
                        type="checkbox"
                        disabled={readOnly || isBusy}
                        checked={Boolean(config.enableOvertureMaps)}
                        onChange={(e) =>
                          setConfig((p) => ({ ...p, enableOvertureMaps: e.target.checked }))
                        }
                      />
                      启用 Overture Maps STAC 建筑/水体分片（DuckDB{toolchain?.python.packages.duckdb ? ' 已就绪' : ' 未安装'}）
                    </label>
                    <label>
                      <input
                        type="checkbox"
                        disabled={readOnly || isBusy}
                        checked={config.enableSrtmElevationCheck !== false}
                        onChange={(e) =>
                          setConfig((p) => ({ ...p, enableSrtmElevationCheck: e.target.checked }))
                        }
                      />
                      启用 OpenTopoData SRTM 30m 9×9 高程基线采样
                    </label>
                    <button
                      type="button"
                      className="gis-blender-btn"
                      disabled={!hasApi || readOnly || isBusy}
                      onClick={() => void handlePickLocalOvertureGeoJson()}
                    >
                      + 导入本地 Overture / 外部 GeoJSON
                    </button>
                  </div>

                  {(config.overtureGeoJsonInputs?.length ?? 0) > 0 ? (
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                      {config.overtureGeoJsonInputs!.map((ovt) => (
                        <span key={ovt.id} className="gis-blender-pill is-ok">
                          {ovt.name}
                          <button
                            type="button"
                            style={{
                              border: 'none',
                              background: 'transparent',
                              color: '#fca5a5',
                              cursor: 'pointer',
                              padding: '0 2px',
                            }}
                            disabled={readOnly || isBusy}
                            onClick={() =>
                              setConfig((p) => ({
                                ...p,
                                overtureGeoJsonInputs: (p.overtureGeoJsonInputs ?? []).filter(
                                  (item) => item.id !== ovt.id,
                                ),
                              }))
                            }
                          >
                            ×
                          </button>
                        </span>
                      ))}
                    </div>
                  ) : null}
                </div>

                <div className="gis-blender-card">
                  <div className="gis-blender-card-title">
                    <span className="gis-blender-heading-with-tip">
                      <span>Step 3：脏数据清洗（拆迁幽灵框剔除与防穿模树木掩膜）</span>
                      <GisBlenderStep3HelpTip />
                    </span>
                    <button
                      type="button"
                      className="gis-blender-btn"
                      disabled={readOnly || isBusy}
                      onClick={addExcludeBox}
                    >
                      + 添加拆迁伪框剔除区
                    </button>
                  </div>

                  <div className="gis-blender-checkbox-row">
                    <label>
                      <input
                        type="checkbox"
                        disabled={readOnly || isBusy}
                        checked={config.generateTrees}
                        onChange={(e) => setConfig((p) => ({ ...p, generateTrees: e.target.checked }))}
                      />
                      在建筑/道路/水体安全排除掩膜外生成阔叶乔木（零穿模）
                    </label>
                    <label>
                      <span>树木密度</span>
                      <input
                        type="number"
                        style={{ width: 64 }}
                        min={0.2}
                        max={2.5}
                        step={0.1}
                        disabled={readOnly || isBusy || !config.generateTrees}
                        value={config.treeDensity}
                        onChange={(e) =>
                          setConfig((p) => ({ ...p, treeDensity: Number(e.target.value) || 1.0 }))
                        }
                      />
                    </label>
                  </div>

                  {config.excludeBoxes.map((box, idx) => (
                    <div key={box.id} className="gis-blender-item-row">
                      <div className="gis-blender-field">
                        <label>说明</label>
                        <input
                          type="text"
                          disabled={readOnly || isBusy}
                          value={box.label ?? ''}
                          onChange={(e) => {
                            const next = [...config.excludeBoxes];
                            next[idx] = { ...box, label: e.target.value };
                            setConfig((p) => ({ ...p, excludeBoxes: next }));
                          }}
                        />
                      </div>
                      {(['x0', 'y0', 'x1', 'y1'] as const).map((axis) => (
                        <div key={axis} className="gis-blender-field">
                          <label>{axis.toUpperCase()} (m)</label>
                          <input
                            type="number"
                            disabled={readOnly || isBusy}
                            value={box[axis]}
                            onChange={(e) => {
                              const next = [...config.excludeBoxes];
                              next[idx] = { ...box, [axis]: Number(e.target.value) || 0 };
                              setConfig((p) => ({ ...p, excludeBoxes: next }));
                            }}
                          />
                        </div>
                      ))}
                      <button
                        type="button"
                        className="gis-blender-btn"
                        disabled={readOnly || isBusy}
                        onClick={() =>
                          setConfig((p) => ({
                            ...p,
                            excludeBoxes: p.excludeBoxes.filter((it) => it.id !== box.id),
                          }))
                        }
                      >
                        移除
                      </button>
                    </div>
                  ))}

                  <div className="gis-blender-actions">
                    <button
                      type="button"
                      className="gis-blender-btn"
                      disabled={!hasApi || isBusy}
                      onClick={() => void handlePreviewFeed()}
                    >
                      预演采集与清洗统计（不启动 Blender）
                    </button>
                  </div>

                  {previewFeed ? (
                    <div className="gis-blender-stats-grid">
                      <div className="gis-blender-stat">
                        <strong>{previewFeed.stats.buildingCount}</strong>
                        <span>清洗后建筑</span>
                      </div>
                      <div className="gis-blender-stat">
                        <strong>{previewFeed.stats.roadCount}</strong>
                        <span>道路 / 桥梁</span>
                      </div>
                      <div className="gis-blender-stat">
                        <strong>{previewFeed.stats.waterCount}</strong>
                        <span>水体挖孔区</span>
                      </div>
                      <div className="gis-blender-stat">
                        <strong>{previewFeed.stats.treeCount}</strong>
                        <span>安全乔木点</span>
                      </div>
                      <div className="gis-blender-stat">
                        <strong>
                          {previewFeed.stats.excludedByBoxCount + previewFeed.stats.deduplicatedFragmentCount}
                        </strong>
                        <span>已清洗伪框/碎片</span>
                      </div>
                      <div className="gis-blender-stat">
                        <strong>{previewFeed.estimatedImageryTileCount}</strong>
                        <span>预计卫星瓦片数</span>
                      </div>
                      {previewFeed.elevation ? (
                        <div className="gis-blender-stat">
                          <strong>{previewFeed.elevation.reliefMeters} m</strong>
                          <span>
                            SRTM 9×9 起伏（{previewFeed.elevation.minElevationMeters}~
                            {previewFeed.elevation.maxElevationMeters}m ·{' '}
                            {previewFeed.elevation.isFlatPlain ? '平原 z=0' : '丘陵注意'}）
                          </span>
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </div>

                <div className="gis-blender-card">
                  <div className="gis-blender-card-title">
                    <span>Step 3：交互式 2D ENU 50m/100m 坐标网格测绘预览与点选定位</span>
                    <button
                      type="button"
                      className="gis-blender-btn"
                      onClick={() => setMapExpanded((v) => !v)}
                    >
                      {mapExpanded ? '收起预览图' : '展开预览图'}
                    </button>
                  </div>
                  {mapExpanded ? (
                    <GisBlenderEnuMapPreview
                      boundsEnu={{
                        x0: -config.radiusMeters,
                        x1: config.radiusMeters,
                        y0: -config.radiusMeters,
                        y1: config.radiusMeters,
                      }}
                      orthoImageDataUrl={orthoImageDataUrl}
                      previewGeometry={runResult?.previewGeometry ?? previewFeed?.previewGeometry ?? null}
                      excludeBoxes={config.excludeBoxes}
                      heroBuildings={config.heroBuildings}
                      signs={config.signs}
                      droneConfig={droneCfg}
                      activePickMode={mapPickMode}
                      onPickModeChange={setMapPickMode}
                      onPickPoint={handleMapPickPoint}
                      onPickBox={handleMapPickExcludeBox}
                      readOnly={readOnly || isBusy}
                    />
                  ) : null}
                </div>
              </>
            ) : null}

            {tab === 'hero' ? (
              <>
                <div className="gis-blender-card">
                  <div className="gis-blender-card-title">
                    <span className="gis-blender-heading-with-tip">
                      <span>Step 4–5：核心精细建筑（Hero 模块：铝板翼片、双坡/四坡屋顶、屋顶 3D 光伏、真 3D 立体字）</span>
                      <GisBlenderHeroHelpTip />
                    </span>
                    <button
                      type="button"
                      className="gis-blender-btn"
                      disabled={readOnly || isBusy}
                      onClick={addHeroBuilding}
                    >
                      + 添加核心精细建筑
                    </button>
                  </div>
                  <p style={{ margin: 0, color: '#94a3b8', fontSize: 11.5 }}>
                    与核心建筑重叠的粗略 OSM 旧框会在清洗阶段自动剔除防穿模；所有立面贴图同步生成 1:1 夜景灯火贴图，水体强制使用图片贴图防 GLB 发白。
                  </p>
                  {config.heroBuildings.length === 0 ? (
                    <div className="gis-blender-alert">
                      暂未配置核心精细建筑；可点击右上角添加厂房/研发楼，或直接用自动采集的 GIS 全区建筑快速合批建模。
                    </div>
                  ) : null}
                  {config.heroBuildings.map((hero, idx) => {
                    const patch = (partial: Partial<GisBlenderHeroBuildingSpec>) => {
                      const next = [...config.heroBuildings];
                      next[idx] = { ...hero, ...partial };
                      setConfig((p) => ({ ...p, heroBuildings: next }));
                    };
                    return (
                      <div key={hero.id} className="gis-blender-card" style={{ background: '#0e1625' }}>
                        <div className="gis-blender-card-title">
                          <span>#{idx + 1} {hero.name}</span>
                          <button
                            type="button"
                            className="gis-blender-btn"
                            disabled={readOnly || isBusy}
                            onClick={() =>
                              setConfig((p) => ({
                                ...p,
                                heroBuildings: p.heroBuildings.filter((it) => it.id !== hero.id),
                              }))
                            }
                          >
                            删除
                          </button>
                        </div>
                        <div className="gis-blender-item-row">
                          <div className="gis-blender-field">
                            <label>建筑名</label>
                            <input type="text" disabled={readOnly || isBusy} value={hero.name} onChange={(e) => patch({ name: e.target.value })} />
                          </div>
                          <div className="gis-blender-field">
                            <label>中心 X/东 (m)</label>
                            <input type="number" disabled={readOnly || isBusy} value={hero.cx} onChange={(e) => patch({ cx: Number(e.target.value) || 0 })} />
                          </div>
                          <div className="gis-blender-field">
                            <label>中心 Y/北 (m)</label>
                            <input type="number" disabled={readOnly || isBusy} value={hero.cy} onChange={(e) => patch({ cy: Number(e.target.value) || 0 })} />
                          </div>
                          <div className="gis-blender-field">
                            <label>长 L (m)</label>
                            <input type="number" min={4} disabled={readOnly || isBusy} value={hero.lengthMeters} onChange={(e) => patch({ lengthMeters: Number(e.target.value) || 40 })} />
                          </div>
                          <div className="gis-blender-field">
                            <label>宽 W (m)</label>
                            <input type="number" min={4} disabled={readOnly || isBusy} value={hero.widthMeters} onChange={(e) => patch({ widthMeters: Number(e.target.value) || 24 })} />
                          </div>
                          <div className="gis-blender-field">
                            <label>偏角 (°)</label>
                            <input type="number" disabled={readOnly || isBusy} value={hero.yawDegrees} onChange={(e) => patch({ yawDegrees: Number(e.target.value) || 0 })} />
                          </div>
                          <div className="gis-blender-field">
                            <label>檐高 (m)</label>
                            <input type="number" min={3} disabled={readOnly || isBusy} value={hero.eaveHeightMeters} onChange={(e) => patch({ eaveHeightMeters: Number(e.target.value) || 12 })} />
                          </div>
                          <div className="gis-blender-field">
                            <label>脊高 (m)</label>
                            <input type="number" min={3} disabled={readOnly || isBusy} value={hero.ridgeHeightMeters} onChange={(e) => patch({ ridgeHeightMeters: Number(e.target.value) || 15 })} />
                          </div>
                          <div className="gis-blender-field">
                            <label>屋顶样式</label>
                            <select disabled={readOnly || isBusy} value={hero.roofKind} onChange={(e) => patch({ roofKind: e.target.value as GisBlenderHeroRoofKind })}>
                              <option value="gable">工业双坡山墙</option>
                              <option value="hip">四坡瓦顶</option>
                              <option value="flat">现代平顶</option>
                            </select>
                          </div>
                          <div className="gis-blender-field">
                            <label>立面材质</label>
                            <select disabled={readOnly || isBusy} value={hero.facadeKind} onChange={(e) => patch({ facadeKind: e.target.value as GisBlenderHeroFacadeKind })}>
                              <option value="industrial">工业压型钢板</option>
                              <option value="glass-office">玻璃幕墙研发楼</option>
                              <option value="residential">住宅公建立面</option>
                            </select>
                          </div>
                          <div className="gis-blender-field">
                            <label>3D 立体字招牌</label>
                            <input type="text" disabled={readOnly || isBusy} placeholder="留空不生成" value={hero.signText ?? ''} onChange={(e) => patch({ signText: e.target.value })} />
                          </div>
                          <div className="gis-blender-field">
                            <label>招牌朝向</label>
                            <select disabled={readOnly || isBusy} value={hero.signSide ?? 'south'} onChange={(e) => patch({ signSide: e.target.value as GisBlenderSignSide })}>
                              <option value="south">南立面</option>
                              <option value="north">北立面</option>
                              <option value="east">东立面</option>
                              <option value="west">西立面</option>
                            </select>
                          </div>
                        </div>
                        <div className="gis-blender-checkbox-row">
                          <label>
                            <input
                              type="checkbox"
                              disabled={readOnly || isBusy}
                              checked={hero.hasSolarArrays}
                              onChange={(e) => patch({ hasSolarArrays: e.target.checked })}
                            />
                            铺设悬浮 0.30m 屋顶 3D 晶硅太阳能光伏板阵列
                          </label>
                        </div>
                      </div>
                    );
                  })}
                </div>

                <div className="gis-blender-card">
                  <div className="gis-blender-card-title">
                    <span className="gis-blender-heading-with-tip">
                      <span>独立真 3D 立体招牌 / 园区大门景墙字（永久转 MESH 随 GLB 导出）</span>
                      <GisBlenderSignHelpTip />
                    </span>
                    <button
                      type="button"
                      className="gis-blender-btn"
                      disabled={readOnly || isBusy}
                      onClick={addSign}
                    >
                      + 添加独立 3D 招牌字
                    </button>
                  </div>
                  {config.signs.map((sign, idx) => {
                    const patchSign = (partial: Partial<GisBlenderSignSpec>) => {
                      const next = [...config.signs];
                      next[idx] = { ...sign, ...partial };
                      setConfig((p) => ({ ...p, signs: next }));
                    };
                    return (
                      <div key={sign.id} className="gis-blender-item-row">
                        <div className="gis-blender-field">
                          <label>文字内容</label>
                          <input type="text" disabled={readOnly || isBusy} value={sign.text} onChange={(e) => patchSign({ text: e.target.value })} />
                        </div>
                        <div className="gis-blender-field">
                          <label>X (m)</label>
                          <input type="number" disabled={readOnly || isBusy} value={sign.x} onChange={(e) => patchSign({ x: Number(e.target.value) || 0 })} />
                        </div>
                        <div className="gis-blender-field">
                          <label>Y (m)</label>
                          <input type="number" disabled={readOnly || isBusy} value={sign.y} onChange={(e) => patchSign({ y: Number(e.target.value) || 0 })} />
                        </div>
                        <div className="gis-blender-field">
                          <label>高度 Z (m)</label>
                          <input type="number" disabled={readOnly || isBusy} value={sign.z} onChange={(e) => patchSign({ z: Number(e.target.value) || 6 })} />
                        </div>
                        <div className="gis-blender-field">
                          <label>法向 (°)</label>
                          <input type="number" disabled={readOnly || isBusy} value={sign.yawDegrees} onChange={(e) => patchSign({ yawDegrees: Number(e.target.value) || 0 })} />
                        </div>
                        <div className="gis-blender-field">
                          <label>字号 (m)</label>
                          <input type="number" min={0.4} step={0.2} disabled={readOnly || isBusy} value={sign.sizeMeters} onChange={(e) => patchSign({ sizeMeters: Number(e.target.value) || 2.4 })} />
                        </div>
                        <button
                          type="button"
                          className="gis-blender-btn"
                          disabled={readOnly || isBusy}
                          onClick={() =>
                            setConfig((p) => ({
                              ...p,
                              signs: p.signs.filter((it) => it.id !== sign.id),
                            }))
                          }
                        >
                          移除
                        </button>
                      </div>
                    );
                  })}
                </div>

                <div className="gis-blender-card">
                  <div className="gis-blender-card-title">
                    <span className="gis-blender-heading-with-tip">
                      <span>昼夜光照、渲染预设与交付选项</span>
                      <GisBlenderLightingPresetHelpTip />
                    </span>
                  </div>
                  <div className="gis-blender-grid-2">
                    <div className="gis-blender-field">
                      <label>光照与交付模式</label>
                      <select
                        disabled={readOnly || isBusy}
                        value={config.lightingMode}
                        onChange={(e) =>
                          setConfig((p) => ({
                            ...p,
                            lightingMode: e.target.value as GisBlenderLightingMode,
                          }))
                        }
                      >
                        <option value="day">白天物理天空（AgX + MULTIPLE_SCATTERING）</option>
                        <option value="night">蓝调时刻夜景（暮蓝渐变 + 建筑自发光 + Fog Glow）</option>
                        <option value="both">昼夜双版一次产出（自动作为环境双变体导入编辑器）</option>
                      </select>
                    </div>
                    <div className="gis-blender-field">
                      <label>渲染成图预设</label>
                      <select
                        disabled={readOnly || isBusy}
                        value={config.renderPreset}
                        onChange={(e) =>
                          setConfig((p) => ({
                            ...p,
                            renderPreset: e.target.value as GisBlenderRenderPreset,
                          }))
                        }
                      >
                        <option value="glb-only">极速仅导出 .blend + .glb（最快，不渲染成图）</option>
                        <option value="glb-and-ortho">标准交付：.glb + top_ortho.png 正射零位移校核</option>
                        <option value="full-portfolio">全套交付：.glb + 正射校核 + 8–10 机位无遮挡透视成图</option>
                      </select>
                    </div>
                  </div>
                  <div className="gis-blender-checkbox-row">
                    <label>
                      <input
                        type="checkbox"
                        disabled={readOnly || isBusy}
                        checked={config.includeTopOrthoLabels}
                        onChange={(e) =>
                          setConfig((p) => ({ ...p, includeTopOrthoLabels: e.target.checked }))
                        }
                      />
                      正射图叠加高空中文标注（强制关闭阴影防假黑影，导出 GLB 自动排除）
                    </label>
                    <label>
                      <input
                        type="checkbox"
                        disabled={readOnly || isBusy}
                        checked={config.autoImportToEnvironment}
                        onChange={(e) =>
                          setConfig((p) => ({ ...p, autoImportToEnvironment: e.target.checked }))
                        }
                      />
                      建模完成后自动按 1:1 米制导入并对齐应用到当前场景环境
                    </label>
                    {config.lightingMode === 'both' && config.autoImportToEnvironment ? (
                      <label>
                        <span>默认激活变体</span>
                        <select
                          disabled={readOnly || isBusy}
                          value={preferredApplyVariant}
                          onChange={(e) => setPreferredApplyVariant(e.target.value as 'day' | 'night')}
                        >
                          <option value="day">白天版本</option>
                          <option value="night">蓝调夜景版本</option>
                        </select>
                      </label>
                    ) : null}
                  </div>
                </div>

                <div className="gis-blender-card">
                  <div className="gis-blender-card-title">
                    <span>交互式 ENU 网格地图（点击直接放置核心建筑 / 3D 招牌）</span>
                  </div>
                  <GisBlenderEnuMapPreview
                    boundsEnu={{
                      x0: -config.radiusMeters,
                      x1: config.radiusMeters,
                      y0: -config.radiusMeters,
                      y1: config.radiusMeters,
                    }}
                    orthoImageDataUrl={orthoImageDataUrl}
                    previewGeometry={runResult?.previewGeometry ?? previewFeed?.previewGeometry ?? null}
                    excludeBoxes={config.excludeBoxes}
                    heroBuildings={config.heroBuildings}
                    signs={config.signs}
                    droneConfig={droneCfg}
                    activePickMode={mapPickMode}
                    onPickModeChange={setMapPickMode}
                    onPickPoint={handleMapPickPoint}
                    onPickBox={handleMapPickExcludeBox}
                    readOnly={readOnly || isBusy}
                  />
                </div>
              </>
            ) : null}

            {tab === 'build' ? (
              <>
                {runResult ? (
                  <>
                    <div className="gis-blender-card">
                      <div className="gis-blender-card-title">
                        <span className="gis-blender-heading-with-tip">
                          <span>构建产物与统计（{runResult.siteName}）</span>
                          <GisBlenderBuildOutputHelpTip />
                        </span>
                        <div className="gis-blender-actions">
                          {runResult.glbDayPath && runResult.glbNightPath ? (
                            <>
                              <button
                                type="button"
                                className={`gis-blender-btn${preferredApplyVariant === 'day' ? ' is-primary' : ''}`}
                                disabled={readOnly || isBusy}
                                onClick={() => void handleManualApplyToScene('day')}
                              >
                                应用白天 1:1 环境
                              </button>
                              <button
                                type="button"
                                className={`gis-blender-btn${preferredApplyVariant === 'night' ? ' is-primary' : ''}`}
                                disabled={readOnly || isBusy}
                                onClick={() => void handleManualApplyToScene('night')}
                              >
                                应用蓝调夜景 1:1 环境
                              </button>
                            </>
                          ) : runResult.glbDayPath || runResult.glbNightPath ? (
                            <button
                              type="button"
                              className="gis-blender-btn is-primary"
                              disabled={readOnly || isBusy}
                              onClick={() =>
                                void handleManualApplyToScene(runResult.glbDayPath ? 'day' : 'night')
                              }
                            >
                              应用为当前场景 1:1 环境模型
                            </button>
                          ) : null}
                          <button
                            type="button"
                            className="gis-blender-btn"
                            disabled={isBusy}
                            onClick={() => void handleExportWorkspace()}
                          >
                            导出标准技能项目包
                          </button>
                          <button
                            type="button"
                            className="gis-blender-btn"
                            disabled={isBusy}
                            onClick={() =>
                              void window.editorApi?.openGisModelingWorkspaceFolder?.(runResult.workspaceDir)
                            }
                          >
                            打开目录
                          </button>
                        </div>
                      </div>

                      <div className="gis-blender-stats-grid">
                        <div className="gis-blender-stat">
                          <strong>{runResult.feedStats.buildingCount + runResult.feedStats.heroBuildingCount}</strong>
                          <span>建筑总数</span>
                        </div>
                        <div className="gis-blender-stat">
                          <strong>{runResult.buildStats?.objectCount ?? '-'}</strong>
                          <span>合批对象数</span>
                        </div>
                        <div className="gis-blender-stat">
                          <strong>{runResult.buildStats?.faceCount ?? '-'}</strong>
                          <span>总面数</span>
                        </div>
                        <div className="gis-blender-stat">
                          <strong>
                            {runResult.buildStats?.buildSeconds !== undefined
                              ? `${runResult.buildStats.buildSeconds}s`
                              : '-'}
                          </strong>
                          <span>建模耗时</span>
                        </div>
                      </div>

                      <pre className="gis-blender-code">
                        {[
                          `工作区: ${runResult.workspaceDir}`,
                          `Site Feed: ${runResult.feedPath}`,
                          runResult.auditGridPath ? `ENU 50m/100m 测绘审计图: ${runResult.auditGridPath}` : null,
                          runResult.elevation
                            ? `SRTM 30m 9×9 高程基线: ${runResult.elevation.minElevationMeters}~${runResult.elevation.maxElevationMeters}m (起伏 ${runResult.elevation.reliefMeters}m, ${runResult.elevation.isFlatPlain ? '平原 z=0' : '丘陵'})`
                            : null,
                          runResult.blendPath ? `Blender 工程: ${runResult.blendPath}` : null,
                          runResult.blendNightPath ? `Blender 夜景工程: ${runResult.blendNightPath}` : null,
                          runResult.glbDayPath ? `白天 1:1 GLB: ${runResult.glbDayPath}` : null,
                          runResult.glbNightPath ? `蓝调夜景 GLB: ${runResult.glbNightPath}` : null,
                          runResult.topOrthoPath ? `正射校核图: ${runResult.topOrthoPath}` : null,
                          runResult.contactSheetPath ? `多机位看板: ${runResult.contactSheetPath}` : null,
                        ]
                          .filter(Boolean)
                          .join('\n')}
                      </pre>

                      {runResult.warnings.length > 0 ? (
                        <div className="gis-blender-alert">
                          {runResult.warnings.map((w, i) => (
                            <div key={i}>• {w}</div>
                          ))}
                        </div>
                      ) : null}
                    </div>

                    <div className="gis-blender-card">
                      <div className="gis-blender-card-title">
                        <span className="gis-blender-heading-with-tip">
                          <span>Step 6：正射零位移量化校核（top_ortho.png vs 卫星底图）</span>
                          <GisBlenderOrthoCheckHelpTip />
                        </span>
                        {runResult.topOrthoPath && runResult.groundMetaPath ? (
                          <button
                            type="button"
                            className="gis-blender-btn"
                            disabled={isBusy}
                            onClick={() => void handleReRunOrthoCheck()}
                          >
                            重新执行零位移校核
                          </button>
                        ) : null}
                      </div>
                      {orthoCheck && orthoCheck.checked ? (
                        <div className={`gis-blender-alert ${orthoCheck.passed ? 'is-success' : ''}`}>
                          <strong>
                            {orthoCheck.passed
                              ? '零位移校核通过（dx = 0 px, dy = 0 px）'
                              : `检出位移 dx = ${orthoCheck.bestDxPx} px, dy = ${orthoCheck.bestDyPx} px`}
                          </strong>
                          <div>
                            零位移相关系数：{orthoCheck.zeroShiftCorr} ｜ 最佳相关系数：{orthoCheck.bestCorr} ｜
                            网格分辨率：1 px = {orthoCheck.metersPerPx} m ｜ 平均亮度差：{orthoCheck.meanAbsLumDiff}
                          </div>
                        </div>
                      ) : (
                        <p style={{ margin: 0, color: '#94a3b8' }}>
                          {orthoCheck?.reason
                            ?? '需同时启用正射卫星底图与「正射校核图」渲染预设方可自动执行像素级零位移相关系数校核。'}
                        </p>
                      )}
                    </div>

                    {auditImageDataUrl || topOrthoImageDataUrl || contactSheetImageDataUrl ? (
                      <div className="gis-blender-card">
                        <div className="gis-blender-card-title">
                          <span>可视化测绘审计与渲染预览（Step 3 & Step 6）</span>
                          <div className="gis-blender-actions">
                            {auditImageDataUrl ? (
                              <button
                                type="button"
                                className={`gis-blender-btn${activePreviewImageKey === 'audit' ? ' is-primary' : ''}`}
                                onClick={() => setActivePreviewImageKey('audit')}
                              >
                                ENU 50m/100m 审计图
                              </button>
                            ) : null}
                            {topOrthoImageDataUrl ? (
                              <button
                                type="button"
                                className={`gis-blender-btn${activePreviewImageKey === 'ortho' ? ' is-primary' : ''}`}
                                onClick={() => setActivePreviewImageKey('ortho')}
                              >
                                正射渲染图 (top_ortho)
                              </button>
                            ) : null}
                            {contactSheetImageDataUrl ? (
                              <button
                                type="button"
                                className={`gis-blender-btn${activePreviewImageKey === 'sheet' ? ' is-primary' : ''}`}
                                onClick={() => setActivePreviewImageKey('sheet')}
                              >
                                8–10 机位拼图看板
                              </button>
                            ) : null}
                          </div>
                        </div>
                        <div className="gis-blender-preview-stage">
                          <img
                            className="gis-blender-preview-img"
                            src={
                              (activePreviewImageKey === 'ortho'
                                ? topOrthoImageDataUrl
                                : activePreviewImageKey === 'sheet'
                                  ? contactSheetImageDataUrl
                                  : auditImageDataUrl)
                              ?? topOrthoImageDataUrl
                              ?? auditImageDataUrl
                              ?? contactSheetImageDataUrl
                              ?? ''
                            }
                            alt="GIS + Blender 1:1 测绘与渲染成果预览"
                          />
                        </div>
                      </div>
                    ) : null}
                  </>
                ) : (
                  <>
                    <div className="gis-blender-card">
                      <div className="gis-blender-card-title">
                        <span className="gis-blender-heading-with-tip">
                          <span>Step 6：建模产物验收、应用与昼夜变体切换</span>
                          <GisBlenderBuildOutputHelpTip />
                        </span>
                      </div>
                      <div className="gis-blender-alert">
                        尚未执行本次会话建模；可点击底部「开始 GIS + Blender 1:1 建模」一键构建，或点击「仅生成标准技能工作区」在不启动 Blender 的情况下先输出全套脚本与清洗后的 Site Feed。
                      </div>
                    </div>
                    <div className="gis-blender-card">
                      <div className="gis-blender-card-title">
                        <span className="gis-blender-heading-with-tip">
                          <span>Step 6：正射零位移量化校核（top_ortho.png vs 卫星底图）</span>
                          <GisBlenderOrthoCheckHelpTip />
                        </span>
                      </div>
                      <p style={{ margin: 0, color: '#94a3b8' }}>
                        完成「标准交付」或「全套交付」建模后，将在此自动展示像素级零位移相关系数校核与测绘审计预览图。
                      </p>
                    </div>
                  </>
                )}
              </>
            ) : null}

            {tab === 'drone' ? (
              <div className="gis-blender-card">
                <div className="gis-blender-card-title">
                  <span className="gis-blender-heading-with-tip">
                    <span>Step 7：无人机航拍漫游视频（360° 无缝环绕 & 低空 FPV 穿梭）</span>
                    <GisBlenderDroneHelpTip />
                  </span>
                  <span className="gis-blender-pill">
                    独立 Target + TRACK_TO · 自动隐藏高空标签 · 支持断点续渲
                  </span>
                </div>

                <div className="gis-blender-grid-2">
                  <div className="gis-blender-field">
                    <label>航拍轨道模式</label>
                    <select
                      disabled={isBusy}
                      value={droneCfg.mode}
                      onChange={(e) =>
                        setDroneCfg((p) => ({
                          ...p,
                          mode: e.target.value as GisBlenderDroneVideoConfig['mode'],
                        }))
                      }
                    >
                      <option value="orbit-360">360° 首尾无缝闭合呼吸环绕（R0-dR·cos2πt）</option>
                      <option value="fpv-flythrough">低空第一视角 FPV Catmull-Rom 穿梭（含 14 向净空检测）</option>
                    </select>
                  </div>
                  <div className="gis-blender-field">
                    <label>帧数 / 帧率 (fps) / 采样数 / 分辨率 (W×H)</label>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <input
                        type="number"
                        min={16}
                        max={1200}
                        disabled={isBusy}
                        title="总帧数"
                        value={droneCfg.frameCount}
                        onChange={(e) =>
                          setDroneCfg((p) => ({ ...p, frameCount: Number(e.target.value) || 120 }))
                        }
                      />
                      <input
                        type="number"
                        min={12}
                        max={60}
                        disabled={isBusy}
                        title="帧率 (fps)"
                        value={droneCfg.fps}
                        onChange={(e) =>
                          setDroneCfg((p) => ({ ...p, fps: Number(e.target.value) || 24 }))
                        }
                      />
                      <input
                        type="number"
                        min={8}
                        max={128}
                        disabled={isBusy}
                        title="Cycles 采样数"
                        value={droneCfg.samples}
                        onChange={(e) =>
                          setDroneCfg((p) => ({ ...p, samples: Number(e.target.value) || 28 }))
                        }
                      />
                      <input
                        type="number"
                        min={320}
                        max={3840}
                        step={16}
                        disabled={isBusy}
                        title="视频宽度 (px)"
                        value={droneCfg.width}
                        onChange={(e) =>
                          setDroneCfg((p) => ({ ...p, width: Number(e.target.value) || 1280 }))
                        }
                      />
                      <input
                        type="number"
                        min={240}
                        max={2160}
                        step={16}
                        disabled={isBusy}
                        title="视频高度 (px)"
                        value={droneCfg.height}
                        onChange={(e) =>
                          setDroneCfg((p) => ({ ...p, height: Number(e.target.value) || 720 }))
                        }
                      />
                    </div>
                  </div>
                </div>

                {droneCfg.mode === 'orbit-360' ? (
                  <div className="gis-blender-item-row">
                    <div className="gis-blender-field">
                      <label>基准半径 R0 (m)</label>
                      <input
                        type="number"
                        disabled={isBusy}
                        value={droneCfg.orbitRadiusMeters}
                        onChange={(e) =>
                          setDroneCfg((p) => ({ ...p, orbitRadiusMeters: Number(e.target.value) || 280 }))
                        }
                      />
                    </div>
                    <div className="gis-blender-field">
                      <label>呼吸变距 dR (m)</label>
                      <input
                        type="number"
                        disabled={isBusy}
                        value={droneCfg.orbitRadiusDeltaMeters}
                        onChange={(e) =>
                          setDroneCfg((p) => ({ ...p, orbitRadiusDeltaMeters: Math.max(0, Number(e.target.value) || 0) }))
                        }
                      />
                    </div>
                    <div className="gis-blender-field">
                      <label>基准高度 Z0 (m)</label>
                      <input
                        type="number"
                        disabled={isBusy}
                        value={droneCfg.orbitHeightMeters}
                        onChange={(e) =>
                          setDroneCfg((p) => ({ ...p, orbitHeightMeters: Number(e.target.value) || 110 }))
                        }
                      />
                    </div>
                    <div className="gis-blender-field">
                      <label>起伏高度 dZ (m)</label>
                      <input
                        type="number"
                        disabled={isBusy}
                        value={droneCfg.orbitHeightDeltaMeters}
                        onChange={(e) =>
                          setDroneCfg((p) => ({ ...p, orbitHeightDeltaMeters: Math.max(0, Number(e.target.value) || 0) }))
                        }
                      />
                    </div>
                    <div className="gis-blender-field">
                      <label>注视中心 X (m)</label>
                      <input
                        type="number"
                        disabled={isBusy}
                        value={droneCfg.targetX}
                        onChange={(e) =>
                          setDroneCfg((p) => ({ ...p, targetX: Number(e.target.value) || 0 }))
                        }
                      />
                    </div>
                    <div className="gis-blender-field">
                      <label>注视中心 Y (m)</label>
                      <input
                        type="number"
                        disabled={isBusy}
                        value={droneCfg.targetY}
                        onChange={(e) =>
                          setDroneCfg((p) => ({ ...p, targetY: Number(e.target.value) || 0 }))
                        }
                      />
                    </div>
                    <div className="gis-blender-field">
                      <label>注视高度 Z (m)</label>
                      <input
                        type="number"
                        disabled={isBusy}
                        value={droneCfg.targetZ}
                        onChange={(e) =>
                          setDroneCfg((p) => ({ ...p, targetZ: Number(e.target.value) || 12 }))
                        }
                      />
                    </div>
                  </div>
                ) : (
                  <>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <span style={{ color: '#94a3b8', fontSize: 11.5 }}>
                        FPV 样条航点（局部 ENU 米制 X/Y/Z，至少 3 个点）
                      </span>
                      <button
                        type="button"
                        className="gis-blender-btn"
                        disabled={isBusy}
                        onClick={() =>
                          setDroneCfg((p) => ({
                            ...p,
                            fpvWaypoints: [...p.fpvWaypoints, { x: 0, y: 0, z: 20 }],
                          }))
                        }
                      >
                        + 添加航点
                      </button>
                    </div>
                    {droneCfg.fpvWaypoints.map((wp, idx) => (
                      <div key={idx} className="gis-blender-item-row">
                        <div className="gis-blender-field">
                          <label>航点 #{idx + 1} X (m)</label>
                          <input
                            type="number"
                            disabled={isBusy}
                            value={wp.x}
                            onChange={(e) => {
                              const next = [...droneCfg.fpvWaypoints];
                              next[idx] = { ...wp, x: Number(e.target.value) || 0 };
                              setDroneCfg((p) => ({ ...p, fpvWaypoints: next }));
                            }}
                          />
                        </div>
                        <div className="gis-blender-field">
                          <label>Y (m)</label>
                          <input
                            type="number"
                            disabled={isBusy}
                            value={wp.y}
                            onChange={(e) => {
                              const next = [...droneCfg.fpvWaypoints];
                              next[idx] = { ...wp, y: Number(e.target.value) || 0 };
                              setDroneCfg((p) => ({ ...p, fpvWaypoints: next }));
                            }}
                          />
                        </div>
                        <div className="gis-blender-field">
                          <label>高度 Z (m)</label>
                          <input
                            type="number"
                            disabled={isBusy}
                            value={wp.z}
                            onChange={(e) => {
                              const next = [...droneCfg.fpvWaypoints];
                              next[idx] = { ...wp, z: Number(e.target.value) || 16 };
                              setDroneCfg((p) => ({ ...p, fpvWaypoints: next }));
                            }}
                          />
                        </div>
                        <button
                          type="button"
                          className="gis-blender-btn"
                          disabled={isBusy || droneCfg.fpvWaypoints.length <= 2}
                          onClick={() =>
                            setDroneCfg((p) => ({
                              ...p,
                              fpvWaypoints: p.fpvWaypoints.filter((_, i) => i !== idx),
                            }))
                          }
                        >
                          移除
                        </button>
                      </div>
                    ))}
                  </>
                )}

                <div className="gis-blender-checkbox-row">
                  <label title={runResult?.blendNightPath ? undefined : '需先构建蓝调夜景或昼夜双版 .blend'}>
                    <input
                      type="checkbox"
                      disabled={isBusy || !runResult?.blendNightPath}
                      checked={Boolean(droneCfg.night && runResult?.blendNightPath)}
                      onChange={(e) => setDroneCfg((p) => ({ ...p, night: e.target.checked }))}
                    />
                    使用蓝调夜景工程渲染{runResult?.blendNightPath ? '' : '（未生成夜景工程）'}
                  </label>
                  <label>
                    <input
                      type="checkbox"
                      disabled={isBusy}
                      checked={droneCfg.resume}
                      onChange={(e) => setDroneCfg((p) => ({ ...p, resume: e.target.checked }))}
                    />
                    开启断点续渲 (--resume)
                  </label>
                  <label>
                    <input
                      type="checkbox"
                      disabled={isBusy}
                      checked={droneCfg.encodeMp4}
                      onChange={(e) => setDroneCfg((p) => ({ ...p, encodeMp4: e.target.checked }))}
                    />
                    渲染完成后自动调用 ffmpeg 压制 H.264 MP4
                  </label>
                </div>

                <div className="gis-blender-actions">
                  <button
                    type="button"
                    className="gis-blender-btn"
                    disabled={!(droneCfg.night ? runResult?.blendNightPath : runResult?.blendPath) || isBusy}
                    onClick={() => void handleRunDrone(true)}
                  >
                    先执行 14 向净空碰撞预检 (--dry-check)
                  </button>
                  <button
                    type="button"
                    className="gis-blender-btn is-primary"
                    disabled={!(droneCfg.night ? runResult?.blendNightPath : runResult?.blendPath) || isBusy}
                    onClick={() => void handleRunDrone(false)}
                  >
                    渲染航拍漫游视频
                  </button>
                </div>

                <GisBlenderEnuMapPreview
                  boundsEnu={{
                    x0: -config.radiusMeters,
                    x1: config.radiusMeters,
                    y0: -config.radiusMeters,
                    y1: config.radiusMeters,
                  }}
                  orthoImageDataUrl={orthoImageDataUrl}
                  previewGeometry={runResult?.previewGeometry ?? previewFeed?.previewGeometry ?? null}
                  excludeBoxes={config.excludeBoxes}
                  heroBuildings={config.heroBuildings}
                  signs={config.signs}
                  droneConfig={droneCfg}
                  activePickMode={mapPickMode}
                  onPickModeChange={setMapPickMode}
                  onPickPoint={handleMapPickPoint}
                  onPickBox={handleMapPickExcludeBox}
                  readOnly={isBusy}
                />

                {droneResult?.dryCheck ? (
                  <div
                    className={`gis-blender-alert ${droneResult.dryCheck.passed ? 'is-success' : 'is-error'}`}
                  >
                    <strong>
                      {droneResult.dryCheck.passed
                        ? '14 向净空碰撞预检通过'
                        : '14 向净空碰撞预检未通过（请调整航点避免擦碰建筑/树冠）'}
                    </strong>
                    <div>
                      检验帧数：{droneResult.dryCheck.framesChecked} ｜ 段间碰撞：
                      {droneResult.dryCheck.segmentCollisions} ｜ 最小净空距离：
                      {droneResult.dryCheck.minClearanceMeters} m（阈值 ≥{' '}
                      {droneResult.dryCheck.requiredMinClearanceMeters} m）
                    </div>
                    {droneResult.dryCheck.issues.length > 0 ? (
                      <div style={{ marginTop: 4, fontSize: 11.5 }}>
                        {droneResult.dryCheck.issues.slice(0, 6).map((it, idx) => (
                          <div key={idx}>
                            • 第 {it.frame} 帧：
                            {it.kind === 'segment-collision' ? '段间穿模碰撞' : '近场净空不足'}（距{' '}
                            {it.obstacleName ?? '障碍物'} {it.distanceMeters} m）
                          </div>
                        ))}
                      </div>
                    ) : null}
                  </div>
                ) : null}

                {droneResult && !droneResult.dryCheckOnly ? (
                  <pre className="gis-blender-code">
                    {[
                      `输出帧目录: ${droneResult.framesDir ?? '-'}`,
                      `渲染帧数: ${droneResult.frameCountRendered}`,
                      droneResult.timelineQaPath ? `8 帧时间轴巡检图: ${droneResult.timelineQaPath}` : null,
                      `MP4 视频: ${droneResult.mp4Path ?? '（未压制，请运行下方 ffmpeg 命令）'}`,
                      `压制命令: ${droneResult.ffmpegCommand}`,
                    ]
                      .filter(Boolean)
                      .join('\n')}
                  </pre>
                ) : null}
              </div>
            ) : null}
          </div>

          {/* 底部主操作栏 */}
          <footer className="gis-blender-footer">
            <span style={{ color: '#94a3b8', fontSize: 11.5 }}>
              {busyLabel ?? '所有建模脚本严格按局部 ENU 1:1 米制输出，不覆盖旧工程数据。'}
            </span>
            <div className="gis-blender-actions">
              <GisBlenderFooterBuildHelpTip />
              {activeJobId ? (
                <button
                  type="button"
                  className="gis-blender-btn is-danger"
                  onClick={() => void handleCancelJob()}
                >
                  取消当前任务
                </button>
              ) : null}
              <button
                type="button"
                className="gis-blender-btn"
                disabled={!hasApi || isBusy}
                onClick={() => void handleStartBuild(true)}
              >
                仅生成标准技能工作区
              </button>
              <button
                type="button"
                className="gis-blender-btn is-primary"
                disabled={!hasApi || isBusy}
                onClick={() => void handleStartBuild(false)}
              >
                开始 GIS + Blender 1:1 建模
              </button>
            </div>
          </footer>
        </div>
      </dialog>

      <LightingBakeEngineDialog
        open={engineDialogOpen}
        disabled={isBusy}
        onClose={() => setEngineDialogOpen(false)}
        onSaved={() => {
          void refreshToolchain();
        }}
      />
    </>
  );
}

export default GisBlenderModelingDialog;
