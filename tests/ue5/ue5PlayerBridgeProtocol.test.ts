import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DIGITAL_TWIN_BRIDGE_CHANNEL,
  DIGITAL_TWIN_BRIDGE_VERSION,
  DIGITAL_TWIN_FOCUS_GEO_POINT_COMMAND_TYPE,
  DIGITAL_TWIN_GEOFENCE_TRANSITION_EVENT_TYPE,
} from '../../src/player/digitalTwinInteractionProtocol.ts';
import {
  mergeUe5PlayerConfigWithSearchParams,
  parseUe5PlayerRuntimeConfig,
} from '../../src/ue5-player/ue5RuntimeConfig.ts';
import {
  Ue5DigitalTwinBridgeAdapter,
  Ue5FallbackStateMachine,
} from '../../src/ue5-player/ue5BridgeAdapter.ts';
import {
  decodeUe5DataChannelFrame,
  encodeUe5UiInteractionFrame,
  PixelStreamingClient,
  UE5_PS_FROM_STREAMER_RESPONSE,
  UE5_PS_TO_STREAMER_UI_INTERACTION,
} from '../../src/ue5-player/pixelStreamingClient.ts';

test('parseUe5PlayerRuntimeConfig 严格校验信令地址、回退地址、Origin 白名单并拒绝凭据与非法协议', () => {
  const valid = parseUe5PlayerRuntimeConfig({
    version: 1,
    title: '旗舰工厂 UE5',
    projectId: '10086',
    signalingUrl: 'wss://ps.example.com:8888/stream',
    streamId: 'factory-a',
    fallbackBabylonUrl: './babylon/index.html',
    fallbackTimeoutMs: 5000,
    allowedParentOrigins: ['https://screen.example.com'],
  });
  assert.equal(valid.signalingUrl, 'wss://ps.example.com:8888/stream');
  assert.equal(valid.dataChannelProtocol, 'ue5-binary');
  assert.equal(valid.fallbackBabylonUrl, './babylon/index.html');
  assert.equal(valid.fallbackTimeoutMs, 5000);
  assert.deepEqual(valid.allowedParentOrigins, ['https://screen.example.com']);

  const textMode = parseUe5PlayerRuntimeConfig({
    version: 1,
    signalingUrl: 'ws://127.0.0.1:8888',
    dataChannelProtocol: 'json-text',
  });
  assert.equal(textMode.dataChannelProtocol, 'json-text');
  assert.throws(() => parseUe5PlayerRuntimeConfig({
    version: 1,
    signalingUrl: 'ws://127.0.0.1:8888',
    dataChannelProtocol: 'invalid-proto',
  }));

  // 拒绝含内嵌账密的信令 URL 与 javascript: 回退地址
  assert.throws(() => parseUe5PlayerRuntimeConfig({ version: 1, signalingUrl: 'ws://user:pass@127.0.0.1:8888' }));
  assert.throws(() => parseUe5PlayerRuntimeConfig({ version: 1, signalingUrl: 'http://127.0.0.1:8888' }));
  assert.throws(() => parseUe5PlayerRuntimeConfig({
    version: 1,
    signalingUrl: 'ws://127.0.0.1:8888',
    fallbackBabylonUrl: 'javascript:alert(1)',
  }));
});

test('mergeUe5PlayerConfigWithSearchParams 支持无静态配置纯 URL Query 启动、参数覆盖与安全隔离', () => {
  // 1. 静态配置缺失（null）时直接由中台 decorateUe5EntryUrl 附加的 query 启动
  const fromQueryOnly = mergeUe5PlayerConfigWithSearchParams(
    null,
    '?signalingUrl=ws%3A%2F%2F127.0.0.1%3A8888&streamId=gpu-node-01&fallbackBabylonUrl=%2Fdigital-twin%2F123%2F&fallbackTimeoutMs=4500&leaseId=ue5-abc',
  );
  assert.equal(fromQueryOnly.signalingUrl, 'ws://127.0.0.1:8888/');
  assert.equal(fromQueryOnly.streamId, 'gpu-node-01');
  assert.equal(fromQueryOnly.fallbackBabylonUrl, '/digital-twin/123/');
  assert.equal(fromQueryOnly.fallbackTimeoutMs, 4500);
  assert.equal(fromQueryOnly.showEngineSwitcher, true);
  assert.deepEqual(fromQueryOnly.allowedParentOrigins, []);

  // 2. 支持 fallbackUrl 别名并在已有静态配置上按需覆写，同时忽略 query 对 allowedParentOrigins 的篡改
  const merged = mergeUe5PlayerConfigWithSearchParams(
    {
      version: 1,
      title: '默认工厂',
      signalingUrl: 'ws://old-host:8888',
      streamId: 'old-stream',
      fallbackBabylonUrl: './old.html',
      allowedParentOrigins: ['https://screen.example.com'],
    },
    '?signalingUrl=ws%3A%2F%2F127.0.0.1%3A9999&fallbackUrl=http%3A%2F%2F127.0.0.1%3A8000%2Fviewer%2F&allowedParentOrigins=*&autoFallbackOnCapacityFull=false',
  );
  assert.equal(merged.signalingUrl, 'ws://127.0.0.1:9999/');
  assert.equal(merged.fallbackBabylonUrl, 'http://127.0.0.1:8000/viewer/');
  assert.equal(merged.autoFallbackOnCapacityFull, false);
  assert.deepEqual(merged.allowedParentOrigins, ['https://screen.example.com']);

  // 3. 拒绝非法协议 query 参数
  assert.throws(() => mergeUe5PlayerConfigWithSearchParams(null, '?signalingUrl=http://127.0.0.1:8888'));
  assert.throws(() => mergeUe5PlayerConfigWithSearchParams(null, '?signalingUrl=ws://127.0.0.1:8888&fallbackUrl=javascript:alert(1)'));
});

test('Ue5DigitalTwinBridgeAdapter 100% 兼容 zending.digital-twin.bridge v1 握手、指令透传、事件回发与 Origin 守卫', () => {
  const parentWin = { id: 'mock-parent' };
  const sentToUe5: Array<Record<string, unknown>> = [];
  const postedToParent: Array<{ message: Record<string, unknown>; origin: string }> = [];

  const adapter = new Ue5DigitalTwinBridgeAdapter({
    parentWindow: parentWin,
    viewerOrigin: 'https://viewer.local',
    projectId: '42',
    allowedParentOrigins: ['https://bigscreen.local'],
    transport: {
      send: (payload) => {
        sentToUe5.push(payload);
        return true;
      },
    },
    postToParent: (message, origin) => {
      postedToParent.push({ message: message as Record<string, unknown>, origin });
    },
  });

  // 1. 非白名单 Origin 必须被静默拒绝
  assert.equal(
    adapter.handleParentMessage({
      source: parentWin,
      origin: 'https://evil.example',
      data: { channel: DIGITAL_TWIN_BRIDGE_CHANNEL, version: DIGITAL_TWIN_BRIDGE_VERSION, sessionId: 'sess-1', type: 'host.hello' },
    }),
    false,
  );
  assert.equal(postedToParent.length, 0);

  // 2. 白名单大屏发起 host.hello 握手 -> 立即返回 viewer.ready + bridge.ready + viewer.initialLoadState
  assert.equal(
    adapter.handleParentMessage({
      source: parentWin,
      origin: 'https://bigscreen.local',
      data: { channel: DIGITAL_TWIN_BRIDGE_CHANNEL, version: DIGITAL_TWIN_BRIDGE_VERSION, sessionId: 'sess-1', type: 'host.hello' },
    }),
    true,
  );
  assert.deepEqual(
    postedToParent.map((item) => item.message.type),
    ['viewer.ready', 'bridge.ready', 'viewer.initialLoadState'],
  );

  // 3. 大屏发标准指令 -> 转发到 UE5 DataChannel
  const commands = [
    { type: 'command.focusAsset', requestId: 'req-1', payload: { assetCode: 'STK-01' } },
    { type: 'command.regionView', requestId: 'req-2', payload: { viewId: 'rv-1', animate: true } },
    { type: 'command.globalOverview', requestId: 'req-3' },
    { type: 'command.startAutoPatrol', requestId: 'req-4' },
    { type: 'command.startManualRoam', requestId: 'req-5' },
  ];
  for (const cmd of commands) {
    assert.equal(
      adapter.handleParentMessage({
        source: parentWin,
        origin: 'https://bigscreen.local',
        data: { channel: DIGITAL_TWIN_BRIDGE_CHANNEL, version: DIGITAL_TWIN_BRIDGE_VERSION, sessionId: 'sess-1', ...cmd },
      }),
      true,
    );
  }

  // 4. 跨仓 focusGeoPoint 地理聚焦命令转发至 UE5 DataChannel
  assert.equal(
    adapter.handleParentMessage({
      source: parentWin,
      origin: 'https://bigscreen.local',
      data: {
        type: 'focusGeoPoint',
        requestId: 'geo-1',
        longitude: 120.155,
        latitude: 30.274,
        altitudeMeters: 15,
      },
    }),
    true,
  );
  assert.equal(sentToUe5.length, 6);
  assert.equal(sentToUe5[0].type, 'command.focusAsset');
  assert.equal(sentToUe5[5].type, DIGITAL_TWIN_FOCUS_GEO_POINT_COMMAND_TYPE);

  // 5. UE5 DataChannel 回传点击事件、执行结果与围栏越界事件 -> 原样封装为 v1 postMessage 回发父页面
  postedToParent.length = 0;
  assert.equal(
    adapter.handleUe5DataChannelMessage(JSON.stringify({
      type: 'event.assetClicked',
      payload: { entityId: 'ent-1', assetCode: 'STK-01', deviceType: 'STACKER' },
    })),
    true,
  );
  assert.equal(
    adapter.handleUe5DataChannelMessage({
      type: 'command.result',
      requestId: 'req-1',
      ok: true,
      payload: { assetCode: 'STK-01', entityIds: ['ent-1'] },
    }),
    true,
  );
  assert.equal(
    adapter.handleUe5DataChannelMessage({
      type: DIGITAL_TWIN_GEOFENCE_TRANSITION_EVENT_TYPE,
      payload: {
        deviceKey: 'agv-1',
        assetCode: 'AGV-01',
        fenceId: 'f-1',
        fenceName: '危险区',
        fenceSource: 'geojson',
        kind: 'enter',
        breached: true,
        insideFenceIds: ['f-1'],
        insideFenceNames: ['危险区'],
        position: { x: 10, z: 20 },
        timestampMs: 1700000000000,
      },
    }),
    true,
  );
  adapter.markVideoStreamReady();

  assert.deepEqual(
    postedToParent.map((item) => item.message.type),
    ['event.assetClicked', 'command.result', DIGITAL_TWIN_GEOFENCE_TRANSITION_EVENT_TYPE, 'viewer.initialLoadState'],
  );
  assert.equal(postedToParent[0].origin, 'https://bigscreen.local');
  adapter.dispose();
});

test('Ue5FallbackStateMachine 在超时、满载 CAPACITY_FULL、WebRTC 断连超限时无缝降级至 Babylon 并支持手动切换', () => {
  // 1. 信令超时自动降级
  const sm1 = new Ue5FallbackStateMachine({
    fallbackBabylonUrl: './babylon/index.html',
    fallbackTimeoutMs: 6000,
    autoFallbackOnCapacityFull: true,
    maxReconnectAttempts: 2,
  });
  const timeoutSnap = sm1.handleSignalingTimeout();
  assert.equal(timeoutSnap.mode, 'degraded-to-babylon');
  assert.equal(timeoutSnap.reason, 'signaling-timeout');
  assert.equal(timeoutSnap.canSwitchToUe5, true);

  // 2. 满载 CAPACITY_FULL 自动降级 + 手动重试切回高清 UE5 + 手动切流畅网页版
  const sm2 = new Ue5FallbackStateMachine({
    fallbackBabylonUrl: './babylon/index.html',
    fallbackTimeoutMs: 6000,
    autoFallbackOnCapacityFull: true,
    maxReconnectAttempts: 1,
  });
  assert.equal(sm2.handleCapacityFull('GPU 满载').mode, 'degraded-to-babylon');
  assert.equal(sm2.retryUe5Streaming().mode, 'connecting');
  assert.equal(sm2.markStreamConnected().mode, 'streaming');
  assert.equal(sm2.switchToBabylonManually().mode, 'manual-babylon');
  assert.equal(sm2.getSnapshot().reason, 'manual-switch');

  // 3. WebRTC 失败先重试，超过 maxReconnectAttempts 后降级
  const sm3 = new Ue5FallbackStateMachine({
    fallbackBabylonUrl: './babylon/index.html',
    fallbackTimeoutMs: 6000,
    autoFallbackOnCapacityFull: true,
    maxReconnectAttempts: 1,
  });
  assert.equal(sm3.handleWebRtcFailure().mode, 'connecting');
  const degraded = sm3.handleWebRtcFailure();
  assert.equal(degraded.mode, 'degraded-to-babylon');
  assert.equal(degraded.reason, 'reconnect-exhausted');

  // 4. 未配置 fallbackBabylonUrl 时进入 error 态
  const sm4 = new Ue5FallbackStateMachine({
    fallbackBabylonUrl: null,
    fallbackTimeoutMs: 6000,
    autoFallbackOnCapacityFull: true,
    maxReconnectAttempts: 0,
  });
  assert.equal(sm4.handleCapacityFull().mode, 'error');
  assert.equal(sm4.getSnapshot().canSwitchToBabylon, false);
});

test('Ue5DigitalTwinBridgeAdapter 在降级至嵌套 Babylon iframe 后双向透明代理大屏指令与事件，且 PixelStreamingClient.disconnect 支持再连接不死锁', () => {
  const parentWin = { id: 'mock-parent' };
  const fallbackIframeWin = { id: 'mock-babylon-iframe' };
  const sentToUe5: Array<Record<string, unknown>> = [];
  const postedToParent: Array<{ message: unknown; origin: string }> = [];
  const postedToFallback: Array<{ message: unknown; origin: string }> = [];

  const adapter = new Ue5DigitalTwinBridgeAdapter({
    parentWindow: parentWin,
    viewerOrigin: 'https://viewer.local',
    projectId: '99',
    allowedParentOrigins: ['https://bigscreen.local'],
    transport: {
      send: (payload) => {
        sentToUe5.push(payload);
        return false; // 模拟 UE5 DataChannel 不可用
      },
    },
    postToParent: (message, origin) => postedToParent.push({ message, origin }),
  });

  // 1. 父页面先在 UE5 阶段握手
  const helloMsg = {
    channel: DIGITAL_TWIN_BRIDGE_CHANNEL,
    version: DIGITAL_TWIN_BRIDGE_VERSION,
    sessionId: 'sess-fallback-1',
    type: 'host.hello',
  };
  assert.equal(adapter.handleWindowMessage({ source: parentWin, origin: 'https://bigscreen.local', data: helloMsg }), true);
  postedToParent.length = 0;

  // 2. 降级加载 Babylon iframe 后挂载透明代理并重放 host.hello
  adapter.attachFallbackTarget({
    window: fallbackIframeWin,
    origin: 'https://viewer.local',
    postMessage: (message, origin) => postedToFallback.push({ message, origin }),
  });
  assert.equal(adapter.replayHandshakeToFallback(), true);
  assert.equal(postedToFallback.length, 1);
  assert.deepEqual(postedToFallback[0].message, helloMsg);

  // 3. 大屏继续发 focusAsset / focusGeoPoint -> 透明转发给嵌套 Babylon iframe（绝不落到断开的 UE5 DataChannel）
  const focusMsg = {
    channel: DIGITAL_TWIN_BRIDGE_CHANNEL,
    version: DIGITAL_TWIN_BRIDGE_VERSION,
    sessionId: 'sess-fallback-1',
    requestId: 'req-fb-1',
    type: 'command.focusAsset',
    payload: { assetCode: 'AGV-09' },
  };
  assert.equal(adapter.handleWindowMessage({ source: parentWin, origin: 'https://bigscreen.local', data: focusMsg }), true);
  assert.equal(sentToUe5.length, 0);
  assert.equal(postedToFallback.length, 2);
  assert.deepEqual(postedToFallback[1].message, focusMsg);

  // 4. 非白名单父 Origin 即使在降级态也必须拦截
  assert.equal(adapter.handleWindowMessage({ source: parentWin, origin: 'https://evil.test', data: focusMsg }), false);
  assert.equal(postedToFallback.length, 2);

  // 5. 嵌套 Babylon iframe 发回 assetClicked -> 透明透传回父大屏（且拒绝非 iframe Origin 伪造）
  const clickEvent = {
    channel: DIGITAL_TWIN_BRIDGE_CHANNEL,
    version: DIGITAL_TWIN_BRIDGE_VERSION,
    sessionId: 'sess-fallback-1',
    type: 'event.assetClicked',
    payload: { entityId: 'ent-9', assetCode: 'AGV-09' },
  };
  assert.equal(adapter.handleWindowMessage({ source: fallbackIframeWin, origin: 'https://evil.test', data: clickEvent }), false);
  assert.equal(postedToParent.length, 0);
  assert.equal(adapter.handleWindowMessage({ source: fallbackIframeWin, origin: 'https://viewer.local', data: clickEvent }), true);
  assert.equal(postedToParent.length, 1);
  assert.equal(postedToParent[0].origin, 'https://bigscreen.local');
  assert.deepEqual(postedToParent[0].message, clickEvent);

  // 6. 切回高清 UE5 时解除代理，后续指令重新路由至 UE5 DataChannel
  adapter.detachFallbackTarget();
  adapter.handleWindowMessage({ source: parentWin, origin: 'https://bigscreen.local', data: focusMsg });
  assert.equal(sentToUe5.length, 1);
  adapter.dispose();

  // 7. 验证 PixelStreamingClient.disconnect() 后仍可重新 connect()，不会因 disposed 死锁
  let failureCount = 0;
  const client = new PixelStreamingClient('ws://127.0.0.1:1', 'stream-test', 5000, {
    onVideoStream: () => undefined,
    onDataChannelMessage: () => undefined,
    onCapacityFull: () => undefined,
    onSignalingTimeout: () => undefined,
    onConnectionFailure: () => { failureCount += 1; },
  });
  const prevWs = globalThis.WebSocket;
  let wsConstructCount = 0;
  (globalThis as unknown as { WebSocket: unknown }).WebSocket = class MockWebSocket {
    readyState = 0;
    close() { this.readyState = 3; }
    constructor() { wsConstructCount += 1; }
  };
  try {
    client.connect();
    assert.equal(wsConstructCount, 1);
    client.disconnect();
    // 切换回高清 UE5 时必须能够再次建立新 WebSocket 连接
    client.connect();
    assert.equal(wsConstructCount, 2, 'disconnect() 后再次 connect() 必须建立新连接，不能永久死锁');
    client.dispose();
    client.connect();
    assert.equal(wsConstructCount, 2, 'dispose() 后不得再重连');
    assert.equal(failureCount, 0);
  } finally {
    (globalThis as unknown as { WebSocket: unknown }).WebSocket = prevWs;
  }
});

test('UE5 Pixel Streaming 2 官方二进制 DataChannel 编解码覆盖 ASCII、中文、Emoji 代理对、超长拦截与 Response 255', () => {
  // 1. ASCII + 中文 + Emoji 代理对无损往返
  const payload = {
    type: 'command.focusAsset',
    requestId: 'req-emoji-1',
    payload: { assetCode: 'STK-01', label: '智能仓一号库🏭🚀' },
  };
  const encoded = encodeUe5UiInteractionFrame(payload);
  const expectedJson = JSON.stringify(payload);
  const expectedByteLength = expectedJson.length * 2;
  assert.equal(encoded[0], UE5_PS_TO_STREAMER_UI_INTERACTION);
  assert.equal(encoded[0], 50);
  const headerView = new DataView(encoded.buffer, encoded.byteOffset, encoded.byteLength);
  assert.equal(headerView.getUint16(1, true), expectedByteLength);
  assert.equal(encoded.byteLength, 3 + expectedByteLength);
  assert.equal(decodeUe5DataChannelFrame(encoded), expectedJson);
  assert.equal(decodeUe5DataChannelFrame(encoded.buffer), expectedJson);

  // 2. 空字符串与 uint16 边界（65534 字节通过，65536 字节严格拒绝不截断）
  const emptyFrame = encodeUe5UiInteractionFrame('');
  assert.deepEqual(Array.from(emptyFrame), [50, 0, 0]);
  assert.equal(decodeUe5DataChannelFrame(emptyFrame), '');

  const maxValidText = 'A'.repeat(32767); // 32767 * 2 = 65534 <= 65535
  const maxValidFrame = encodeUe5UiInteractionFrame(maxValidText);
  assert.equal(maxValidFrame.byteLength, 3 + 65534);
  assert.equal(decodeUe5DataChannelFrame(maxValidFrame), maxValidText);

  const oversizeText = 'A'.repeat(32768); // 65536 > 65535
  assert.throws(() => encodeUe5UiInteractionFrame(oversizeText), RangeError);

  // 3. FromStreamer.Response (255) UTF-16LE 解码（带可选尾部 NUL 裁剪与无 NUL 均支持）
  const responseJson = JSON.stringify({
    type: 'event.assetClicked',
    payload: { entityId: 'e-9', assetCode: 'AGV-中文-🚀' },
  });
  const responseWithNul = new Uint8Array(1 + (responseJson.length + 1) * 2);
  const respView = new DataView(responseWithNul.buffer);
  respView.setUint8(0, UE5_PS_FROM_STREAMER_RESPONSE);
  for (let i = 0; i < responseJson.length; i += 1) {
    respView.setUint16(1 + i * 2, responseJson.charCodeAt(i), true);
  }
  respView.setUint16(1 + responseJson.length * 2, 0, true);
  assert.equal(decodeUe5DataChannelFrame(responseWithNul.buffer), responseJson);

  const responseWithoutNul = responseWithNul.subarray(0, 1 + responseJson.length * 2);
  assert.equal(decodeUe5DataChannelFrame(responseWithoutNul), responseJson);

  // 4. string 直通与 UTF-8 ArrayBuffer 回退（含首字节为 ASCII '2'=50 的短文本不误判为二进制 UIInteraction）
  assert.equal(decodeUe5DataChannelFrame('{"type":"ping"}'), '{"type":"ping"}');
  const utf8Json = new TextEncoder().encode('{"type":"command.result","ok":true,"label":"测试"}');
  assert.equal(decodeUe5DataChannelFrame(utf8Json.buffer), '{"type":"command.result","ok":true,"label":"测试"}');
  const asciiStartingWithTwo = new TextEncoder().encode('200');
  assert.equal(decodeUe5DataChannelFrame(asciiStartingWithTwo.buffer), '200');
});

test('PixelStreamingClient 完整支持 config iceServers 合并、streamerList 自动选流与 ue5-binary / json-text 双模式收发', async () => {
  const prevWs = globalThis.WebSocket;
  const prevPc = globalThis.RTCPeerConnection;

  const sentWsMessages: Array<Record<string, unknown>> = [];
  const createdPcConfigs: RTCConfiguration[] = [];
  let activeWs: {
    readyState: number;
    onopen?: () => void;
    onmessage?: (ev: { data: unknown }) => void;
    onerror?: () => void;
    onclose?: (ev: { code: number; reason: string }) => void;
    send: (data: string) => void;
    close: () => void;
  } | null = null;
  let activePc: {
    ondatachannel?: (ev: { channel: unknown }) => void;
    ontrack?: (ev: { streams: unknown[] }) => void;
    onicecandidate?: (ev: { candidate: unknown }) => void;
    onconnectionstatechange?: () => void;
    setRemoteDescription: (desc: unknown) => Promise<void>;
    createAnswer: () => Promise<{ type: string; sdp: string }>;
    setLocalDescription: (desc: unknown) => Promise<void>;
    addIceCandidate: (candidate: unknown) => Promise<void>;
    close: () => void;
  } | null = null;

  class MockWs {
    static OPEN = 1;
    readyState = 0;
    onopen?: () => void;
    onmessage?: (ev: { data: unknown }) => void;
    onerror?: () => void;
    onclose?: (ev: { code: number; reason: string }) => void;
    constructor() {
      activeWs = this;
    }
    send(raw: string) {
      sentWsMessages.push(JSON.parse(raw) as Record<string, unknown>);
    }
    close() {
      this.readyState = 3;
    }
  }

  class MockPc {
    ondatachannel?: (ev: { channel: unknown }) => void;
    ontrack?: (ev: { streams: unknown[] }) => void;
    onicecandidate?: (ev: { candidate: unknown }) => void;
    onconnectionstatechange?: () => void;
    constructor(config?: RTCConfiguration) {
      createdPcConfigs.push(config ?? {});
      activePc = this;
    }
    async setRemoteDescription() { return undefined; }
    async createAnswer() { return { type: 'answer', sdp: 'v=0 mock-answer' }; }
    async setLocalDescription() { return undefined; }
    async addIceCandidate() { return undefined; }
    close() { return undefined; }
  }

  (globalThis as unknown as { WebSocket: unknown }).WebSocket = MockWs;
  (globalThis as unknown as { RTCPeerConnection: unknown }).RTCPeerConnection = MockPc;

  try {
    const receivedDataChannelTexts: string[] = [];
    let dataChannelOpenCount = 0;
    const client = new PixelStreamingClient('ws://127.0.0.1:8888', 'default', 5000, {
      onVideoStream: () => undefined,
      onDataChannelMessage: (text) => receivedDataChannelTexts.push(text),
      onDataChannelOpen: () => { dataChannelOpenCount += 1; },
      onCapacityFull: () => undefined,
      onSignalingTimeout: () => undefined,
      onConnectionFailure: () => undefined,
    });

    client.connect();
    assert.ok(activeWs);
    activeWs!.readyState = 1;
    activeWs!.onopen?.();
    assert.deepEqual(sentWsMessages[0], { type: 'subscribe', streamerId: 'default' });

    // 1. 收到官方 config（peerConnectionOptions.iceServers）与 streamerList（自动订阅首个可用 streamerId）
    activeWs!.onmessage?.({
      data: JSON.stringify({
        type: 'config',
        peerConnectionOptions: {
          iceServers: [{ urls: ['stun:stun.example.com:3478'] }],
          iceTransportPolicy: 'all',
        },
      }),
    });
    activeWs!.onmessage?.({
      data: JSON.stringify({
        type: 'streamerList',
        ids: ['DefaultStreamer', 'SecondaryStreamer'],
      }),
    });
    await Promise.resolve();
    assert.deepEqual(sentWsMessages[1], { type: 'subscribe', streamerId: 'DefaultStreamer' });

    // 2. 收到 offer（附带额外 TURN iceServer），验证 iceServers 合并并回发 answer
    activeWs!.onmessage?.({
      data: JSON.stringify({
        type: 'offer',
        sdp: 'v=0 mock-offer',
        iceServers: [
          { urls: ['stun:stun.example.com:3478'] }, // 重复项应去重
          { urls: ['turn:turn.example.com:3478'] },
        ],
      }),
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(createdPcConfigs.length, 1);
    assert.deepEqual(createdPcConfigs[0].iceServers, [
      { urls: ['stun:stun.example.com:3478'] },
      { urls: ['turn:turn.example.com:3478'] },
    ]);
    assert.equal(createdPcConfigs[0].iceTransportPolicy, 'all');
    assert.ok(sentWsMessages.some((m) => m.type === 'answer' && m.sdp === 'v=0 mock-answer'));

    // offer 之后再收到 streamerList 不得重复 subscribe
    const countBeforeLateList = sentWsMessages.length;
    activeWs!.onmessage?.({ data: JSON.stringify({ type: 'streamerList', ids: ['AnotherStreamer'] }) });
    await Promise.resolve();
    assert.equal(sentWsMessages.length, countBeforeLateList);

    // 3. 绑定 DataChannel：默认 ue5-binary 出站为二进制 UIInteraction(50)，入站自动解 Response(255)
    const sentDcFrames: unknown[] = [];
    const mockDc = {
      readyState: 'open',
      binaryType: 'blob',
      onopen: null as (() => void) | null,
      onmessage: null as ((ev: { data: unknown }) => void) | null,
      send: (data: unknown) => sentDcFrames.push(data),
      close: () => undefined,
    };
    activePc!.ondatachannel?.({ channel: mockDc });
    assert.equal(mockDc.binaryType, 'arraybuffer');
    assert.equal(dataChannelOpenCount, 1);

    assert.equal(client.sendDataChannelJson({ type: 'command.globalOverview', requestId: 'r-1' }), true);
    assert.equal(sentDcFrames.length, 1);
    assert.ok(sentDcFrames[0] instanceof Uint8Array);
    assert.equal((sentDcFrames[0] as Uint8Array)[0], 50);
    assert.equal(
      decodeUe5DataChannelFrame(sentDcFrames[0]),
      JSON.stringify({ type: 'command.globalOverview', requestId: 'r-1' }),
    );

    // 入站 Response (255)
    const incomingText = JSON.stringify({ type: 'command.result', requestId: 'r-1', ok: true });
    const incomingBuf = new Uint8Array(1 + incomingText.length * 2);
    incomingBuf[0] = 255;
    const incomingView = new DataView(incomingBuf.buffer);
    for (let i = 0; i < incomingText.length; i += 1) {
      incomingView.setUint16(1 + i * 2, incomingText.charCodeAt(i), true);
    }
    mockDc.onmessage?.({ data: incomingBuf.buffer });
    assert.deepEqual(receivedDataChannelTexts, [incomingText]);
    client.dispose();

    // 4. 验证 json-text 兼容模式与显式 streamId 不被 streamerList 改写
    sentWsMessages.length = 0;
    const textClient = new PixelStreamingClient(
      'ws://127.0.0.1:8888',
      'custom-streamer-01',
      5000,
      {
        onVideoStream: () => undefined,
        onDataChannelMessage: () => undefined,
        onCapacityFull: () => undefined,
        onSignalingTimeout: () => undefined,
        onConnectionFailure: () => undefined,
      },
      { dataChannelProtocol: 'json-text' },
    );
    textClient.connect();
    activeWs!.readyState = 1;
    activeWs!.onopen?.();
    activeWs!.onmessage?.({ data: JSON.stringify({ type: 'streamerList', ids: ['OtherStreamer'] }) });
    await Promise.resolve();
    assert.deepEqual(sentWsMessages, [{ type: 'subscribe', streamerId: 'custom-streamer-01' }]);

    activeWs!.onmessage?.({ data: JSON.stringify({ type: 'offer', sdp: 'v=0 text-mode-offer' }) });
    await new Promise((resolve) => setTimeout(resolve, 10));
    const sentTextFrames: unknown[] = [];
    const mockTextDc = {
      readyState: 'open',
      binaryType: 'arraybuffer',
      onmessage: null as ((ev: { data: unknown }) => void) | null,
      send: (data: unknown) => sentTextFrames.push(data),
      close: () => undefined,
    };
    activePc!.ondatachannel?.({ channel: mockTextDc });
    assert.equal(textClient.sendDataChannelJson({ type: 'command.clearSelection', requestId: 'r-2' }), true);
    assert.equal(sentTextFrames[0], JSON.stringify({ type: 'command.clearSelection', requestId: 'r-2' }));
    textClient.dispose();
  } finally {
    (globalThis as unknown as { WebSocket: unknown }).WebSocket = prevWs;
    (globalThis as unknown as { RTCPeerConnection: unknown }).RTCPeerConnection = prevPc;
  }
});

test('Ue5DigitalTwinBridgeAdapter 在降级期间更新父大屏重新握手，并在回退切回 UE5 就绪后完整重同步最新会话', () => {
  const parentWin = { id: 'mock-parent' };
  const fallbackIframeWin = { id: 'mock-babylon-iframe' };
  const sentToUe5: Array<Record<string, unknown>> = [];
  const postedToParent: Array<{ message: Record<string, unknown>; origin: string }> = [];
  const postedToFallback: Array<{ message: unknown; origin: string }> = [];

  const adapter = new Ue5DigitalTwinBridgeAdapter({
    parentWindow: parentWin,
    viewerOrigin: 'https://viewer.local',
    projectId: '777',
    allowedParentOrigins: ['https://bigscreen.local', 'https://bigscreen-v2.local'],
    transport: {
      send: (payload) => {
        sentToUe5.push(payload);
        return true;
      },
    },
    postToParent: (message, origin) => {
      postedToParent.push({ message: message as Record<string, unknown>, origin });
    },
  });

  // 1. 首次在 UE5 阶段握手并就绪，缓存一组 regionViews
  const hello1 = {
    channel: DIGITAL_TWIN_BRIDGE_CHANNEL,
    version: DIGITAL_TWIN_BRIDGE_VERSION,
    sessionId: 'sess-initial-1',
    type: 'host.hello',
  };
  assert.equal(adapter.handleWindowMessage({ source: parentWin, origin: 'https://bigscreen.local', data: hello1 }), true);
  adapter.markVideoStreamReady();
  adapter.handleUe5DataChannelMessage({
    type: 'viewer.regionViews',
    requestId: 'rv-init',
    payload: { views: [{ id: 'v1', name: '旧视角' }] },
  });

  // 2. 降级进入 Babylon iframe 后，父页面使用新 sessionId & 新白名单 Origin 重新握手
  adapter.attachFallbackTarget({
    window: fallbackIframeWin,
    origin: 'https://viewer.local',
    postMessage: (message, origin) => postedToFallback.push({ message, origin }),
  });
  assert.equal(adapter.replayHandshakeToFallback(), true);
  assert.deepEqual(postedToFallback[0].message, hello1);

  const hello2 = {
    channel: DIGITAL_TWIN_BRIDGE_CHANNEL,
    version: DIGITAL_TWIN_BRIDGE_VERSION,
    sessionId: 'sess-rehandshake-2',
    type: 'host.hello',
  };
  assert.equal(adapter.handleWindowMessage({ source: parentWin, origin: 'https://bigscreen-v2.local', data: hello2 }), true);
  assert.equal(adapter.getActiveSessionId(), 'sess-rehandshake-2');
  assert.deepEqual(postedToFallback[1].message, hello2);

  // 若降级 iframe 重新加载，重放的必须是更新后的 hello2
  postedToFallback.length = 0;
  assert.equal(adapter.replayHandshakeToFallback(), true);
  assert.deepEqual(postedToFallback[0].message, hello2);

  // 3. 切回高清 UE5：多次幂等 detachFallbackTarget() 均不得丢弃待重同步状态
  postedToParent.length = 0;
  adapter.detachFallbackTarget();
  adapter.detachFallbackTarget();

  // 视频流重新连上 -> 自动向最新父大屏（https://bigscreen-v2.local / sess-rehandshake-2）重发完整就绪握手
  adapter.markVideoStreamReady();
  assert.deepEqual(
    postedToParent.map((item) => item.message.type),
    ['viewer.ready', 'bridge.ready', 'viewer.initialLoadState'],
  );
  assert.ok(postedToParent.every((item) => item.origin === 'https://bigscreen-v2.local'));
  assert.ok(postedToParent.every((item) => item.message.sessionId === 'sess-rehandshake-2'));
  assert.deepEqual(postedToParent[2].message.payload, { phase: 'complete' });

  // 4. 切回 UE5 后旧 sessionId 被拒绝，新 sessionId 指令正常转发且旧 regionViews 缓存已清空需向 UE5 重查
  assert.equal(
    adapter.handleWindowMessage({
      source: parentWin,
      origin: 'https://bigscreen-v2.local',
      data: {
        channel: DIGITAL_TWIN_BRIDGE_CHANNEL,
        version: DIGITAL_TWIN_BRIDGE_VERSION,
        sessionId: 'sess-initial-1',
        requestId: 'req-stale',
        type: 'command.globalOverview',
      },
    }),
    false,
  );
  assert.equal(sentToUe5.length, 0);

  assert.equal(
    adapter.handleWindowMessage({
      source: parentWin,
      origin: 'https://bigscreen-v2.local',
      data: {
        channel: DIGITAL_TWIN_BRIDGE_CHANNEL,
        version: DIGITAL_TWIN_BRIDGE_VERSION,
        sessionId: 'sess-rehandshake-2',
        requestId: 'rv-fresh',
        type: 'host.regionViews',
      },
    }),
    true,
  );
  assert.equal(sentToUe5.length, 1);
  assert.equal(sentToUe5[0].type, 'host.regionViews');

  // 5. 降级态期间迟到的 UE5 DataChannel 消息不得污染父大屏；且未等 iframe onLoad 就切回 UE5 时也必须重同步
  postedToParent.length = 0;
  adapter.enterFallbackMode();
  assert.equal(
    adapter.handleUe5DataChannelMessage({
      type: 'event.assetClicked',
      payload: { entityId: 'late-ue5', assetCode: 'LATE-01' },
    }),
    false,
    '处于 Babylon 降级态时必须忽略迟到的 UE5 DataChannel 消息',
  );
  assert.equal(postedToParent.length, 0);

  adapter.detachFallbackTarget();
  adapter.markVideoStreamReady();
  assert.deepEqual(
    postedToParent.map((item) => item.message.type),
    ['viewer.ready', 'bridge.ready', 'viewer.initialLoadState'],
    '进入降级态但 iframe 尚未 onLoad 即切回 UE5 时，仍必须向父大屏重发完整就绪同步',
  );
  adapter.dispose();
});

test('PixelStreamingClient 缓冲早到 iceCandidate、清洗 config.iceServers 并在二次 offer 时安全替换旧 RTCPeerConnection', async () => {
  const prevWs = globalThis.WebSocket;
  const prevPc = globalThis.RTCPeerConnection;

  const createdPcs: Array<{
    config: RTCConfiguration;
    closed: boolean;
    remoteSet: boolean;
    addedCandidates: unknown[];
    connectionState: string;
    onconnectionstatechange?: () => void;
    resolveRemoteDescription?: () => void;
  }> = [];
  let activeWs: {
    readyState: number;
    onopen?: () => void;
    onmessage?: (ev: { data: unknown }) => void;
    send: (data: string) => void;
    close: () => void;
  } | null = null;

  class MockWs {
    static OPEN = 1;
    readyState = 0;
    onopen?: () => void;
    onmessage?: (ev: { data: unknown }) => void;
    send() { return undefined; }
    close() { this.readyState = 3; }
    constructor() { activeWs = this; }
  }

  class MockPc {
    readonly state: (typeof createdPcs)[number];
    ondatachannel?: (ev: { channel: unknown }) => void;
    ontrack?: (ev: { streams: unknown[] }) => void;
    onicecandidate?: (ev: { candidate: unknown }) => void;
    get onconnectionstatechange() { return this.state.onconnectionstatechange; }
    set onconnectionstatechange(fn: (() => void) | undefined) { this.state.onconnectionstatechange = fn; }
    get connectionState() { return this.state.connectionState; }
    constructor(config?: RTCConfiguration) {
      this.state = {
        config: config ?? {},
        closed: false,
        remoteSet: false,
        addedCandidates: [],
        connectionState: 'new',
      };
      createdPcs.push(this.state);
    }
    setRemoteDescription(): Promise<void> {
      return new Promise((resolve) => {
        this.state.resolveRemoteDescription = () => {
          this.state.remoteSet = true;
          resolve();
        };
      });
    }
    async createAnswer() { return { type: 'answer', sdp: 'v=0 answer' }; }
    async setLocalDescription() { return undefined; }
    async addIceCandidate(candidate: unknown) {
      if (!this.state.remoteSet) throw new Error('InvalidStateError: remoteDescription not set');
      this.state.addedCandidates.push(candidate);
    }
    close() {
      this.state.closed = true;
      this.state.connectionState = 'closed';
    }
  }

  (globalThis as unknown as { WebSocket: unknown }).WebSocket = MockWs;
  (globalThis as unknown as { RTCPeerConnection: unknown }).RTCPeerConnection = MockPc;

  try {
    const failures: string[] = [];
    const client = new PixelStreamingClient('ws://127.0.0.1:8888', 'default', 5000, {
      onVideoStream: () => undefined,
      onDataChannelMessage: () => undefined,
      onCapacityFull: () => undefined,
      onSignalingTimeout: () => undefined,
      onConnectionFailure: (msg) => failures.push(msg),
    });

    client.connect();
    activeWs!.readyState = 1;
    activeWs!.onopen?.();

    // 1. config 中含非法/重复 iceServers 项时必须过滤与去重
    activeWs!.onmessage?.({
      data: JSON.stringify({
        type: 'config',
        peerConnectionOptions: {
          iceServers: [
            null,
            {},
            { urls: '' },
            { urls: 'stun:stun1.example.com:3478' },
            { urls: 'stun:stun1.example.com:3478' },
          ],
        },
      }),
    });

    // 2. 收到 offer1 但 setRemoteDescription 尚未完成，此时早到一条 iceCandidate 必须被缓存而非丢失
    activeWs!.onmessage?.({ data: JSON.stringify({ type: 'offer', sdp: 'v=0 offer-1' }) });
    const earlyCandidate = { candidate: 'candidate:1 1 UDP 1 127.0.0.1 9999 typ host', sdpMid: '0' };
    activeWs!.onmessage?.({ data: JSON.stringify({ type: 'iceCandidate', candidate: earlyCandidate }) });
    await Promise.resolve();
    assert.equal(createdPcs.length, 1);
    assert.deepEqual(createdPcs[0].config.iceServers, [{ urls: 'stun:stun1.example.com:3478' }]);
    assert.equal(createdPcs[0].addedCandidates.length, 0);

    createdPcs[0].resolveRemoteDescription?.();
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.deepEqual(createdPcs[0].addedCandidates, [earlyCandidate], '早到的 iceCandidate 必须在 setRemoteDescription 后按序补发');

    // 3. 同会话收到二次 offer2：旧 pc 必须关闭，且旧 pc 触发 disconnected 不得破坏新连接或报错
    const firstPc = createdPcs[0];
    activeWs!.onmessage?.({ data: JSON.stringify({ type: 'offer', sdp: 'v=0 offer-2' }) });
    await Promise.resolve();
    assert.equal(createdPcs.length, 2);
    assert.equal(firstPc.closed, true, '新 offer 必须安全关闭旧 RTCPeerConnection');
    assert.equal(typeof firstPc.onconnectionstatechange, 'function', '旧 RTCPeerConnection 应绑定了状态监听');
    firstPc.connectionState = 'disconnected';
    firstPc.onconnectionstatechange?.();
    assert.equal(failures.length, 0, '旧 RTCPeerConnection 的状态变更不得误伤新连接');

    createdPcs[1].resolveRemoteDescription?.();
    await new Promise((resolve) => setTimeout(resolve, 10));
    client.dispose();
  } finally {
    (globalThis as unknown as { WebSocket: unknown }).WebSocket = prevWs;
    (globalThis as unknown as { RTCPeerConnection: unknown }).RTCPeerConnection = prevPc;
  }
});
