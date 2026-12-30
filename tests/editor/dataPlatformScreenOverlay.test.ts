import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { createP4SsrTestModules } from '../helpers/p4SsrTestModules.mjs';

const viteServer = await createP4SsrTestModules(['/src/runtime/babylon/DataPlatformScreenOverlay.tsx']);
after(() => viteServer.close());

const {
  createCssProjectiveMatrix,
  resolveDataPlatformOverlayItemUrl,
} = await viteServer.ssrLoadModule('/src/runtime/babylon/DataPlatformScreenOverlay.tsx') as typeof import('../../src/runtime/babylon/DataPlatformScreenOverlay');

test('大屏 Overlay 投影矩阵在正面视角下保持像素对齐', () => {
  assert.equal(createCssProjectiveMatrix(1000, 1000, [
    { x: 10, y: 20 },
    { x: 1010, y: 20 },
    { x: 1010, y: 1020 },
    { x: 10, y: 1020 },
  ]), 'matrix3d(1,0,0,0,0,1,0,0,0,0,1,0,10,20,0,1)');
});

test('大屏 Overlay 投影矩阵拒绝退化四边形', () => {
  assert.equal(createCssProjectiveMatrix(1000, 1000, [
    { x: 0, y: 0 },
    { x: 100, y: 0 },
    { x: 200, y: 0 },
    { x: 300, y: 0 },
  ]), null);
});

test('大屏 Overlay 在发布运行期兼容旧包内网 preview 地址、同源相对路径与子路径反代', () => {
  assert.equal(
    resolveDataPlatformOverlayItemUrl(
      { screenUrl: 'http://192.168.1.10:8000/#/bigscreen-designer/preview/202?mode=live' },
      true,
      'https://outer.example.com/subpath/digital-twin/projects/123/',
    ),
    'https://outer.example.com/subpath/#/bigscreen-designer/published/202?mode=live',
  );
  assert.equal(
    resolveDataPlatformOverlayItemUrl(
      { screenUrl: '/#/bigscreen-designer/published/202' },
      true,
      'https://outer.example.com/digital-twin/projects/123/',
    ),
    'https://outer.example.com/#/bigscreen-designer/published/202',
  );
  assert.equal(
    resolveDataPlatformOverlayItemUrl(
      { screenUrl: 'http://192.168.1.10:8000/#/bigscreen-designer/preview/202' },
      false,
      'http://127.0.0.1:5173/',
    ),
    'http://192.168.1.10:8000/#/bigscreen-designer/preview/202',
  );
  assert.equal(
    resolveDataPlatformOverlayItemUrl(
      { screenUrl: 'https://cdn.thirdparty.example/video.mp4', alarmMediaType: 'video' },
      true,
      'https://outer.example.com/digital-twin/projects/123/',
    ),
    'https://cdn.thirdparty.example/video.mp4',
  );
});
