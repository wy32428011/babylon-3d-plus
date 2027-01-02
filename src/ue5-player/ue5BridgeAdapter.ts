import {
  DIGITAL_TWIN_BRIDGE_CHANNEL,
  DIGITAL_TWIN_BRIDGE_VERSION,
  DIGITAL_TWIN_CLEAR_SELECTION_CAPABILITY,
  DIGITAL_TWIN_FOCUS_ASSET_CAPABILITY,
  DIGITAL_TWIN_FOCUS_GEO_POINT_COMMAND_TYPE,
  DIGITAL_TWIN_GEOFENCE_TRANSITION_EVENT_TYPE,
  DIGITAL_TWIN_GLOBAL_OVERVIEW_CAPABILITY,
  DIGITAL_TWIN_HARDWARE_GPU_CAPABILITY,
  DIGITAL_TWIN_START_AUTO_PATROL_CAPABILITY,
  DIGITAL_TWIN_START_MANUAL_ROAM_CAPABILITY,
  extractFocusGeoPointRequestMeta,
  isDigitalTwinClickPayload,
  isProtocolRecord,
  parseDigitalTwinBridgeMessage,
  parseDigitalTwinFocusGeoPointMessage,
  type DigitalTwinCapability,
  type DigitalTwinGeofenceTransitionPayload,
  type DigitalTwinRegionViewItem,
} from '../player/digitalTwinInteractionProtocol.ts';

export type Ue5RenderTrackMode = 'connecting' | 'streaming' | 'degraded-to-babylon' | 'manual-babylon' | 'error';

export type Ue5FallbackReason =
  | 'signaling-timeout'
  | 'capacity-full'
  | 'webrtc-failed'
  | 'reconnect-exhausted'
  | 'manual-switch'
  | null;

export type Ue5FallbackStateSnapshot = {
  readonly mode: Ue5RenderTrackMode;
  readonly reason: Ue5FallbackReason;
  readonly detail: string;
  readonly canSwitchToUe5: boolean;
  readonly canSwitchToBabylon: boolean;
  readonly fallbackBabylonUrl: string | null;
};

export type Ue5FallbackStateMachineOptions = {
  readonly fallbackBabylonUrl: string | null;
  readonly fallbackTimeoutMs: number;
  readonly autoFallbackOnCapacityFull: boolean;
  readonly maxReconnectAttempts: number;
  readonly onStateChanged?: (snapshot: Ue5FallbackStateSnapshot) => void;
};

/**
 * UE5 Pixel Streaming 2 智能故障/满载无缝降级状态机：
 * - 连接超时、收到 GPU 席位满载（CAPACITY_FULL）、WebRTC 失败或重连超限时，自动平滑降级至 Babylon Web Viewer；
 * - 无降级地址时清晰进入 error 态并支持重试；
 * - 支持用户手动在「高清 UE5」与「流畅网页版 Babylon」之间即时切换。
 */
export class Ue5FallbackStateMachine {
  private mode: Ue5RenderTrackMode = 'connecting';
  private reason: Ue5FallbackReason = null;
  private detail = '正在连接 UE5 像素流渲染节点…';
  private reconnectAttempts = 0;

  constructor(private readonly options: Ue5FallbackStateMachineOptions) {}

  getSnapshot(): Ue5FallbackStateSnapshot {
    const hasFallback = Boolean(this.options.fallbackBabylonUrl);
    return Object.freeze({
      mode: this.mode,
      reason: this.reason,
      detail: this.detail,
      canSwitchToUe5: this.mode === 'degraded-to-babylon' || this.mode === 'manual-babylon' || this.mode === 'error',
      canSwitchToBabylon: hasFallback && (this.mode === 'connecting' || this.mode === 'streaming' || this.mode === 'error'),
      fallbackBabylonUrl: this.options.fallbackBabylonUrl,
    });
  }

  markStreamConnected(): Ue5FallbackStateSnapshot {
    this.reconnectAttempts = 0;
    this.mode = 'streaming';
    this.reason = null;
    this.detail = 'UE5 旗舰像素流已连接。';
    return this.emit();
  }

  handleSignalingTimeout(): Ue5FallbackStateSnapshot {
    if (this.mode === 'streaming' || this.mode === 'manual-babylon') return this.getSnapshot();
    return this.degradeOrFail('signaling-timeout', `UE5 信令连接超时（>${this.options.fallbackTimeoutMs}ms）`);
  }

  handleCapacityFull(message?: string): Ue5FallbackStateSnapshot {
    if (this.mode === 'manual-babylon') return this.getSnapshot();
    const detail = message?.trim() || 'UE5 GPU 渲染席位已满';
    if (!this.options.autoFallbackOnCapacityFull) {
      this.mode = 'error';
      this.reason = 'capacity-full';
      this.detail = `${detail}（未开启自动降级）`;
      return this.emit();
    }
    return this.degradeOrFail('capacity-full', detail);
  }

  handleWebRtcFailure(message?: string): Ue5FallbackStateSnapshot {
    if (this.mode === 'manual-babylon') return this.getSnapshot();
    this.reconnectAttempts += 1;
    if (this.reconnectAttempts <= this.options.maxReconnectAttempts) {
      this.mode = 'connecting';
      this.reason = null;
      this.detail = `像素流连接波动，正在尝试第 ${this.reconnectAttempts}/${this.options.maxReconnectAttempts} 次重连…`;
      return this.emit();
    }
    const detail = message?.trim() || 'WebRTC 视频流连接失败';
    return this.degradeOrFail(
      this.options.maxReconnectAttempts > 0 ? 'reconnect-exhausted' : 'webrtc-failed',
      detail,
    );
  }

  switchToBabylonManually(): Ue5FallbackStateSnapshot {
    if (!this.options.fallbackBabylonUrl) return this.getSnapshot();
    this.mode = 'manual-babylon';
    this.reason = 'manual-switch';
    this.detail = '已手动切换为流畅网页版（Babylon Web Viewer）。';
    return this.emit();
  }

  retryUe5Streaming(): Ue5FallbackStateSnapshot {
    this.reconnectAttempts = 0;
    this.mode = 'connecting';
    this.reason = null;
    this.detail = '正在重新连接 UE5 旗舰像素流…';
    return this.emit();
  }

  private degradeOrFail(reason: Exclude<Ue5FallbackReason, null | 'manual-switch'>, detail: string): Ue5FallbackStateSnapshot {
    if (this.options.fallbackBabylonUrl) {
      this.mode = 'degraded-to-babylon';
      this.reason = reason;
      this.detail = `${detail}，已自动无缝降级至 Babylon Web Viewer。`;
    } else {
      this.mode = 'error';
      this.reason = reason;
      this.detail = `${detail}（未配置 Babylon 回退地址）。`;
    }
    return this.emit();
  }

  private emit(): Ue5FallbackStateSnapshot {
    const snapshot = this.getSnapshot();
    this.options.onStateChanged?.(snapshot);
    return snapshot;
  }
}

export type Ue5DataChannelTransport = {
  send(payload: Record<string, unknown>): boolean;
};

export type Ue5BridgeMessageEventLike = {
  data: unknown;
  origin: string;
  source: unknown;
};

export type Ue5FallbackIframeTarget = {
  readonly window: unknown;
  readonly origin: string;
  readonly postMessage: (message: unknown, targetOrigin: string) => void;
};

export type Ue5DigitalTwinBridgeAdapterOptions = {
  readonly parentWindow: unknown;
  readonly viewerOrigin: string;
  readonly projectId?: string;
  readonly allowedParentOrigins: readonly string[];
  readonly transport: Ue5DataChannelTransport;
  readonly postToParent: (message: unknown, targetOrigin: string) => void;
};

const UE5_BRIDGE_CAPABILITIES: readonly DigitalTwinCapability[] = Object.freeze([
  DIGITAL_TWIN_HARDWARE_GPU_CAPABILITY,
  DIGITAL_TWIN_FOCUS_ASSET_CAPABILITY,
  DIGITAL_TWIN_CLEAR_SELECTION_CAPABILITY,
  DIGITAL_TWIN_GLOBAL_OVERVIEW_CAPABILITY,
  DIGITAL_TWIN_START_AUTO_PATROL_CAPABILITY,
  DIGITAL_TWIN_START_MANUAL_ROAM_CAPABILITY,
]);

/**
 * 100% 兼容 `zending.digital-twin.bridge` v1 + RegionView + focusGeoPoint 的 UE5 像素流桥接适配器：
 * - 父页面大屏发来的所有标准 postMessage 经 Origin 白名单与严格契约校验后转发至 UE5 DataChannel；
 * - UE5 DataChannel 回传的拾取、区域视角、执行结果与围栏事件按标准 v1 信封透传回大屏。
 */
export class Ue5DigitalTwinBridgeAdapter {
  private activeSessionId: string | null = null;
  private activeParentOrigin: string | null = null;
  private lastHostHelloMessage: unknown = null;
  private fallbackTarget: Ue5FallbackIframeTarget | null = null;
  private inFallbackMode = false;
  private pendingUe5Resync = false;
  private initialLoadPhase: 'loading' | 'complete' = 'loading';
  private cachedRegionViews: DigitalTwinRegionViewItem[] = [];
  private disposed = false;

  constructor(private readonly options: Ue5DigitalTwinBridgeAdapterOptions) {}

  /** 标记已进入 Babylon 降级态（即使嵌套 iframe 尚未触发 onLoad），隔离迟到的 UE5 消息并在切回时触发完整重同步。 */
  enterFallbackMode(): void {
    if (this.disposed) return;
    this.inFallbackMode = true;
    this.pendingUe5Resync = false;
  }

  /** 降级或手动切换至嵌套 Babylon Web Viewer 时挂载透明 postMessage 代理，保障大屏控制零断链。 */
  attachFallbackTarget(target: Ue5FallbackIframeTarget): void {
    if (this.disposed) return;
    this.fallbackTarget = target;
    this.inFallbackMode = true;
    this.pendingUe5Resync = false;
  }

  /** 切回高清 UE5 时解除嵌套 Babylon iframe 代理并标记在视频流就绪后向父大屏重放就绪同步（幂等）。 */
  detachFallbackTarget(): void {
    if (this.fallbackTarget !== null || this.inFallbackMode) {
      this.fallbackTarget = null;
      this.inFallbackMode = false;
      this.pendingUe5Resync = true;
      this.initialLoadPhase = 'loading';
      this.cachedRegionViews = [];
    }
  }

  /** 嵌套 Babylon iframe 加载完成后重放此前大屏握手，实现零改协议无缝衔接。 */
  replayHandshakeToFallback(): boolean {
    if (this.disposed || !this.fallbackTarget || !this.lastHostHelloMessage) return false;
    this.fallbackTarget.postMessage(this.lastHostHelloMessage, this.fallbackTarget.origin);
    return true;
  }

  /** 处理任意 window message 事件（自动路由父大屏指令与降级 Babylon iframe 回传事件）。 */
  handleWindowMessage(event: Ue5BridgeMessageEventLike): boolean {
    if (this.disposed) return false;
    if (this.fallbackTarget && event.source === this.fallbackTarget.window) {
      return this.handleFallbackFrameMessage(event);
    }
    return this.handleParentMessage(event);
  }

  /** 将降级 Babylon iframe 回传的标准协议消息透明转发给父页面大屏。 */
  handleFallbackFrameMessage(event: Ue5BridgeMessageEventLike): boolean {
    if (this.disposed || !this.fallbackTarget) return false;
    if (event.source !== this.fallbackTarget.window) return false;
    if (!event.origin || event.origin === 'null' || event.origin !== this.fallbackTarget.origin) return false;
    if (!this.activeParentOrigin) return false;
    this.replyToParent(this.activeParentOrigin, event.data);
    return true;
  }

  isOriginAllowed(origin: string): boolean {
    if (!origin || origin === 'null') return false;
    if (origin === this.options.viewerOrigin) return true;
    return this.options.allowedParentOrigins.includes('*')
      || this.options.allowedParentOrigins.includes(origin);
  }

  getActiveSessionId(): string | null {
    return this.activeSessionId;
  }

  /** 处理父页面大屏发来的 postMessage 事件，并向 UE5 DataChannel（或降级 Babylon iframe）转发标准指令。 */
  handleParentMessage(event: Ue5BridgeMessageEventLike): boolean {
    if (this.disposed) return false;
    if (event.source !== this.options.parentWindow) return false;
    if (!this.isOriginAllowed(event.origin)) return false;

    const maybeBridgeMsg = parseDigitalTwinBridgeMessage(event.data);
    if (maybeBridgeMsg?.type === 'host.hello') {
      this.activeSessionId = maybeBridgeMsg.sessionId;
      this.activeParentOrigin = event.origin;
      this.lastHostHelloMessage = event.data;
    }

    // 处于 Babylon 降级态时，将经过白名单 Origin 校验的父大屏指令透明转发给嵌套 Babylon Viewer。
    if (this.fallbackTarget) {
      this.activeParentOrigin ??= event.origin;
      this.fallbackTarget.postMessage(event.data, this.fallbackTarget.origin);
      return true;
    }

    // 1. 先检查跨仓 focusGeoPoint 扩展命令
    const geoCommand = parseDigitalTwinFocusGeoPointMessage(event.data);
    if (geoCommand) {
      const sessionId = geoCommand.sessionId ?? this.activeSessionId;
      if (geoCommand.kind === 'envelope' && this.activeSessionId && geoCommand.sessionId !== this.activeSessionId) {
        return false;
      }
      const sent = this.options.transport.send({
        type: DIGITAL_TWIN_FOCUS_GEO_POINT_COMMAND_TYPE,
        ...(geoCommand.requestId ? { requestId: geoCommand.requestId } : {}),
        payload: {
          longitude: geoCommand.payload.longitude,
          latitude: geoCommand.payload.latitude,
          ...(geoCommand.payload.altitudeMeters !== undefined ? { altitudeMeters: geoCommand.payload.altitudeMeters } : {}),
          ...(geoCommand.payload.crs ? { crs: geoCommand.payload.crs } : {}),
          ...(geoCommand.payload.radiusMeters !== undefined ? { radiusMeters: geoCommand.payload.radiusMeters } : {}),
          ...(geoCommand.payload.label ? { label: geoCommand.payload.label } : {}),
        },
      });
      if (!sent && sessionId && geoCommand.requestId) {
        this.replyToParent(event.origin, {
          channel: DIGITAL_TWIN_BRIDGE_CHANNEL,
          version: DIGITAL_TWIN_BRIDGE_VERSION,
          sessionId,
          requestId: geoCommand.requestId,
          type: 'command.result',
          ok: false,
          error: { code: 'INTERNAL_ERROR', message: 'UE5 像素流 DataChannel 尚未就绪。' },
        });
      }
      return true;
    }

    const rawGeoMeta = extractFocusGeoPointRequestMeta(event.data);
    if (rawGeoMeta) {
      const sessionId = rawGeoMeta.sessionId ?? this.activeSessionId;
      if (sessionId && rawGeoMeta.requestId) {
        this.replyToParent(event.origin, {
          channel: DIGITAL_TWIN_BRIDGE_CHANNEL,
          version: DIGITAL_TWIN_BRIDGE_VERSION,
          sessionId,
          requestId: rawGeoMeta.requestId,
          type: 'command.result',
          ok: false,
          error: { code: 'INTERNAL_ERROR', message: 'focusGeoPoint 地理坐标参数无效。' },
        });
      }
      return true;
    }

    // 2. 标准 v1 + RegionView 协议解析
    const message = parseDigitalTwinBridgeMessage(event.data);
    if (!message) return false;

    if (message.type === 'host.hello') {
      this.activeSessionId = message.sessionId;
      this.activeParentOrigin = event.origin;
      this.lastHostHelloMessage = event.data;
      this.pendingUe5Resync = false;
      this.postHandshakeReadyToParent(event.origin, message.sessionId, this.initialLoadPhase);
      return true;
    }

    if (!this.activeSessionId || message.sessionId !== this.activeSessionId) {
      return false;
    }

    switch (message.type) {
      case 'host.regionViews': {
        if (this.cachedRegionViews.length > 0) {
          this.replyToParent(event.origin, {
            channel: DIGITAL_TWIN_BRIDGE_CHANNEL,
            version: DIGITAL_TWIN_BRIDGE_VERSION,
            sessionId: message.sessionId,
            requestId: message.requestId,
            type: 'viewer.regionViews',
            payload: { views: this.cachedRegionViews },
          });
          return true;
        }
        this.options.transport.send({ type: 'host.regionViews', requestId: message.requestId });
        return true;
      }
      case 'command.focusAsset':
      case 'command.cancelFocusAsset':
      case 'command.clearSelection':
      case 'command.globalOverview':
      case 'command.startAutoPatrol':
      case 'command.startManualRoam':
      case 'command.regionView':
      case 'command.cancelRegionView': {
        const forwarded: Record<string, unknown> = {
          type: message.type,
          requestId: message.requestId,
          ...('payload' in message ? { payload: message.payload } : {}),
        };
        const sent = this.options.transport.send(forwarded);
        if (!sent) {
          if (message.type === 'command.regionView') {
            this.replyToParent(event.origin, {
              channel: DIGITAL_TWIN_BRIDGE_CHANNEL,
              version: DIGITAL_TWIN_BRIDGE_VERSION,
              sessionId: message.sessionId,
              requestId: message.requestId,
              type: 'viewer.regionViewResult',
              ok: false,
              error: { code: 'INTERNAL_ERROR', message: 'UE5 像素流 DataChannel 尚未就绪。' },
            });
          } else {
            this.replyToParent(event.origin, {
              channel: DIGITAL_TWIN_BRIDGE_CHANNEL,
              version: DIGITAL_TWIN_BRIDGE_VERSION,
              sessionId: message.sessionId,
              requestId: message.requestId,
              type: 'command.result',
              ok: false,
              error: { code: 'INTERNAL_ERROR', message: 'UE5 像素流 DataChannel 尚未就绪。' },
            });
          }
        }
        return true;
      }
      default:
        return false;
    }
  }

  /** 处理 UE5 Pixel Streaming 2 DataChannel 回传的 JSON 事件，原样转为标准 v1 postMessage 发给大屏。 */
  handleUe5DataChannelMessage(rawData: unknown): boolean {
    if (this.disposed || this.fallbackTarget || this.inFallbackMode) return false;
    let data: unknown = rawData;
    if (typeof rawData === 'string') {
      try {
        data = JSON.parse(rawData) as unknown;
      } catch {
        return false;
      }
    }
    if (!isProtocolRecord(data) || typeof data.type !== 'string') return false;

    if (data.type === 'viewer.initialLoadState' && isProtocolRecord(data.payload)) {
      const phase = data.payload.phase === 'complete' ? 'complete' : 'loading';
      this.initialLoadPhase = phase;
      return this.postIfHandshaked({
        channel: DIGITAL_TWIN_BRIDGE_CHANNEL,
        version: DIGITAL_TWIN_BRIDGE_VERSION,
        sessionId: this.activeSessionId,
        type: 'viewer.initialLoadState',
        payload: { phase },
      });
    }

    if (data.type === 'event.assetClicked' && isDigitalTwinClickPayload(data.payload)) {
      return this.postIfHandshaked({
        channel: DIGITAL_TWIN_BRIDGE_CHANNEL,
        version: DIGITAL_TWIN_BRIDGE_VERSION,
        sessionId: this.activeSessionId,
        type: 'event.assetClicked',
        payload: data.payload,
      });
    }

    if (data.type === 'viewer.regionViews' && typeof data.requestId === 'string' && isProtocolRecord(data.payload) && Array.isArray(data.payload.views)) {
      const views = data.payload.views.filter(
        (item): item is DigitalTwinRegionViewItem =>
          isProtocolRecord(item) && typeof item.id === 'string' && typeof item.name === 'string',
      );
      this.cachedRegionViews = views;
      return this.postIfHandshaked({
        channel: DIGITAL_TWIN_BRIDGE_CHANNEL,
        version: DIGITAL_TWIN_BRIDGE_VERSION,
        sessionId: this.activeSessionId,
        requestId: data.requestId,
        type: 'viewer.regionViews',
        payload: { views },
      });
    }

    if (data.type === 'viewer.regionViewResult' && typeof data.requestId === 'string' && typeof data.ok === 'boolean') {
      return this.postIfHandshaked({
        channel: DIGITAL_TWIN_BRIDGE_CHANNEL,
        version: DIGITAL_TWIN_BRIDGE_VERSION,
        sessionId: this.activeSessionId,
        requestId: data.requestId,
        type: 'viewer.regionViewResult',
        ok: data.ok,
        ...(data.ok ? { payload: data.payload } : { error: data.error }),
      });
    }

    if (data.type === 'command.result' && typeof data.requestId === 'string' && typeof data.ok === 'boolean') {
      return this.postIfHandshaked({
        channel: DIGITAL_TWIN_BRIDGE_CHANNEL,
        version: DIGITAL_TWIN_BRIDGE_VERSION,
        sessionId: this.activeSessionId,
        requestId: data.requestId,
        type: 'command.result',
        ok: data.ok,
        ...(data.ok ? { payload: data.payload } : { error: data.error }),
      });
    }

    if (data.type === DIGITAL_TWIN_GEOFENCE_TRANSITION_EVENT_TYPE && isProtocolRecord(data.payload)) {
      return this.postIfHandshaked({
        channel: DIGITAL_TWIN_BRIDGE_CHANNEL,
        version: DIGITAL_TWIN_BRIDGE_VERSION,
        sessionId: this.activeSessionId,
        type: DIGITAL_TWIN_GEOFENCE_TRANSITION_EVENT_TYPE,
        payload: data.payload as DigitalTwinGeofenceTransitionPayload,
      });
    }

    return false;
  }

  /** 标记像素流首帧视频就绪，自动通知父页面大屏加载完成；若刚从回退 Babylon 切回 UE5 则自动同步完整握手就绪态。 */
  markVideoStreamReady(): void {
    if (this.disposed) return;
    if (this.pendingUe5Resync) {
      this.pendingUe5Resync = false;
      this.initialLoadPhase = 'complete';
      if (this.activeSessionId && this.activeParentOrigin) {
        this.postHandshakeReadyToParent(this.activeParentOrigin, this.activeSessionId, 'complete');
      }
      return;
    }
    if (this.initialLoadPhase === 'complete') return;
    this.initialLoadPhase = 'complete';
    this.postIfHandshaked({
      channel: DIGITAL_TWIN_BRIDGE_CHANNEL,
      version: DIGITAL_TWIN_BRIDGE_VERSION,
      sessionId: this.activeSessionId,
      type: 'viewer.initialLoadState',
      payload: { phase: 'complete' },
    });
  }

  dispose(): void {
    this.disposed = true;
    this.activeSessionId = null;
    this.activeParentOrigin = null;
    this.lastHostHelloMessage = null;
    this.fallbackTarget = null;
    this.inFallbackMode = false;
    this.pendingUe5Resync = false;
    this.cachedRegionViews = [];
  }

  private postHandshakeReadyToParent(
    origin: string,
    sessionId: string,
    phase: 'loading' | 'complete',
  ): void {
    this.replyToParent(origin, {
      channel: DIGITAL_TWIN_BRIDGE_CHANNEL,
      version: DIGITAL_TWIN_BRIDGE_VERSION,
      sessionId,
      type: 'viewer.ready',
      payload: {
        ...(this.options.projectId ? { projectId: this.options.projectId } : {}),
        capabilities: [...UE5_BRIDGE_CAPABILITIES],
      },
    });
    this.replyToParent(origin, {
      channel: DIGITAL_TWIN_BRIDGE_CHANNEL,
      version: DIGITAL_TWIN_BRIDGE_VERSION,
      sessionId,
      type: 'bridge.ready',
    });
    this.replyToParent(origin, {
      channel: DIGITAL_TWIN_BRIDGE_CHANNEL,
      version: DIGITAL_TWIN_BRIDGE_VERSION,
      sessionId,
      type: 'viewer.initialLoadState',
      payload: { phase },
    });
  }

  private postIfHandshaked(message: Record<string, unknown>): boolean {
    if (!this.activeSessionId || !this.activeParentOrigin) return false;
    this.replyToParent(this.activeParentOrigin, message);
    return true;
  }

  private replyToParent(origin: string, message: unknown): void {
    this.options.postToParent(message, origin);
  }
}
