import { useEffect, useRef, useState } from 'react';
import { Matrix, Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import type { Scene } from '@babylonjs/core/scene.js';
import { canEmbedChartMarkerScreen } from '../../shared/chartMarkerEmbed';
import type { SceneRuntime } from './SceneRuntime';
import type { DeviceFloatingBoardScreenItem, PickedDeviceFloatingBoard } from './DeviceFloatingBoardRuntime';
import {
  DEVICE_BOARD_POOL_HARD_LIMIT,
  DeviceBoardIframePoolAllocator,
  createDeviceBoardScreenUrl,
  createDeviceBoardSetParamsMessage,
  isDeviceBoardReadyMessage,
} from './deviceBoardScreenBridge';
import {
  resolveRuntimePublishedUrl,
  resolveUrlOriginSafe,
} from '../../../electron/shared/dataPlatformPublishedUrl.ts';

type PooledDomSlot = {
  slotId: string;
  baseScreenUrl: string;
  screenOrigin: string;
  host: HTMLDivElement;
  iframe: HTMLIFrameElement;
  clickShield: HTMLDivElement;
  ready: boolean;
  lastParamsSignature: string;
  lastX: number;
  lastY: number;
  lastScale: number;
  lastVisible: boolean;
  lastZIndex: number;
  currentItem: DeviceFloatingBoardScreenItem | null;
  dispose: () => void;
};

type PopupState = {
  title: string;
  url: string;
  assetCode: string;
  deviceNo: string;
  deviceType: string;
};

export type DeviceBoardScreenOverlayProps = {
  scene: Scene;
  runtime: SceneRuntime;
  canvas: HTMLCanvasElement | null;
  active: boolean;
  interactive?: boolean;
  publishedRuntime?: boolean;
};

const POSITION_JITTER_THRESHOLD_PX = 0.25;
const SCALE_JITTER_THRESHOLD = 0.002;
const CLICK_DRAG_THRESHOLD_PX = 5;
const BASE_Z_INDEX = 4;

/**
 * 移动设备池化中台大屏覆盖层：
 * - 全局严格限制最多 5 个复用 iframe（对象池无刷新换参，避免多车卡死）；
 * - 零 WebGL 显存回读（不调用 getImageData）+ 0.25px 防抖阈值；
 * - 加载完成前由 3D 图集卡片无缝占位，就绪后自动接管；支持点击弹出清晰交互大屏。
 */
export function DeviceBoardScreenOverlay({
  scene,
  runtime,
  canvas,
  active,
  interactive = true,
  publishedRuntime = false,
}: DeviceBoardScreenOverlayProps) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const activeRef = useRef(active);
  const interactiveRef = useRef(interactive);
  const publishedRuntimeRef = useRef(publishedRuntime);
  activeRef.current = active;
  interactiveRef.current = interactive;
  publishedRuntimeRef.current = publishedRuntime;
  const [popup, setPopup] = useState<PopupState | null>(null);

  useEffect(() => {
    if (!active) setPopup(null);
  }, [active]);

  useEffect(() => {
    if (!popup) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setPopup(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [popup]);

  useEffect(() => {
    const root = rootRef.current;
    if (!root || !canvas) return undefined;
    const canEmbed = canEmbedChartMarkerScreen();
    const allocator = new DeviceBoardIframePoolAllocator(DEVICE_BOARD_POOL_HARD_LIMIT);
    const domSlots = new Map<string, PooledDomSlot>();
    const scratchProjected = new Vector3();
    const scratchOffsetWorld = new Vector3();
    const scratchOffsetProjected = new Vector3();
    const scratchRight = new Vector3();

    const resolveBaseScreenUrl = (rawUrl: string): string => (
      publishedRuntimeRef.current
        ? resolveRuntimePublishedUrl(rawUrl, { publishedRuntime: true })
        : rawUrl
    );

    const openPopupForBoard = (
      board: Pick<PickedDeviceFloatingBoard, 'assetCode' | 'deviceNo' | 'deviceType' | 'screen' | 'interactionMode'>,
    ) => {
      if (!interactiveRef.current || !board.screen || board.interactionMode !== 'click-popup') return;
      const url = createDeviceBoardScreenUrl(board.screen.screenUrl, {
        assetCode: board.assetCode,
        deviceNo: board.deviceNo,
        deviceType: board.deviceType,
      }, { publishedRuntime: publishedRuntimeRef.current });
      if (!url) return;
      setPopup({
        title: `${board.screen.name} · ${board.assetCode || board.deviceNo}`,
        url,
        assetCode: board.assetCode,
        deviceNo: board.deviceNo,
        deviceType: board.deviceType,
      });
    };

    const syncSlotDeviceParams = (slot: PooledDomSlot, item: DeviceFloatingBoardScreenItem) => {
      const message = createDeviceBoardSetParamsMessage({
        assetCode: item.assetCode,
        deviceNo: item.deviceNo,
        deviceType: item.deviceType,
        targetId: item.targetId,
      });
      const signature = JSON.stringify(message.payload);
      if (slot.lastParamsSignature === signature) return;
      if (slot.iframe.contentWindow && slot.screenOrigin) {
        slot.iframe.contentWindow.postMessage(message, slot.screenOrigin);
        slot.lastParamsSignature = signature;
      }
    };

    const createDomSlot = (slotId: string, item: DeviceFloatingBoardScreenItem): PooledDomSlot | null => {
      if (!canEmbed) return null;
      const initialUrl = createDeviceBoardScreenUrl(item.screen.screenUrl, {
        assetCode: item.assetCode,
        deviceNo: item.deviceNo,
        deviceType: item.deviceType,
        targetId: item.targetId,
      }, { publishedRuntime: publishedRuntimeRef.current });
      if (!initialUrl) return null;
      const screenOrigin = resolveUrlOriginSafe(initialUrl);
      const host = document.createElement('div');
      host.dataset.deviceBoardPoolSlot = slotId;
      host.style.cssText = [
        'position:absolute',
        'left:0',
        'top:0',
        `width:${item.pixelWidth * 2}px`,
        `height:${item.pixelHeight * 2}px`,
        'transform-origin:center center',
        'will-change:transform',
        'contain:layout style paint',
        'overflow:hidden',
        'border-radius:8px',
        'pointer-events:none',
        'display:none',
      ].join(';');

      const iframe = document.createElement('iframe');
      iframe.title = `${item.screen.name}-${item.assetCode}`;
      iframe.src = initialUrl;
      iframe.loading = 'eager';
      iframe.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;border:0;background:transparent;pointer-events:none';

      const clickShield = document.createElement('div');
      clickShield.style.cssText = 'position:absolute;inset:0;cursor:pointer;pointer-events:none;background:transparent';

      host.append(iframe, clickShield);
      root.append(host);

      const domSlot: PooledDomSlot = {
        slotId,
        baseScreenUrl: resolveBaseScreenUrl(item.screen.screenUrl),
        screenOrigin,
        host,
        iframe,
        clickShield,
        ready: false,
        lastParamsSignature: JSON.stringify({
          assetCode: item.assetCode,
          deviceNo: item.deviceNo,
          deviceType: item.deviceType,
          targetId: item.targetId,
        }),
        lastX: Number.NaN,
        lastY: Number.NaN,
        lastScale: Number.NaN,
        lastVisible: false,
        lastZIndex: BASE_Z_INDEX,
        currentItem: item,
        dispose: () => {
          iframe.removeEventListener('load', onLoad);
          clickShield.removeEventListener('click', onShieldClick);
          host.remove();
        },
      };

      const onLoad = () => {
        domSlot.ready = true;
        if (domSlot.currentItem) {
          domSlot.lastParamsSignature = '';
          syncSlotDeviceParams(domSlot, domSlot.currentItem);
        }
      };
      const onShieldClick = (event: MouseEvent) => {
        if (!domSlot.currentItem) return;
        event.stopPropagation();
        openPopupForBoard(domSlot.currentItem);
      };

      iframe.addEventListener('load', onLoad);
      clickShield.addEventListener('click', onShieldClick);
      return domSlot;
    };

    const handleMessage = (event: MessageEvent<unknown>) => {
      if (!isDeviceBoardReadyMessage(event.data)) return;
      for (const slot of domSlots.values()) {
        if (event.source !== slot.iframe.contentWindow || event.origin !== slot.screenOrigin) continue;
        slot.ready = true;
        if (slot.currentItem) {
          slot.lastParamsSignature = '';
          syncSlotDeviceParams(slot, slot.currentItem);
        }
        return;
      }
    };
    window.addEventListener('message', handleMessage);

    // 监听 3D 卡片点击（过滤相机拖拽）以弹出清晰交互大屏
    let downX = 0;
    let downY = 0;
    const onPointerDown = (event: PointerEvent) => {
      if (event.button !== 0) return;
      downX = event.clientX;
      downY = event.clientY;
    };
    const onPointerUp = (event: PointerEvent) => {
      if (event.button !== 0 || !activeRef.current || !interactiveRef.current) return;
      if (Math.hypot(event.clientX - downX, event.clientY - downY) > CLICK_DRAG_THRESHOLD_PX) return;
      const camera = scene.cameraToUseForPointers ?? scene.activeCamera;
      if (!camera) return;
      const rect = canvas.getBoundingClientRect();
      const hit = scene.pick(
        event.clientX - rect.left,
        event.clientY - rect.top,
        (mesh) => Boolean(mesh.metadata?.deviceFloatingBoardBatch) && mesh.isEnabled(),
        false,
        camera,
      );
      if (!hit?.hit || !hit.pickedMesh) return;
      const picked = runtime.resolvePickedDeviceFloatingBoard(hit.pickedMesh, hit.thinInstanceIndex);
      if (picked && picked.screen && picked.interactionMode === 'click-popup') {
        openPopupForBoard(picked);
      }
    };
    canvas.addEventListener('pointerdown', onPointerDown);
    canvas.addEventListener('pointerup', onPointerUp);

    const hideSlot = (slot: PooledDomSlot) => {
      slot.currentItem = null;
      if (slot.lastVisible) {
        slot.host.style.display = 'none';
        slot.lastVisible = false;
      }
    };

    const updateFrame = () => {
      if (!activeRef.current || !canEmbed) {
        const managedEmpty = new Set<string>();
        runtime.setDeviceFloatingBoardOverlayManagedKeys(managedEmpty);
        for (const slot of domSlots.values()) hideSlot(slot);
        return;
      }

      const items = runtime.getDeviceFloatingBoardScreenItems();
      const itemByKey = new Map(items.map((item) => [item.key, item]));
      const reconciled = allocator.reconcile(
        items.map((item) => ({ key: item.key, baseScreenUrl: resolveBaseScreenUrl(item.screen.screenUrl) })),
      );

      for (const evicted of reconciled.evicted) {
        const slot = domSlots.get(evicted.slotId);
        if (slot) {
          slot.dispose();
          domSlots.delete(evicted.slotId);
        }
      }
      for (const parked of reconciled.parked) {
        const slot = domSlots.get(parked.slotId);
        if (slot) hideSlot(slot);
      }
      for (const created of reconciled.created) {
        const item = created.assignedKey ? itemByKey.get(created.assignedKey) : undefined;
        if (!item) continue;
        const domSlot = createDomSlot(created.slotId, item);
        if (domSlot) domSlots.set(created.slotId, domSlot);
      }

      const camera = scene.activeCamera;
      const engine = scene.getEngine();
      const renderWidth = engine.getRenderWidth();
      const renderHeight = engine.getRenderHeight();
      const managedKeys = new Set<string>();
      if (!camera || renderWidth <= 0 || renderHeight <= 0) {
        runtime.setDeviceFloatingBoardOverlayManagedKeys(managedKeys);
        return;
      }

      const viewport = camera.viewport.toGlobal(renderWidth, renderHeight);
      const transformMatrix = scene.getTransformMatrix();
      const viewMatrix = camera.getViewMatrix();
      scratchRight.set(viewMatrix.m[0], viewMatrix.m[4], viewMatrix.m[8]).normalize();
      const canvasRect = canvas.getBoundingClientRect();
      const rootRect = root.getBoundingClientRect();

      for (const [key, assignedSlot] of reconciled.assigned.entries()) {
        const item = itemByKey.get(key);
        const domSlot = domSlots.get(assignedSlot.slotId);
        if (!item || !domSlot) continue;
        domSlot.currentItem = item;
        if (domSlot.ready) {
          syncSlotDeviceParams(domSlot, item);
        }

        Vector3.ProjectToRef(item.worldCenter, Matrix.IdentityReadOnly, transformMatrix, viewport, scratchProjected);
        if (
          !Number.isFinite(scratchProjected.x)
          || !Number.isFinite(scratchProjected.y)
          || scratchProjected.z < 0
          || scratchProjected.z > 1
        ) {
          hideSlot(domSlot);
          continue;
        }

        // 用相机右向量偏移半个世界宽度，得到透视下的精确屏幕像素宽度
        scratchOffsetWorld.copyFrom(item.worldCenter).addInPlaceFromFloats(
          scratchRight.x * item.worldWidthMeters * 0.5,
          scratchRight.y * item.worldWidthMeters * 0.5,
          scratchRight.z * item.worldWidthMeters * 0.5,
        );
        Vector3.ProjectToRef(scratchOffsetWorld, Matrix.IdentityReadOnly, transformMatrix, viewport, scratchOffsetProjected);
        const halfScreenW = Math.abs(scratchOffsetProjected.x - scratchProjected.x) * (canvasRect.width / renderWidth);
        const desiredScreenW = halfScreenW * 2;
        if (!Number.isFinite(desiredScreenW) || desiredScreenW < 36) {
          hideSlot(domSlot);
          continue;
        }

        const baseW = item.pixelWidth * 2;
        const baseH = item.pixelHeight * 2;
        const scale = Math.max(0.12, Math.min(2.5, desiredScreenW / Math.max(1, baseW)));
        const screenX = canvasRect.left - rootRect.left + (scratchProjected.x / renderWidth) * canvasRect.width - baseW * 0.5;
        const screenY = canvasRect.top - rootRect.top + (scratchProjected.y / renderHeight) * canvasRect.height - baseH * 0.5;
        const zIndex = BASE_Z_INDEX + Math.max(1, Math.min(900, Math.round(1000 - item.distanceMeters * 10)));

        if (!domSlot.ready) {
          // 大屏未就绪前继续隐藏 iframe，让 3D 图集卡片零白屏兜底
          if (domSlot.lastVisible) {
            domSlot.host.style.display = 'none';
            domSlot.lastVisible = false;
          }
          continue;
        }

        managedKeys.add(key);
        const accent = item.appearanceColor === 'transparent' ? '#00cbe6' : item.appearanceColor;
        domSlot.host.style.boxShadow = `0 0 0 2px ${accent}, 0 8px 24px rgba(0,0,0,0.45)`;
        domSlot.clickShield.style.pointerEvents = interactiveRef.current && item.interactionMode === 'click-popup' ? 'auto' : 'none';

        if (!domSlot.lastVisible) {
          domSlot.host.style.display = 'block';
          domSlot.lastVisible = true;
        }
        if (domSlot.lastZIndex !== zIndex) {
          domSlot.host.style.zIndex = String(zIndex);
          domSlot.lastZIndex = zIndex;
        }
        const moved = !Number.isFinite(domSlot.lastX)
          || Math.abs(screenX - domSlot.lastX) >= POSITION_JITTER_THRESHOLD_PX
          || Math.abs(screenY - domSlot.lastY) >= POSITION_JITTER_THRESHOLD_PX
          || Math.abs(scale - domSlot.lastScale) >= SCALE_JITTER_THRESHOLD;
        if (moved) {
          domSlot.host.style.transform = `translate3d(${screenX.toFixed(2)}px, ${screenY.toFixed(2)}px, 0) scale(${scale.toFixed(4)})`;
          domSlot.lastX = screenX;
          domSlot.lastY = screenY;
          domSlot.lastScale = scale;
        }
      }

      runtime.setDeviceFloatingBoardOverlayManagedKeys(managedKeys);
    };

    const observer = scene.onBeforeCameraRenderObservable.add(updateFrame);
    updateFrame();

    return () => {
      scene.onBeforeCameraRenderObservable.remove(observer);
      window.removeEventListener('message', handleMessage);
      canvas.removeEventListener('pointerdown', onPointerDown);
      canvas.removeEventListener('pointerup', onPointerUp);
      runtime.setDeviceFloatingBoardOverlayManagedKeys(new Set());
      allocator.clear();
      for (const slot of domSlots.values()) slot.dispose();
      domSlots.clear();
    };
  }, [canvas, runtime, scene]);

  return (
    <>
      <div
        aria-hidden={!interactive}
        ref={rootRef}
        style={{ position: 'absolute', inset: 0, overflow: 'hidden', pointerEvents: 'none', zIndex: 4 }}
      />
      {popup ? (
        <div
          role="dialog"
          aria-label={popup.title}
          style={{
            position: 'absolute',
            inset: 0,
            zIndex: 40,
            background: 'rgba(2, 8, 23, 0.56)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 24,
            pointerEvents: 'auto',
          }}
          onClick={() => setPopup(null)}
        >
          <div
            style={{
              width: 'min(920px, 88vw)',
              height: 'min(580px, 80vh)',
              background: '#071b2e',
              border: '1px solid #00cbe6',
              borderRadius: 10,
              boxShadow: '0 24px 64px rgba(0, 0, 0, 0.6)',
              display: 'flex',
              flexDirection: 'column',
              overflow: 'hidden',
            }}
            onClick={(event) => event.stopPropagation()}
          >
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                padding: '10px 14px',
                borderBottom: '1px solid rgba(0, 203, 230, 0.25)',
                color: '#f1f5f9',
                fontSize: 14,
                fontWeight: 600,
              }}
            >
              <span>{popup.title}</span>
              <button
                type="button"
                onClick={() => setPopup(null)}
                style={{
                  background: 'transparent',
                  color: '#94a3b8',
                  border: '1px solid rgba(148, 163, 184, 0.35)',
                  borderRadius: 4,
                  padding: '2px 10px',
                  cursor: 'pointer',
                }}
              >
                关闭
              </button>
            </div>
            <iframe
              title={popup.title}
              src={popup.url}
              style={{ flex: 1, width: '100%', border: 0, background: 'transparent' }}
            />
          </div>
        </div>
      ) : null}
    </>
  );
}
