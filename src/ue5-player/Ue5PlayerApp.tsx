import { useEffect, useRef, useState } from 'react';
import {
  mergeUe5PlayerConfigWithSearchParams,
  type Ue5PlayerRuntimeConfig,
} from './ue5RuntimeConfig';
import {
  Ue5DigitalTwinBridgeAdapter,
  Ue5FallbackStateMachine,
  type Ue5FallbackStateSnapshot,
} from './ue5BridgeAdapter';
import { PixelStreamingClient, type PixelStreamingStats } from './pixelStreamingClient';

/**
 * 零侵入 UE5 Pixel Streaming 2 Web 壳页：
 * - 100% 兼容 `zending.digital-twin.bridge` v1 大屏交互协议；
 * - 当信令超时、GPU 席位满载或 WebRTC 受阻时，无缝切换至同一版本的 Babylon Web Viewer 兜底；
 * - 支持 `?performance=1` 显示 WebRTC 码率/延迟/FPS 诊断 HUD，并提供手动双轨引擎切换按钮。
 */
export function Ue5PlayerApp() {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const activeStreamRef = useRef<MediaStream | null>(null);
  const fallbackIframeRef = useRef<HTMLIFrameElement | null>(null);
  const clientRef = useRef<PixelStreamingClient | null>(null);
  const bridgeRef = useRef<Ue5DigitalTwinBridgeAdapter | null>(null);
  const stateMachineRef = useRef<Ue5FallbackStateMachine | null>(null);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [config, setConfig] = useState<Ue5PlayerRuntimeConfig | null>(null);
  const [configError, setConfigError] = useState<string | null>(null);
  const [trackState, setTrackState] = useState<Ue5FallbackStateSnapshot | null>(null);
  const [stats, setStats] = useState<PixelStreamingStats | null>(null);
  const [bannerDismissed, setBannerDismissed] = useState(false);
  const showHud = new URLSearchParams(window.location.search).get('performance') === '1';

  const clearReconnectTimer = () => {
    if (reconnectTimerRef.current !== null) {
      clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
  };

  useEffect(() => {
    const abort = new AbortController();
    let bridge: Ue5DigitalTwinBridgeAdapter | null = null;
    let disposed = false;

    const handleWindowMessage = (event: MessageEvent<unknown>) => {
      bridge?.handleWindowMessage({ data: event.data, origin: event.origin, source: event.source });
    };
    const handleResize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      clientRef.current?.reportViewportResolution(window.innerWidth * dpr, window.innerHeight * dpr);
    };

    const start = async () => {
      try {
        let baseConfig: unknown = null;
        let fetchFailureDetail: string | null = null;
        try {
          const res = await fetch('./ue5-runtime-config.json', { cache: 'no-store', signal: abort.signal });
          if (res.ok) {
            const contentType = res.headers.get('content-type') ?? '';
            const rawText = await res.text();
            if (rawText.trim() && (contentType.includes('json') || rawText.trim().startsWith('{'))) {
              baseConfig = JSON.parse(rawText) as unknown;
            }
          } else {
            fetchFailureDetail = `HTTP ${res.status}`;
          }
        } catch (fetchErr) {
          if (abort.signal.aborted) return;
          fetchFailureDetail = fetchErr instanceof Error ? fetchErr.message : String(fetchErr);
        }

        let parsed: Ue5PlayerRuntimeConfig;
        try {
          parsed = mergeUe5PlayerConfigWithSearchParams(baseConfig, window.location.search);
        } catch (parseErr) {
          const detail = parseErr instanceof Error ? parseErr.message : String(parseErr);
          throw new Error(
            baseConfig === null && fetchFailureDetail
              ? `未找到有效的 ue5-runtime-config.json（${fetchFailureDetail}），且 URL 参数不足：${detail}`
              : detail,
            { cause: parseErr },
          );
        }
        if (disposed) return;
        document.title = parsed.title;
        setConfig(parsed);

        const sm = new Ue5FallbackStateMachine({
          fallbackBabylonUrl: parsed.fallbackBabylonUrl,
          fallbackTimeoutMs: parsed.fallbackTimeoutMs,
          autoFallbackOnCapacityFull: parsed.autoFallbackOnCapacityFull,
          maxReconnectAttempts: parsed.maxReconnectAttempts,
          onStateChanged: (next) => {
            if (disposed) return;
            if (next.mode === 'degraded-to-babylon' || next.mode === 'manual-babylon') {
              bridge?.enterFallbackMode();
            }
            setBannerDismissed(false);
            setTrackState(next);
          },
        });
        stateMachineRef.current = sm;
        setTrackState(sm.getSnapshot());

        const client = new PixelStreamingClient(
          parsed.signalingUrl,
          parsed.streamId,
          parsed.fallbackTimeoutMs,
          {
            onVideoStream: (stream) => {
              if (disposed) return;
              const currentMode = sm.getSnapshot().mode;
              if (currentMode === 'manual-babylon' || currentMode === 'degraded-to-babylon') return;
              clearReconnectTimer();
              activeStreamRef.current = stream;
              bridge?.detachFallbackTarget();
              if (videoRef.current) {
                videoRef.current.srcObject = stream;
                void videoRef.current.play().catch(() => undefined);
              }
              sm.markStreamConnected();
              bridge?.markVideoStreamReady();
              handleResize();
            },
            onDataChannelOpen: () => {
              if (!disposed) handleResize();
            },
            onDataChannelMessage: (raw) => {
              bridge?.handleUe5DataChannelMessage(raw);
            },
            onCapacityFull: (msg) => {
              clearReconnectTimer();
              activeStreamRef.current = null;
              sm.handleCapacityFull(msg);
            },
            onSignalingTimeout: () => {
              clearReconnectTimer();
              activeStreamRef.current = null;
              sm.handleSignalingTimeout();
            },
            onConnectionFailure: (msg) => {
              clearReconnectTimer();
              activeStreamRef.current = null;
              const next = sm.handleWebRtcFailure(msg);
              if (next.mode === 'connecting') {
                reconnectTimerRef.current = setTimeout(() => {
                  reconnectTimerRef.current = null;
                  if (!disposed) client.connect();
                }, 1200);
              }
            },
            onStats: showHud ? (s) => { if (!disposed) setStats(s); } : undefined,
          },
          { dataChannelProtocol: parsed.dataChannelProtocol },
        );
        clientRef.current = client;

        bridge = new Ue5DigitalTwinBridgeAdapter({
          parentWindow: window.parent,
          viewerOrigin: window.location.origin,
          projectId: parsed.projectId,
          allowedParentOrigins: parsed.allowedParentOrigins,
          transport: { send: (payload) => client.sendDataChannelJson(payload) },
          postToParent: (message, origin) => window.parent.postMessage(message, origin),
        });
        bridgeRef.current = bridge;

        window.addEventListener('message', handleWindowMessage);
        window.addEventListener('resize', handleResize);
        client.connect();
      } catch (err) {
        if (!disposed && !abort.signal.aborted) {
          setConfigError(err instanceof Error ? err.message : String(err));
        }
      }
    };

    void start();
    return () => {
      disposed = true;
      clearReconnectTimer();
      abort.abort();
      window.removeEventListener('message', handleWindowMessage);
      window.removeEventListener('resize', handleResize);
      activeStreamRef.current = null;
      clientRef.current?.dispose();
      clientRef.current = null;
      bridge?.dispose();
      bridgeRef.current = null;
    };
  }, [showHud]);

  const useBabylonFallback =
    (trackState?.mode === 'degraded-to-babylon' || trackState?.mode === 'manual-babylon')
    && Boolean(trackState.fallbackBabylonUrl);

  useEffect(() => {
    if (!useBabylonFallback && videoRef.current && activeStreamRef.current) {
      if (videoRef.current.srcObject !== activeStreamRef.current) {
        videoRef.current.srcObject = activeStreamRef.current;
        void videoRef.current.play().catch(() => undefined);
      }
    }
  }, [useBabylonFallback, trackState?.mode]);

  const handleFallbackIframeLoad = () => {
    const currentSnapshot = stateMachineRef.current?.getSnapshot();
    const fallbackActive =
      currentSnapshot?.mode === 'degraded-to-babylon' || currentSnapshot?.mode === 'manual-babylon';
    const iframe = fallbackIframeRef.current;
    const fallbackUrl = currentSnapshot?.fallbackBabylonUrl ?? trackState?.fallbackBabylonUrl;
    if (!fallbackActive || !iframe?.contentWindow || !fallbackUrl || !bridgeRef.current) return;
    let targetOrigin: string;
    try {
      targetOrigin = new URL(fallbackUrl, window.location.href).origin;
    } catch {
      return;
    }
    if (!targetOrigin || targetOrigin === 'null') return;
    const targetWindow = iframe.contentWindow;
    bridgeRef.current.attachFallbackTarget({
      window: targetWindow,
      origin: targetOrigin,
      postMessage: (message, origin) => targetWindow.postMessage(message, origin),
    });
    bridgeRef.current.replayHandshakeToFallback();
  };

  return (
    <div className="ue5-player-root">
      {configError ? (
        <div className="ue5-player-overlay" role="alert">
          <h2>UE5 像素流启动失败</h2>
          <p>{configError}</p>
        </div>
      ) : null}

      {useBabylonFallback && trackState?.fallbackBabylonUrl ? (
        <iframe
          ref={fallbackIframeRef}
          className="ue5-player-fallback-frame"
          onLoad={handleFallbackIframeLoad}
          src={trackState.fallbackBabylonUrl}
          title={config?.title ?? 'Babylon Web Viewer'}
        />
      ) : (
        <video
          ref={videoRef}
          autoPlay
          className="ue5-player-video"
          muted
          playsInline
        />
      )}

      {trackState && trackState.mode !== 'streaming' && !useBabylonFallback ? (
        <div className="ue5-player-overlay" role="status">
          <div className="ue5-player-status-card">
            <span className="ue5-player-status-badge">UE5 Pixel Streaming 2</span>
            <h2>{trackState.mode === 'error' ? 'UE5 像素流连接异常' : '正在建立 UE5 旗舰渲染连接'}</h2>
            <p>{trackState.detail}</p>
            {config ? (
              <div className="ue5-player-status-meta">
                <span>信令地址：{config.signalingUrl}</span>
                <span>流标识：{config.streamId}</span>
                <span>超时回退：{(config.fallbackTimeoutMs / 1000).toFixed(1)}s</span>
              </div>
            ) : null}
            {trackState.mode === 'error' ? (
              <button
                className="ue5-player-btn ue5-player-btn-primary"
                onClick={() => {
                  clearReconnectTimer();
                  bridgeRef.current?.detachFallbackTarget();
                  stateMachineRef.current?.retryUe5Streaming();
                  clientRef.current?.connect();
                }}
                type="button"
              >
                重试连接 UE5
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      {useBabylonFallback && trackState && !bannerDismissed ? (
        <div className="ue5-player-fallback-banner" role="status">
          <span className="ue5-player-dot ue5-player-dot-babylon" aria-hidden="true" />
          <span className="ue5-player-fallback-text">{trackState.detail}</span>
          <button
            aria-label="关闭状态提示"
            className="ue5-player-banner-close"
            onClick={() => setBannerDismissed(true)}
            type="button"
          >
            ×
          </button>
        </div>
      ) : null}

      {showHud && stats && trackState?.mode === 'streaming' ? (
        <div className="ue5-player-hud" role="status">
          <strong>UE5 Pixel Streaming 2</strong>
          <span>{stats.videoWidth}×{stats.videoHeight}</span>
          <span>{stats.fps ?? 'N/A'} FPS</span>
          <span>{stats.bitrateKbps ?? 'N/A'} kbps</span>
          <span>RTT {stats.rttMs ?? 'N/A'} ms</span>
          <span>丢包 {stats.packetLossRate ?? 0}%</span>
        </div>
      ) : null}

      {config?.showEngineSwitcher && trackState ? (
        <div className="ue5-player-switcher">
          {trackState.canSwitchToBabylon ? (
            <button
              className="ue5-player-btn"
              onClick={() => {
                clearReconnectTimer();
                activeStreamRef.current = null;
                if (videoRef.current) videoRef.current.srcObject = null;
                clientRef.current?.disconnect();
                stateMachineRef.current?.switchToBabylonManually();
              }}
              type="button"
            >
              切换流畅网页版
            </button>
          ) : null}
          {trackState.canSwitchToUe5 ? (
            <button
              className="ue5-player-btn"
              onClick={() => {
                clearReconnectTimer();
                bridgeRef.current?.detachFallbackTarget();
                stateMachineRef.current?.retryUe5Streaming();
                clientRef.current?.connect();
              }}
              type="button"
            >
              切换高清 UE5
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
