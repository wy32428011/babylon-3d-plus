import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { useDeploymentExport } from '../deployment/useDeploymentExport';
import { useDigitalTwinPublish } from '../deployment/useDigitalTwinPublish';
import { ConsolePanel } from '../panels/ConsolePanel';
import { HierarchyPanel } from '../panels/HierarchyPanel';
import { InspectorPanel } from '../panels/InspectorPanel';
import { ModelParametersFloatingWindow } from '../panels/ModelParametersFloatingWindow';
import { ProjectPanel } from '../panels/ProjectPanel';
import { SceneViewPanel } from '../panels/SceneViewPanel';
import { isEntityEffectivelyLocked } from '../model/entityHierarchy';
import { useEditorStore, type TransformTool } from '../store/editorStore';
import { Toolbar } from '../ui/Toolbar';
import { LazyEditorDialog } from '../ui/LazyEditorDialog';
import { ScenePreparationOverlay } from '../loading/ScenePreparationOverlay';
import { isScenePreparationActive } from '../loading/scenePreparationProgress';
import { cancelProjectLoading } from '../home/projectLoadingCancellation';
import { getReturnToHomePageBlockMessage } from '../home/returnToHomePage';
import { getFullscreenElement } from '../../shared/ui/elementFullscreen';
import { useElementFullscreen } from '../../shared/ui/useElementFullscreen';
import { getTruncatedLabelText } from '../../shared/ui/truncatedLabelTitle';
import type { AppUpdateState } from '../../../electron/shared/appUpdate';
import type { EditorLicenseStatusSnapshot } from '../../../electron/shared/editorLicense';
import {
  getAgentLicenseToolbarMeta,
  resolveAgentEntryVisibility,
  subscribeEditorAgentLicenseStatus,
  useAgentLicenseLiteStore,
} from '../agent/store/agentLicenseLiteStore';
import { registerAgentHostDialogOpener } from '../agent/ViewportDiagnosticBridge';
import styles from './EditorLayout.module.css';

const loadDeploymentExportDialog = () => import('../deployment/DeploymentExportDialog').then(module => ({ default: module.DeploymentExportDialog }));
const loadDigitalTwinPublishDialog = () => import('../deployment/DigitalTwinPublishDialog').then(module => ({ default: module.DigitalTwinPublishDialog }));
const loadLightingBakeManager = () => import('../panels/LightingBakeManager').then(module => ({ default: module.LightingBakeManager }));
const loadHistoryReplaySettings = () => import('../history/HistoryReplaySettingsDialog').then(module => ({ default: module.HistoryReplaySettingsDialog }));
const loadEditorAgentLicenseDialog = () => import('../agent/ui/EditorAgentLicenseDialog').then(module => ({ default: module.EditorAgentLicenseDialog }));
const LazyEditorAgentHost = lazy(() => import('../agent/ui/EditorAgentHost').then(module => ({ default: module.EditorAgentHost })));

const TOOL_SHORTCUTS: Record<string, TransformTool> = {
  e: 'translate',
  r: 'rotate',
  t: 'scale',
};

/** 判断当前快捷键事件是否来自可输入控件，避免干扰 Inspector 数值编辑。 */
function isKeyboardEditableTarget(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement ||
    (target instanceof HTMLElement && target.isContentEditable)
  );
}

/** 全屏时 Esc 先让可见弹窗处理，避免把 MQTT/Fetch/发布/阵列等层一起关掉。 */
function hasVisibleEditorOverlay(): boolean {
  return Boolean(
    document.querySelector('.mqtt-config-dialog-backdrop')
    || document.querySelector('.fetch-config-dialog-backdrop')
    || document.querySelector('.console-dialog-backdrop')
    || document.querySelector('[data-editor-agent-panel="true"]')
    || document.querySelector('[role="dialog"]')
    || document.querySelector('dialog[open]'),
  );
}

function handleInspectorLabelMouseOver(target: EventTarget | null): void {
  if (!(target instanceof Element)) return;
  const label = target.closest('label > span:first-child');
  if (!(label instanceof HTMLElement)) return;
  const text = getTruncatedLabelText(label);
  if (text) label.title = text;
}

type EditorLayoutProps = {
  onBackToHome: (beforeLeave?: () => Promise<void>) => Promise<void>;
  appUpdateState?: AppUpdateState;
  onCheckForUpdate?: () => void;
  licenseStatus?: EditorLicenseStatusSnapshot | null;
  onOpenLicenseDialog?: () => void;
};

export function EditorLayout({
  onBackToHome,
  appUpdateState,
  onCheckForUpdate,
  licenseStatus,
  onOpenLicenseDialog,
}: EditorLayoutProps) {
  const editorShellRef = useRef<HTMLDivElement>(null);
  const returningHomeRef = useRef(false);
  const [isCancellingLoading, setIsCancellingLoading] = useState(false);
  const sceneFullscreen = useElementFullscreen(editorShellRef, { fallbackToLayoutMaximize: true });
  const [isConsoleDialogOpen, setConsoleDialogOpen] = useState(false);
  const [isMqttConfigDialogOpen, setMqttConfigDialogOpen] = useState(false);
  const [isDeploymentExportDialogOpen, setDeploymentExportDialogOpen] = useState(false);
  const [isDigitalTwinPublishDialogOpen, setDigitalTwinPublishDialogOpen] = useState(false);
  const [isHistoryReplaySettingsOpen, setHistoryReplaySettingsOpen] = useState(false);
  const [isModelParametersFloatingOpen, setModelParametersFloatingOpen] = useState(false);
  const [modelParametersFloatingFocusTick, setModelParametersFloatingFocusTick] = useState(0);
  const agentLicenseStatus = useAgentLicenseLiteStore((state) => state.licenseStatus);
  const agentLicenseDialogOpen = useAgentLicenseLiteStore((state) => state.licenseDialogOpen);
  const agentDrawerOpen = useAgentLicenseLiteStore((state) => state.drawerOpen);
  const setAgentLicenseDialogOpen = useAgentLicenseLiteStore((state) => state.setLicenseDialogOpen);
  const agentLicenseMeta = getAgentLicenseToolbarMeta(agentLicenseStatus);
  const agentVisibility = resolveAgentEntryVisibility(agentLicenseStatus, agentDrawerOpen);

  useEffect(() => subscribeEditorAgentLicenseStatus(), []);
  useEffect(
    () =>
      registerAgentHostDialogOpener((target) => {
        switch (target) {
          case 'digital-twin-publish':
            setDigitalTwinPublishDialogOpen(true);
            return true;
          case 'deployment-export':
            setDeploymentExportDialogOpen(true);
            return true;
          case 'lighting-manager':
            useEditorStore.getState().openLightingManager({ tab: 'overview' });
            return true;
          case 'history-replay':
            setHistoryReplaySettingsOpen(true);
            return true;
        }
      }),
    [],
  );
  const sceneSessionId = useEditorStore(state => state.sceneSessionId);
  const lightingManagerOpen = useEditorStore(state => state.lightingManagerOpen);
  const [performanceHudVisible, setPerformanceHudVisible] = useState(true);
  const deploymentExport = useDeploymentExport();
  const digitalTwinPublish = useDigitalTwinPublish();
  const [runtimePreviewError, setRuntimePreviewError] = useState<string | null>(null);
  const transformTool = useEditorStore((state) => state.transformTool);
  const transformSpace = useEditorStore((state) => state.transformSpace);
  const snapSettings = useEditorStore((state) => state.snapSettings);
  const gridSettings = useEditorStore((state) => state.gridSettings);
  const cadImportProgress = useEditorStore((state) => state.cadImportProgress);
  const mqttConfig = useEditorStore((state) => state.scene.mqttConfig);
  const fetchConfig = useEditorStore((state) => state.scene.fetchConfig);
  const runtimeMode = useEditorStore((state) => state.runtimeMode);
  const runtimePerformanceEnabled = useEditorStore((state) => state.runtimePerformanceEnabled);
  const setTransformTool = useEditorStore((state) => state.setTransformTool);
  const setTransformSpace = useEditorStore((state) => state.setTransformSpace);
  const setSnapEnabled = useEditorStore((state) => state.setSnapEnabled);
  const updateSnapSetting = useEditorStore((state) => state.updateSnapSetting);
  const setGridVisible = useEditorStore((state) => state.setGridVisible);
  const setGridCellSize = useEditorStore((state) => state.setGridCellSize);
  const trajectoryVisible = useEditorStore((state) => state.trajectoryVisible);
  const setTrajectoryVisible = useEditorStore((state) => state.setTrajectoryVisible);
  const deleteSelectedEntity = useEditorStore((state) => state.deleteSelectedEntity);
  const hideSelectedEntities = useEditorStore((state) => state.hideSelectedEntities);
  const lockSelectedEntities = useEditorStore((state) => state.lockSelectedEntities);
  const copySelectedEntities = useEditorStore((state) => state.copySelectedEntities);
  const pasteEntityClipboardFromSystem = useEditorStore((state) => state.pasteEntityClipboardFromSystem);
  const groupSelectedEntities = useEditorStore((state) => state.groupSelectedEntities);
  const ungroupSelectedEntities = useEditorStore((state) => state.ungroupSelectedEntities);
  const requestSceneFocusForSelection = useEditorStore((state) => state.requestSceneFocusForSelection);
  const cameraOrientation = useEditorStore((state) => state.cameraOrientation);
  const cameraProjection = useEditorStore((state) => state.cameraProjection);
  const toggleCameraStandardView = useEditorStore((state) => state.toggleCameraStandardView);
  const setCameraProjection = useEditorStore((state) => state.setCameraProjection);
  const importCadReference = useEditorStore((state) => state.importCadReference);
  const cancelCadImport = useEditorStore((state) => state.cancelCadImport);
  const dismissCadImportProgress = useEditorStore((state) => state.dismissCadImportProgress);
  const saveScene = useEditorStore((state) => state.saveScene);
  const loadScene = useEditorStore((state) => state.loadScene);
  const updateMqttConfig = useEditorStore((state) => state.updateMqttConfig);
  const updateFetchConfig = useEditorStore((state) => state.updateFetchConfig);
  const startRuntimePreview = useEditorStore((state) => state.startRuntimePreview);
  const stopRuntimePreview = useEditorStore((state) => state.stopRuntimePreview);
  const pushLog = useEditorStore((state) => state.pushLog);
  const undo = useEditorStore((state) => state.undo);
  const redo = useEditorStore((state) => state.redo);
  const isRuntimePreview = runtimeMode === 'preview';
  const environmentAdjustmentActive = useEditorStore((state) => state.environmentAdjustmentActive);
  const canDelete = useEditorStore((state) => {
    const selectedEntityId = state.scene.selectedEntityId;
    const selectedEntity = selectedEntityId ? state.scene.entities[selectedEntityId] : null;
    return Boolean(selectedEntity && !isEntityEffectivelyLocked(state.scene.entities, selectedEntity));
  });
  const canUndo = useEditorStore((state) => state.history.undoStack.length > 0);
  const canRedo = useEditorStore((state) => state.history.redoStack.length > 0);

  useEffect(() => {
    setModelParametersFloatingOpen(false);
  }, [sceneSessionId]);

  /** 进入全屏前收起 Console 弹窗，避免底栏被隐藏后对话框仍占着 Esc。 */
  const handleToggleSceneFullscreen = useCallback(async (): Promise<void> => {
    if (!sceneFullscreen.isFullscreen) {
      setConsoleDialogOpen(false);
    }
    await sceneFullscreen.toggle();
  }, [sceneFullscreen]);

  useEffect(() => {
    /** 处理编辑器全局快捷键，保持和菜单/Toolbar 共用同一条 store 更新路径。 */
    function handleWindowKeyDown(event: KeyboardEvent): void {
      if (isScenePreparationActive()) {
        // 加载取消按钮保持键盘可用，Tab 不得穿透到底层编辑器。
        if (event.target instanceof Element && event.target.closest('[data-scene-loading-action]')
          && ['Tab', 'Enter', ' '].includes(event.key)) {
          if (event.key === 'Tab') event.preventDefault();
          return;
        }
        event.preventDefault();
        event.stopImmediatePropagation();
        return;
      }

      // 授权门禁或授权信息弹框打开时，严禁底层编辑器快捷键穿透执行。
      if (document.querySelector('dialog.editor-license-dialog[open]')) return;
      // 管理器草稿不能被底层 Delete、变换或撤销快捷键穿透修改。
      if (document.querySelector('dialog.lighting-manager[open]')) return;
      // 人物预览有独立的漫游输入；模态窗口内不能操作底层场景或抢走 Esc。
      if (document.querySelector('dialog.manual-roam-avatar-preview[open]')) return;
      if (document.querySelector('dialog[data-editor-lazy-dialog][open]')) return;
      // 任何原生模态 <dialog open>（如 CAD 框选模型选择弹窗）打开时，阻止底层场景快捷键穿透。
      if (document.querySelector('dialog[open]')) return;
      const key = event.key.toLowerCase();
      // F11 走场景全屏，而不是浏览器默认的整页全屏。
      if (key === 'f11') {
        event.preventDefault();
        void handleToggleSceneFullscreen();
        return;
      }

      if (
        key === 'escape'
        && sceneFullscreen.isFullscreen
        && !getFullscreenElement()
        && !environmentAdjustmentActive
        && !hasVisibleEditorOverlay()
      ) {
        event.preventDefault();
        void sceneFullscreen.exit();
        return;
      }

      if (event.altKey || isKeyboardEditableTarget(event.target)) return;

      const isCommandKey = event.ctrlKey || event.metaKey;

      if (isRuntimePreview) {
        if (key === 'f') {
          event.preventDefault();
          requestSceneFocusForSelection();
          return;
        }

        if (isCommandKey || event.key === 'Delete' || event.key === 'Backspace' || key === 'h' || TOOL_SHORTCUTS[key] || key === 'g') {
          event.preventDefault();
        }
        return;
      }

      if (isCommandKey) {
        if (key === 'z' && !event.shiftKey) {
          event.preventDefault();
          undo();
          return;
        }

        if (key === 'c') {
          event.preventDefault();
          copySelectedEntities();
          return;
        }

        if (key === 'v') {
          event.preventDefault();
          void pasteEntityClipboardFromSystem();
          return;
        }

        if (key === 'k') {
          event.preventDefault();
          lockSelectedEntities();
          return;
        }

        if (key === 'g' && !event.shiftKey) {
          event.preventDefault();
          groupSelectedEntities();
          return;
        }

        return;
      }

      if (event.shiftKey && key === 'g') {
        event.preventDefault();
        ungroupSelectedEntities();
        return;
      }

      if (event.key === 'Delete' || event.key === 'Backspace') {
        event.preventDefault();
        deleteSelectedEntity();
        return;
      }

      if (key === 'f') {
        event.preventDefault();
        requestSceneFocusForSelection();
        return;
      }

      if (key === 'h') {
        event.preventDefault();
        hideSelectedEntities();
        return;
      }

      const tool = TOOL_SHORTCUTS[key];
      if (!tool) return;

      event.preventDefault();
      setTransformTool(tool);
    }

    window.addEventListener('keydown', handleWindowKeyDown, true);
    return () => {
      window.removeEventListener('keydown', handleWindowKeyDown, true);
    };
  }, [
    copySelectedEntities,
    deleteSelectedEntity,
    environmentAdjustmentActive,
    groupSelectedEntities,
    hideSelectedEntities,
    lockSelectedEntities,
    pasteEntityClipboardFromSystem,
    handleToggleSceneFullscreen,
    requestSceneFocusForSelection,
    sceneFullscreen,
    setTransformTool,
    undo,
    ungroupSelectedEntities,
    isRuntimePreview,
  ]);

  /** 运行按钮先校验 MQTT/模拟器配置，失败时保持编辑态并打开配置弹窗。 */
  function handleStartRuntimePreview(performance = false): void {
    if (deploymentExport.isBusy) {
      const message = '请等待部署工程导出完成。';
      setRuntimePreviewError(message);
      pushLog(`运行预览已阻止：${message}`);
      return;
    }

    if (cadImportProgress?.active) {
      const message = '请等待 CAD 导入完成。';
      setRuntimePreviewError(message);
      pushLog(`运行预览已阻止：${message}`);
      return;
    }

    const readiness = startRuntimePreview({ performance });

    if (!readiness.ok) {
      setRuntimePreviewError(readiness.message);
      if (![
        'cad-import-active',
        'environment-load-active',
        'environment-relink-active',
      ].includes(readiness.code)) setMqttConfigDialogOpen(true);
      return;
    }

    setRuntimePreviewError(null);
    setMqttConfigDialogOpen(false);
  }

  /** 停止按钮可在预览态随时回到编辑态。 */
  function handleStopRuntimePreview(): void {
    stopRuntimePreview();
  }

  /** 关闭 MQTT 弹窗时清除本次运行预检错误。 */
  function handleCloseMqttConfig(): void {
    setRuntimePreviewError(null);
    setMqttConfigDialogOpen(false);
  }

  /** 保存 MQTT 配置后清除旧预检错误，配置本身不会在编辑态建立连接。 */
  function handleSaveMqttConfig(config: typeof mqttConfig): void {
    updateMqttConfig(config);
    setRuntimePreviewError(null);
  }

  function handleSaveFetchConfig(config: typeof fetchConfig): void {
    updateFetchConfig(config);
  }

  /** 启动独立的新编辑器窗口，方便并排打开另一场景并跨窗口复制模型。 */
  const handleOpenNewEditorInstance = useCallback((): void => {
    const openNewWindow = window.editorApi?.openNewEditorInstance;
    if (!openNewWindow) return;
    void openNewWindow().catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      pushLog(`新开编辑器窗口失败：${message}`);
    });
  }, [pushLog]);

  /** 忙碌任务未结束时留在编辑器；允许返回时先退出场景全屏，避免首页仍占着系统全屏。 */
  async function handleBackToHome(cancelRuntimeLoading = false): Promise<void> {
    if (returningHomeRef.current) return;
    const blockMessage = getReturnToHomePageBlockMessage({
      scenePreparationActive: isScenePreparationActive() && !cancelRuntimeLoading,
      publishActive: digitalTwinPublish.isBusy,
      deploymentExportBusy: deploymentExport.isBusy,
      cadImportActive: Boolean(cadImportProgress?.active),
    });
    if (blockMessage) {
      window.alert(blockMessage);
      return;
    }

    returningHomeRef.current = true;
    setIsCancellingLoading(cancelRuntimeLoading);
    try {
      await onBackToHome(async () => {
        if (cancelRuntimeLoading) await cancelProjectLoading(window.editorApi?.cancelDataPlatformProjectLoading);
        await sceneFullscreen.exit();
      });
    } catch (error) {
      window.alert(`返回首页失败：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      returningHomeRef.current = false;
      setIsCancellingLoading(false);
    }
  }

  return (
    <div
      className={sceneFullscreen.isFullscreen ? `${styles.editorShell} ${styles.editorShellFullscreen}` : styles.editorShell}
      data-scene-fullscreen={sceneFullscreen.isFullscreen ? 'true' : undefined}
      ref={editorShellRef}
    >
      <Toolbar
        onBackToHome={() => void handleBackToHome()}
        transformTool={transformTool}
        transformSpace={transformSpace}
        snapSettings={snapSettings}
        gridSettings={gridSettings}
        performanceHudVisible={performanceHudVisible}
        onSetPerformanceHudVisible={setPerformanceHudVisible}
        onSetTransformTool={setTransformTool}
        onSetTransformSpace={setTransformSpace}
        onSetSnapEnabled={setSnapEnabled}
        onUpdateSnapSetting={updateSnapSetting}
        onSetGridVisible={setGridVisible}
        onSetGridCellSize={setGridCellSize}
        trajectoryVisible={trajectoryVisible}
        onSetTrajectoryVisible={setTrajectoryVisible}
        cameraOrientation={cameraOrientation}
        cameraProjection={cameraProjection}
        onToggleCameraStandardView={toggleCameraStandardView}
        onSetCameraProjection={setCameraProjection}
        onDeleteSelectedEntity={deleteSelectedEntity}
        onUndo={undo}
        onRedo={redo}
        onSaveScene={() => void saveScene()}
        onLoadScene={() => void loadScene()}
        onOpenNewEditorInstance={window.editorApi?.openNewEditorInstance ? handleOpenNewEditorInstance : undefined}
        onOpenDigitalTwinPublish={() => setDigitalTwinPublishDialogOpen(true)}
        digitalTwinPublishBusy={digitalTwinPublish.isBusy}
        digitalTwinPublishProgress={digitalTwinPublish.state.progress}
        onOpenDeploymentExport={() => setDeploymentExportDialogOpen(true)}
        onOpenLightingManager={() => useEditorStore.getState().openLightingManager({ tab: 'overview' })}
        onOpenHistoryReplay={() => setHistoryReplaySettingsOpen(true)}
        deploymentExportStatus={deploymentExport.state.status}
        deploymentExportProgress={deploymentExport.state.progress}
        deploymentExportBusy={deploymentExport.isBusy}
        onImportCadReference={() => void importCadReference()}
        onCancelCadImport={cancelCadImport}
        onDismissCadImportProgress={dismissCadImportProgress}
        mqttConfig={mqttConfig}
        mqttConfigDialogOpen={isMqttConfigDialogOpen}
        onOpenMqttConfig={() => setMqttConfigDialogOpen(true)}
        onCloseMqttConfig={handleCloseMqttConfig}
        onSaveMqttConfig={handleSaveMqttConfig}
        fetchConfig={fetchConfig}
        onSaveFetchConfig={handleSaveFetchConfig}
        runtimeMode={runtimeMode}
        runtimePreviewError={runtimePreviewError}
        readOnly={isRuntimePreview}
        onStartRuntimePreview={() => handleStartRuntimePreview()}
        onStartPerformanceRuntimePreview={() => handleStartRuntimePreview(true)}
        runtimePerformanceEnabled={runtimePerformanceEnabled}
        onStopRuntimePreview={handleStopRuntimePreview}
        sceneFullscreen={sceneFullscreen.isFullscreen}
        onToggleSceneFullscreen={() => void handleToggleSceneFullscreen()}
        appUpdateStage={appUpdateState?.stage}
        appUpdateVersion={appUpdateState?.availableVersion ?? null}
        onCheckForUpdate={onCheckForUpdate}
        licenseStatus={licenseStatus}
        onOpenLicenseDialog={onOpenLicenseDialog}
        agentLicenseMeta={agentLicenseMeta}
        onOpenAgentLicenseDialog={() => setAgentLicenseDialogOpen(true)}
        cadImportProgress={cadImportProgress}
        canDelete={!isRuntimePreview && canDelete}
        canUndo={!isRuntimePreview && canUndo}
        canRedo={!isRuntimePreview && canRedo}
      />
      <LazyEditorDialog
        load={loadDeploymentExportDialog}
        title="部署工程导出"
        dialogProps={{ controller: deploymentExport, onClose: () => setDeploymentExportDialogOpen(false), open: isDeploymentExportDialogOpen }}
        onClose={() => setDeploymentExportDialogOpen(false)}
        open={isDeploymentExportDialogOpen}
      />
      <LazyEditorDialog
        load={loadDigitalTwinPublishDialog}
        title="数字孪生发布"
        dialogProps={{
          controller: digitalTwinPublish,
          onClose: () => setDigitalTwinPublishDialogOpen(false),
          onOpenHistoryReplay: () => {
            setDigitalTwinPublishDialogOpen(false);
            setHistoryReplaySettingsOpen(true);
          },
          open: isDigitalTwinPublishDialogOpen,
        }}
        onClose={() => setDigitalTwinPublishDialogOpen(false)}
        open={isDigitalTwinPublishDialogOpen}
      />
      <LazyEditorDialog key={`history-${sceneSessionId}`} load={loadHistoryReplaySettings} title="时光回溯设置"
        dialogProps={{ onClose: () => setHistoryReplaySettingsOpen(false) }} keepMounted={false}
        open={isHistoryReplaySettingsOpen && !isRuntimePreview}
        onClose={() => setHistoryReplaySettingsOpen(false)} />
      <LazyEditorDialog load={loadLightingBakeManager} title="光照与烘焙管理器" dialogProps={{}}
        open={lightingManagerOpen} onClose={() => useEditorStore.getState().closeLightingManager()} />
      <LazyEditorDialog
        load={loadEditorAgentLicenseDialog}
        title="数字孪生智能体商业授权"
        dialogProps={{
          open: agentLicenseDialogOpen,
          onClose: () => setAgentLicenseDialogOpen(false),
        }}
        open={agentLicenseDialogOpen}
        onClose={() => setAgentLicenseDialogOpen(false)}
      />
      <div className={styles.workspace}>
        <aside className={styles.leftColumn}>
          <HierarchyPanel readOnly={isRuntimePreview} />
        </aside>
        <main className={styles.centerColumn}>
          <SceneViewPanel performanceHudVisible={performanceHudVisible} />
          <div className={styles.bottomWorkspace}>
            <ProjectPanel readOnly={isRuntimePreview} />
            <ConsolePanel
              isOpen={isConsoleDialogOpen}
              onClose={() => setConsoleDialogOpen(false)}
              onOpen={() => setConsoleDialogOpen(true)}
            />
          </div>
        </main>
        <aside className={styles.rightColumn} onMouseOverCapture={event => handleInspectorLabelMouseOver(event.target)}>
          <InspectorPanel
            readOnly={isRuntimePreview}
            modelParametersFloatingOpen={isModelParametersFloatingOpen}
            onOpenModelParametersFloating={() => setModelParametersFloatingOpen(true)}
            onFocusModelParametersFloating={() => setModelParametersFloatingFocusTick((tick) => tick + 1)}
            onCloseModelParametersFloating={() => setModelParametersFloatingOpen(false)}
          />
        </aside>
        <div id="editor-agent-dock-slot" className={styles.agentDockSlot} />
      </div>
      {isModelParametersFloatingOpen ? (
        <ModelParametersFloatingWindow
          focusRequestTick={modelParametersFloatingFocusTick}
          onClose={() => setModelParametersFloatingOpen(false)}
          readOnly={isRuntimePreview}
        />
      ) : null}
      {agentVisibility.licensed && !sceneFullscreen.isFullscreen ? (
        <Suspense fallback={null}>
          <LazyEditorAgentHost />
        </Suspense>
      ) : null}
      <ScenePreparationOverlay cancelling={isCancellingLoading} onCancel={() => void handleBackToHome(true)} />
    </div>
  );
}
