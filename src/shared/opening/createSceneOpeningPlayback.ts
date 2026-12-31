import type { SceneGisConfig } from '../../../electron/shared/sceneGisContract.ts';
import { GeographicOpeningRuntime, type OpeningSnapshot } from '../../runtime/opening/GeographicOpeningRuntime';
import type { SceneOpeningAnimationSettings } from '../../editor/model/sceneOpeningAnimation';
import { OpeningPlaybackCoordinator, type OpeningRuntimeHandle, type OpeningTerminal } from './OpeningPlaybackCoordinator';
import type { OpeningEnvironmentSnapshot } from './OpeningEnvironmentSnapshot';

/** 按需动态 import() 加载地理飞行开场运行时，避免将边界 JSON 与投影代码打入 Viewer 首屏主包。 */
function createLazyGisFlyInRuntimeHandle(options: {
  container: HTMLElement;
  settings: SceneOpeningAnimationSettings;
  gisConfig?: SceneGisConfig | null;
  pageBaseUrl?: string;
  platformBaseUrl?: string;
  onComplete: () => void;
  onSkip: () => void;
  onProgress: (snapshot: OpeningSnapshot) => void;
  onError: (error: unknown) => void;
}): OpeningRuntimeHandle {
  let inner: OpeningRuntimeHandle | null = null;
  let preloadBackdrop: HTMLDivElement | null = null;
  let started = false;
  let disposed = false;
  let paused = false;
  let skipped = false;

  const clearBackdrop = (): void => {
    preloadBackdrop?.remove();
    preloadBackdrop = null;
  };

  return {
    start() {
      if (started || disposed) return;
      started = true;
      // 同步立即挂载深空遮挡底幕，消除异步 import() 期间 3D 视口首帧闪现
      if (typeof document !== 'undefined' && options.container) {
        const backdrop = document.createElement('div');
        backdrop.className = 'gis-fly-in-opening-preload';
        Object.assign(backdrop.style, {
          position: 'absolute',
          inset: '0',
          zIndex: '78',
          background: 'radial-gradient(circle at 50% 42%, #0a1f3d 0%, #040d1e 62%, #020610 100%)',
          pointerEvents: 'none',
        });
        options.container.appendChild(backdrop);
        preloadBackdrop = backdrop;
      }
      void import('../../runtime/opening/GisFlyInOpeningRuntime')
        .then(({ GisFlyInOpeningRuntime }) => {
          if (disposed) {
            clearBackdrop();
            return;
          }
          if (skipped) {
            clearBackdrop();
            options.onComplete();
            return;
          }
          const runtime = new GisFlyInOpeningRuntime({
            container: options.container,
            settings: options.settings,
            gisConfig: options.gisConfig,
            pageBaseUrl: options.pageBaseUrl,
            platformBaseUrl: options.platformBaseUrl,
            onComplete: () => {
              clearBackdrop();
              options.onComplete();
            },
            onSkip: options.onSkip,
            onProgress: options.onProgress,
            onError: (error) => {
              clearBackdrop();
              options.onError(error);
            },
          });
          inner = runtime;
          runtime.start();
          clearBackdrop();
          if (paused) runtime.pause();
        })
        .catch((error) => {
          clearBackdrop();
          if (!disposed) options.onError(error);
        });
    },
    skip() {
      skipped = true;
      clearBackdrop();
      if (inner) inner.skip();
      else if (started && !disposed) options.onComplete();
    },
    pause() {
      paused = true;
      inner?.pause();
    },
    resume() {
      paused = false;
      inner?.resume();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      clearBackdrop();
      inner?.dispose();
      inner = null;
    },
  };
}

/** 只管理开场的 DOM 和可见性，不接收任何三维业务控制接口。 */
export function createSceneOpeningPlayback(options: {
  container: HTMLElement;
  settings: SceneOpeningAnimationSettings;
  gisConfig?: SceneGisConfig | null;
  pageBaseUrl?: string;
  platformBaseUrl?: string;
  getEnvironmentSnapshot?: () => OpeningEnvironmentSnapshot;
  waitUntilVisible?: (signal: AbortSignal) => Promise<boolean>;
  isHostVisible?: () => boolean;
  subscribeToHostVisibility?: (listener: () => void) => () => void;
  onActiveChange(active: boolean): void;
  onProgress(snapshot: OpeningSnapshot): void;
  onTerminal(result: OpeningTerminal): void;
  onError(error: unknown): void;
}): OpeningPlaybackCoordinator {
  const { container, settings } = options;
  const visibility = () => {
    const rect = container.getBoundingClientRect();
    if (document.hidden || options.isHostVisible?.() === false || !rect?.width || !rect.height
      || getComputedStyle(container).visibility === 'hidden') playback.pause();
    else playback.resume();
  };
  let resizeObserver: ResizeObserver | null = null;
  let unsubscribeHostVisibility: (() => void) | null = null;
  const playback = new OpeningPlaybackCoordinator({
    enabled: settings.enabled,
    waitUntilVisible: async signal => {
      const visible = await (options.waitUntilVisible?.(signal) ?? Promise.resolve(true));
      if (!visible || signal.aborted) return false;
      // React 撤去加载遮罩后，再从可见的下一帧开始计时。
      await new Promise<void>(resolve => {
        let frame = 0;
        const finish = () => { cancelAnimationFrame(frame); signal.removeEventListener('abort', finish); resolve(); };
        signal.addEventListener('abort', finish, { once: true });
        if (signal.aborted) finish();
        else frame = requestAnimationFrame(() => { frame = requestAnimationFrame(finish); });
      });
      return !signal.aborted;
    },
    createRuntime: complete => settings.template === 'gis-fly-in'
      ? createLazyGisFlyInRuntimeHandle({
          container,
          settings,
          gisConfig: options.gisConfig,
          pageBaseUrl: options.pageBaseUrl,
          platformBaseUrl: options.platformBaseUrl,
          onComplete: complete,
          onSkip: () => playback.skip(),
          onProgress: options.onProgress,
          onError: error => playback.fail(error),
        })
      : new GeographicOpeningRuntime({
          container, settings, getEnvironmentSnapshot: options.getEnvironmentSnapshot, onComplete: complete,
          onSkip: () => playback.skip(),
          onProgress: options.onProgress,
          onError: error => playback.fail(error),
        }),
    onActiveChange: active => {
      if (active) {
        document.addEventListener('visibilitychange', visibility);
        // 宿主恢复可见不能覆盖浏览器后台暂停，所有入口共用同一组可见条件。
        unsubscribeHostVisibility = options.subscribeToHostVisibility?.(visibility) ?? null;
        if (typeof ResizeObserver !== 'undefined') { resizeObserver = new ResizeObserver(visibility); resizeObserver.observe(container); }
        visibility();
      } else {
        document.removeEventListener('visibilitychange', visibility);
        unsubscribeHostVisibility?.(); unsubscribeHostVisibility = null;
        resizeObserver?.disconnect(); resizeObserver = null;
      }
      options.onActiveChange(active);
    },
    onTerminal: options.onTerminal,
    onError: options.onError,
  });
  return playback;
}
