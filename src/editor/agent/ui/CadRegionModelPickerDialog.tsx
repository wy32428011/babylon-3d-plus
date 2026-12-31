import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type FormEvent,
} from 'react';
import type {
  CadEquipmentCategory,
  CadRegionModelChoiceMode,
  CadRegionModelChoiceSubmission,
} from '../../../../electron/shared/editorAgent';
import type { AssetEntry } from '../../assets/AssetDatabase';
import { useEditorStore } from '../../store/editorStore';
import {
  buildCadRegionModelCatalog,
  CAD_REGION_PICKER_CATEGORIES,
  evaluateCadRegionModelChoiceSubmitGuard,
  filterCadRegionModelCatalog,
  type CadRegionModelCatalogItem,
  type CadRegionModelCategoryFilterKey,
  type CadRegionQuickScanSummary,
} from '../cadRegionModelPicker';
import {
  formatCadSelectionRegionText,
  type CadRegionPlacementTriggerEvent,
} from '../cadRegionSelectionState';
import {
  getCadReferenceSceneSnapshot,
  subscribeCadReferenceSceneState,
} from '../cadReferenceSceneState';
import { analyzeImportedCad, loadCadParseResultsForScene } from '../cad/analyzeImportedCad';
import { extractCadEquipmentFeatures } from '../cad/cadEquipmentExtractor';
import { collectAvailablePlacementModelAssets } from '../cad/cadEquipmentPlacementEngine';
import styles from './EditorAgentUi.module.css';

export interface CadRegionModelPickerDialogProps {
  event: CadRegionPlacementTriggerEvent | null;
  busy?: boolean;
  onConfirm: (submission: CadRegionModelChoiceSubmission) => void;
  onReselectRegion: () => void;
  onClose: () => void;
  /** 仅用于 SSR / 单元测试预置模型目录，运行时默认自动并行加载项目模型库与框选区 CAD 特征。 */
  initialCatalogItems?: readonly CadRegionModelCatalogItem[];
  initialScanSummary?: CadRegionQuickScanSummary | null;
}

const MODE_OPTIONS: ReadonlyArray<{
  mode: CadRegionModelChoiceMode;
  title: string;
  desc: string;
}> = [
  {
    mode: 'specific_model',
    title: '指定具体模型',
    desc: '直接从模型库挑一款模型放入此区域',
  },
  {
    mode: 'auto_recommend',
    title: '按 CAD 自动匹配',
    desc: '由智能体按区域内 CAD 图块自动推荐',
  },
  {
    mode: 'placeholder',
    title: '3D 占位体块',
    desc: '先按 CAD 轮廓或选框尺寸放占位体块',
  },
];

const CATEGORY_ICON_BADGE: Readonly<Record<CadEquipmentCategory, string>> = {
  rack: '货架',
  conveyor: '输送',
  stacker: '堆垛',
  lift: '提升',
  shuttle_rgv: '穿梭',
  agv_station: 'AGV',
  robot_workstation: '工站',
  building_shell: '建筑',
  generic_equipment: '设备',
};

/**
 * CAD 框选完成后立即弹出的「选择要放入该区域的模型」原生模态询问弹窗：
 * - 遵循原生 `<dialog>` + `showModal()` 规范（零手动焦点陷阱、支持 Esc 与轻点外部关闭）；
 * - 打开时并行扫描当前项目模型库（含场景已有模型兜底）与框选区域内的 CAD 设备特征，置顶推荐模型；
 * - 支持直接挑选具体模型（含空白框选区中心定位兜底）、按设备类型自动匹配、3D 占位体块及自然语言补充要求。
 */
export function CadRegionModelPickerDialog({
  event,
  busy = false,
  onConfirm,
  onReselectRegion,
  onClose,
  initialCatalogItems,
  initialScanSummary,
}: CadRegionModelPickerDialogProps) {
  const open = event !== null;
  const dialogRef = useRef<HTMLDialogElement>(null);
  const pressedOutsideRef = useRef(false);
  const busyRef = useRef(busy);
  busyRef.current = busy;
  const loadSeqRef = useRef(0);
  const userTouchedModeRef = useRef(false);
  const userTouchedAssetRef = useRef(false);

  const titleId = useId();
  const searchInputId = useId();
  const customInputId = useId();
  const cadReferenceSceneState = useSyncExternalStore(
    subscribeCadReferenceSceneState,
    getCadReferenceSceneSnapshot,
    getCadReferenceSceneSnapshot,
  );
  const activeReferenceProfile = cadReferenceSceneState.profile;
  const activeReferenceProfileId = activeReferenceProfile?.profileId ?? null;

  // 记录已解锁轻退关闭（closedby="any"）对应的触发事件引用：
  // 挂载或切换至新触发事件时同步处于保护期（closedby="closerequest"），直到检测到打开后的首个全新左键主 pointerdown
  // 才同步解锁为 closedby="any"，无论触发源是拖拽松手、外部按钮 click/pointerup 还是长按 pointerdown 均零瞬闪轻退。
  const [armedForEvent, setArmedForEvent] = useState<CadRegionPlacementTriggerEvent | null>(null);
  const lightDismissArmed = open && armedForEvent === event;
  const lightDismissArmedRef = useRef(lightDismissArmed);
  lightDismissArmedRef.current = lightDismissArmed;

  // 记录已完成异步目录/特征加载对应的触发事件引用：
  // 即使组件常驻挂载并在不同 event 间切换，新 event 的同步首帧也必然处于 loading=true 且不暴露上一次残留目录。
  const [resolvedForEvent, setResolvedForEvent] = useState<CadRegionPlacementTriggerEvent | null>(
    () => (event && initialCatalogItems ? event : null),
  );
  const loading = Boolean(event) && !initialCatalogItems && resolvedForEvent !== event;
  const [catalogItems, setCatalogItems] = useState<CadRegionModelCatalogItem[]>(() =>
    initialCatalogItems ? [...initialCatalogItems] : [],
  );
  const [scanSummary, setScanSummary] = useState<CadRegionQuickScanSummary | null>(
    () => initialScanSummary ?? null,
  );
  const [mode, setMode] = useState<CadRegionModelChoiceMode>(() => {
    if (initialCatalogItems && initialCatalogItems.length === 0) return 'placeholder';
    if (initialScanSummary && initialScanSummary.totalGroups > 1) return 'auto_recommend';
    return 'specific_model';
  });
  const [selectedAssetPath, setSelectedAssetPath] = useState<string | null>(
    () => initialCatalogItems?.[0]?.assetPath ?? null,
  );
  const [searchQuery, setSearchQuery] = useState('');
  const [categoryTab, setCategoryTab] = useState<CadRegionModelCategoryFilterKey>('all');
  const [autoCategoryFilters, setAutoCategoryFilters] = useState<CadEquipmentCategory[]>([]);
  const [autoFitParameters, setAutoFitParameters] = useState(true);
  const [rotationOffsetDeg, setRotationOffsetDeg] = useState(0);
  const [customInstruction, setCustomInstruction] = useState('');
  const [failedThumbPaths, setFailedThumbPaths] = useState<ReadonlySet<string>>(() => new Set());

  // 同步原生模态 <dialog> 打开/关闭生命周期
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return undefined;
    if (open) {
      if (!dialog.open && typeof dialog.showModal === 'function') {
        dialog.showModal();
      }
      return () => {
        if (dialog.open) {
          dialog.close();
        }
      };
    }
    if (dialog.open) {
      dialog.close();
    }
    return undefined;
  }, [open]);

  // 严格按手势边界解锁轻退关闭：
  // 打开瞬间仅允许 closedby="closerequest"（Esc 与关闭按钮即时可用，阻断一切同手势 pointerup/mouseup/click 轻退）；
  // 仅在检测到弹窗打开之后发起的首个全新主左键 pointerdown 时，于 window 捕获阶段先于浏览器默认行为同步解锁为 closedby="any"。
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!open || !dialog || !event) {
      pressedOutsideRef.current = false;
      lightDismissArmedRef.current = false;
      if (!event) {
        setArmedForEvent(null);
      }
      return undefined;
    }

    pressedOutsideRef.current = false;
    lightDismissArmedRef.current = false;
    dialog.setAttribute('closedby', busyRef.current ? 'none' : 'closerequest');

    let disposed = false;

    const onFreshPointerDown = (e: PointerEvent) => {
      if (disposed || !e.isPrimary || e.button !== 0 || busyRef.current) return;
      disposed = true;
      if (typeof window !== 'undefined') {
        window.removeEventListener('pointerdown', onFreshPointerDown, true);
      }
      const rect = dialog.getBoundingClientRect();
      pressedOutsideRef.current =
        e.target === dialog &&
        (e.clientX < rect.left ||
          e.clientX > rect.right ||
          e.clientY < rect.top ||
          e.clientY > rect.bottom);
      lightDismissArmedRef.current = true;
      if (dialog.open) {
        dialog.setAttribute('closedby', 'any');
      }
      setArmedForEvent(event);
    };

    if (typeof window !== 'undefined') {
      window.addEventListener('pointerdown', onFreshPointerDown, true);
    }

    return () => {
      disposed = true;
      if (typeof window !== 'undefined') {
        window.removeEventListener('pointerdown', onFreshPointerDown, true);
      }
    };
  }, [event, open]);

  // 兼容不支持原生 closedby="any" 的环境：仅在手势边界解锁后、且主左键在对话框遮罩本身按下并抬起于边界外时轻退
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!open || !dialog) return undefined;
    if (typeof HTMLDialogElement !== 'undefined' && 'closedBy' in HTMLDialogElement.prototype) {
      return undefined;
    }
    const isOutside = (e: PointerEvent) => {
      const rect = dialog.getBoundingClientRect();
      return (
        e.clientX < rect.left ||
        e.clientX > rect.right ||
        e.clientY < rect.top ||
        e.clientY > rect.bottom
      );
    };
    const onPointerDown = (e: PointerEvent) => {
      if (
        !e.isPrimary ||
        e.button !== 0 ||
        !lightDismissArmedRef.current ||
        busyRef.current
      ) {
        pressedOutsideRef.current = false;
        return;
      }
      pressedOutsideRef.current = e.target === dialog && isOutside(e);
    };
    const onPointerUp = (e: PointerEvent) => {
      const shouldClose =
        e.isPrimary &&
        e.button === 0 &&
        e.target === dialog &&
        lightDismissArmedRef.current &&
        pressedOutsideRef.current &&
        isOutside(e) &&
        !busyRef.current;
      pressedOutsideRef.current = false;
      if (shouldClose) {
        onClose();
      }
    };
    const onPointerCancel = () => {
      pressedOutsideRef.current = false;
    };
    dialog.addEventListener('pointerdown', onPointerDown);
    dialog.addEventListener('pointerup', onPointerUp);
    dialog.addEventListener('pointercancel', onPointerCancel);
    return () => {
      dialog.removeEventListener('pointerdown', onPointerDown);
      dialog.removeEventListener('pointerup', onPointerUp);
      dialog.removeEventListener('pointercancel', onPointerCancel);
    };
  }, [onClose, open]);

  // 打开或切换框选区域时重置交互状态并并行加载模型库与框选区 CAD 特征
  useEffect(() => {
    if (!event) {
      setResolvedForEvent(null);
      return undefined;
    }

    userTouchedModeRef.current = false;
    userTouchedAssetRef.current = false;
    setSearchQuery('');
    setCategoryTab('all');
    setAutoCategoryFilters([]);
    setAutoFitParameters(true);
    setRotationOffsetDeg(0);
    setCustomInstruction('');
    setFailedThumbPaths(new Set());

    if (initialCatalogItems) {
      const itemsCopy = [...initialCatalogItems];
      setCatalogItems(itemsCopy);
      setScanSummary(initialScanSummary ?? null);
      setResolvedForEvent(event);
      if (itemsCopy.length === 0) {
        setMode('placeholder');
        setSelectedAssetPath(null);
      } else if ((initialScanSummary?.totalGroups ?? 0) > 1) {
        setMode('auto_recommend');
        setSelectedAssetPath(itemsCopy[0]?.assetPath ?? null);
      } else {
        setMode('specific_model');
        setSelectedAssetPath(itemsCopy[0]?.assetPath ?? null);
      }
      return undefined;
    }

    const reqSeq = ++loadSeqRef.current;
    let cancelled = false;
    setCatalogItems([]);
    setScanSummary(null);
    setSelectedAssetPath(null);
    setMode('specific_model');

    const sceneSnapshot = useEditorStore.getState().scene;
    const targetCadId = event.cadEntityId ?? event.regionBounds.cadEntityId ?? undefined;

    const loadLibraryPromise = (async (): Promise<AssetEntry[]> => {
      if (typeof window === 'undefined' || !window.editorApi?.listProjectAssets) {
        return [];
      }
      const res = await window.editorApi.listProjectAssets().catch(() => null);
      if (!res) return [];
      const merged = new Map<string, AssetEntry>();
      for (const item of [...(res.assets ?? []), ...(res.localAssets ?? [])]) {
        if (!item?.path) continue;
        const key = item.path.trim().toLowerCase();
        if (!merged.has(key)) merged.set(key, item);
      }
      return [...merged.values()];
    })();

    const loadCadGroupsPromise = (async () => {
      try {
        const parseResultsByEntityId = await loadCadParseResultsForScene(sceneSnapshot, {
          cadEntityId: targetCadId,
        });
        const analysis = analyzeImportedCad(sceneSnapshot, {
          cadEntityId: targetCadId,
          parseResultsByEntityId,
        });
        if (!analysis.primaryDrawing) return [];
        const extracted = extractCadEquipmentFeatures(analysis.primaryDrawing, {
          regionBounds: event.regionBounds,
          includeConveyorSegments: true,
          referenceProfile: activeReferenceProfile,
        });
        return extracted.groups;
      } catch {
        return [];
      }
    })();

    void Promise.all([loadLibraryPromise, loadCadGroupsPromise]).then(
      ([rawLibraryAssets, cadGroups]) => {
        if (cancelled || reqSeq !== loadSeqRef.current) return;
        const availableAssets = collectAvailablePlacementModelAssets(
          rawLibraryAssets,
          sceneSnapshot,
        );
        const built = buildCadRegionModelCatalog({
          assets: availableAssets,
          cadGroups,
          referenceProfile: activeReferenceProfile,
        });
        setCatalogItems(built.items);
        setScanSummary(built.scanSummary);
        setResolvedForEvent(event);

        if (!userTouchedAssetRef.current) {
          setSelectedAssetPath(built.items[0]?.assetPath ?? null);
        }
        if (!userTouchedModeRef.current) {
          if (built.items.length === 0) {
            setMode('placeholder');
          } else if (built.scanSummary.totalGroups > 1) {
            setMode('auto_recommend');
          } else {
            setMode('specific_model');
          }
        }
      },
    );

    return () => {
      cancelled = true;
    };
  }, [activeReferenceProfile, activeReferenceProfileId, event, initialCatalogItems, initialScanSummary]);

  // 防止模式切换或异步加载销毁当前聚焦控件后焦点逃逸到 document.body（避免触发底层视口键盘交互）
  useEffect(() => {
    if (!open || typeof document === 'undefined') return;
    const dialog = dialogRef.current;
    if (!dialog || !dialog.open) return;
    const active = document.activeElement;
    if (!active || !dialog.contains(active)) {
      dialog.focus({ preventScroll: true });
    }
  }, [loading, mode, open]);

  const effectiveCatalogItems = useMemo(
    () => (loading ? [] : catalogItems),
    [catalogItems, loading],
  );
  const effectiveScanSummary = loading ? null : scanSummary;
  const effectiveSelectedAssetPath = loading ? null : selectedAssetPath;

  const availableCategoryCounts = useMemo(() => {
    const counts = new Map<CadEquipmentCategory, number>();
    let recommendedCount = 0;
    for (const item of effectiveCatalogItems) {
      counts.set(item.category, (counts.get(item.category) ?? 0) + 1);
      if (item.isCadRecommended) recommendedCount += 1;
    }
    return { counts, recommendedCount };
  }, [effectiveCatalogItems]);

  const filteredItems = useMemo(
    () =>
      filterCadRegionModelCatalog(effectiveCatalogItems, {
        query: searchQuery,
        categoryFilter: categoryTab,
      }),
    [categoryTab, effectiveCatalogItems, searchQuery],
  );

  const selectedModelItem = useMemo(
    () =>
      effectiveSelectedAssetPath
        ? filteredItems.find((item) => item.assetPath === effectiveSelectedAssetPath) ?? null
        : null,
    [effectiveSelectedAssetPath, filteredItems],
  );

  const handleSelectMode = useCallback((nextMode: CadRegionModelChoiceMode) => {
    userTouchedModeRef.current = true;
    setMode(nextMode);
  }, []);

  const handleSelectModel = useCallback((assetPath: string) => {
    userTouchedAssetRef.current = true;
    userTouchedModeRef.current = true;
    setMode('specific_model');
    setSelectedAssetPath(assetPath);
  }, []);

  const toggleAutoCategory = useCallback((cat: CadEquipmentCategory) => {
    setAutoCategoryFilters((prev) =>
      prev.includes(cat) ? prev.filter((item) => item !== cat) : [...prev, cat],
    );
  }, []);

  const submitChoice = useCallback(
    (overrides?: Partial<CadRegionModelChoiceSubmission>) => {
      const effectiveMode = overrides?.mode ?? mode;
      const effectiveAssetPath =
        overrides?.preferredAssetPath !== undefined
          ? overrides.preferredAssetPath
          : selectedModelItem?.assetPath ?? null;
      const effectiveAssetName =
        overrides?.preferredAssetName !== undefined
          ? overrides.preferredAssetName
          : selectedModelItem?.displayName ?? null;
      const effectiveCustomInstruction =
        overrides?.customInstruction !== undefined
          ? overrides.customInstruction
          : customInstruction;
      const dispatchAsChat = Boolean(overrides?.dispatchAsChat);

      const guard = evaluateCadRegionModelChoiceSubmitGuard({
        busy,
        loading,
        mode: effectiveMode,
        selectedAssetPath: effectiveAssetPath,
        scanTotalFeatures: effectiveScanSummary?.totalFeatures ?? 0,
        customInstruction: effectiveCustomInstruction,
        dispatchAsChat,
      });
      if (!guard.canSubmit) {
        return;
      }

      const trimmedNote = (effectiveCustomInstruction ?? '').trim();
      onConfirm({
        mode: effectiveMode,
        ...(effectiveMode === 'specific_model' && effectiveAssetPath
          ? {
              preferredAssetPath: effectiveAssetPath,
              preferredAssetName: effectiveAssetName,
            }
          : {}),
        ...(effectiveMode === 'auto_recommend' && autoCategoryFilters.length > 0
          ? { categoryFilter: [...autoCategoryFilters] }
          : {}),
        autoFitParameters,
        rotationOffsetDeg,
        ...(trimmedNote ? { customInstruction: trimmedNote } : {}),
        ...(dispatchAsChat ? { dispatchAsChat: true } : {}),
      });
    },
    [
      autoCategoryFilters,
      autoFitParameters,
      busy,
      customInstruction,
      loading,
      mode,
      onConfirm,
      rotationOffsetDeg,
      effectiveScanSummary?.totalFeatures,
      selectedModelItem,
    ],
  );

  const handleFormSubmit = useCallback(
    (e: FormEvent<HTMLFormElement>) => {
      e.preventDefault();
      if (customInstruction.trim().length > 0) {
        submitChoice({ dispatchAsChat: true });
      } else {
        submitChoice({ dispatchAsChat: false });
      }
    },
    [customInstruction, submitChoice],
  );

  if (!event) return null;

  const bounds = event.regionBounds;
  const drawingName = event.drawingName ?? bounds.drawingName ?? 'CAD图纸';
  const submitGuard = evaluateCadRegionModelChoiceSubmitGuard({
    busy,
    loading,
    mode,
    selectedAssetPath: selectedModelItem?.assetPath ?? null,
    scanTotalFeatures: effectiveScanSummary?.totalFeatures ?? 0,
    customInstruction,
  });
  const {
    isEmptyAutoRegion,
    canSubmitDirect: canSubmitPrimary,
    canSubmitChat,
    hasCustomNote,
  } = submitGuard;
  const closedByValue = busy ? 'none' : lightDismissArmed ? 'any' : 'closerequest';

  const primaryButtonText = busy
    ? '智能体执行中…'
    : loading
      ? '正在加载模型库与区域特征…'
      : mode === 'specific_model'
        ? selectedModelItem
          ? `放入「${selectedModelItem.displayName}」并预览方案`
          : effectiveCatalogItems.length > 0 && filteredItems.length === 0
            ? '当前筛选无匹配模型，请清空关键词或切换分类'
            : '请先在上方挑选一款模型'
        : mode === 'placeholder'
          ? '生成 3D 占位体块预览方案'
          : isEmptyAutoRegion
            ? '当前选区无 CAD 设备块，请指定模型或占位体块'
            : '按 CAD 自动匹配并预览方案';

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      className={styles.cadRegionPickerDialog}
      data-cad-region-model-picker-dialog="true"
      tabIndex={-1}
      {...({ closedby: closedByValue } as Record<string, unknown>)}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) onClose();
      }}
      onClick={(e) => {
        if (!lightDismissArmedRef.current && e.target === e.currentTarget) {
          e.stopPropagation();
        }
      }}
      onClose={(e) => {
        e.currentTarget.returnValue = '';
        if (busyRef.current) {
          if (open && !e.currentTarget.open && typeof e.currentTarget.showModal === 'function') {
            e.currentTarget.showModal();
          }
          return;
        }
        onClose();
      }}
      onKeyDown={(e) => e.stopPropagation()}
      onKeyUp={(e) => e.stopPropagation()}
      onPointerUp={(e) => {
        if (!lightDismissArmedRef.current && e.target === e.currentTarget) {
          e.stopPropagation();
        }
      }}
    >
      <form
        className={styles.cadRegionPickerSurface}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && e.nativeEvent.isComposing) {
            e.preventDefault();
          }
        }}
        onSubmit={handleFormSubmit}
      >
        <header className={styles.cadRegionPickerHeader}>
          <div className={styles.cadRegionPickerHeaderMain}>
            <div className={styles.cadRegionPickerEyebrow}>
              <span className={styles.cadRegionPickerTag}>CAD 框选完成</span>
              <span className={styles.cadRegionPickerMeta}>
                图纸：{drawingName} · 标高 Y={bounds.groundYMeters.toFixed(1)}m
              </span>
            </div>
            <h1 className={styles.cadRegionPickerTitle} id={titleId}>
              要在这个框选区域放入什么模型？
            </h1>
            <code className={styles.cadRegionPickerCoords}>
              {formatCadSelectionRegionText(bounds)}
            </code>
          </div>
          <button
            aria-label="关闭模型选择弹窗"
            className={styles.cadRegionPickerCloseBtn}
            disabled={busy}
            onClick={onClose}
            type="button"
          >
            ×
          </button>
        </header>

        <div className={styles.cadRegionPickerBody}>
          <div
            className={
              effectiveScanSummary && effectiveScanSummary.totalFeatures > 0
                ? styles.cadRegionScanBanner
                : `${styles.cadRegionScanBanner} ${styles.cadRegionScanBannerNeutral}`
            }
            data-cad-region-scan-banner="true"
          >
            {activeReferenceProfile ? (
              <div
                data-cad-picker-reference-scene="true"
                style={{ marginBottom: 4, color: '#93c5fd', fontSize: 11 }}
              >
                ✦ 已启用参考样板「{activeReferenceProfile.sceneName}」校准（
                {activeReferenceProfile.modelTemplates.length} 类模型 · 标高 Y=
                {activeReferenceProfile.dominantGroundYMeters.toFixed(3)}m ·{' '}
                {activeReferenceProfile.textAnchorMappings.length} 条文字锚点）
              </div>
            ) : null}
            {loading ? (
              <span>正在扫描框选区域内的 CAD 设备特征与项目模型库…</span>
            ) : effectiveScanSummary && effectiveScanSummary.totalFeatures > 0 ? (
              <span>
                ✦ 已在框选区内识别到 <strong>{effectiveScanSummary.totalFeatures} 处</strong> CAD 设备特征（
                {effectiveScanSummary.groups
                  .slice(0, 3)
                  .map((g) => `${g.categoryLabel}×${g.featureCount}`)
                  .join('、')}
                {effectiveScanSummary.groups.length > 3 ? ` 等 ${effectiveScanSummary.groups.length} 类` : ''}
                ），已置顶最契合模型。您可直接指定具体模型，或交由智能体按 CAD 自动匹配。
              </span>
            ) : (
              <span>
                ℹ 框选区内未检出标准 CAD 设备块或闭合轮廓；您直接挑选任意模型（或 3D 占位体块）后，将按选框中心 ({bounds.centerX.toFixed(1)}m, {bounds.centerZ.toFixed(1)}m) 与选框尺寸生成放入方案。
              </span>
            )}
          </div>

          <div
            aria-label="选择模型放入方式"
            className={styles.cadRegionModeGrid}
            role="radiogroup"
          >
            {MODE_OPTIONS.map((opt) => {
              const active = mode === opt.mode;
              return (
                <button
                  key={opt.mode}
                  aria-checked={active}
                  className={
                    active
                      ? `${styles.cadRegionModeCard} ${styles.cadRegionModeCardActive}`
                      : styles.cadRegionModeCard
                  }
                  data-cad-picker-mode={opt.mode}
                  onClick={() => handleSelectMode(opt.mode)}
                  role="radio"
                  type="button"
                >
                  <span className={styles.cadRegionModeTitle}>{opt.title}</span>
                  <span className={styles.cadRegionModeDesc}>{opt.desc}</span>
                </button>
              );
            })}
          </div>

          {mode === 'specific_model' ? (
            <section
              aria-label="选择具体模型"
              className={styles.cadRegionCatalogSection}
              data-cad-picker-catalog="true"
            >
              <div className={styles.cadRegionSearchRow}>
                <label className={styles.srOnlyLive} htmlFor={searchInputId}>
                  搜索项目模型库
                </label>
                <input
                  autoCapitalize="none"
                  autoComplete="off"
                  autoCorrect="off"
                  autoFocus
                  className={styles.cadRegionSearchInput}
                  id={searchInputId}
                  onChange={(e) => {
                    if (e.target.value.trim().length > 0) {
                      userTouchedModeRef.current = true;
                    }
                    setSearchQuery(e.target.value);
                  }}
                  placeholder="搜索模型名称、设备类型或路径（如：货架、输送机、堆垛机、提升机）…"
                  spellCheck={false}
                  type="search"
                  value={searchQuery}
                />
                <span className={styles.cadRegionCountHint}>
                  显示 {filteredItems.length} / {effectiveCatalogItems.length} 个模型
                </span>
              </div>

              {effectiveCatalogItems.length > 0 ? (
                <>
                  <div className={styles.cadRegionFilterPills}>
                    <button
                      className={
                        categoryTab === 'all'
                          ? `${styles.cadRegionFilterPill} ${styles.cadRegionFilterPillActive}`
                          : styles.cadRegionFilterPill
                      }
                      onClick={() => {
                        userTouchedModeRef.current = true;
                        setCategoryTab('all');
                      }}
                      type="button"
                    >
                      全部 ({effectiveCatalogItems.length})
                    </button>
                    {availableCategoryCounts.recommendedCount > 0 ? (
                      <button
                        className={
                          categoryTab === 'recommended'
                            ? `${styles.cadRegionFilterPill} ${styles.cadRegionFilterPillActive}`
                            : styles.cadRegionFilterPill
                        }
                        onClick={() => {
                          userTouchedModeRef.current = true;
                          setCategoryTab('recommended');
                        }}
                        type="button"
                      >
                        ★ 本区推荐 ({availableCategoryCounts.recommendedCount})
                      </button>
                    ) : null}
                    {CAD_REGION_PICKER_CATEGORIES.filter(
                      (c) => (availableCategoryCounts.counts.get(c.category) ?? 0) > 0,
                    ).map((cat) => (
                      <button
                        key={cat.category}
                        className={
                          categoryTab === cat.category
                            ? `${styles.cadRegionFilterPill} ${styles.cadRegionFilterPillActive}`
                            : styles.cadRegionFilterPill
                        }
                        onClick={() => {
                          userTouchedModeRef.current = true;
                          setCategoryTab(cat.category);
                        }}
                        type="button"
                      >
                        {cat.shortLabel} ({availableCategoryCounts.counts.get(cat.category)})
                      </button>
                    ))}
                  </div>

                  {filteredItems.length > 0 ? (
                    <div className={styles.cadRegionModelGrid} data-cad-picker-model-list="true">
                      {filteredItems.map((item) => {
                        const isSelected = effectiveSelectedAssetPath === item.assetPath;
                        const showThumb =
                          Boolean(item.thumbnailUrl) && !failedThumbPaths.has(item.assetPath);
                        return (
                          <button
                            key={item.assetPath}
                            aria-pressed={isSelected}
                            className={
                              isSelected
                                ? `${styles.cadRegionModelCard} ${styles.cadRegionModelCardSelected}`
                                : styles.cadRegionModelCard
                            }
                            data-cad-picker-model-path={item.assetPath}
                            onClick={() => handleSelectModel(item.assetPath)}
                            onDoubleClick={() => {
                              handleSelectModel(item.assetPath);
                              submitChoice({
                                mode: 'specific_model',
                                preferredAssetPath: item.assetPath,
                                preferredAssetName: item.displayName,
                              });
                            }}
                            title={`${item.displayName}\n路径：${item.assetPath}${
                              item.cadMatchReason ? `\n匹配依据：${item.cadMatchReason}` : ''
                            }\n双击可立即生成摆放方案`}
                            type="button"
                          >
                            <div className={styles.cadRegionModelThumb}>
                              {showThumb ? (
                                <img
                                  alt=""
                                  decoding="async"
                                  loading="lazy"
                                  onError={() =>
                                    setFailedThumbPaths((prev) => {
                                      const next = new Set(prev);
                                      next.add(item.assetPath);
                                      return next;
                                    })
                                  }
                                  src={item.thumbnailUrl}
                                />
                              ) : (
                                <span className={styles.cadRegionModelThumbBadge}>
                                  {CATEGORY_ICON_BADGE[item.category]}
                                </span>
                              )}
                            </div>
                            <div className={styles.cadRegionModelInfo}>
                              <div className={styles.cadRegionModelNameRow}>
                                <strong className={styles.cadRegionModelName}>
                                  {item.displayName}
                                </strong>
                                {isSelected ? (
                                  <span className={styles.cadRegionSelectedTick}>已选</span>
                                ) : null}
                              </div>
                              <div className={styles.cadRegionModelBadges}>
                                {item.isCadRecommended ? (
                                  <span className={styles.cadRegionBadgeRec}>
                                    ★ 推荐 {item.cadMatchScore}分
                                  </span>
                                ) : null}
                                {item.hasParameters ? (
                                  <span className={styles.cadRegionBadgeParam}>参数化</span>
                                ) : null}
                                {item.sourceKind === 'scene' ? (
                                  <span className={styles.cadRegionBadgeScene}>场景已有</span>
                                ) : null}
                                <span className={styles.cadRegionBadgeType}>
                                  {item.deviceType || item.categoryLabel}
                                </span>
                              </div>
                              <span className={styles.cadRegionModelSub}>
                                {item.cadMatchReason || item.assetPath}
                              </span>
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  ) : (
                    <div className={styles.cadRegionEmptyBox}>
                      <span>没有匹配「{searchQuery}」的模型，请尝试清空关键词或切换分类。</span>
                      <button
                        className={styles.secondaryBtn}
                        onClick={() => {
                          setSearchQuery('');
                          setCategoryTab('all');
                        }}
                        type="button"
                      >
                        显示全部模型
                      </button>
                    </div>
                  )}
                </>
              ) : (
                <div className={styles.cadRegionEmptyBox} data-cad-picker-empty-library="true">
                  <strong>
                    {loading ? '正在读取项目模型库…' : '当前项目模型库暂无可用真实模型'}
                  </strong>
                  {!loading ? (
                    <>
                      <span>
                        请先从左侧项目面板导入或同步 GLB 模型资产；也可以现在先切换为「3D 占位体块」按 CAD 尺寸完成布局，后续随时一键替换真模。
                      </span>
                      <button
                        className={styles.secondaryBtn}
                        onClick={() => handleSelectMode('placeholder')}
                        type="button"
                      >
                        切换为 3D 占位体块
                      </button>
                    </>
                  ) : null}
                </div>
              )}
            </section>
          ) : mode === 'auto_recommend' ? (
            <section
              aria-label="按 CAD 自动匹配选项"
              className={styles.cadRegionAutoSection}
              data-cad-picker-auto-section="true"
            >
              <div className={styles.cadRegionAutoHeading}>
                限定要放入的设备类型（可多选；全不选则自动摆放区域内识别到的全部设备）：
              </div>
              <div className={styles.cadRegionFilterPills}>
                {CAD_REGION_PICKER_CATEGORIES.map((cat) => {
                  const active = autoCategoryFilters.includes(cat.category);
                  return (
                    <button
                      key={cat.category}
                      aria-pressed={active}
                      className={
                        active
                          ? `${styles.cadRegionFilterPill} ${styles.cadRegionFilterPillActive}`
                          : styles.cadRegionFilterPill
                      }
                      onClick={() => toggleAutoCategory(cat.category)}
                      type="button"
                    >
                      {active ? '✓ ' : ''}
                      {cat.label}
                    </button>
                  );
                })}
              </div>

              {effectiveScanSummary && effectiveScanSummary.groups.length > 0 ? (
                <div className={styles.cadRegionScanPreviewList}>
                  <span className={styles.cadRegionAutoHeading}>本区域预检设备与首推模型：</span>
                  {effectiveScanSummary.groups.slice(0, 6).map((grp) => (
                    <div key={grp.groupKey} className={styles.cadRegionScanPreviewRow}>
                      <span>
                        <strong>{grp.displayName}</strong>（{grp.featureCount} 处）
                      </span>
                      <span style={{ color: grp.topRecommendedName ? '#6ee7b7' : '#fde68a' }}>
                        {grp.topRecommendedName
                          ? `→ ${grp.topRecommendedName} (${grp.topRecommendedScore}分)`
                          : '→ 暂未匹配真模（可在预览卡手动替换）'}
                      </span>
                    </div>
                  ))}
                </div>
              ) : (
                <div className={styles.cadRegionEmptyBox}>
                  <span>
                    当前框选区未检出标准 CAD 设备块。如需直接在空白框选区放入设备，建议切换至「指定具体模型」或「3D 占位体块」，也可在下方输入补充要求对话智能体。
                  </span>
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    {effectiveCatalogItems.length > 0 ? (
                      <button
                        className={styles.secondaryBtn}
                        onClick={() => handleSelectMode('specific_model')}
                        type="button"
                      >
                        去指定具体模型
                      </button>
                    ) : null}
                    <button
                      className={styles.secondaryBtn}
                      onClick={() => handleSelectMode('placeholder')}
                      type="button"
                    >
                      切换为 3D 占位体块
                    </button>
                  </div>
                </div>
              )}
            </section>
          ) : (
            <section
              aria-label="3D 占位体块说明"
              className={styles.cadRegionAutoSection}
              data-cad-picker-placeholder-section="true"
            >
              <div className={styles.cadRegionEmptyBox}>
                <strong>将按真实米制物理尺寸生成半透明 3D 占位体块</strong>
                <span>
                  若框选区域内包含 CAD 设备轮廓，将按每处轮廓与高度标注精确生成对应占位体块；若为空白区域，则在选框中心按选框尺寸生成占位体块，支持后续一键替换真实模型并支持 Ctrl+Z 单步撤销。
                </span>
              </div>
            </section>
          )}

          <div className={styles.cadRegionOptionsRow}>
            {mode !== 'placeholder' ? (
              <label className={styles.cadRegionCheckboxLabel}>
                <input
                  checked={autoFitParameters}
                  onChange={(e) => setAutoFitParameters(e.target.checked)}
                  type="checkbox"
                />
                <span>按 CAD 轮廓与标注自动拟合参数化模型尺寸</span>
              </label>
            ) : (
              <span style={{ fontSize: 11.5, color: '#94a3b8' }}>
                占位体块将自动按选框或 CAD 轮廓尺寸建立
              </span>
            )}
            {mode !== 'auto_recommend' ? (
              <label className={styles.cadRegionSelectLabel}>
                <span>朝向偏置</span>
                <select
                  className={styles.cadRegionSelect}
                  onChange={(e) => setRotationOffsetDeg(Number(e.target.value) || 0)}
                  value={rotationOffsetDeg}
                >
                  <option value={0}>默认 0°</option>
                  <option value={90}>+90°</option>
                  <option value={-90}>-90°</option>
                  <option value={180}>180°</option>
                </select>
              </label>
            ) : null}
          </div>

          <div className={styles.cadRegionNoteRow}>
            <label className={styles.cadRegionNoteLabel} htmlFor={customInputId}>
              补充要求（可选，如层数/排布要求，或直接描述您想要的模型）
            </label>
            <input
              autoComplete="off"
              className={styles.cadRegionSearchInput}
              id={customInputId}
              onChange={(e) => setCustomInstruction(e.target.value)}
              placeholder="例如：优先用 6 层高位货架并按巷道对齐；或直接输入想放的设备描述…"
              type="text"
              value={customInstruction}
            />
          </div>
        </div>

        <footer className={styles.cadRegionPickerFooter}>
          <div className={styles.cadRegionPickerFooterLeft}>
            <button
              className={styles.secondaryBtn}
              data-cad-picker-reselect-btn="true"
              disabled={busy}
              onClick={onReselectRegion}
              type="button"
            >
              重新框选
            </button>
            <button
              className={styles.secondaryBtn}
              data-cad-picker-cancel-btn="true"
              disabled={busy}
              onClick={onClose}
              type="button"
            >
              暂不摆放
            </button>
          </div>

          <div className={styles.cadRegionPickerFooterRight}>
            {hasCustomNote ? (
              <>
                <button
                  className={styles.secondaryBtn}
                  data-cad-picker-submit-btn="true"
                  disabled={!canSubmitPrimary}
                  onClick={() => submitChoice({ dispatchAsChat: false })}
                  title="忽略下方自然语言补充要求，直接按上方所选模型生成快速摆放预览方案"
                  type="button"
                >
                  忽略补充要求直接预览
                </button>
                <button
                  className={styles.primaryBtn}
                  data-cad-picker-chat-btn="true"
                  disabled={!canSubmitChat}
                  title="携带当前框选区域、所选模型与补充要求发送给智能体对话处理"
                  type="submit"
                >
                  {busy
                    ? '智能体执行中…'
                    : loading
                      ? '正在加载模型库与区域特征…'
                      : '按补充要求对话智能体'}
                </button>
              </>
            ) : (
              <button
                className={styles.primaryBtn}
                data-cad-picker-submit-btn="true"
                disabled={!canSubmitPrimary}
                type="submit"
              >
                {primaryButtonText}
              </button>
            )}
          </div>
        </footer>
      </form>
    </dialog>
  );
}
