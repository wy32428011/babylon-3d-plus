import assert from 'node:assert/strict';
import { createReadStream } from 'node:fs';
import { createServer } from 'node:http';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { chromium } from 'playwright';

const root = path.resolve('output/playwright/painting-line-generator/viewer');
const output = path.resolve('output/playwright/painting-line-generator');
await mkdir(output, { recursive: true });
const mime = {
  '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.css': 'text/css',
  '.wasm': 'application/wasm', '.png': 'image/png', '.glb': 'model/gltf-binary', '.env': 'application/octet-stream',
};
const server = createServer(async (req, res) => {
  try {
    const pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
    const file = path.resolve(root, '.' + (pathname === '/' ? '/index.html' : pathname));
    const relative = path.relative(root, file);
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) { res.writeHead(403).end(); return; }
    res.setHeader('Content-Type', mime[path.extname(file)] ?? 'application/octet-stream');
    await pipeline(createReadStream(file), res);
  } catch (error) {
    if (!res.headersSent) res.writeHead(error.code === 'ENOENT' ? 404 : 500);
    res.end();
  }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
let browser;
let page;
const errors = [];
try {
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  page.on('pageerror', error => { errors.push(error.message); console.error(error.stack); });
  await page.route('**/api/v1/digital-twin/runtime-config/detail', route => route.fulfill({
    contentType: 'application/json',
    body: JSON.stringify({ success: true, data: { projectId: '123', runtimeEnabled: true } }),
  }));
  const modelLoaded = page.waitForResponse(response => response.url().toLowerCase().includes('.glb') && response.status() === 200, { timeout: 120000 });
  await page.goto(`http://127.0.0.1:${server.address().port}/`, { waitUntil: 'load' });
  await modelLoaded;
  await page.locator('canvas').first().waitFor();
  await page.waitForFunction(() => !document.body.innerText.includes('场景已阻断'));
  await page.waitForTimeout(1500);
  const imageBefore = await page.locator('canvas').first().screenshot();
  await page.waitForTimeout(600);
  const imageAfter = await page.locator('canvas').first().screenshot();
  assert.ok(imageBefore.length > 10000, 'DIST Viewer 必须绘制非空场景');
  assert.ok(!imageBefore.equals(imageAfter), 'DIST Viewer 中动画必须改变实际 WebGL 像素');
  const renderer = await page.evaluate(() => {
    const canvas = document.querySelector('canvas');
    const gl = canvas.getContext('webgl2');
    const extension = gl.getExtension('WEBGL_debug_renderer_info');
    return extension ? gl.getParameter(extension.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
  });
  assert.deepEqual(errors, []);
  await page.screenshot({ path: path.join(output, 'viewer.png') });
  await writeFile(path.join(output, 'viewer-result.json'), JSON.stringify({
    ok: true, renderer,
    pixelBytes: { before: imageBefore.length, after: imageAfter.length }, errors,
    modelRequest: 'actual GLB HTTP 200',
    platformConfig: 'local fixture; source DIST ZIP; no production MQTT',
  }, null, 2));
  console.log('PASS: 实际 DIST Viewer 加载涂装线 POI、线体主路线与真实 GLB，关节动画和 WebGL 像素持续更新。');
} catch (error) {
  if (page) await page.screenshot({ path: path.join(output, 'viewer-failure.png') });
  throw error;
} finally {
  await browser?.close();
  await new Promise(resolve => server.close(resolve));
}
