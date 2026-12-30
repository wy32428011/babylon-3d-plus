import assert from 'node:assert/strict';
import test from 'node:test';

import { RuntimeClock, MAX_REPLAY_SUBSTEP_SECONDS } from '../../src/runtime/clock/RuntimeClock.ts';
import {
  getActiveTelemetryInputChannel,
  ingestDeviceTelemetryMessage,
  onDeviceTelemetryMessages,
  setActiveTelemetryInputChannel,
  type DeviceTelemetrySnapshot,
} from '../../src/runtime/mqtt/deviceTelemetry.ts';
import {
  createDefaultHistoryReplaySettings,
  normalizeHistoryReplaySettings,
  type HistoryTimelineEvent,
} from '../../src/runtime/history/historyReplayContract.ts';
import {
  assertHistorySceneHasNoCredentials,
  readHistoryPublicationSettings,
} from '../../electron/ipc/historyPublicationScene.ts';
import {
  clusterTimelineEvents,
  computeTimelineZoomWindow,
  createQuickTimeRange,
  resolveDisplayTimeZone,
} from '../../src/player/history/historyTimelineUtils.ts';
import {
  HistoryReplayController,
  findNextAvailableAfter,
  type HistoryReplayRuntimeHost,
} from '../../src/player/history/HistoryReplayController.ts';
import type { HistoryReadApi } from '../../src/player/history/historyReadContract.ts';
import {
  TwinHistoryReadApi,
  buildHistoryReadEndpointUrl,
} from '../../src/player/history/historyReadClient.ts';

test('历史中台客户端在根路径与外网子路径反代下均正确拼接只读查询端点', () => {
  assert.equal(
    buildHistoryReadEndpointUrl(null, '/coverage', 'https://outer.example.com/digital-twin/projects/123/'),
    '/api/v1/twin-history/coverage',
  );
  assert.equal(
    buildHistoryReadEndpointUrl(null, '/coverage', 'https://outer.example.com/subpath/digital-twin/projects/123/'),
    '/subpath/api/v1/twin-history/coverage',
  );
  assert.equal(
    buildHistoryReadEndpointUrl('https://outer.example.com/subpath', '/keyframe'),
    'https://outer.example.com/subpath/api/v1/twin-history/keyframe',
  );
});

test('历史中台客户端保留未加引号的长 ID，并以字符串发送项目 ID', async () => {
  const originalFetch = globalThis.fetch;
  const projectId = '2126240832634290178';
  const versionId = '2126240832634290199';
  let requestBody = '';
  globalThis.fetch = async (_input, init) => {
    requestBody = String(init?.body);
    return new Response(
      `{"success":true,"data":{"projectId":${projectId},"publishedVersionId":${versionId},"from":0,"to":1}}`,
    );
  };
  try {
    const api = new TwinHistoryReadApi({ apiBaseUrl: 'http://example.invalid' });
    const result = await api.coverage({ projectId, from: 0, to: 1 }, new AbortController().signal);
    assert.equal(result.projectId, projectId);
    assert.equal(result.publishedVersionId, versionId);
    assert.equal(requestBody, `{"projectId":"${projectId}","from":0,"to":1}`);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('RuntimeClock：实时透传、回放暂停静止与 8 倍速安全子步拆分', () => {
  const clock = new RuntimeClock();
  assert.equal(clock.getMode(), 'live');
  assert.deepEqual(clock.advanceFrame(0.016).steps, [0.016]);

  const t0 = 1_700_000_000_000;
  clock.enterReplay(t0, true, 8);
  assert.equal(clock.getMode(), 'replay');
  assert.equal(clock.now(), t0);

  // 暂停时不推进虚拟时间
  clock.setPaused(true);
  const paused = clock.advanceFrame(0.05);
  assert.deepEqual(paused.steps, []);
  assert.equal(clock.now(), t0);

  // 8× 下 0.1s 真实帧 = 0.8s 虚拟时间，自动拆分为每步 <= 0.05s 的平滑子步
  clock.setPaused(false);
  const fast = clock.advanceFrame(0.1);
  assert.ok(fast.steps.length >= 16);
  for (const step of fast.steps) {
    assert.ok(step > 0 && step <= MAX_REPLAY_SUBSTEP_SECONDS + 1e-9);
  }
  const sum = fast.steps.reduce((acc, v) => acc + v, 0);
  assert.ok(Math.abs(sum - 0.8) < 1e-6);
  assert.equal(clock.now(), t0 + 800);

  // maxTargetMs 硬边界截断（缺口或范围尾）
  const capped = clock.advanceFrame(0.1, t0 + 900);
  assert.equal(clock.now(), t0 + 900);
  assert.equal(capped.reachedMs, t0 + 900);

  clock.exitReplay();
  assert.equal(clock.getMode(), 'live');
});

test('deviceTelemetry 通道隔离：回放模式丢弃实时报文且仅接受回放通道报文', () => {
  const received: DeviceTelemetrySnapshot[] = [];
  const unsub = onDeviceTelemetryMessages((snapshot) => received.push(snapshot));
  try {
    setActiveTelemetryInputChannel('replay');
    assert.equal(getActiveTelemetryInputChannel(), 'replay');

    const topic = 'dt/factory/logistics/stacker/DDJ01/twindatadriven/joint';
    const liveDrop = ingestDeviceTelemetryMessage(
      topic,
      JSON.stringify({ data: [{ e: 'DDJ01', p: 'front_x', v: 99 }] }),
      { channel: 'live', receivedAt: 1_000 },
    );
    assert.equal(liveDrop, null);
    assert.equal(received.length, 0);

    const replayAccept = ingestDeviceTelemetryMessage(
      topic,
      JSON.stringify({ data: [{ e: 'DDJ01', p: 'front_x', v: 42 }] }),
      { channel: 'replay', receivedAt: 2_000 },
    );
    assert.ok(replayAccept);
    assert.equal(received.length, 1);
    assert.equal(received[0].fields.front_x, 42);
  } finally {
    unsub();
    setActiveTelemetryInputChannel('live');
  }
});

test('historyReplayContract 与零凭据发布检查：兼容旧草稿并拦截内嵌密钥', () => {
  const defaults = createDefaultHistoryReplaySettings();
  assert.equal(defaults.enabled, false);
  assert.equal(defaults.sourceMode, 'inherit');
  assert.equal(defaults.viewerDefaults.timeZone, '');

  const legacy = normalizeHistoryReplaySettings({
    version: 1,
    enabled: true,
    providerKind: 'external-http',
    requestedPolicy: { retentionDays: 30, replayPreRollSeconds: 10 },
  });
  assert.equal(legacy.enabled, true);
  assert.equal(legacy.sourceMode, 'external-http');
  assert.equal(legacy.recordPolicy.retentionDays, 30);
  assert.equal(legacy.recordPolicy.preRollSeconds, 10);

  assert.throws(
    () =>
      normalizeHistoryReplaySettings({
        version: 1,
        enabled: true,
        serverBrokerOverride: 'tcp://admin:secret@10.0.0.1:1883',
      }),
    /不得内嵌用户名或密码/,
  );

  const cleanScene = JSON.stringify({
    scene: {
      sceneSettings: { historyReplay: { ...defaults, enabled: true } },
      fetchConfig: { url: 'https://api.example.com/inv', apiKey: '', method: 'POST' },
    },
  });
  assert.ok(readHistoryPublicationSettings(cleanScene));
  assert.doesNotThrow(() => assertHistorySceneHasNoCredentials(cleanScene));

  const dirtyScene = JSON.stringify({
    scene: {
      sceneSettings: { historyReplay: { ...defaults, enabled: true } },
      fetchConfig: { url: 'https://api.example.com/inv', apiKey: 'sk-leak-123', method: 'POST' },
    },
  });
  assert.throws(() => assertHistorySceneHasNoCredentials(dirtyScene), /认证字段/);
});

test('historyTimelineUtils：密集事件簇聚合、局部缩放边界夹紧与时区兜底', () => {
  const base = 1_700_000_000_000;
  const range = { from: base, to: base + 3_600_000 };
  const events: HistoryTimelineEvent[] = [
    { id: 'a1', time: base + 600_000, kind: 'alarm', label: '堆垛机告警 1' },
    { id: 'a2', time: base + 630_000, kind: 'alarm', label: '堆垛机告警 2' },
    { id: 'a3', time: base + 660_000, kind: 'alarm', label: '堆垛机告警 3' },
    { id: 't1', time: base + 2_400_000, kind: 'transfer', label: '交接完成' },
  ];

  const clusters = clusterTimelineEvents(events, range, 3.2);
  assert.equal(clusters.length, 2);
  assert.equal(clusters[0].kind, 'alarm');
  assert.equal(clusters[0].items.length, 3);
  assert.equal(clusters[1].kind, 'transfer');
  assert.equal(clusters[1].items.length, 1);

  const zoomedEdge = computeTimelineZoomWindow(range, range.from + 1_000, 4);
  assert.equal(zoomedEdge.from, range.from);
  assert.equal(zoomedEdge.to - zoomedEdge.from, 900_000);

  const quick = createQuickTimeRange('60m', base + 3_600_000);
  assert.equal(quick.to - quick.from, 3_600_000);

  assert.equal(resolveDisplayTimeZone('Asia/Shanghai'), 'Asia/Shanghai');
  assert.ok(resolveDisplayTimeZone('').length > 0);
  assert.ok(resolveDisplayTimeZone('Invalid/Zone_Name').length > 0);
});

test('HistoryReplayController：预热快进、60FPS 播放预取、缺口守卫与返回实时闭环', async () => {
  const received: DeviceTelemetrySnapshot[] = [];
  const unsub = onDeviceTelemetryMessages((snapshot) => received.push(snapshot));
  const base = 1_700_000_000_000;
  const range = { from: base, to: base + 120_000 };
  const gap = { from: base + 40_000, to: base + 55_000, reason: '手动暂停录制' };

  assert.equal(findNextAvailableAfter(range, range.to, [gap], base + 45_000), base + 55_000);

  const clock = new RuntimeClock();
  let frameTick: ((dt: number) => void) | null = null;
  let resets = 0;
  let stepCalls = 0;
  let inventoryApplied = 0;
  let exitedLive = false;

  const host: HistoryReplayRuntimeHost = {
    runtimeClock: clock,
    enterHistoryReplay(initialTimeMs, onFrameTick) {
      clock.enterReplay(initialTimeMs, true, 1);
      setActiveTelemetryInputChannel('replay');
      frameTick = onFrameTick;
    },
    async exitHistoryReplay() {
      frameTick = null;
      clock.exitReplay();
      setActiveTelemetryInputChannel('live');
      exitedLive = true;
    },
    resetHistoryReplayState() {
      resets += 1;
      received.length = 0;
    },
    stepHistoryReplayFrame(_dt, _now) {
      stepCalls += 1;
    },
    applyHistoricalInventorySnapshot(records) {
      inventoryApplied += records.length;
    },
  };

  let streamCalls = 0;
  const api: HistoryReadApi = {
    async coverage() {
      return {
        projectId: '1001',
        sourceName: '本平台持续录制',
        sourceQuality: '完整',
        publishedVersionId: '12',
        range,
        earliestTime: base,
        queryableThrough: range.to,
        gaps: [gap],
        versionBoundaries: [],
        events: [{ id: 'ev1', time: base + 20_000, kind: 'alarm', label: '过载告警' }],
      };
    },
    async keyframe(_req) {
      return {
        keyframeAt: base,
        deviceFrames: [
          {
            at: base,
            seq: 1,
            kind: 'mqtt',
            topic: 'dt/factory/logistics/stacker/DDJ01/twindatadriven/joint',
            payload: JSON.stringify({ data: [{ e: 'DDJ01', p: 'front_x', v: 1 }] }),
          },
        ],
        inventoryRecords: [{ code: 'BOX-1', position: 'A-1-1' }],
      };
    },
    async streamEvents(req) {
      streamCalls += 1;
      return {
        items: [
          {
            at: Math.min(req.to, req.from + 5_000),
            seq: streamCalls * 10,
            kind: 'mqtt',
            topic: 'dt/factory/logistics/stacker/DDJ01/twindatadriven/joint',
            payload: JSON.stringify({ data: [{ e: 'DDJ01', p: 'front_x', v: 20 + streamCalls }] }),
          },
        ],
        nextCursor: null,
        hasMore: false,
      };
    },
  };

  let exitCallbackCalled = false;
  const controller = new HistoryReplayController({
    api,
    host,
    projectId: '1001',
    preRollSeconds: 5,
    onExitLive: () => {
      exitCallbackCalled = true;
    },
  });

  try {
    // 1. 打开范围定位至 base + 10s（5s 预热应执行约 100 次 50ms 固定步长快进）
    await controller.openRange(range, base + 10_000);
    assert.equal(controller.getSnapshot().status, 'paused');
    assert.equal(controller.getSnapshot().currentTime, base + 10_000);
    assert.equal(resets, 1);
    assert.equal(inventoryApplied, 1);
    assert.ok(stepCalls >= 100);
    assert.equal(received[received.length - 1]?.fields.front_x, 21);

    // 2. 启动 60 FPS 播放并推进至缺口前，验证严格停在缺口起点不自动跨越
    controller.togglePlayPause();
    assert.equal(controller.getSnapshot().status, 'playing');
    assert.ok(frameTick);
    for (let i = 0; i < 650; i += 1) {
      if (controller.getSnapshot().status !== 'playing') break;
      frameTick!(0.05);
    }
    assert.equal(controller.getSnapshot().status, 'gap');
    assert.equal(controller.getSnapshot().nextAvailableTime, base + 55_000);
    assert.equal(controller.getSnapshot().currentTime, base + 40_000);

    // 3. 手动 Seek 到缺口内部，必须拒绝对齐并保持最后有效画面
    await controller.seek(base + 48_000);
    assert.equal(controller.getSnapshot().status, 'gap');
    assert.equal(controller.getSnapshot().currentTime, base + 40_000);

    // 4. 返回实时模式，验证完整退出隔离与回调触发
    await controller.returnLive();
    assert.equal(controller.getSnapshot().status, 'live');
    assert.equal(exitedLive, true);
    assert.equal(exitCallbackCalled, true);
  } finally {
    controller.dispose();
    unsub();
    setActiveTelemetryInputChannel('live');
  }
});
