import type { Ue5DataChannelProtocol } from './ue5RuntimeConfig.ts';

/** UE5 Pixel Streaming 2 官方浏览器 -> UE5 DataChannel 消息类型：UIInteraction。 */
export const UE5_PS_TO_STREAMER_UI_INTERACTION = 50 as const;

/** UE5 Pixel Streaming 2 官方 UE5 -> 浏览器 DataChannel 消息类型：Response。 */
export const UE5_PS_FROM_STREAMER_RESPONSE = 255 as const;

const MAX_UE5_UI_INTERACTION_BYTE_LENGTH = 0xffff;

function decodeUtf16LeBytes(bytes: Uint8Array): string {
  const evenLength = bytes.byteLength - (bytes.byteLength % 2);
  if (evenLength <= 0) return '';
  const view = new DataView(bytes.buffer, bytes.byteOffset, evenLength);
  const codeUnitCount = evenLength / 2;
  const chunkSize = 4096;
  const parts: string[] = [];
  for (let offset = 0; offset < codeUnitCount; offset += chunkSize) {
    const end = Math.min(codeUnitCount, offset + chunkSize);
    const units = new Array<number>(end - offset);
    for (let i = offset; i < end; i += 1) {
      units[i - offset] = view.getUint16(i * 2, true);
    }
    parts.push(String.fromCharCode(...units));
  }
  return parts.join('').replace(/\0+$/u, '');
}

/**
 * 按 UE5 Pixel Streaming 2 官方二进制协议编码 `UIInteraction` 帧：
 * `[50 (uint8), byteLength (uint16 LE), UTF-16LE JSON bytes]`。
 * 当 UTF-16LE 字节数超过 uint16 上限（65535）时直接抛出 RangeError，绝不静默截断。
 */
export function encodeUe5UiInteractionFrame(payload: string | Record<string, unknown>): Uint8Array<ArrayBuffer> {
  const text = typeof payload === 'string' ? payload : JSON.stringify(payload);
  if (typeof text !== 'string') {
    throw new TypeError('UE5 UIInteraction 负载无法序列化为字符串。');
  }
  const byteLength = text.length * 2;
  if (byteLength > MAX_UE5_UI_INTERACTION_BYTE_LENGTH) {
    throw new RangeError(
      `UE5 UIInteraction 负载字节长度 ${byteLength} 超出 uint16 上限（${MAX_UE5_UI_INTERACTION_BYTE_LENGTH} 字节）。`,
    );
  }
  const buffer = new ArrayBuffer(3 + byteLength);
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);
  view.setUint8(0, UE5_PS_TO_STREAMER_UI_INTERACTION);
  view.setUint16(1, byteLength, true);
  for (let i = 0; i < text.length; i += 1) {
    view.setUint16(3 + i * 2, text.charCodeAt(i), true);
  }
  return bytes;
}

/**
 * 通用解码 UE5 Pixel Streaming 2 DataChannel 入站消息：
 * - `string` 原样直通；
 * - 二进制 `Response`（首字节 255）：UTF-16LE 解码并去除可选尾部 NUL；
 * - 二进制 `UIInteraction`（首字节 50 + 合法 uint16 LE 偶数长度）：UTF-16LE 解码；
 * - 其它二进制负载：回退 UTF-8 `TextDecoder` 解码。
 */
export function decodeUe5DataChannelFrame(data: unknown): string | null {
  if (typeof data === 'string') return data;
  let bytes: Uint8Array;
  if (data instanceof ArrayBuffer) {
    bytes = new Uint8Array(data);
  } else if (ArrayBuffer.isView(data)) {
    bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  } else {
    return null;
  }
  if (bytes.byteLength === 0) return '';

  const messageType = bytes[0];
  if (messageType === UE5_PS_FROM_STREAMER_RESPONSE) {
    return decodeUtf16LeBytes(bytes.subarray(1));
  }
  if (messageType === UE5_PS_TO_STREAMER_UI_INTERACTION && bytes.byteLength >= 3) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const declaredByteLength = view.getUint16(1, true);
    if (declaredByteLength % 2 === 0 && 3 + declaredByteLength <= bytes.byteLength) {
      return decodeUtf16LeBytes(bytes.subarray(3, 3 + declaredByteLength));
    }
  }
  return new TextDecoder('utf-8').decode(bytes);
}

export type PixelStreamingStats = {
  readonly fps: number | null;
  readonly bitrateKbps: number | null;
  readonly rttMs: number | null;
  readonly packetLossRate: number | null;
  readonly videoWidth: number;
  readonly videoHeight: number;
};

export type PixelStreamingClientCallbacks = {
  readonly onVideoStream: (stream: MediaStream) => void;
  readonly onDataChannelMessage: (rawText: string) => void;
  readonly onDataChannelOpen?: () => void;
  readonly onCapacityFull: (message?: string) => void;
  readonly onSignalingTimeout: () => void;
  readonly onConnectionFailure: (message: string) => void;
  readonly onStats?: (stats: PixelStreamingStats) => void;
};

export type PixelStreamingClientOptions = {
  readonly dataChannelProtocol?: Ue5DataChannelProtocol;
};

function hasValidIceServerUrls(server: unknown): server is RTCIceServer {
  if (!server || typeof server !== 'object' || Array.isArray(server)) return false;
  const urls = (server as { urls?: unknown }).urls;
  if (typeof urls === 'string') return urls.trim().length > 0;
  if (Array.isArray(urls)) {
    return urls.length > 0 && urls.every((item) => typeof item === 'string' && item.trim().length > 0);
  }
  return false;
}

function mergeIceServers(
  primary: readonly unknown[],
  secondary: readonly unknown[],
): RTCIceServer[] {
  const merged: RTCIceServer[] = [];
  const seen = new Set<string>();
  for (const server of [...primary, ...secondary]) {
    if (!hasValidIceServerUrls(server)) continue;
    let key: string;
    try {
      key = JSON.stringify(server);
    } catch {
      continue;
    }
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(server);
  }
  return merged;
}

function isWebSocketOpen(ws: WebSocket | null): ws is WebSocket {
  if (!ws) return false;
  const openState = typeof WebSocket !== 'undefined' && typeof WebSocket.OPEN === 'number'
    ? WebSocket.OPEN
    : 1;
  return ws.readyState === openState;
}

/**
 * 轻量 UE5 Pixel Streaming 2 WebRTC + WebSocket 信令客户端（零第三方重依赖）：
 * - 处理 config（iceServers）/ streamerList / offer / answer / iceCandidate 交换与席位满载信号（CAPACITY_FULL）；
 * - 支持官方二进制 DataChannel 分帧（UIInteraction=50 / Response=255）及可选纯文本 JSON 模式；
 * - 周期采样 WebRTC 视频流统计供诊断 HUD 展示。
 */
export class PixelStreamingClient {
  private ws: WebSocket | null = null;
  private pc: RTCPeerConnection | null = null;
  private dc: RTCDataChannel | null = null;
  private connectTimer: ReturnType<typeof setTimeout> | null = null;
  private statsTimer: ReturnType<typeof setInterval> | null = null;
  private configuredPeerConnectionOptions: RTCConfiguration = {};
  private configuredIceServers: RTCIceServer[] = [];
  private subscribedStreamerId: string | null = null;
  private receivedOffer = false;
  private remoteDescriptionReady = false;
  private pendingIceCandidates: RTCIceCandidateInit[] = [];
  private lastBytesReceived = 0;
  private lastStatsTimestamp = 0;
  private disposed = false;
  private readonly dataChannelProtocol: Ue5DataChannelProtocol;

  constructor(
    private readonly signalingUrl: string,
    private readonly streamId: string,
    private readonly timeoutMs: number,
    private readonly callbacks: PixelStreamingClientCallbacks,
    options?: PixelStreamingClientOptions,
  ) {
    this.dataChannelProtocol = options?.dataChannelProtocol ?? 'ue5-binary';
  }

  connect(): void {
    if (this.disposed) return;
    this.closeTransport();

    const resolvedUrl = this.signalingUrl.startsWith('/')
      ? `${window.location.protocol === 'https:' ? 'wss:' : 'ws:'}//${window.location.host}${this.signalingUrl}`
      : this.signalingUrl;

    this.connectTimer = setTimeout(() => {
      if (this.disposed) return;
      this.closeTransport();
      this.callbacks.onSignalingTimeout();
    }, this.timeoutMs);

    try {
      const ws = new WebSocket(resolvedUrl);
      this.ws = ws;
      ws.onopen = () => {
        if (this.disposed || this.ws !== ws) return;
        this.subscribedStreamerId = this.streamId;
        ws.send(JSON.stringify({ type: 'subscribe', streamerId: this.streamId }));
      };
      ws.onmessage = (event) => {
        if (this.disposed || this.ws !== ws || typeof event.data !== 'string') return;
        void this.handleSignalingMessage(event.data, ws);
      };
      ws.onerror = () => {
        if (this.disposed || this.ws !== ws) return;
        this.clearConnectTimer();
        this.closeTransport();
        this.callbacks.onConnectionFailure('信令 WebSocket 连接失败');
      };
      ws.onclose = (event) => {
        if (this.disposed || this.ws !== ws) return;
        if (event.code === 4008 || /capacity|full/i.test(event.reason)) {
          this.clearConnectTimer();
          this.callbacks.onCapacityFull(event.reason || 'UE5 GPU 渲染席位已满');
        }
      };
    } catch (error) {
      this.clearConnectTimer();
      this.callbacks.onConnectionFailure(error instanceof Error ? error.message : String(error));
    }
  }

  /** 通过已建立的 DataChannel 发送标准 JSON 控制消息至 UE5（默认按官方二进制 UIInteraction 帧编码）。 */
  sendDataChannelJson(payload: Record<string, unknown>): boolean {
    if (this.disposed || !this.dc || this.dc.readyState !== 'open') return false;
    try {
      if (this.dataChannelProtocol === 'json-text') {
        this.dc.send(JSON.stringify(payload));
      } else {
        const frame = encodeUe5UiInteractionFrame(payload);
        this.dc.send(frame);
      }
      return true;
    } catch {
      return false;
    }
  }

  /** 向 UE5 像素流上报浏览器视口物理像素尺寸以自适应 1080p/4K 输出。 */
  reportViewportResolution(width: number, height: number): boolean {
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return false;
    return this.sendDataChannelJson({
      type: 'viewport.resize',
      payload: { width: Math.round(width), height: Math.round(height) },
    });
  }

  /** 主动断开当前信令与 WebRTC 会话，允许后续再次调用 connect() 切回高清 UE5。 */
  disconnect(): void {
    this.closeTransport();
  }

  dispose(): void {
    this.disposed = true;
    this.closeTransport();
  }

  private async handleSignalingMessage(raw: string, ws: WebSocket): Promise<void> {
    if (this.disposed || this.ws !== ws) return;
    let msg: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
      msg = parsed as Record<string, unknown>;
    } catch {
      return;
    }

    const type = typeof msg.type === 'string' ? msg.type : '';
    if (type === 'CAPACITY_FULL' || type === 'capacityFull' || msg.code === 'CAPACITY_FULL') {
      this.clearConnectTimer();
      this.closeTransport();
      this.callbacks.onCapacityFull(typeof msg.message === 'string' ? msg.message : undefined);
      return;
    }

    if (type === 'config') {
      const pcOptions = msg.peerConnectionOptions;
      if (pcOptions && typeof pcOptions === 'object' && !Array.isArray(pcOptions)) {
        const record = pcOptions as Record<string, unknown>;
        const nextOptions: RTCConfiguration = {};
        if (record.iceTransportPolicy === 'all' || record.iceTransportPolicy === 'relay') {
          nextOptions.iceTransportPolicy = record.iceTransportPolicy;
        }
        if (record.bundlePolicy === 'balanced' || record.bundlePolicy === 'max-compat' || record.bundlePolicy === 'max-bundle') {
          nextOptions.bundlePolicy = record.bundlePolicy;
        }
        this.configuredPeerConnectionOptions = nextOptions;
        if (Array.isArray(record.iceServers)) {
          this.configuredIceServers = mergeIceServers([], record.iceServers);
        }
      }
      if (Array.isArray(msg.iceServers)) {
        this.configuredIceServers = mergeIceServers(this.configuredIceServers, msg.iceServers);
      }
      return;
    }

    if (type === 'streamerList') {
      if (this.streamId !== 'default' || this.receivedOffer) return;
      const rawIds = Array.isArray(msg.ids)
        ? msg.ids
        : Array.isArray(msg.streamers)
          ? msg.streamers
          : [];
      const firstAvailable = rawIds.find((item): item is string => typeof item === 'string' && item.trim().length > 0)?.trim();
      if (firstAvailable && firstAvailable !== this.subscribedStreamerId && isWebSocketOpen(ws) && this.ws === ws) {
        this.subscribedStreamerId = firstAvailable;
        ws.send(JSON.stringify({ type: 'subscribe', streamerId: firstAvailable }));
      }
      return;
    }

    if (type === 'offer' && typeof msg.sdp === 'string') {
      this.receivedOffer = true;
      this.closePeerConnection();
      try {
        const offerIceServers = Array.isArray(msg.iceServers) ? msg.iceServers : [];
        const iceServers = mergeIceServers(this.configuredIceServers, offerIceServers);
        const pc = new RTCPeerConnection({
          ...this.configuredPeerConnectionOptions,
          iceServers,
        });
        this.pc = pc;
        pc.ontrack = (trackEvent) => {
          if (this.disposed || this.pc !== pc) return;
          const stream = trackEvent.streams[0];
          if (stream) {
            this.clearConnectTimer();
            this.callbacks.onVideoStream(stream);
            this.startStatsLoop();
          }
        };
        pc.ondatachannel = (dcEvent) => {
          if (this.disposed || this.pc !== pc) return;
          this.bindDataChannel(dcEvent.channel);
        };
        pc.onicecandidate = (iceEvent) => {
          if (this.disposed || this.pc !== pc || this.ws !== ws) return;
          if (iceEvent.candidate && isWebSocketOpen(ws)) {
            ws.send(JSON.stringify({ type: 'iceCandidate', candidate: iceEvent.candidate }));
          }
        };
        pc.onconnectionstatechange = () => {
          if (this.disposed || this.pc !== pc) return;
          if (pc.connectionState === 'failed' || pc.connectionState === 'disconnected') {
            this.closeTransport();
            this.callbacks.onConnectionFailure(`WebRTC 连接状态：${pc.connectionState}`);
          }
        };

        await pc.setRemoteDescription({ type: 'offer', sdp: msg.sdp });
        if (this.disposed || this.pc !== pc || this.ws !== ws) return;
        this.remoteDescriptionReady = true;
        if (this.pendingIceCandidates.length > 0) {
          const queued = this.pendingIceCandidates.splice(0);
          for (const candidate of queued) {
            if (this.disposed || this.pc !== pc) return;
            await pc.addIceCandidate(candidate).catch(() => undefined);
          }
        }
        const answer = await pc.createAnswer();
        if (this.disposed || this.pc !== pc || this.ws !== ws) return;
        await pc.setLocalDescription(answer);
        if (this.disposed || this.pc !== pc || this.ws !== ws) return;
        if (isWebSocketOpen(ws)) {
          ws.send(JSON.stringify({ type: 'answer', sdp: answer.sdp }));
        }
      } catch (error) {
        if (this.disposed || this.ws !== ws) return;
        this.clearConnectTimer();
        this.closeTransport();
        this.callbacks.onConnectionFailure(error instanceof Error ? error.message : String(error));
      }
      return;
    }

    if (type === 'iceCandidate' && msg.candidate && typeof msg.candidate === 'object') {
      const candidate = msg.candidate as RTCIceCandidateInit;
      if (this.pc && this.remoteDescriptionReady) {
        await this.pc.addIceCandidate(candidate).catch(() => undefined);
      } else if (this.pendingIceCandidates.length < 128) {
        this.pendingIceCandidates.push(candidate);
      }
    }
  }

  private bindDataChannel(channel: RTCDataChannel): void {
    this.dc = channel;
    try {
      channel.binaryType = 'arraybuffer';
    } catch {
      /* ignore readonly mock channel */
    }
    if (channel.readyState === 'open') {
      this.callbacks.onDataChannelOpen?.();
    } else {
      channel.onopen = () => {
        if (!this.disposed && this.dc === channel) {
          this.callbacks.onDataChannelOpen?.();
        }
      };
    }
    channel.onmessage = (event) => {
      if (this.disposed || this.dc !== channel) return;
      if (typeof Blob !== 'undefined' && event.data instanceof Blob) {
        void event.data.arrayBuffer().then((buffer) => {
          if (this.disposed || this.dc !== channel) return;
          const decoded = decodeUe5DataChannelFrame(buffer);
          if (decoded !== null) this.callbacks.onDataChannelMessage(decoded);
        }).catch(() => undefined);
        return;
      }
      const decoded = decodeUe5DataChannelFrame(event.data);
      if (decoded !== null) {
        this.callbacks.onDataChannelMessage(decoded);
      }
    };
  }

  private startStatsLoop(): void {
    if (this.statsTimer || !this.callbacks.onStats) return;
    this.statsTimer = setInterval(() => {
      if (this.disposed || !this.pc) return;
      void this.pc.getStats().then((report) => {
        if (this.disposed) return;
        let fps: number | null = null;
        let bitrateKbps: number | null = null;
        let rttMs: number | null = null;
        let packetLossRate: number | null = null;
        let videoWidth = 0;
        let videoHeight = 0;
        report.forEach((stat) => {
          if (stat.type === 'inbound-rtp' && stat.kind === 'video') {
            if (typeof stat.framesPerSecond === 'number') fps = Math.round(stat.framesPerSecond);
            if (typeof stat.frameWidth === 'number') videoWidth = stat.frameWidth;
            if (typeof stat.frameHeight === 'number') videoHeight = stat.frameHeight;
            if (typeof stat.bytesReceived === 'number' && typeof stat.timestamp === 'number') {
              if (this.lastStatsTimestamp > 0 && stat.timestamp > this.lastStatsTimestamp) {
                const deltaBytes = Math.max(0, stat.bytesReceived - this.lastBytesReceived);
                const deltaSec = (stat.timestamp - this.lastStatsTimestamp) / 1000;
                bitrateKbps = Math.round((deltaBytes * 8) / deltaSec / 1000);
              }
              this.lastBytesReceived = stat.bytesReceived;
              this.lastStatsTimestamp = stat.timestamp;
            }
            const lost = typeof stat.packetsLost === 'number' ? stat.packetsLost : 0;
            const recv = typeof stat.packetsReceived === 'number' ? stat.packetsReceived : 0;
            if (lost + recv > 0) packetLossRate = Math.round((lost / (lost + recv)) * 1000) / 10;
          } else if (stat.type === 'candidate-pair' && stat.state === 'succeeded') {
            if (typeof stat.currentRoundTripTime === 'number') {
              rttMs = Math.round(stat.currentRoundTripTime * 1000);
            }
          }
        });
        this.callbacks.onStats?.({ fps, bitrateKbps, rttMs, packetLossRate, videoWidth, videoHeight });
      }).catch(() => undefined);
    }, 1000);
  }

  private clearConnectTimer(): void {
    if (this.connectTimer) {
      clearTimeout(this.connectTimer);
      this.connectTimer = null;
    }
  }

  private closePeerConnection(): void {
    if (this.statsTimer) {
      clearInterval(this.statsTimer);
      this.statsTimer = null;
    }
    this.remoteDescriptionReady = false;
    this.pendingIceCandidates = [];
    this.lastBytesReceived = 0;
    this.lastStatsTimestamp = 0;
    try { this.dc?.close(); } catch { /* ignore */ }
    this.dc = null;
    try { this.pc?.close(); } catch { /* ignore */ }
    this.pc = null;
  }

  private closeTransport(): void {
    this.clearConnectTimer();
    this.closePeerConnection();
    this.configuredPeerConnectionOptions = {};
    this.configuredIceServers = [];
    this.subscribedStreamerId = null;
    this.receivedOffer = false;
    try { this.ws?.close(); } catch { /* ignore */ }
    this.ws = null;
  }
}
