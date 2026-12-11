import { fetchRuntimeAsset } from '../runtime/assets/runtimeAssetFetch';
import type { AutoPatrolPlaybackSnapshot } from '../runtime/babylon/AutoPatrolPlaybackController';
import type { BabylonViewport } from '../runtime/babylon/createEngine';
import type { HistoryTimeRange } from '../runtime/history/historyReplayContract';
import { readUtf8ResponseText } from '../shared/text/strictUtf8';
import { parseDataPlatformJson } from '../../electron/shared/dataPlatformJson.ts';
import {
  parseDigitalTwinProjectRuntimeConfig,
  type DigitalTwinProjectRuntimeConfig,
  type PlayerRuntimeConfig,
} from './runtimeConfig';

export type PlayerPhase = 'loading' | 'ready' | 'blocked';

export const IDLE_AUTO_PATROL_SNAPSHOT: AutoPatrolPlaybackSnapshot = {
  phase: 'idle',
  routeId: null,
  routeName: null,
  currentWaypointIndex: null,
  waypointCount: 0,
  pausedByManualInput: false,
  canReturnToStart: false,
  playbackRate: 1,
  viewMode: 'orbit',
  automaticViewMode: 'orbit',
  manualCameraOverride: false,
  taskId: null,
  eventCount: 0,
  lastEvent: null,
};

export type ExternalValueStore<T> = {
  getSnapshot: () => T;
  set: (value: T) => void;
  subscribe: (listener: () => void) => () => void;
};

/** 轻量外部状态槽，用于把 60fps 开场进度等高频流隔离在独立子组件中，避免触发根组件重渲染。 */
export function createExternalValueStore<T>(initialValue: T): ExternalValueStore<T> {
  let current = initialValue;
  const listeners = new Set<() => void>();
  return {
    getSnapshot: () => current,
    set: (value: T) => {
      if (Object.is(current, value)) return;
      current = value;
      for (const listener of listeners) listener();
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/** 将未知异常转换成状态层可展示消息。 */
export function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 入口配置始终读取网络；只有已确认发布版本的静态文件允许持久缓存。 */
export async function fetchJson(url: URL, signal: AbortSignal): Promise<unknown> {
  const response = await fetchRuntimeAsset(url.href, { cache: 'no-store', signal });
  if (!response.ok) throw new Error(`读取 ${url.pathname} 失败：HTTP ${response.status}。`);
  return parseDataPlatformJson(await readUtf8ResponseText(response, `文件 ${url.pathname}`));
}

/** 数字孪生部署每次启动都从数据中台读取项目级配置，因此回滚版本不会回滚运行配置。 */
export async function fetchDigitalTwinRuntimeConfig(
  config: PlayerRuntimeConfig,
  signal: AbortSignal,
): Promise<DigitalTwinProjectRuntimeConfig | null> {
  if (!config.digitalTwin) return null;
  const endpoint = new URL(config.digitalTwin.runtimeConfigEndpoint, document.baseURI);
  const response = await fetch(endpoint, {
    method: 'POST',
    cache: 'no-store',
    headers: {
      Accept: 'application/json',
      'Cache-Control': 'no-store',
      'Content-Type': 'application/json; charset=utf-8',
    },
    body: JSON.stringify({ projectId: config.digitalTwin.projectId }),
    signal,
  });
  if (!response.ok) throw new Error(`读取项目运行配置失败：HTTP ${response.status}。`);
  const runtimeConfig = parseDigitalTwinProjectRuntimeConfig(parseDataPlatformJson(
    await readUtf8ResponseText(response, '项目运行配置响应'),
  ));
  if (runtimeConfig.projectId !== config.digitalTwin.projectId) {
    throw new Error('项目运行配置与部署项目不匹配。');
  }
  return runtimeConfig;
}

export function applyDigitalTwinRuntimeConfig(
  config: PlayerRuntimeConfig,
  runtimeConfig: DigitalTwinProjectRuntimeConfig | null,
): PlayerRuntimeConfig {
  if (!runtimeConfig) return config;
  if (!runtimeConfig.runtimeEnabled) throw new Error('该数字孪生项目当前已在数据中台停用。');
  // 中台未配置地址时沿用已校验的发布包地址，避免空值覆盖导致 MQTT 被禁用。
  const address = runtimeConfig.mqttBrokerUrl ?? config.mqtt.address;
  return {
    ...config,
    mqtt: {
      ...config.mqtt,
      address,
      enabled: config.mqtt.enabled && Boolean(address) && config.mqtt.subscriptions.length > 0,
    },
  };
}

/** 按已确认的发布版本读取场景，保留 SceneSerializer 的统一校验入口。 */
export async function fetchText(url: URL, signal: AbortSignal): Promise<string> {
  const response = await fetchRuntimeAsset(url.href, { cache: 'no-store', signal });
  if (!response.ok) throw new Error(`读取 ${url.pathname} 失败：HTTP ${response.status}。`);
  return readUtf8ResponseText(response, `文件 ${url.pathname}`);
}

/** 解析 URL 参数中的起止时间（毫秒时间戳），否则按默认回溯跨度构建范围。 */
export function resolveInitialHistoryRange(search: string, defaultRangeMinutes: number): HistoryTimeRange {
  const params = new URLSearchParams(search);
  const rawFrom = Number(params.get('from'));
  const rawTo = Number(params.get('to'));
  if (
    Number.isSafeInteger(rawFrom)
    && Number.isSafeInteger(rawTo)
    && rawFrom > 0
    && rawTo > rawFrom
  ) {
    return { from: rawFrom, to: rawTo };
  }
  const to = Date.now();
  const spanMs = Math.max(5, Math.min(43_200, defaultRangeMinutes || 60)) * 60_000;
  return { from: to - spanMs, to };
}

/** 把 #RRGGBB 同步到 Babylon 清屏色。 */
export function applySceneBackground(viewport: BabylonViewport, color: string): void {
  viewport.scene.clearColor.set(
    Number.parseInt(color.slice(1, 3), 16) / 255,
    Number.parseInt(color.slice(3, 5), 16) / 255,
    Number.parseInt(color.slice(5, 7), 16) / 255,
    1,
  );
}

const MANUAL_CAMERA_SHORTCUT_CODES = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'Space', 'KeyC']);
const INTERACTIVE_CONTROL_SELECTOR = 'input, textarea, select, button, a, [role="button"], [contenteditable="true"]';

/** 绑定自动巡检人工接管输入监听（右键/多指拖动、滚轮及 WASD/Space/C），返回解绑回调。 */
export function bindAutoPatrolManualInputListeners(
  canvas: HTMLCanvasElement,
  notifyManualInput: () => void,
): () => void {
  const handlePointerMove = (event: globalThis.PointerEvent): void => {
    const secondaryOrAdditionalPointerDrag = event.buttons !== 0
      && ((event.buttons & 1) === 0 || !event.isPrimary);
    if (secondaryOrAdditionalPointerDrag) notifyManualInput();
  };
  const handleWheel = (): void => notifyManualInput();
  const handleKeyDown = (event: KeyboardEvent): void => {
    if (!MANUAL_CAMERA_SHORTCUT_CODES.has(event.code)) return;
    const target = event.target;
    if (target instanceof HTMLElement && target.closest(INTERACTIVE_CONTROL_SELECTOR)) return;
    notifyManualInput();
  };
  canvas.addEventListener('pointermove', handlePointerMove);
  canvas.addEventListener('wheel', handleWheel, { passive: true });
  window.addEventListener('keydown', handleKeyDown, true);
  return () => {
    canvas.removeEventListener('pointermove', handlePointerMove);
    canvas.removeEventListener('wheel', handleWheel);
    window.removeEventListener('keydown', handleKeyDown, true);
  };
}
