import assert from 'node:assert/strict';
import test from 'node:test';
import { createP4SsrTestModules } from '../helpers/p4SsrTestModules.mjs';

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

test('DeviceBoardDataRuntime 批量拉取、单台回退、MQTT融合与防雪崩', async (t) => {
  const server = await createP4SsrTestModules([
    '/electron/shared/effectDataContract.ts',
    '/src/editor/model/deviceFloatingBoard.ts',
    '/src/runtime/mqtt/deviceTelemetry.ts',
    '/src/runtime/effects/DeviceBoardDataRuntime.ts',
  ]);
  t.after(() => server.close());

  const contract = await server.ssrLoadModule('/electron/shared/effectDataContract.ts');
  const { createDefaultDeviceFloatingBoard } = await server.ssrLoadModule('/src/editor/model/deviceFloatingBoard.ts');
  const telemetry = await server.ssrLoadModule('/src/runtime/mqtt/deviceTelemetry.ts');
  const { DeviceBoardDataRuntime } = await server.ssrLoadModule('/src/runtime/effects/DeviceBoardDataRuntime.ts');

  await t.test('effectDataContract 校验批量端点并拒绝未知字段或超限数组', () => {
    const mqttBatch = contract.effectDataEndpoint({
      requestId: 'req_1',
      mode: 'mqtt-latest-batch',
      namespace: 'factory-a',
      deviceType: 'agv',
      deviceNos: ['AGV-01', 'AGV-02', 'AGV-01'],
      timeoutMs: 5000,
    });
    assert.equal(mqttBatch.path, 'api/v1/dataflow/mqtt-storage/batch-detail');
    assert.deepEqual(mqttBatch.body, {
      namespace: 'factory-a',
      deviceType: 'agv',
      deviceNos: ['AGV-01', 'AGV-02'],
    });

    const dsBatch = contract.effectDataEndpoint({
      requestId: 'req_2',
      mode: 'data-source-batch',
      dataSourceId: '10086',
      deviceType: 'agv',
      idParamKind: 'both',
      batchParamName: 'codes',
      assetCodes: ['AGV-01', 'AGV-02'],
      deviceNos: ['DEV-01', 'DEV-02'],
      compactFlowResponse: true,
      timeoutMs: 5000,
    });
    assert.equal(dsBatch.path, 'api/v1/data-sources/fetch');
    assert.deepEqual(dsBatch.body, {
      id: '10086',
      runParams: {
        codes: ['AGV-01', 'AGV-02'],
        assetCodes: ['AGV-01', 'AGV-02'],
        deviceNos: ['DEV-01', 'DEV-02'],
        deviceType: 'agv',
      },
      compactFlowResponse: true,
    });

    assert.throws(() => contract.validateEffectDataRequest({
      requestId: 'req_bad',
      mode: 'mqtt-latest-batch',
      namespace: 'factory-a',
      deviceType: 'agv',
      deviceNos: Array.from({ length: 101 }, (_, idx) => `AGV-${idx}`),
      timeoutMs: 5000,
    }), /1～100/);
    assert.throws(() => contract.validateEffectDataRequest({
      requestId: 'req_bad_2',
      mode: 'data-source-batch',
      dataSourceId: '10086',
      assetCodes: ['AGV-01'],
      url: 'https://evil.example',
      timeoutMs: 5000,
    }), /未允许/);
  });

  await t.test('按设备类型单次批量拉取 MQTT 最新值并与实时 MQTT 融合及指纹稳定', async () => {
    let now = 10_000;
    const store = new telemetry.DeviceTelemetryStore();
    const calls = [];
    const runtime = new DeviceBoardDataRuntime({
      telemetryStore: store,
      clock: () => now,
      transport: async (request) => {
        calls.push(request);
        return {
          success: true,
          data: {
            items: [
              {
                device: {
                  namespace: 'factory-a',
                  deviceType: 'agv',
                  deviceNo: 'AGV-01',
                  lastSuccessAt: '2026-12-08T10:00:00Z',
                },
                payloadJson: JSON.stringify({ taskNo: 'WMS-8801', status: 'running', battery: 70 }),
              },
              {
                device: {
                  namespace: 'factory-a',
                  deviceType: 'agv',
                  deviceNo: 'AGV-02',
                },
                payloadJson: JSON.stringify({
                  data: [
                    { e: 'AGV-02', p: 'status', v: 'charging' },
                    { e: 'AGV-02', p: 'battery', v: 42 },
                  ],
                }),
              },
            ],
            missingDeviceNos: ['AGV-03'],
          },
        };
      },
    });

    // AGV-01 实时 MQTT 拥有更新的电量 95%，应与中台 WMS 任务号融合
    const liveSnapshot = telemetry.parseDeviceTelemetryMessage(
      'dt/factory/logistics/agv/AGV-01/twindatadriven/joint',
      JSON.stringify({ data: [{ e: 'AGV-01', p: 'battery', v: 95 }] }),
      { kind: 'epv', sourceId: 'default' },
    );
    store.upsert({ ...liveSnapshot, receivedAt: 10_500, sourceTimestamp: 10_500 });

    const rule = {
      ...createDefaultDeviceFloatingBoard(),
      dataMode: 'hybrid',
      namespace: 'factory-a',
      pollIntervalMs: 3000,
    };
    const targets = [
      { targetId: 't1', assetCode: 'AGV-01', deviceType: 'agv', sourceId: 'default', inFrustum: true, distanceMeters: 8 },
      { targetId: 't2', assetCode: 'AGV-02', deviceType: 'agv', sourceId: 'default', inFrustum: true, distanceMeters: 15 },
      { targetId: 't3', assetCode: 'AGV-03', deviceType: 'agv', sourceId: 'default', inFrustum: true, distanceMeters: 20 },
    ];
    runtime.syncRule('rule-1', rule, targets);
    runtime.tick(true, now);
    // 同一时刻连续 tick 不得叠发在途请求
    runtime.tick(true, now + 100);
    await flush();

    assert.equal(calls.length, 1);
    assert.equal(calls[0].mode, 'mqtt-latest-batch');
    assert.deepEqual(calls[0].deviceNos, ['AGV-01', 'AGV-02', 'AGV-03']);

    const view1 = runtime.readDevice('rule-1', targets[0], 10_600);
    assert.equal(view1.status, 'online');
    assert.equal(view1.title, 'AGV-01');
    assert.equal(view1.rows.find((row) => row.id === 'row_battery').valueText, '95');
    assert.equal(view1.rows.find((row) => row.id === 'row_task').valueText, 'WMS-8801');
    // 数据未变时指纹严格一致
    assert.equal(runtime.readDevice('rule-1', targets[0], 10_700).fingerprint, view1.fingerprint);

    const view2 = runtime.readDevice('rule-1', targets[1], 10_600);
    assert.equal(view2.rows.find((row) => row.id === 'row_status').valueText, 'charging');
    assert.equal(view2.rows.find((row) => row.id === 'row_battery').valueText, '42');

    const view3 = runtime.readDevice('rule-1', targets[2], 10_600);
    assert.equal(view3.status, 'waiting');

    // 未到 3000ms 不再次请求，超过后触发第二轮批量同步
    now = 12_000;
    runtime.tick(true, now);
    await flush();
    assert.equal(calls.length, 1);
    now = 13_500;
    runtime.tick(true, now);
    await flush();
    assert.equal(calls.length, 2);
    runtime.dispose();
  });

  await t.test('托管数据源批量列表与单设备错峰优先队列正常工作', async () => {
    let now = 20_000;
    const calls = [];
    const runtime = new DeviceBoardDataRuntime({
      clock: () => now,
      maxSingleConcurrent: 2,
      transport: async (request) => {
        calls.push(request);
        if (request.mode === 'data-source-batch') {
          return {
            success: true,
            data: {
              statusCode: 200,
              responseBody: JSON.stringify({
                items: [
                  { assetCode: 'AGV-10', status: 'idle', battery: 100, taskNo: 'NONE' },
                ],
              }),
            },
          };
        }
        return {
          success: true,
          data: {
            statusCode: 200,
            responseBody: JSON.stringify({ status: 'moving', battery: 66, taskNo: `T-${request.assetCode}` }),
          },
        };
      },
    });

    const batchRule = {
      ...createDefaultDeviceFloatingBoard(),
      dataMode: 'data-source',
      dataSourceId: '5001',
      batchMode: 'batch',
    };
    runtime.syncRule('rule-ds-batch', batchRule, [
      { targetId: 'a', assetCode: 'AGV-10', deviceType: 'agv', inFrustum: true, distanceMeters: 5 },
    ]);
    runtime.tick(true, now);
    await flush();
    const resolvedBatch = runtime.readDevice('rule-ds-batch', { assetCode: 'AGV-10', deviceType: 'agv' }, now + 10);
    assert.equal(resolvedBatch.rows.find((row) => row.id === 'row_status').valueText, 'idle');

    // 单设备模式：视野内且更近的优先发请求
    const singleRule = {
      ...createDefaultDeviceFloatingBoard(),
      dataMode: 'data-source',
      dataSourceId: '5002',
      batchMode: 'single',
    };
    runtime.syncRule('rule-ds-single', singleRule, [
      { targetId: 'far', assetCode: 'AGV-FAR', deviceType: 'agv', inFrustum: false, distanceMeters: 80 },
      { targetId: 'near', assetCode: 'AGV-NEAR', deviceType: 'agv', inFrustum: true, distanceMeters: 6 },
    ]);
    runtime.tick(true, now);
    await flush();
    const singleCalls = calls.filter((c) => c.mode === 'data-source');
    assert.equal(singleCalls[0].assetCode, 'AGV-NEAR');
    assert.equal(
      runtime.readDevice('rule-ds-single', { assetCode: 'AGV-NEAR', deviceType: 'agv' }, now + 10)
        .rows.find((row) => row.id === 'row_task').valueText,
      'T-AGV-NEAR',
    );
    runtime.dispose();
  });
});
