import { useEffect, useRef, useState } from 'react';
import ReactDOM from 'react-dom/client';
import { DigitalTwinInspectionController } from '../player/DigitalTwinInteractionController';
import type { DigitalTwinInspectionIdentity } from '../player/digitalTwinInteractionProtocol';
import { InspectionDetailView, type InspectionDetailPart } from './InspectionDetailView';
import { toDetailParts } from './inspectionParts';
import { initializeInspectionRuntime, type InspectionRuntimeContext } from './inspectionRuntime';
import { createInspectionViewer, type InspectionViewerController } from './inspectionViewer';
import { prepareInspectionModelVersionAsset } from './inspectionModelVersionAsset';
import { configureLocalBabylonDecoders } from '../runtime/babylon/localDecoderConfiguration';
import './inspectionPage.css';

configureLocalBabylonDecoders();

type ViewState = {
  status: 'idle' | 'loading' | 'ready' | 'error';
  assetCode: string;
  modelVersion?: string;
  parts: InspectionDetailPart[];
  selectedPartKey: string | null;
  percent: number;
  isolated: boolean;
  error?: string;
  actionError?: string;
};

const emptyView: ViewState = {
  status: 'idle', assetCode: '', parts: [], selectedPartKey: null, percent: 0, isolated: false,
};

function displayError(error: unknown): string {
  return error instanceof Error ? error.message : '设备详情操作失败。';
}

function InspectionApp() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const viewerRef = useRef<InspectionViewerController | null>(null);
  const bridgeRef = useRef<DigitalTwinInspectionController | null>(null);
  const activeRef = useRef<DigitalTwinInspectionIdentity | null>(null);
  const pendingRef = useRef<DigitalTwinInspectionIdentity | null>(null);
  const loadAbortRef = useRef<AbortController | null>(null);
  const isolatedRef = useRef(false);
  const [view, setView] = useState<ViewState>(emptyView);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const startup = new AbortController();
    let runtime: InspectionRuntimeContext | null = null;
    let viewer: InspectionViewerController | null = null;
    let bridge: DigitalTwinInspectionController | null = null;

    const start = async () => {
      try {
        runtime = await initializeInspectionRuntime(startup.signal);
        startup.signal.throwIfAborted();
        viewer = await createInspectionViewer(canvas, {
          signal: startup.signal,
          onSelectionChange(partKey) {
            const identity = activeRef.current;
            if (!identity) return;
            if (partKey === null && isolatedRef.current) {
              viewerRef.current?.isolateParts(null);
              isolatedRef.current = false;
            }
            setView((previous) => ({ ...previous, selectedPartKey: partKey, isolated: isolatedRef.current }));
            bridgeRef.current?.notifyPartSelected({ ...identity, partKey });
          },
          onFaulted(error) {
            if (!startup.signal.aborted) setView((previous) => ({ ...previous, status: 'error', error: displayError(error) }));
          },
          onRecovered() {
            if (!startup.signal.aborted && activeRef.current) {
              setView((previous) => ({ ...previous, status: 'ready', error: undefined }));
            }
          },
        });
        if (startup.signal.aborted) {
          await viewer.dispose();
          runtime?.dispose();
          return;
        }
        viewerRef.current = viewer;
        const context = runtime;
        const modelViewer = viewer;
        bridge = new DigitalTwinInspectionController({
          parentWindow: window.parent,
          viewerOrigin: window.location.origin,
          subscribeToMessages(listener) {
            const handle = (event: MessageEvent<unknown>) => listener({ data: event.data, origin: event.origin, source: event.source });
            window.addEventListener('message', handle);
            return () => window.removeEventListener('message', handle);
          },
          postToParent: (message, origin) => window.parent.postMessage(message, origin),
          async load(payload, signal) {
            loadAbortRef.current?.abort();
            const localAbort = new AbortController();
            loadAbortRef.current = localAbort;
            const combined = AbortSignal.any([signal, localAbort.signal]);
            // 在预检下载窗口第一时间同步作废旧加载与旧上屏模型，防止跨层竞态残留。
            modelViewer.clear();
            activeRef.current = null;
            pendingRef.current = { loadId: payload.loadId, assetCode: payload.assetCode };
            isolatedRef.current = false;
            setView({ ...emptyView, status: 'loading', assetCode: payload.assetCode, modelVersion: payload.inspection.model.versionId });
            try {
              const inspection = payload.inspection;
              const parts = toDetailParts(inspection.parts);
              const sourceUrl = inspection.schemaVersion === 2
                ? context.resolveModelVersionUrl(inspection.model.fileUrl)
                : context.resolveAssetUrl(inspection.model.sourceUrl);
              const prepared = inspection.schemaVersion === 2
                ? await prepareInspectionModelVersionAsset(sourceUrl, inspection.model.fileExtension, combined)
                : null;
              try {
                combined.throwIfAborted();
                await modelViewer.loadModel(prepared?.file ?? prepared?.url ?? sourceUrl, {
                  parts: inspection.parts,
                  unitScaleToMeters: inspection.model.unitScaleToMeters,
                  pluginExtension: inspection.schemaVersion === 2 ? inspection.model.fileExtension
                    : inspection.model.sourcePath.toLowerCase().endsWith('.gltf') ? '.gltf' : '.glb',
                }, combined);
              } finally {
                prepared?.dispose();
              }
              combined.throwIfAborted();
              activeRef.current = { loadId: payload.loadId, assetCode: payload.assetCode };
              pendingRef.current = null;
              setView({ status: 'ready', assetCode: payload.assetCode, modelVersion: payload.inspection.model.versionId,
                parts, selectedPartKey: null, percent: 0, isolated: false });
            } catch (error) {
              if (pendingRef.current?.loadId === payload.loadId) pendingRef.current = null;
              if (!combined.aborted) setView((previous) => ({ ...previous, status: 'error', error: displayError(error) }));
              throw error;
            } finally {
              if (loadAbortRef.current === localAbort) loadAbortRef.current = null;
            }
          },
          selectPart(payload, signal) {
            signal.throwIfAborted();
            modelViewer.selectPart(payload.partKey, true);
            if (payload.partKey !== null) {
              modelViewer.focusPart(payload.partKey);
            }
            if (isolatedRef.current) {
              modelViewer.isolateParts(payload.partKey ? [payload.partKey] : null);
              if (!payload.partKey) isolatedRef.current = false;
            }
          },
          setProgress(payload, signal) {
            signal.throwIfAborted();
            const previousPercent = modelViewer.explodePercent;
            const nextPercent = payload.progress * 100;
            modelViewer.setExplodePercent(nextPercent);
            if (previousPercent === 0 && nextPercent > 0 && modelViewer.selectedPartKey === null) {
              modelViewer.frameAll();
            }
            setView((previous) => ({ ...previous, percent: nextPercent, actionError: undefined }));
          },
          reset(_payload, signal) {
            signal.throwIfAborted();
            modelViewer.reset();
            isolatedRef.current = false;
            setView((previous) => ({ ...previous, selectedPartKey: null, percent: 0, isolated: false, actionError: undefined }));
          },
        });
        bridgeRef.current = bridge;
        bridge.setAllowedParentOrigins(context.allowedParentOrigins);
        bridge.markViewerReady();
      } catch (error) {
        if (startup.signal.aborted) {
          if (viewer) void viewer.dispose();
          runtime?.dispose();
        } else {
          setView((previous) => ({ ...previous, status: 'error', error: displayError(error) }));
        }
      }
    };
    const closeResources = () => {
      startup.abort();
      loadAbortRef.current?.abort();
      loadAbortRef.current = null;
      activeRef.current = null;
      pendingRef.current = null;
      bridge?.dispose();
      bridgeRef.current = null;
      viewerRef.current = null;
      if (viewer) void viewer.dispose();
      runtime?.dispose();
    };
    void start();
    return () => {
      closeResources();
    };
  }, []);

  const perform = (action: (viewer: InspectionViewerController) => void) => {
    const viewer = viewerRef.current;
    if (!viewer) return;
    try {
      setView((previous) => (previous.actionError ? { ...previous, actionError: undefined } : previous));
      action(viewer);
    } catch (error) {
      setView((previous) => ({ ...previous, actionError: displayError(error) }));
    }
  };

  return (
    <InspectionDetailView
      canvasRef={canvasRef}
      deviceName={view.assetCode}
      assetCode={view.assetCode}
      modelVersion={view.modelVersion}
      parts={view.parts}
      selectedPartKey={view.selectedPartKey}
      percent={view.percent}
      isolated={view.isolated}
      status={view.status}
      error={view.error}
      actionError={view.actionError}
      onSelectPart={(partKey) => perform((viewer) => {
        viewer.selectPart(partKey);
        if (isolatedRef.current) {
          viewer.isolateParts(partKey ? [partKey] : null);
          if (!partKey) isolatedRef.current = false;
        }
      })}
      onChangePercent={(percent) => perform((viewer) => {
        viewer.setExplodePercent(percent);
        setView((previous) => ({ ...previous, percent }));
      })}
      onToggleIsolation={() => perform((viewer) => {
        if (!view.selectedPartKey) return;
        const isolated = !isolatedRef.current;
        viewer.isolateParts(isolated ? [view.selectedPartKey] : null);
        isolatedRef.current = isolated;
        setView((previous) => ({ ...previous, isolated }));
      })}
      onFrameAll={() => perform((viewer) => { viewer.frameAll(); })}
      onFocusPart={() => perform((viewer) => { if (view.selectedPartKey) viewer.focusPart(view.selectedPartKey); })}
      onReset={() => perform((viewer) => {
        viewer.reset();
        isolatedRef.current = false;
        setView((previous) => ({ ...previous, selectedPartKey: null, percent: 0, isolated: false }));
      })}
      onClose={() => {
        const identity = activeRef.current ?? pendingRef.current;
        loadAbortRef.current?.abort();
        loadAbortRef.current = null;
        activeRef.current = null;
        pendingRef.current = null;
        isolatedRef.current = false;
        viewerRef.current?.clear();
        if (identity) bridgeRef.current?.notifyClosed(identity);
        setView(emptyView);
      }}
    />
  );
}

const root = document.getElementById('root');
if (!root) throw new Error('未找到设备详情挂载节点 #root。');
ReactDOM.createRoot(root).render(<InspectionApp />);
