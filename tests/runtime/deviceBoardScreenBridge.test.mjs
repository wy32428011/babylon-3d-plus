import assert from 'node:assert/strict';
import test from 'node:test';
import { createP4SsrTestModules } from '../helpers/p4SsrTestModules.mjs';

test('deviceBoardScreenBridge URL 传参、消息校验与 iframe 对象池复用', async (t) => {
  const server = await createP4SsrTestModules([
    '/src/runtime/babylon/deviceBoardScreenBridge.ts',
  ]);
  t.after(() => server.close());

  const {
    DEVICE_BOARD_BRIDGE_CHANNEL,
    DEVICE_BOARD_BRIDGE_VERSION,
    DeviceBoardIframePoolAllocator,
    createDeviceBoardScreenUrl,
    createDeviceBoardSetParamsMessage,
    isDeviceBoardReadyMessage,
  } = await server.ssrLoadModule('/src/runtime/babylon/deviceBoardScreenBridge.ts');

  await t.test('Hash 路由与普通路由均正确注入设备编号，并拒绝非法或含凭据地址', () => {
    const hashUrl = createDeviceBoardScreenUrl(
      'https://cdp.example.com/#/bigscreen-designer/published/202',
      { assetCode: '0012', deviceNo: 'AGV-0012', deviceType: 'agv', targetId: 'e1' },
    );
    assert.ok(hashUrl);
    assert.ok(hashUrl.includes('#/bigscreen-designer/published/202?'));
    assert.ok(hashUrl.includes('zending3dBoard=1'));
    assert.ok(hashUrl.includes('assetCode=0012'));
    assert.ok(hashUrl.includes('deviceNo=AGV-0012'));
    assert.ok(hashUrl.includes('deviceType=agv'));

    const plainUrl = createDeviceBoardScreenUrl(
      'https://cdp.example.com/screen/202?theme=dark',
      { assetCode: '0005', deviceType: 'agv' },
    );
    assert.ok(plainUrl);
    const parsed = new URL(plainUrl);
    assert.equal(parsed.searchParams.get('theme'), 'dark');
    assert.equal(parsed.searchParams.get('zending3dBoard'), '1');
    assert.equal(parsed.searchParams.get('assetCode'), '0005');
    assert.equal(parsed.searchParams.get('deviceNo'), '0005');

    assert.equal(createDeviceBoardScreenUrl('https://user:pass@cdp.example.com/a', { assetCode: '1' }), null);
    assert.equal(createDeviceBoardScreenUrl('javascript:alert(1)', { assetCode: '1' }), null);

    // 发布态运行期自动兼容旧包残留的内网预览地址、相对路径与反代子路径
    const legacyPublished = createDeviceBoardScreenUrl(
      'http://192.168.1.10:8000/#/bigscreen-designer/preview/202',
      { assetCode: '0018', deviceType: 'agv' },
      { publishedRuntime: true, pageBaseUrl: 'https://outer.example.com/subpath/digital-twin/projects/123/' },
    );
    assert.ok(legacyPublished);
    assert.ok(legacyPublished.startsWith('https://outer.example.com/subpath/#/bigscreen-designer/published/202?'));
    assert.ok(legacyPublished.includes('assetCode=0018'));
    assert.ok(legacyPublished.includes('zending3dBoard=1'));
  });

  await t.test('桥接换参消息与就绪消息严格校验', () => {
    const msg = createDeviceBoardSetParamsMessage({ assetCode: '0009', deviceType: 'agv' });
    assert.deepEqual(msg, {
      channel: DEVICE_BOARD_BRIDGE_CHANNEL,
      version: DEVICE_BOARD_BRIDGE_VERSION,
      type: 'board.setDeviceParams',
      payload: { assetCode: '0009', deviceNo: '0009', deviceType: 'agv' },
    });
    assert.equal(isDeviceBoardReadyMessage({
      channel: DEVICE_BOARD_BRIDGE_CHANNEL,
      version: DEVICE_BOARD_BRIDGE_VERSION,
      type: 'board.ready',
    }), true);
    assert.equal(isDeviceBoardReadyMessage({
      channel: DEVICE_BOARD_BRIDGE_CHANNEL,
      version: 1,
      type: 'board.ready',
      extra: true,
    }), false);
  });

  await t.test('对象池原地保持、无刷新复用同地址空闲 slot 并按 LRU 淘汰', () => {
    const pool = new DeviceBoardIframePoolAllocator(2);
    const screenA = 'https://cdp.example.com/#/bigscreen-designer/published/100';
    const screenB = 'https://cdp.example.com/#/bigscreen-designer/published/200';

    // 首次分配 2 台车，新建 2 个 slot
    const r1 = pool.reconcile([
      { key: 'rule::agv1', baseScreenUrl: screenA },
      { key: 'rule::agv2', baseScreenUrl: screenA },
      { key: 'rule::agv3', baseScreenUrl: screenA },
    ]);
    assert.equal(r1.created.length, 2);
    assert.equal(r1.assigned.size, 2);
    const agv1SlotId = r1.assigned.get('rule::agv1').slotId;
    const agv2SlotId = r1.assigned.get('rule::agv2').slotId;

    // agv2 离开视野、agv3 进入视野：复用 agv2 的空闲 iframe，不销毁重建
    const r2 = pool.reconcile([
      { key: 'rule::agv1', baseScreenUrl: screenA },
      { key: 'rule::agv3', baseScreenUrl: screenA },
    ]);
    assert.equal(r2.created.length, 0);
    assert.equal(r2.reused.length, 1);
    assert.equal(r2.assigned.get('rule::agv1').slotId, agv1SlotId);
    assert.equal(r2.assigned.get('rule::agv3').slotId, agv2SlotId);

    // 换用不同大屏 screenB：淘汰最久未用空闲 slot
    const r3 = pool.reconcile([
      { key: 'rule::agv1', baseScreenUrl: screenA },
      { key: 'rule::agv4', baseScreenUrl: screenB },
    ]);
    assert.equal(r3.evicted.length, 1);
    assert.equal(r3.evicted[0].slotId, agv2SlotId);
    assert.equal(r3.created.length, 1);
    assert.equal(pool.getSlots().length, 2);
  });
});
