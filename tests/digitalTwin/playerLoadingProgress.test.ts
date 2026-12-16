import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import {
  computePlayerLoadingProgress,
  formatLoadingFileName,
  formatPlayerLoadingDetail,
} from '../../src/player/playerLoadingProgress.ts';

test('资源完成后的入场准备显示真实网格数量，准备完成才转首帧验证', () => {
  const input = { phase: 'ready' as const, startupPercent: 50, modelLoadProgress: null,
    initialLoadCompleted: false, message: '加载中',
    entrancePreparation: { status: 'preparing' as const, preparedBindingCount: 23, totalBindingCount: 1470 } };
  const preparing = computePlayerLoadingProgress(input);
  assert.equal(preparing.visible, true); assert.equal(preparing.percent, 99);
  assert.equal(preparing.label, '正在准备入场材质'); assert.equal(preparing.detail, '入场网格 23/1470');
  const rendering = computePlayerLoadingProgress({ ...input, entrancePreparation: { ...input.entrancePreparation, status: 'prepared' } });
  assert.equal(rendering.label, '正在验证场景首帧');
});

test('启动阶段尚无加载单元时按启动里程碑显示蒙版', () => {
  const progress = computePlayerLoadingProgress({
    phase: 'loading',
    startupPercent: 30,
    modelLoadProgress: null,
    initialLoadCompleted: false,
    message: '场景加载中...',
  });

  assert.equal(progress.visible, true);
  assert.equal(progress.percent, 30);
  assert.equal(progress.label, '场景加载中...');
  assert.equal(progress.detail, null);
});

test('模型加载进行中由实际单元接管剩余百分比并显示数量详情', () => {
  const progress = computePlayerLoadingProgress({
    phase: 'loading',
    startupPercent: 50,
    modelLoadProgress: {
      loading: true,
      percent: 0.6,
      completedCount: 3,
      totalCount: 5,
      currentFile: 'box.glb',
    },
    initialLoadCompleted: false,
    message: '场景加载中...',
  });

  assert.equal(progress.visible, true);
  assert.equal(progress.percent, 80);
  assert.equal(progress.label, '正在加载场景模型');
  assert.equal(progress.detail, '模型 3/5 · box.glb');
});

test('场景就绪但首次模型加载仍在进行时保持蒙版', () => {
  const progress = computePlayerLoadingProgress({
    phase: 'ready',
    startupPercent: 50,
    modelLoadProgress: {
      loading: true,
      percent: 0.4,
      completedCount: 2,
      totalCount: 5,
      currentFile: null,
    },
    initialLoadCompleted: false,
    message: '场景加载中...',
  });

  assert.equal(progress.visible, true);
  assert.equal(progress.label, '正在加载场景模型');
  assert.equal(progress.detail, '模型 2/5');
});

test('首次加载全部结算后蒙版消失', () => {
  const progress = computePlayerLoadingProgress({
    phase: 'ready',
    startupPercent: 50,
    modelLoadProgress: {
      loading: false,
      percent: 1,
      completedCount: 5,
      totalCount: 5,
      currentFile: null,
    },
    initialLoadCompleted: true,
    message: '场景加载中...',
  });

  assert.equal(progress.visible, false);
  assert.equal(progress.percent, 100);
});

test('首次加载完成后按需加载（如 MQTT 货物模板）不再重新弹出蒙版', () => {
  const progress = computePlayerLoadingProgress({
    phase: 'ready',
    startupPercent: 50,
    modelLoadProgress: {
      loading: true,
      percent: 0.2,
      completedCount: 6,
      totalCount: 7,
      currentFile: 'cargo.glb',
    },
    initialLoadCompleted: true,
    message: '场景加载中...',
  });

  assert.equal(progress.visible, false);
});

test('启动阻断后蒙版让位于错误提示', () => {
  const progress = computePlayerLoadingProgress({
    phase: 'blocked',
    startupPercent: 30,
    modelLoadProgress: null,
    initialLoadCompleted: false,
    message: '启动失败',
  });

  assert.equal(progress.visible, false);
});

test('天空盒失败时其他模型仍在加载，普通进度蒙版也不能遮挡错误', () => {
  const progress = computePlayerLoadingProgress({ phase: 'blocked', startupPercent: 50,
    initialLoadCompleted: false, message: '天空盒加载失败',
    modelLoadProgress: { loading: true, percent: .1, completedCount: 5, totalCount: 99, currentFile: 'device.glb' } });
  assert.equal(progress.visible, false);
});

test('模型进度越界时百分比裁剪到 0-100', () => {
  const progress = computePlayerLoadingProgress({
    phase: 'ready',
    startupPercent: 50,
    modelLoadProgress: {
      loading: false,
      percent: 1.8,
      completedCount: 5,
      totalCount: 5,
      currentFile: null,
    },
    initialLoadCompleted: true,
    message: '场景加载中...',
  });

  assert.equal(progress.percent, 100);
});

test('纯内置几何或空场景没有模型加载单元，仍等实际首帧确认后收起蒙版', () => {
  const progress = computePlayerLoadingProgress({
    phase: 'ready',
    startupPercent: 50,
    modelLoadProgress: null,
    initialLoadCompleted: false,
    message: '场景加载中...',
  });

  assert.equal(progress.visible, true);
  assert.equal(progress.percent, 99);
  assert.equal(progress.label, '正在验证场景首帧');
  for (const modelLoadProgress of [null, { loading: false, percent: 1, completedCount: 0, totalCount: 0, currentFile: null }]) {
    const verified = computePlayerLoadingProgress({ phase: 'ready', startupPercent: 50,
      modelLoadProgress, initialLoadCompleted: true, message: '场景加载中...' });
    assert.equal(verified.visible, false);
    assert.equal(verified.percent, 100);
  }
});


test('下载字节已到100%但资源或首帧未成功，显示最多99%', () => {
  const progress = computePlayerLoadingProgress({ phase: 'ready', startupPercent: 50, initialLoadCompleted: false, message: '加载中',
    modelLoadProgress: { loading: true, percent: 1, completedCount: 163, totalCount: 164, currentFile: 'skybox.exr' } });
  assert.equal(progress.percent, 99); assert.equal(progress.visible, true);
});

test('加载文件名解码与进度详情去重避免重复展示并保留慢加载提示', () => {
  assert.equal(
    formatLoadingFileName('project/assets/%E7%AB%8B%E4%BD%93%E5%BA%93.glb?assetRevision=abc#top'),
    'project/assets/立体库.glb',
  );
  assert.equal(
    formatLoadingFileName('%25E7%25AB%258B%25E4%25BD%2593%25E5%25BA%2593.glb'),
    '立体库.glb',
  );
  assert.equal(formatLoadingFileName('  '), '');
  assert.equal(
    formatPlayerLoadingDetail('模型 3/5 · 堆垛机.glb', '模型 3/5 · 堆垛机.glb'),
    '模型 3/5 · 堆垛机.glb',
  );
  assert.equal(
    formatPlayerLoadingDetail('模型 3/5 · 堆垛机.glb', '加载模型资源 3/5 · 堆垛机.glb'),
    '模型 3/5 · 堆垛机.glb',
  );
  assert.equal(
    formatPlayerLoadingDetail('模型 3/5 · 堆垛机.glb', '加载较慢，仍在继续：加载模型资源 3/5 · 堆垛机.glb'),
    '模型 3/5 · 堆垛机.glb · 加载较慢，仍在继续：加载模型资源 3/5 · 堆垛机.glb',
  );
  assert.equal(
    formatPlayerLoadingDetail(null, '读取发布配置'),
    '读取发布配置',
  );
});

test('内嵌 Viewer 首次渲染即向宿主发送 viewer.loadingVisible 5字段协议消息', async () => {
  const playerSource = await readFile(new URL('../../src/player/PlayerApp.tsx', import.meta.url), 'utf8');
  assert.match(
    playerSource,
    /channel:\s*DIGITAL_TWIN_BRIDGE_CHANNEL,\s*version:\s*DIGITAL_TWIN_BRIDGE_VERSION,\s*sessionId:\s*'viewer-boot',\s*type:\s*'viewer\.loadingVisible',\s*payload:\s*\{\s*phase:\s*'loading'\s*\}/,
  );
});
