import { createChartMarkerRingMedia } from './chartMarkerRingMedia';
import { createChartMarkerRingDialog } from './chartMarkerRingDialog';
import { createChartMarkerSurfaceUrl } from './chartMarkerSurfaceBridge';
import { getChartMarkerCorners } from './ChartMarkerPresentation';
import { createChartMarkerContent, type ChartMarkerTextureFrame } from './chartMarkerContent';
import { canEmbedChartMarkerScreen, CHART_MARKER_REFRESH_EVENT } from '../../shared/chartMarkerEmbed';
import { useEffect, useRef } from 'react';
import { Frustum } from '@babylonjs/core/Maths/math.frustum.js';
import { Matrix, Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { Scene } from '@babylonjs/core/scene.js';
import type { Mesh, Viewport } from '@babylonjs/core';
import type { SceneRuntime, DataPlatformScreenOverlayItem } from './SceneRuntime';
import { createChartMarkerVideo } from './chartMarkerVideo';
import { ChartMarkerDepthSurface, type ScreenPolygon } from './ChartMarkerDepthSurface';
import { getVisibleChartMarkerPolygons, intersectScreenPolygons, type ProjectedScreenPoint } from './chartMarkerVisibility';
import {
  createDataPlatformScreenSelectionMessage,
  parseDataPlatformScreenCommand,
  type DataPlatformScreenCommand,
} from './dataPlatformScreenBridge';
import {
  resolveRuntimePublishedUrl,
  resolveUrlOriginSafe,
} from '../../../electron/shared/dataPlatformPublishedUrl.ts';

const OVERLAY_BASE_SIZE_PX = 1000;
const IFRAME_FALLBACK_TIMEOUT_MS = 8000;
const SCREEN_LOCAL_CORNERS = [
  new Vector3(-1, 0, -1),
  new Vector3(1, 0, -1),
  new Vector3(1, 0, 1),
  new Vector3(-1, 0, 1),
] as const;

export type CssProjectivePoint = { x: number; y: number };

/** 用 4 个投影顶点计算 CSS 2D 单应矩阵，使 iframe 在透视相机下仍贴合平面。 */
export function createCssProjectiveMatrix(
  sourceWidth: number,
  sourceHeight: number,
  destination: readonly [CssProjectivePoint, CssProjectivePoint, CssProjectivePoint, CssProjectivePoint],
): string | null {
  const source: readonly CssProjectivePoint[] = [
    { x: 0, y: 0 },
    { x: sourceWidth, y: 0 },
    { x: sourceWidth, y: sourceHeight },
    { x: 0, y: sourceHeight },
  ];
  const equations: number[][] = [];
  const values: number[] = [];

  for (let index = 0; index < source.length; index += 1) {
    const input = source[index];
    const output = destination[index];
    if (!input || !output) return null;
    equations.push([
      input.x,
      input.y,
      1,
      0,
      0,
      0,
      -output.x * input.x,
      -output.x * input.y,
    ]);
    values.push(output.x);
    equations.push([
      0,
      0,
      0,
      input.x,
      input.y,
      1,
      -output.y * input.x,
      -output.y * input.y,
    ]);
    values.push(output.y);
  }

  const solution = solveLinearSystem(equations, values);
  if (!solution || solution.some((value) => !Number.isFinite(value))) return null;
  const [h0, h1, h2, h3, h4, h5, h6, h7] = solution;
  return `matrix3d(${[
    h0, h3, 0, h6,
    h1, h4, 0, h7,
    0, 0, 1, 0,
    h2, h5, 0, 1,
  ].map((value) => Number(value.toFixed(8))).join(',')})`;
}

function solveLinearSystem(input: number[][], rightHandSide: number[]): number[] | null {
  const matrix = input.map((row, index) => [...row, rightHandSide[index] ?? 0]);
  for (let column = 0; column < 8; column += 1) {
    let pivot = column;
    for (let row = column + 1; row < 8; row += 1) {
      if (Math.abs(matrix[row]?.[column] ?? 0) > Math.abs(matrix[pivot]?.[column] ?? 0)) pivot = row;
    }
    const pivotValue = matrix[pivot]?.[column] ?? 0;
    if (Math.abs(pivotValue) < 1e-9) return null;
    [matrix[column], matrix[pivot]] = [matrix[pivot], matrix[column]];
    const normalizedPivot = matrix[column]?.[column] ?? 1;
    for (let entry = column; entry <= 8; entry += 1) {
      if (matrix[column]) matrix[column][entry] /= normalizedPivot;
    }
    for (let row = 0; row < 8; row += 1) {
      if (row === column) continue;
      const factor = matrix[row]?.[column] ?? 0;
      if (Math.abs(factor) < 1e-12) continue;
      for (let entry = column; entry <= 8; entry += 1) {
        if (matrix[row] && matrix[column]) matrix[row][entry] -= factor * matrix[column][entry];
      }
    }
  }
  return matrix.map((row) => row[8] ?? Number.NaN);
}

type ScreenProjectionFrame = {
  renderWidth: number;
  renderHeight: number;
  viewport: Viewport;
  transform: Matrix;
  canvasRect: DOMRect;
  rootRect: DOMRect;
};

type ScreenProjectionScratch = {
  top: Vector3;
  bottom: Vector3;
  local: Vector3;
  world: Vector3;
  projected: Vector3;
};

/** 同次相机绘制共享投影环境；下一次回调重新读取，保留相机、布局与尺寸的逐帧变化。 */
function createScreenProjectionFrame(
  scene: Scene,
  canvas: HTMLCanvasElement,
  root: HTMLElement,
): ScreenProjectionFrame | null {
  const camera = scene.activeCamera;
  const engine = scene.getEngine();
  if (!camera) return null;
  const renderWidth = engine.getRenderWidth();
  const renderHeight = engine.getRenderHeight();
  if (renderWidth <= 0 || renderHeight <= 0) return null;
  return {
    renderWidth,
    renderHeight,
    viewport: camera.viewport.toGlobal(renderWidth, renderHeight),
    transform: scene.getTransformMatrix(),
    canvasRect: canvas.getBoundingClientRect(),
    rootRect: root.getBoundingClientRect(),
  };
}

function projectScreenCorners(
  frame: ScreenProjectionFrame | null,
  scratch: ScreenProjectionScratch,
  mesh: Mesh,
  readableBothSides = false,
  insetX = 0,
  insetY = 0,
): [ProjectedScreenPoint, ProjectedScreenPoint, ProjectedScreenPoint, ProjectedScreenPoint] | null {
  if (!frame) return null;
  const { renderWidth, renderHeight, viewport, transform, canvasRect, rootRect } = frame;

  mesh.computeWorldMatrix(true);
  const worldMatrix = mesh.getWorldMatrix();
  const localCorners = readableBothSides ? getChartMarkerCorners(mesh) : SCREEN_LOCAL_CORNERS;
  const points = SCREEN_LOCAL_CORNERS.map((corner) => {
    const u = corner.x < 0 ? insetX : 1 - insetX;
    const v = corner.z < 0 ? insetY : 1 - insetY;
    Vector3.LerpToRef(localCorners[0], localCorners[1], u, scratch.top);
    Vector3.LerpToRef(localCorners[3], localCorners[2], u, scratch.bottom);
    Vector3.LerpToRef(scratch.top, scratch.bottom, v, scratch.local);
    Vector3.TransformCoordinatesToRef(scratch.local, worldMatrix, scratch.world);
    const projected = Vector3.ProjectToRef(scratch.world, Matrix.IdentityReadOnly, transform, viewport, scratch.projected);
    if (!Number.isFinite(projected.x) || !Number.isFinite(projected.y) || projected.z < 0 || projected.z > 1) return null;
    return {
      x: canvasRect.left - rootRect.left + projected.x / renderWidth * canvasRect.width,
      y: canvasRect.top - rootRect.top + projected.y / renderHeight * canvasRect.height,
      depth: projected.z,
    };
  });
  if (points.some((point) => point === null)) return null;
  const corners = points as [ProjectedScreenPoint, ProjectedScreenPoint, ProjectedScreenPoint, ProjectedScreenPoint];
  // 从背面观察时交换左右角，保持标牌文字可读；不改动实体或 Gizmo 的旋转。
  const winding = (corners[1].x - corners[0].x) * (corners[3].y - corners[0].y)
    - (corners[1].y - corners[0].y) * (corners[3].x - corners[0].x);
  return readableBothSides && winding < 0
    ? [corners[1], corners[0], corners[3], corners[2]]
    : corners;
}

type OverlayStyleProperty = 'width' | 'height' | 'backgroundColor' | 'boxShadow' | 'pointerEvents' | 'display' | 'transform' | 'clipPath';

/** 同时记录输入值与浏览器规范化结果，避免颜色格式转换和外部样式修改造成误判。 */
function createOverlayStyleWriter() {
  const values = new WeakMap<CSSStyleDeclaration, Map<OverlayStyleProperty, { requested: string; applied: string }>>();
  return (style: CSSStyleDeclaration, property: OverlayStyleProperty, value: string): void => {
    let previous = values.get(style);
    const cached = previous?.get(property);
    if (cached?.requested === value && cached.applied === style[property]) return;
    if (!previous) {
      previous = new Map();
      values.set(style, previous);
    }
    if (style[property] !== value) style[property] = value;
    if (cached) {
      cached.requested = value;
      cached.applied = style[property];
    } else {
      previous.set(property, { requested: value, applied: style[property] });
    }
  };
}

type OverlayEntry = {
  host: HTMLDivElement;
  clipHost: HTMLDivElement;
  iframe: HTMLIFrameElement | null;
  videoContent?: ReturnType<typeof createChartMarkerVideo>;
  ringMedia?: ReturnType<typeof createChartMarkerRingMedia>;
  ringDialog?: ReturnType<typeof createChartMarkerRingDialog>;
  inset: number;
  item: DataPlatformScreenOverlayItem;
  screenOrigin: string;
  screenUrl?: string;
  thumbnailUrl?: string;
  lastSelectionSignature: string | null;
  width: number;
  height: number;
  builtin?: ReturnType<typeof createChartMarkerContent>;
  dispose: () => void;
};

/** 统一解析大屏/立标运行期地址；发布态自动兼容旧发布包残留的内网地址与 `/preview/` 路由。 */
export function resolveDataPlatformOverlayItemUrl(
  item: Pick<DataPlatformScreenOverlayItem, 'screenUrl' | 'markerStyle' | 'alarmMediaType'>,
  publishedRuntime: boolean,
  pageBaseUrl?: string,
): string | undefined {
  if (!item.screenUrl) return undefined;
  const videoMode = item.markerStyle?.contentType === 'video' || item.alarmMediaType === 'video';
  const resolved = resolveRuntimePublishedUrl(item.screenUrl, {
    publishedRuntime,
    pageBaseUrl,
    skipScreenRouteRewrite: videoMode,
  });
  return resolved || undefined;
}

function createOverlayEntry(
  root: HTMLElement,
  item: DataPlatformScreenOverlayItem,
  publishedRuntime: boolean,
): OverlayEntry {
  const ringMode = item.markerStyle?.panelShape === 'ring';
  const builtinMode = item.markerStyle?.contentType === 'builtin';
  const videoMode = item.markerStyle?.contentType === 'video' || item.alarmMediaType === 'video';
  const effectiveScreenUrl = resolveDataPlatformOverlayItemUrl(item, publishedRuntime);
  const factor = builtinMode || videoMode ? 1 : 6;
  const inset = item.chartMarker ? (videoMode ? 3 : 16) : 0;
  const width = item.markerStyle ? item.markerStyle.width * factor : item.chartMarker ? 1920 : OVERLAY_BASE_SIZE_PX;
  const height = item.markerStyle ? item.markerStyle.height * factor : item.chartMarker ? 1080 : OVERLAY_BASE_SIZE_PX;
  const host = document.createElement('div');
  host.dataset.screenEntityId = item.entityId;
  if (ringMode) host.dataset.chartMarkerRingSource = '';
  host.style.cssText = `position:absolute;left:0;top:0;width:${width}px;height:${height}px;transform-origin:0 0;overflow:hidden;background:#101827;pointer-events:none`;
  if (item.chartMarker) host.style.boxShadow = 'inset 0 0 0 12px #58b9dc';

  const content = document.createElement('div');
  content.style.cssText = `position:absolute;inset:${inset}px;overflow:hidden`;
  const fallback = document.createElement('img');
  fallback.alt = '';
  fallback.draggable = false;
  fallback.style.cssText = 'width:100%;height:100%;object-fit:contain;pointer-events:none';
  fallback.style.display = item.thumbnailUrl ? 'block' : 'none';
  if (item.thumbnailUrl) fallback.src = item.thumbnailUrl;

  const status = document.createElement('div');
  status.style.cssText = 'position:absolute;inset:0;display:flex;align-items:center;justify-content:center;flex-direction:column;gap:28px;color:#b7e7fa;background:#101827c9;font:32px sans-serif;text-align:center;padding:60px;pointer-events:none';
  const title = document.createElement('strong');
  title.style.cssText = 'font-size:56px;overflow-wrap:anywhere';
  title.textContent = item.name || '图表立标';
  const message = document.createElement('span');
  status.append(title, message);
  content.append(fallback, status);
  host.append(content);
  const clipHost = document.createElement('div');
  clipHost.style.cssText = 'position:absolute;inset:0;pointer-events:none';
  clipHost.append(host);
  root.append(clipHost);

  const builtin = builtinMode ? createChartMarkerContent(host) : undefined;
  if (builtin) content.style.display = 'none';
  let iframe: HTMLIFrameElement | null = null;
  let videoContent: ReturnType<typeof createChartMarkerVideo> | undefined;
  let timeoutId: number | undefined;
  let loaded = false;
  const canEmbed = !item.chartMarker || canEmbedChartMarkerScreen();
  const showFallback = (): void => {
    if (loaded) return;
    if (iframe) iframe.style.visibility = 'hidden';
    status.style.display = 'flex';
    message.textContent = '大屏暂未加载，请检查网络或页面访问权限后刷新内容';
  };
  const onLoad = (): void => {
    loaded = true;
    if (timeoutId !== undefined) window.clearTimeout(timeoutId);
    entry.lastSelectionSignature = null;
    if (iframe) iframe.style.visibility = 'visible';
    fallback.style.display = 'none';
    status.style.display = 'none';
  };
  if (videoMode) {
    status.style.display = fallback.style.display = 'none';
    videoContent = createChartMarkerVideo(content, {
      url: effectiveScreenUrl ?? '',
      textureSource: ringMode,
      loop: item.markerStyle?.contentType === 'video' ? item.markerStyle.videoLoop : true,
      controls: item.markerStyle?.contentType === 'video' ? item.markerStyle.videoControls : true,
      fit: item.markerStyle?.contentType === 'video' ? item.markerStyle.videoFit : 'contain',
      stretchX: item.markerStyle?.contentType === 'video' ? item.markerStyle.videoStretchX : 100,
      stretchY: item.markerStyle?.contentType === 'video' ? item.markerStyle.videoStretchY : 100,
    });
  } else if (effectiveScreenUrl && canEmbed) {
    iframe = document.createElement('iframe');
    iframe.title = item.name || item.entityId;
    if (item.alarmMediaType === 'third-party') iframe.setAttribute('sandbox', 'allow-scripts allow-forms');
    iframe.src = ringMode ? createChartMarkerSurfaceUrl(effectiveScreenUrl) : effectiveScreenUrl;
    iframe.loading = 'eager';
    iframe.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;border:0;background:transparent;pointer-events:none;visibility:hidden';
    iframe.addEventListener('load', onLoad);
    iframe.addEventListener('error', showFallback);
    message.textContent = '大屏加载中…';
    content.append(iframe);
    timeoutId = window.setTimeout(showFallback, IFRAME_FALLBACK_TIMEOUT_MS);
  } else if (!canEmbed) {
    message.textContent = '已停止重复嵌套大屏，请检查大屏中的数字孪生组件';
  } else if (item.thumbnailUrl) {
    status.style.display = 'none';
  } else {
    message.textContent = '将图表库大屏拖到此立标，或拖到右侧大屏槽位';
  }

  const ringMedia = ringMode && !builtinMode ? createChartMarkerRingMedia(iframe, videoContent?.video) : undefined;
  const ringDialog = ringMode ? createChartMarkerRingDialog(clipHost, host) : undefined;
  const entry: OverlayEntry = {
    ringMedia,
    ringDialog,
    host,
    builtin,
    clipHost,
    iframe,
    videoContent,
    inset,
    item,
    screenOrigin: effectiveScreenUrl ? resolveUrlOriginSafe(effectiveScreenUrl) : '',
    screenUrl: effectiveScreenUrl,
    thumbnailUrl: item.thumbnailUrl,
    lastSelectionSignature: null,
    width,
    height,
    dispose: () => {
      if (timeoutId !== undefined) window.clearTimeout(timeoutId);
      iframe?.removeEventListener('load', onLoad);
      iframe?.removeEventListener('error', showFallback);
      ringDialog?.dispose();
      ringMedia?.dispose();
      videoContent?.dispose();
      builtin?.dispose();
      clipHost.remove();
    },
  };
  return entry;
}

function postSelectionToScreen(entry: OverlayEntry, selectedEntityIds: readonly string[]): void {
  if (!entry.iframe?.contentWindow || entry.item.alarmMediaType) return;
  const message = createDataPlatformScreenSelectionMessage(selectedEntityIds, selectedEntityIds[0] ?? null);
  const signature = JSON.stringify(message.payload);
  if (entry.lastSelectionSignature === signature) return;
  entry.iframe.contentWindow.postMessage(message, entry.screenOrigin);
  entry.lastSelectionSignature = signature;
}

function disposeOverlayEntry(entry: OverlayEntry): void {
  entry.dispose();
}

export type DataPlatformScreenOverlayProps = {
  scene: Scene;
  runtime: SceneRuntime;
  canvas: HTMLCanvasElement | null;
  interactive?: boolean;
  playbackActive?: boolean;
  publishedRuntime?: boolean;
  selectedEntityIds?: readonly string[];
  onCommand?: (item: DataPlatformScreenOverlayItem, command: DataPlatformScreenCommand) => void;
};

/** 图表立标网页置于深度打孔画布下方；旧大屏保持原有覆盖层行为。 */
export function DataPlatformScreenOverlay({
  scene,
  runtime,
  canvas,
  interactive = true,
  playbackActive = true,
  publishedRuntime = false,
  selectedEntityIds = [],
  onCommand,
}: DataPlatformScreenOverlayProps) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const entriesRef = useRef<Map<string, OverlayEntry>>(new Map());
  const selectedEntityIdsRef = useRef<readonly string[]>(selectedEntityIds);
  const onCommandRef = useRef(onCommand);
  const interactiveRef = useRef(interactive);
  const playbackActiveRef = useRef(playbackActive);
  const publishedRuntimeRef = useRef(publishedRuntime);
  playbackActiveRef.current = playbackActive;
  interactiveRef.current = interactive;
  publishedRuntimeRef.current = publishedRuntime;
  selectedEntityIdsRef.current = selectedEntityIds;
  onCommandRef.current = onCommand;

  useEffect(() => {
    if (!playbackActive) for (const entry of entriesRef.current.values()) entry.videoContent?.setPlayback(false, false);
  }, [playbackActive]);

  useEffect(() => {
    const root = rootRef.current;
    if (!root || !canvas) return undefined;
    const entries = entriesRef.current;
    let depthSurface: ChartMarkerDepthSurface | undefined;
    let visibleMarkerMeshes: Mesh[] = [];
    const transparentContents = new Map<Mesh, ChartMarkerTextureFrame>();
    let markerPolygons: ScreenPolygon[] = [];
    const frustumPlanes = Frustum.GetPlanes(Matrix.IdentityReadOnly);
    const projectionScratch: ScreenProjectionScratch = {
      top: new Vector3(), bottom: new Vector3(), local: new Vector3(), world: new Vector3(), projected: new Vector3(),
    };
    const writeStyle = createOverlayStyleWriter();

    const handleMessage = (event: MessageEvent<unknown>): void => {
      if (!interactiveRef.current) return;
      for (const entry of entries.values()) {
        if (entry.item.alarmMediaType) continue;
        if (event.source !== entry.iframe?.contentWindow || event.origin !== entry.screenOrigin) continue;
        const command = parseDataPlatformScreenCommand(event.data);
        if (command) onCommandRef.current?.(entry.item, command);
        return;
      }
    };
    window.addEventListener('message', handleMessage);
    const handleRefresh = (event: Event): void => {
      const entityId: unknown = (event as CustomEvent<unknown>).detail;
      if (typeof entityId !== 'string') return;
      const entry = entries.get(entityId);
      if (!entry?.item.chartMarker) return;
      disposeOverlayEntry(entry);
      entries.delete(entityId);
    };
    window.addEventListener(CHART_MARKER_REFRESH_EVENT, handleRefresh);
    const openRingContent = (event: MouseEvent): void => {
      if (!interactiveRef.current) return;
      const rect = canvas.getBoundingClientRect();
      const camera = scene.cameraToUseForPointers ?? scene.activeCamera;
      if (!camera) return;
      const hit = scene.pick(event.clientX - rect.left, event.clientY - rect.top, mesh => (
        !mesh.isDisposed() && mesh.isEnabled() && mesh.isVisible && mesh.visibility > 0
        && (mesh.layerMask & camera.layerMask) !== 0 && (mesh.material?.alpha ?? 1) > 0
      ), false, camera);
      const entry = [...entries.values()].find(candidate => candidate.item.mesh === hit?.pickedMesh);
      if (!entry?.ringDialog || (!entry.iframe && !entry.videoContent)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      entry.ringDialog.show();
      entry.ringDialog.update(entry.width, entry.height);
    };
    canvas.addEventListener('dblclick', openRingContent, true);

    const update = (): void => {
      const items = runtime.getDataPlatformScreenOverlayItems();
      Frustum.GetPlanesToRef(scene.getTransformMatrix(), frustumPlanes);
      let projectionFrame: ScreenProjectionFrame | null | undefined;
      const itemIds = new Set(items.map((item) => item.entityId));
      for (const [entityId, entry] of entries.entries()) {
        if (!itemIds.has(entityId)) {
          disposeOverlayEntry(entry);
          entries.delete(entityId);
        }
      }

      if (items.some(item => item.chartMarker) && !depthSurface) depthSurface = new ChartMarkerDepthSurface(scene, canvas);
      visibleMarkerMeshes = [];
      transparentContents.clear();
      markerPolygons = [];
      const projectedMarkers: { id: string; corners: ProjectedScreenPoint[] }[] = [];
      const contentPolygons = new Map<string, ScreenPolygon>();
      for (const item of items) {
        const effectiveScreenUrl = resolveDataPlatformOverlayItemUrl(item, publishedRuntimeRef.current);
        let entry = entries.get(item.entityId);
        if (entry && (
          entry.screenUrl !== effectiveScreenUrl
          || entry.item.alarmMediaType !== item.alarmMediaType
          || entry.item.chartMarker !== item.chartMarker
          || entry.item.markerStyle?.contentType !== item.markerStyle?.contentType
          || entry.item.markerStyle?.panelShape !== item.markerStyle?.panelShape
          || entry.thumbnailUrl !== item.thumbnailUrl
          || entry.item.projectId !== item.projectId
          || entry.item.screenId !== item.screenId
        )) {
          disposeOverlayEntry(entry);
          entries.delete(item.entityId);
          entry = undefined;
        }
        if (!entry) {
          entry = createOverlayEntry(
            item.chartMarker && item.markerStyle?.panelShape !== 'ring' && depthSurface ? depthSurface.root : root,
            item,
            publishedRuntimeRef.current,
          );
          entries.set(item.entityId, entry);
        } else {
          entry.item = item;
        }
        if (item.markerStyle) {
          const style = item.markerStyle;
          const factor = style.contentType === 'builtin' || entry.videoContent ? 1 : 6;
          entry.width = style.width * factor;
          entry.height = style.height * factor;
          writeStyle(entry.host.style, 'width', entry.width + 'px');
          writeStyle(entry.host.style, 'height', entry.height + 'px');
          writeStyle(entry.host.style, 'backgroundColor', style.contentType === 'builtin' && style.backgroundColor !== 'transparent' ? '#061b2b' : style.backgroundColor);
          writeStyle(entry.host.style, 'boxShadow', style.contentType === 'builtin' ? 'none' : (`inset 0 0 0 ${entry.videoContent ? 2 : 12}px ` + style.appearanceColor));
          entry.builtin?.update(style, item.markerText ?? style.text);
          if (entry.videoContent && style.contentType === 'video') entry.videoContent.update({
            url: effectiveScreenUrl ?? '', loop: style.videoLoop, controls: style.videoControls, fit: style.videoFit,
            stretchX: style.videoStretchX, stretchY: style.videoStretchY,
          });
        }
        if (entry.iframe) {
          writeStyle(entry.iframe.style, 'pointerEvents', interactiveRef.current ? 'auto' : 'none');
          const title = item.name || item.entityId;
          if (entry.iframe.title !== title) entry.iframe.title = title;
        }
        entry.videoContent?.setInteractive(interactiveRef.current);
        postSelectionToScreen(entry, selectedEntityIdsRef.current);
        if (item.markerStyle?.panelShape === 'ring') {
          // 曲面由真实网格和连续 UV 渲染，源网页保持一个实例且不占据平面投影。
          if (!interactiveRef.current) entry.ringDialog?.hide();
          entry.ringDialog?.update(entry.width, entry.height);
          const inView = !!scene.activeCamera && item.mesh.isInFrustum(frustumPlanes);
          const active = inView || !!entry.ringDialog?.isOpen;
          entry.videoContent?.setPlayback(playbackActiveRef.current, active);
          const frame = entry.builtin?.textureFrame()
            ?? entry.ringMedia?.update(item.markerStyle, effectiveScreenUrl ?? '', entry.iframe ? active : playbackActiveRef.current && active);
          if (frame) {
            visibleMarkerMeshes.push(item.mesh);
            transparentContents.set(item.mesh, frame);
          }
          continue;
        }
        if (projectionFrame === undefined) projectionFrame = createScreenProjectionFrame(scene, canvas, root);
        const corners = projectScreenCorners(projectionFrame, projectionScratch, item.mesh, item.chartMarker);
        if (!corners) {
          entry.videoContent?.setPlayback(playbackActiveRef.current, false);
          writeStyle(entry.host.style, 'display', 'none');
          continue;
        }
        const transform = createCssProjectiveMatrix(entry.width, entry.height, corners);
        if (entry.videoContent) {
          const rect = projectionFrame!.canvasRect;
          const inView = !!transform && Math.max(...corners.map(p => p.x)) > 0 && Math.min(...corners.map(p => p.x)) < rect.width
            && Math.max(...corners.map(p => p.y)) > 0 && Math.min(...corners.map(p => p.y)) < rect.height;
          entry.videoContent.setPlayback(playbackActiveRef.current, inView);
        }
        const transparentBuiltin = item.chartMarker && item.markerStyle?.backgroundColor === 'transparent' && entry.builtin;
        writeStyle(entry.host.style, 'display', transform && !transparentBuiltin ? 'block' : 'none');
        if (transform) {
          writeStyle(entry.host.style, 'transform', transform);
          if (item.chartMarker) {
            visibleMarkerMeshes.push(item.mesh);
            if (item.markerStyle?.backgroundColor === 'transparent' && entry.builtin) {
              const frame = entry.builtin.textureFrame();
              if (frame) transparentContents.set(item.mesh, frame);
              // 透明内置内容直接参与三维混合，避免 DOM 重叠及整块打孔丢失后方模型。
              continue;
            }
            projectedMarkers.push({ id: item.entityId, corners });
            // 仅放行网页、视频控件和播放/重试入口；空牌及边框仍交给场景操作。
            if (interactiveRef.current && (entry.iframe?.style.visibility === 'visible' || entry.videoContent?.hasInteractiveContent())) {
              const contentCorners = projectScreenCorners(projectionFrame, projectionScratch, item.mesh, true, entry.inset / entry.width, entry.inset / entry.height);
              if (contentCorners) contentPolygons.set(item.entityId, contentCorners);
            }
          }
        }
      }
      // 多块倾斜或相交立标不能仅按中心排序；各网页只占据自己深度最近的区域。
      const visiblePolygons = getVisibleChartMarkerPolygons(projectedMarkers);
      for (const [id, polygons] of visiblePolygons) {
        const entry = entries.get(id)!;
        const path = polygons.map(polygon => polygon.map((p, i) => `${i ? 'L' : 'M'}${p.x} ${p.y}`).join('') + 'Z').join('');
        writeStyle(entry.clipHost.style, 'clipPath', path ? `path("${path}")` : 'inset(100%)');
        const content = contentPolygons.get(id);
        if (content) {
          const { rootRect, canvasRect } = projectionFrame!;
          for (const polygon of polygons) {
            const visibleContent = intersectScreenPolygons(polygon, content);
            if (visibleContent.length) markerPolygons.push(visibleContent.map(p => ({
              x: p.x + rootRect.left - canvasRect.left, y: p.y + rootRect.top - canvasRect.top,
            })));
          }
        }
      }
    };

    const beforeObserver = scene.onBeforeCameraRenderObservable.add(() => {
      update();
      depthSurface?.beginFrame(visibleMarkerMeshes, transparentContents);
    });
    const observer = scene.onAfterRenderObservable.add(() => {
      depthSurface?.endFrame();
      depthSurface?.updateInteraction(markerPolygons, interactiveRef.current);
    });
    update();
    return () => {
      scene.onBeforeCameraRenderObservable.remove(beforeObserver);
      scene.onAfterRenderObservable.remove(observer);
      depthSurface?.dispose();
      canvas.removeEventListener('dblclick', openRingContent, true);
      window.removeEventListener('message', handleMessage);
      window.removeEventListener(CHART_MARKER_REFRESH_EVENT, handleRefresh);
      for (const entry of entries.values()) disposeOverlayEntry(entry);
      entries.clear();
    };
  }, [canvas, runtime, scene]);

  return <div aria-hidden={!interactive} ref={rootRef} style={{ position: 'absolute', inset: 0, overflow: 'hidden', pointerEvents: 'none', zIndex: 3 }} />;
}
