/* global window, DataTransfer, DragEvent, location, document */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createServer } from 'vite';
import { chromium } from 'playwright';
import { WebSocketServer } from 'ws';
import mqttPacket from 'mqtt-packet';

const output = path.resolve('output/playwright/painting-line-generator');
await mkdir(output, { recursive: true });
const nativeChainBaseline = process.argv.includes('--native-chain-baseline');
const carrierCountArgument = process.argv.find(argument => argument.startsWith('--cars='));
const carrierCount = carrierCountArgument ? Number(carrierCountArgument.slice('--cars='.length)) : 2;
assert.ok(Number.isInteger(carrierCount) && carrierCount >= 2 && carrierCount <= 100);
const baselineRenderer = nativeChainBaseline ? execFileSync('git', [
  'show', '373a1fcf:src/runtime/babylon/effects/painting-line/PaintingLineCarrierBatchRenderer.ts',
], { encoding: 'utf8' }) : null;
const modelPath = 'Assets/Models/Model-2133117905625784321-涂装物料/ZYF_EQ_TZXC_Optimized_LowPoly_Draco.glb';
const modelBytes = await readFile(path.resolve('SharedResources', modelPath));
const mapPath = 'Assets/Models/Model-2129821371589033986-涂装线线体/ZYF_EQ_TZJFX_optimized.glb';
const mapAbsolutePath = path.resolve('SharedResources', mapPath);
const server = await createServer({
  plugins: baselineRenderer ? [{
    name: 'painting-line-native-chain-baseline',
    enforce: 'pre',
    load(id) {
      if (id.replaceAll('\\', '/').endsWith('/src/runtime/babylon/effects/painting-line/PaintingLineCarrierBatchRenderer.ts')) {
        return baselineRenderer;
      }
    },
  }] : [],
  server: { host: '127.0.0.1', port: 0, strictPort: false, hmr: false },
});
server.middlewares.use('/__painting_line_map_asset__', (_request, response) => {
  response.setHeader('Content-Type', 'model/gltf-binary');
  createReadStream(mapAbsolutePath).pipe(response);
});
const broker = new WebSocketServer({ noServer: true });
server.httpServer.on('upgrade', (request, socket, head) => {
  if (request.url === '/__painting_line_mqtt__') broker.handleUpgrade(request, socket, head, ws => broker.emit('connection', ws, request));
});
broker.on('connection', socket => {
  const parser = mqttPacket.parser();
  let protocolVersion = 4;
  const send = packet => socket.send(mqttPacket.generate(packet, { protocolVersion }));
  socket.on('message', data => parser.parse(data));
  parser.on('error', () => socket.close());
  parser.on('packet', packet => {
    if (packet.cmd === 'connect') {
      protocolVersion = packet.protocolVersion;
      send({ cmd: 'connack', returnCode: 0, reasonCode: 0, sessionPresent: false });
    }
    if (packet.cmd === 'subscribe') send({ cmd: 'suback', messageId: packet.messageId, granted: packet.subscriptions.map(item => item.qos) });
    if (packet.cmd === 'pingreq') send({ cmd: 'pingresp' });
    if (packet.cmd === 'disconnect') socket.close();
  });
});
let browser;
let page;
const errors = [];
const measurements = {};
try {
  await server.listen();
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  page = await browser.newPage({ viewport: { width: 1500, height: 1050 } });
  page.setDefaultTimeout(30000);
  page.on('pageerror', error => { errors.push(error.message); console.error(error.stack); });
  page.on('close', () => console.log('PAGE CLOSED'));
  browser.on('disconnected', () => console.log('BROWSER DISCONNECTED'));
  await page.route('**/__painting_line_asset__', route => route.fulfill({
    contentType: 'model/gltf-binary', body: modelBytes,
  }));
  const html = await server.transformIndexHtml('/__painting_line__', '<!doctype html><html><head><meta charset="utf-8"></head><body><div id="root"></div><script>window.paintingLineModelPath=' + JSON.stringify(modelPath) + ';window.paintingLineMapPath=' + JSON.stringify(mapPath) + '</script><script type="module" src="/tests/fixtures/paintingLineGenerator.harness.tsx"></script></body></html>');
  await page.route('**/__painting_line__', route => route.fulfill({ contentType: 'text/html', body: html }));
  await page.goto(server.resolvedUrls.local[0] + '__painting_line__', { waitUntil: 'commit' });
  await page.getByRole('button', { name: 'POI库', exact: true }).waitFor({ timeout: 180000 });
  await page.getByRole('button', { name: 'POI库', exact: true }).click();
  await page.getByRole('button', { name: '特效库', exact: true }).click();
  assert.equal(await page.getByRole('button', { name: /涂装线产生器/ }).count(), 0);
  await page.getByRole('button', { name: 'POI库', exact: true }).click();
  await page.getByRole('button', { name: /涂装线产生器/ }).click();
  await page.getByRole('heading', { name: '涂装线产生器', exact: true }).waitFor();
  assert.equal(await page.locator('.inspector-panel > .inspector-row > span', { hasText: 'POI名称' }).count(), 1);
  assert.equal(await page.getByRole('heading', { name: 'EFF 特效', exact: true }).count(), 0);
  assert.equal(await page.getByText('特效类型', { exact: true }).count(), 0);
  assert.equal(await page.getByText('启用特效', { exact: true }).count(), 0);
  const clickBinding = page.getByRole('group', { name: '点击事件绑定', exact: true });
  await clickBinding.waitFor();
  await clickBinding.locator('button[title="添加事件"]').click();
  await page.getByLabel('事件 1 作用对象').selectOption('painting-line-stopper');
  assert.equal(await page.getByLabel('事件 1 作用对象').inputValue(), 'painting-line-stopper');
  const slot = page.getByLabel('共享生成模板拖放槽');
  await slot.waitFor();
  const asset = await page.evaluate(() => window.paintingLineHarness.carrierAsset);
  await slot.evaluate((element, modelAsset) => {
    const transfer = new DataTransfer();
    transfer.setData('application/x-babylon-editor-model-asset', JSON.stringify(modelAsset));
    element.dispatchEvent(new DragEvent('drop', { dataTransfer: transfer, bubbles: true, cancelable: true }));
  }, asset);
  await page.waitForFunction(() => window.paintingLineHarness.ready(), null, { timeout: 120000 });
  assert.equal(await page.getByLabel('涂装线被驱动模型').inputValue(), await page.evaluate(() => window.paintingLineHarness.carrierId()));
  assert.equal(await page.getByRole('button', { name: '重新解析轨道', exact: true }).count(), 0);
  assert.equal(await page.getByRole('button', { name: '导出 meta.json', exact: true }).count(), 0);
  await page.getByLabel('模拟速度 (m/s)').fill('0');

  async function startPreview() {
    const result = await page.evaluate(() => {
      const store = window.paintingLineHarness.store;
      store.getState().updateMqttConfig({
        ...store.getState().scene.mqttConfig,
        enabled: true,
        address: 'ws://' + location.host + '/__painting_line_mqtt__',
        ip: '',
        simulatorEnabled: false,
      });
      return store.getState().startRuntimePreview();
    });
    assert.equal(result.ok, true, JSON.stringify(result));
    await page.waitForFunction(() => window.paintingLineHarness.store.getState().runtimeMode === 'preview');
    await page.waitForTimeout(400);
  }
  async function stopPreview() {
    await page.evaluate(() => window.paintingLineHarness.store.getState().stopRuntimePreview());
    await page.waitForFunction(() => window.paintingLineHarness.store.getState().runtimeMode === 'edit');
    await page.evaluate(() => { window.paintingLineHarness.selectGenerator(); window.paintingLineHarness.camera(); });
  }
  async function verifyRoute(kind, initialDistance) {
    await page.getByLabel('涂装线内置路线').selectOption(kind);
    await page.getByLabel('初始行程 (m)').fill(String(initialDistance));
    await startPreview();
    await page.evaluate(() => window.paintingLineHarness.camera());
    await page.waitForTimeout(150);
    const routeError = await page.evaluate(() => window.paintingLineHarness.routeError());
    assert.ok(routeError.every(error => error < 0.001), `${kind} 轮轨误差：${JSON.stringify(routeError)}`);
    const parents = await page.evaluate(() => window.paintingLineHarness.parents());
    assert.deepEqual(parents, ['Rail_01_R', await page.evaluate(() => window.paintingLineHarness.carrierId() + '_modelRoot_paintingLineBaseCenter'), await page.evaluate(() => window.paintingLineHarness.carrierId() + '_modelRoot_paintingLineBaseCenter')]);
    await page.screenshot({ path: path.join(output, `${kind}.png`) });
    measurements[kind] = { routeError, parents };
    await stopPreview();
    await page.waitForFunction(() => window.paintingLineHarness.parents()[0] === 'ZYF_EQ_TZXC');
    assert.deepEqual(await page.evaluate(() => window.paintingLineHarness.parents()), ['ZYF_EQ_TZXC', 'ZYF_EQ_TZXC', 'ZYF_EQ_TZXC']);
  }

  await verifyRoute('straight', 0);
  const saved = await page.evaluate(() => window.paintingLineHarness.save());
  const savedDocument = JSON.parse(saved);
  const savedGenerators = Object.values(savedDocument.scene.entities).filter(entity => entity.components.paintingLineGenerator);
  assert.equal(savedGenerators.length, 1);
  assert.equal(savedGenerators[0].components.poiEffect, undefined);
  await writeFile(path.join(output, 'scene.scene.json'), saved, 'utf8');
  await page.evaluate(content => window.paintingLineHarness.reopen(content), saved);
  await page.waitForFunction(() => window.paintingLineHarness.ready(), null, { timeout: 120000 });
  await page.evaluate(() => { window.paintingLineHarness.selectGenerator(); window.paintingLineHarness.camera(); });
  assert.equal(await page.getByLabel('涂装线内置路线').inputValue(), 'straight');
  assert.equal(await page.getByLabel('模拟速度 (m/s)').inputValue(), '0');
  assert.equal(await page.getByLabel('事件 1 作用对象').inputValue(), 'painting-line-stopper');
  await verifyRoute('s-curve', 3.8);
  await verifyRoute('oval', 6);

  const overlayMapId = await page.evaluate(() => {
    const harness = window.paintingLineHarness;
    harness.store.getState().importModelAsset({
      ...harness.carrierAsset,
      id: 'painting-line-overlay-map',
      displayName: '涂装线覆盖层测试线体',
      metaExtensions: { paintingLineMap: harness.mapAsset.metaExtensions.paintingLineMap },
    }, { x: 0, y: 0, z: 0 });
    return harness.store.getState().scene.selectedEntityId;
  });
  await page.waitForFunction(id => window.paintingLineHarness.scene()?.getTransformNodeByName(`${id}_modelRoot`)
    ?.getChildMeshes().some(mesh => mesh.getTotalVertices() > 0), overlayMapId, { timeout: 120000 });
  await page.getByRole('button', { name: '重新解析轨道', exact: true }).click();
  await page.getByText('GLB 哈希与当前声明一致，无需写入。', { exact: true }).waitFor();
  await page.getByRole('button', { name: '导出 meta.json', exact: true }).click();
  await page.getByText('已导出完整模型包元数据：C:/fixture/exported-meta.json', { exact: true }).waitFor();
  const mapActions = await page.evaluate(() => window.paintingLineApiCalls);
  assert.deepEqual(mapActions.map(call => call.type), ['parse', 'export']);
  assert.equal(mapActions[0].request.route.start, 'DC3');
  assert.equal(mapActions[1].request.expectedSourceGlbSha256,
    await page.evaluate(() => window.paintingLineHarness.mapAsset.metaExtensions.paintingLineMap.sourceGlbSha256));
  await page.evaluate(id => {
    const harness = window.paintingLineHarness;
    harness.selectGenerator();
    const config = harness.currentConfig();
    harness.store.getState().updateSelectedPaintingLineGenerator({
      ...config,
      route: { ...config.route, kind: 'model', mapEntityId: id, trackId: 'main' },
    }, '绑定覆盖层测试线体');
  }, overlayMapId);
  assert.equal(await page.getByRole('button', { name: '重新解析轨道', exact: true }).count(), 0);
  assert.equal(await page.getByRole('button', { name: '导出 meta.json', exact: true }).count(), 0);
  await page.evaluate(id => window.paintingLineHarness.store.getState().selectEntity(id), overlayMapId);
  await page.evaluate(id => window.paintingLineHarness.createSourceTrackFixture(id, 'ST126_ST172'), overlayMapId);
  await page.waitForFunction(id => window.paintingLineHarness.scene()
    ?.getMeshByName(`${id}_ST17_paintingLineDevice`)?.isEnabled(), overlayMapId);
  await page.getByLabel('线体ST/DC设备').selectOption('ST17');
  await page.waitForFunction(id => window.paintingLineHarness.scene()
    ?.getMeshByName(`${id}_ST17_paintingLineDevice`)?.scaling.x > 1, overlayMapId);
  const stopperPanel = page.locator('.telemetry-runtime-diagnostics').filter({ hasText: '停止器 MQTT' });
  await stopperPanel.getByText('停止器 MQTT', { exact: true }).waitFor();
  await stopperPanel.getByText(/等待 stopper_tz \/ ST17/).waitFor();
  await page.evaluate(() => window.paintingLineHarness.publishStopper('ST17', ['SKID-1001', 'SKID-1002'], 1));
  await stopperPanel.getByText('排队小车（队首 → 队尾）：SKID-1001 → SKID-1002', { exact: true }).waitFor();
  assert.equal(await stopperPanel.getByText('topic：dt/factory/logistics/stopper_tz/ST17/twindatadriven/joint', { exact: true }).count(), 1);
  await page.evaluate(() => window.paintingLineHarness.publishStopper('ST17', ['SKID-1002'], 2));
  await stopperPanel.getByText('排队小车（队首 → 队尾）：SKID-1002', { exact: true }).waitFor();
  const stopperFields = await stopperPanel.locator('.telemetry-runtime-fields').textContent();
  assert.ok(stopperFields?.includes('SKID-1002'));
  assert.equal(stopperFields?.includes('SKID-1001'), false);
  measurements.stopperMqtt = {
    topic: 'dt/factory/logistics/stopper_tz/ST17/twindatadriven/joint',
    occupiedSkidNos: ['SKID-1002'], sidebar: true,
  };
  await page.screenshot({ path: path.join(output, 'stopper-mqtt-inspector.png') });
  await page.evaluate(id => {
    window.paintingLineHarness.scene().getTransformNodeByName(`${id}_modelRoot`).rotation.y = Math.PI / 2;
  }, overlayMapId);
  if (process.argv.includes('--carrier-only')) {
  const skidNos = Array.from({ length: carrierCount }, (_, index) => `SKID-${1001 + index}`);
  await page.evaluate(skids => window.paintingLineHarness.publishStopper('ST17', skids, 3), skidNos);
  await page.evaluate(() => {
    const harness = window.paintingLineHarness;
    harness.selectGenerator();
    const config = harness.currentConfig();
    harness.store.getState().updateSelectedPaintingLineGenerator({
      ...config,
      drive: { ...config.drive, mode: 'stopper' },
    }, '测试停止器动态小车');
  });
  await startPreview();
  await page.evaluate(skids => window.paintingLineHarness.publishStopper('ST17', skids, 4), skidNos);
  await page.waitForFunction(() => {
    const generatorId = window.paintingLineHarness.generatorId();
    return window.paintingLineHarness.scene()?.meshes.some(mesh => mesh.metadata?.paintingLineStopperBatch
      && mesh.metadata.generatedUnitInstances?.some(item => item.paintingLineStopperId === 'ST17')
      && mesh.isEnabled()
      && mesh.name.startsWith(generatorId));
  });
  await page.waitForFunction(count => {
    const roots = window.paintingLineHarness.scene()?.transformNodes
      .filter(node => node.name.endsWith('_carrierRoot')) ?? [];
    return roots.length === count && roots.every(root => root.getDescendants(false)
      .filter(node => node.name.includes('Link_')).length === 68);
  }, carrierCount, { timeout: 120000 });
  await page.evaluate(() => {
    const harness = window.paintingLineHarness;
    harness.selectGenerator();
    harness.scene()?.getTransformNodeByName(`${harness.carrierId()}_modelRoot`)?.setEnabled(false);
  });
  await page.waitForTimeout(200);
  await page.evaluate(() => {
    const scene = window.paintingLineHarness.scene();
    const roots = scene?.transformNodes.filter(node => node.name.endsWith('_carrierRoot')) ?? [];
    if (!roots.length || !scene.activeCamera) return;
    const centers = roots.map(root => {
      const center = root.getDescendants(false).find(node => node.name.endsWith('_paintingLineBaseCenter')) ?? root;
      center.computeWorldMatrix(true);
      return center.getWorldMatrix().getTranslation();
    });
    const min = centers[0].clone();
    const max = centers[0].clone();
    for (const center of centers.slice(1)) {
      min.minimizeInPlace(center);
      max.maximizeInPlace(center);
    }
    scene.activeCamera.setTarget(min.add(max).scale(0.5));
    scene.activeCamera.radius = Math.max(6, min.subtract(max).length() * 0.8);
  });
  await page.waitForFunction(({ nativeBaseline, count }) => {
    const scene = window.paintingLineHarness.scene();
    const roots = scene?.transformNodes.filter(node => node.name.endsWith('_carrierRoot')) ?? [];
    const batches = scene?.meshes.filter(mesh => mesh.metadata?.paintingLineCarrierBatch) ?? [];
    const batchReady = nativeBaseline
      ? batches.length === 54
      : batches.length > 0 && batches.length <= 55
        && batches.filter(mesh => mesh.name.includes('_Link_'))
          .every(mesh => mesh.material?.backFaceCulling === false)
        && batches.filter(mesh => mesh.name.includes('_Link_'))
          .reduce((sum, mesh) => sum + mesh.thinInstanceCount, 0) === count * 68;
    return batchReady && roots.every(root => {
      const meshes = root.getChildMeshes(false).filter(mesh => mesh.getTotalVertices() > 0);
      return nativeBaseline
        ? meshes.filter(mesh => mesh.name.includes('Link_'))
          .every(mesh => mesh.isEnabled() && mesh.layerMask !== 0 && mesh.isPickable)
        : meshes.every(mesh => !mesh.isEnabled() && mesh.layerMask === 0 && !mesh.isPickable
          && !scene.meshes.includes(mesh));
    });
  }, { nativeBaseline: nativeChainBaseline, count: carrierCount });
  measurements.carrierChains = await page.evaluate(() => {
    const scene = window.paintingLineHarness.scene();
    const roots = scene?.transformNodes.filter(node => node.name.endsWith('_carrierRoot')) ?? [];
    const batches = scene?.meshes.filter(mesh => mesh.metadata?.paintingLineCarrierBatch) ?? [];
    const chains = roots.flatMap(root => root.getChildMeshes(false).filter(mesh => mesh.name.includes('Link_')));
    const linkBatches = batches.filter(mesh => mesh.name.includes('_Link_'));
    return {
      batchCount: batches.length,
      sourceLinkCount: chains.length,
      sourceLinksSuppressed: chains.every(mesh => !mesh.isEnabled() && mesh.layerMask === 0 && !mesh.isPickable),
      nativeLinkCount: chains.filter(mesh => mesh.isEnabled() && mesh.layerMask !== 0 && mesh.isPickable).length,
      linkBatchCount: linkBatches.length,
      batchedLinkInstances: linkBatches.reduce((sum, mesh) => sum + mesh.thinInstanceCount, 0),
      batchChildren: batches.reduce((sum, mesh) => sum + mesh.getChildMeshes(false).length, 0),
    };
  });
  if (nativeChainBaseline) assert.equal(measurements.carrierChains.batchCount, 54);
  else assert.ok(measurements.carrierChains.batchCount > 0 && measurements.carrierChains.batchCount <= 55);
  assert.deepEqual({ ...measurements.carrierChains, batchCount: 0 }, {
    batchCount: 0,
    sourceLinkCount: carrierCount * 68,
    sourceLinksSuppressed: !nativeChainBaseline,
    nativeLinkCount: nativeChainBaseline ? carrierCount * 68 : 0,
    linkBatchCount: nativeChainBaseline ? 0 : 2,
    batchedLinkInstances: nativeChainBaseline ? 0 : carrierCount * 68,
    batchChildren: 0,
  });
  await page.waitForTimeout(1000);
  await page.screenshot({ path: path.join(output, nativeChainBaseline
    ? 'runtime-carrier-chain-native.png'
    : 'runtime-carrier-chain.png') });
  if (carrierCountArgument) {
    measurements.performance = await page.evaluate(() => new Promise(resolve => {
      const scene = window.paintingLineHarness.scene();
      const engine = scene.getEngine();
      const startedAt = performance.now();
      let frameCount = 0;
      const observer = scene.onAfterRenderObservable.add(() => { frameCount += 1; });
      setTimeout(() => {
        scene.onAfterRenderObservable.remove(observer);
        const elapsedMs = performance.now() - startedAt;
        resolve({
          frameCount,
          elapsedMs,
          effectiveFps: frameCount * 1000 / elapsedMs,
          engineFps: engine.getFps(),
          drawCalls: engine._drawCalls?.current ?? null,
          activeMeshes: scene.getActiveMeshes().length,
          renderer: engine.getGlInfo(),
        });
      }, 10000);
    }));
    console.log('carrier performance', nativeChainBaseline ? 'baseline' : 'optimized', measurements.performance);
  }
  await page.evaluate(() => {
    const harness = window.paintingLineHarness;
    harness.scene()?.getTransformNodeByName(`${harness.carrierId()}_modelRoot`)?.setEnabled(true);
  });
  assert.deepEqual(errors, []);
  await writeFile(path.join(output, nativeChainBaseline ? 'carrier-baseline-result.json' : 'carrier-result.json'), JSON.stringify({
    ok: true, carrierCount, nativeChainBaseline, carrierChains: measurements.carrierChains,
    performance: measurements.performance ?? null, errors,
  }, null, 2));
  await page.evaluate(() => window.paintingLineHarness.dispose());
  console.log(`PASS: ${carrierCount} 辆动态涂装线小车，${nativeChainBaseline ? '原生链节基线' : '镜像链节全部合批'}。`);
  } else {
  await startPreview();
  await page.waitForFunction(() => {
    const generatorId = window.paintingLineHarness.generatorId();
    return window.paintingLineHarness.scene()?.meshes.some(mesh => mesh.metadata?.paintingLineStopperBatch
      && mesh.metadata.generatedUnitInstances?.some(item => item.paintingLineStopperId === 'ST17')
      && mesh.isEnabled()
      && mesh.name.startsWith(generatorId));
  });
  await page.evaluate(() => {
    const harness = window.paintingLineHarness;
    const scene = harness.scene();
    const marker = scene?.meshes.find(mesh => mesh.metadata?.paintingLineStopperBatch
      && mesh.metadata.generatedUnitInstances?.some(item => item.paintingLineStopperId === 'ST17')
      && mesh.name.endsWith('Markers'));
    const index = marker?.metadata?.generatedUnitInstances?.findIndex(item => item.paintingLineStopperId === 'ST17') ?? -1;
    const matrix = marker && index >= 0
      ? marker.thinInstanceGetWorldMatrices()[index].multiply(marker.getWorldMatrix()) : null;
    const camera = scene?.activeCamera;
    if (matrix && camera) {
      camera.setTarget(matrix.getTranslation());
      camera.radius = 8;
    }
  });
  await page.waitForTimeout(200);
  await page.evaluate(() => window.paintingLineHarness.publishStopper('ST17', ['SKID-1002'], 3));
  const stopperPoint = await page.evaluate(id => window.paintingLineHarness.stopperScreenPoint(id, 'ST17'), overlayMapId);
  await page.mouse.click(stopperPoint.x, stopperPoint.y);
  await page.waitForFunction(id => {
    const state = window.paintingLineHarness.store.getState();
    return state.scene.selectedEntityId === id && state.selectedPaintingLineDeviceId === 'ST17';
  }, overlayMapId);
  await stopperPanel.getByText('排队小车（队首 → 队尾）：SKID-1002', { exact: true }).waitFor();
  measurements.runtimeStopperClick = await page.evaluate(() => {
    const harness = window.paintingLineHarness;
    const batches = harness.scene()?.meshes.filter(mesh => mesh.metadata?.paintingLineStopperBatch) ?? [];
    const findInstance = suffix => {
      const mesh = batches.find(candidate => candidate.name.endsWith(suffix)
        && candidate.metadata.generatedUnitInstances.some(item => item.paintingLineStopperId === 'ST17'));
      const index = mesh?.metadata.generatedUnitInstances.findIndex(item => item.paintingLineStopperId === 'ST17') ?? -1;
      return { mesh, index };
    };
    const marker = findInstance('Markers');
    const label = findInstance('Labels_0');
    const pick = findInstance('Picks');
    const editorLabel = harness.scene()?.getMeshByName(
      `${harness.mapId()}_ST17_paintingLineDeviceLabel`,
    );
    const labelVertices = label.mesh?.getVerticesData('position');
    const labelPosition = labelVertices && label.index >= 0
      ? [0, 1, 2].map(axis => [0, 1, 2, 3].reduce((sum, vertex) => (
        sum + labelVertices[(label.index * 4 + vertex) * 3 + axis]
      ), 0) / 4)
      : null;
    return {
      assetCode: marker.mesh?.metadata?.generatedUnitInstances[marker.index]?.sourceAssetCode,
      deviceId: marker.mesh?.metadata?.generatedUnitInstances[marker.index]?.paintingLineStopperId,
      renderingGroupId: marker.mesh?.renderingGroupId,
      sidebar: harness.store.getState().selectedPaintingLineDeviceId,
      positionError: labelPosition && editorLabel
        ? Math.hypot(...labelPosition.map((value, index) => value - editorLabel.absolutePosition.asArray()[index]))
        : -1,
      labelParent: label.mesh?.parent?.name ?? null,
      labelInstances: label.mesh?.metadata?.generatedUnitInstances?.length,
      labelMaterial: label.mesh?.material?.getClassName(),
      pickDisableDepthWrite: pick.mesh?.material?.disableDepthWrite,
    };
  });
  assert.equal(measurements.runtimeStopperClick.assetCode, 'ST17');
  assert.equal(measurements.runtimeStopperClick.deviceId, 'ST17');
  assert.equal(measurements.runtimeStopperClick.renderingGroupId, 0);
  assert.equal(measurements.runtimeStopperClick.sidebar, 'ST17');
  assert.ok(measurements.runtimeStopperClick.positionError >= 0
    && measurements.runtimeStopperClick.positionError < 0.0001);
  assert.equal(measurements.runtimeStopperClick.labelParent, null);
  assert.equal(measurements.runtimeStopperClick.labelInstances, 198);
  assert.equal(measurements.runtimeStopperClick.labelMaterial, 'StandardMaterial');
  assert.equal(measurements.runtimeStopperClick.pickDisableDepthWrite, true);
  await page.screenshot({ path: path.join(output, 'runtime-stopper-click.png') });
  await stopPreview();
  await page.evaluate(id => {
    const store = window.paintingLineHarness.store.getState();
    store.selectEntity(id);
    store.selectPaintingLineDevice('ST17');
  }, overlayMapId);
  const beforeLabelRotation = await page.evaluate(id => {
    const scene = window.paintingLineHarness.scene();
    const root = scene?.getTransformNodeByName(`${id}_modelRoot`);
    const pin = scene?.getMeshByName(`${id}_ST17_paintingLineDevice`);
    const label = scene?.getMeshByName(`${id}_ST17_paintingLineDeviceLabel`);
    const before = { pin: pin?.absolutePosition.asArray(), label: label?.absolutePosition.asArray(), rotationY: root?.rotation.y };
    root.rotation.y += Math.PI / 2;
    return before;
  }, overlayMapId);
  await page.waitForFunction(id => {
    const scene = window.paintingLineHarness.scene();
    const root = scene?.getTransformNodeByName(`${id}_modelRoot`);
    const pin = scene?.getMeshByName(`${id}_ST17_paintingLineDevice`);
    const label = scene?.getMeshByName(`${id}_ST17_paintingLineDeviceLabel`);
    if (!root || !pin || !label) return false;
    root.computeWorldMatrix(true);
    const matrix = root.getWorldMatrix().m;
    const x = pin.position.x, y = pin.position.y + 0.5, z = pin.position.z;
    const expected = [
      matrix[0] * x + matrix[4] * y + matrix[8] * z + matrix[12],
      matrix[1] * x + matrix[5] * y + matrix[9] * z + matrix[13],
      matrix[2] * x + matrix[6] * y + matrix[10] * z + matrix[14],
    ];
    return Math.hypot(...label.absolutePosition.asArray().map((value, index) => value - expected[index])) < 0.001;
  }, overlayMapId);
  const afterLabelRotation = await page.evaluate(id => {
    const scene = window.paintingLineHarness.scene();
    return {
      pin: scene?.getMeshByName(`${id}_ST17_paintingLineDevice`)?.absolutePosition.asArray(),
      label: scene?.getMeshByName(`${id}_ST17_paintingLineDeviceLabel`)?.absolutePosition.asArray(),
    };
  }, overlayMapId);
  assert.notDeepEqual(afterLabelRotation.pin, beforeLabelRotation.pin);
  assert.notDeepEqual(afterLabelRotation.label, beforeLabelRotation.label);
  await page.evaluate(({ id, rotationY }) => {
    window.paintingLineHarness.scene().getTransformNodeByName(`${id}_modelRoot`).rotation.y = rotationY;
  }, { id: overlayMapId, rotationY: beforeLabelRotation.rotationY });
  await page.getByLabel('持久显示 ST/DC 控制点（取消选中后保留）').check();
  await page.getByLabel('持久显示 ST/DC 控制点（取消选中后保留）').uncheck();
  await page.waitForFunction(id => !window.paintingLineHarness.scene()
    ?.getMeshByName(`${id}_ST17_paintingLineDevice`), overlayMapId);
  await page.getByLabel('持久显示 ST/DC 控制点（取消选中后保留）').check();
  await page.getByLabel(/显示高亮路径线段/).check();
  await page.waitForFunction(id => {
    const scene = window.paintingLineHarness.scene();
    return scene?.meshes.filter(mesh => typeof mesh.metadata?.paintingLineSegmentId === 'string').length === 257
      && scene.getMeshByName(`${id}_ST17_paintingLineDevice`)?.isEnabled();
  }, overlayMapId);
  await page.evaluate(() => window.paintingLineHarness.selectGenerator());
  await page.waitForFunction(id => {
    const scene = window.paintingLineHarness.scene();
    return scene?.meshes.filter(mesh => typeof mesh.metadata?.paintingLineSegmentId === 'string' && mesh.isEnabled()).length === 257
      && scene.getMeshByName(`${id}_ST17_paintingLineDevice`)?.isEnabled();
  }, overlayMapId);
  measurements.overlays = await page.evaluate(id => ({
    persistentDevicesAfterDeselect: Boolean(window.paintingLineHarness.scene()
      ?.getMeshByName(`${id}_ST17_paintingLineDevice`)?.isEnabled()),
    highlightedPathsAfterDeselect: window.paintingLineHarness.scene()
      ?.meshes.filter(mesh => typeof mesh.metadata?.paintingLineSegmentId === 'string' && mesh.isEnabled()).length,
  }), overlayMapId);
  await page.screenshot({ path: path.join(output, 'overlays.png') });
  await page.evaluate(id => {
    const scene = window.paintingLineHarness.scene();
    const center = scene?.getMeshByName('ST126_ST172')?.getBoundingInfo().boundingBox.centerWorld;
    const camera = scene?.activeCamera;
    if (center && camera) {
      camera.setTarget(center);
      camera.radius = 15;
    }
  }, overlayMapId);
  const segmentPoint = await page.evaluate(id => window.paintingLineHarness.segmentScreenPoint(id, 'ST126_ST172'), overlayMapId);
  await page.mouse.click(segmentPoint.x, segmentPoint.y);
  try {
    await page.waitForFunction(id => {
      const state = window.paintingLineHarness.store.getState();
      const scene = window.paintingLineHarness.scene();
      const path = scene?.getMeshByName(`${id}_ST126_ST172_paintingLinePath`);
      const sourceHighlight = scene?.effectLayers.find(layer => layer.name === `${id}_paintingLineSourceSelection`);
      const label = scene?.getMeshByName(`${id}_ST17_paintingLineDeviceLabel`);
      return state.scene.selectedEntityId === id
        && state.selectedPaintingLineDeviceId === 'segment:ST126_ST172'
        && path?.material?.emissiveColor?.r === 1
        && path.material.emissiveColor.g > 0.94
        && path.material.emissiveColor.b === 0
        && path.renderingGroupId === 0
        && label?.renderingGroupId === 0
        && sourceHighlight?.shouldRender();
    }, overlayMapId);
  } catch (error) {
    console.log('segment selection debug', await page.evaluate(() => ({
      state: {
        selectedEntityId: window.paintingLineHarness.store.getState().scene.selectedEntityId,
        selectedPaintingLineDeviceId: window.paintingLineHarness.store.getState().selectedPaintingLineDeviceId,
      },
      camera: window.paintingLineHarness.scene()?.activeCamera?.target?.asArray?.(),
    })));
    await page.screenshot({ path: path.join(output, 'segment-selection-error.png') });
    throw error;
  }
  assert.equal(await page.getByLabel('线体路径线段').inputValue(), 'ST126_ST172');
  assert.equal(await page.getByText('业务方向：ST126 → ST172', { exact: true }).count(), 1);
  measurements.segmentSelection = await page.evaluate(id => ({
    sourceNode: window.paintingLineHarness.scene()?.getMeshByName('ST126_ST172')?.parent?.name,
    sourceNodePickable: window.paintingLineHarness.scene()?.getMeshByName('ST126_ST172')?.isPickable,
    segmentId: 'ST126_ST172', highlight: 'yellow', sidebar: true,
    generatedPathPickable: window.paintingLineHarness.scene()
      ?.getMeshByName(`${id}_ST126_ST172_paintingLinePath`)?.isPickable,
    pathRenderingGroup: window.paintingLineHarness.scene()
      ?.getMeshByName(`${id}_ST126_ST172_paintingLinePath`)?.renderingGroupId,
    labelRenderingGroup: window.paintingLineHarness.scene()
      ?.getMeshByName(`${id}_ST17_paintingLineDeviceLabel`)?.renderingGroupId,
    sourceHighlight: window.paintingLineHarness.scene()?.effectLayers
      .find(layer => layer.name === `${id}_paintingLineSourceSelection`)?.shouldRender(),
  }), overlayMapId);
  await page.screenshot({ path: path.join(output, 'segment-selection.png') });
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press('f');
  await page.waitForFunction(() => {
    const scene = window.paintingLineHarness.scene();
    const center = scene?.getMeshByName('ST126_ST172')?.getBoundingInfo().boundingBox.centerWorld;
    const target = scene?.activeCamera?.target;
    return center && target && Math.hypot(target.x - center.x, target.y - center.y, target.z - center.z) < 0.01;
  });
  measurements.segmentFocus = await page.evaluate(() => window.paintingLineHarness.scene()?.activeCamera?.target.asArray());
  await page.getByLabel('线体ST/DC设备').selectOption('ST17');
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press('f');
  await page.waitForFunction(id => {
    const scene = window.paintingLineHarness.scene();
    const center = scene?.getMeshByName(`${id}_ST17_paintingLineDevice`)?.getBoundingInfo().boundingBox.centerWorld;
    const target = scene?.activeCamera?.target;
    return center && target && Math.hypot(target.x - center.x, target.y - (center.y - 0.7), target.z - center.z) < 0.01;
  }, overlayMapId);
  measurements.deviceFocus = await page.evaluate(() => window.paintingLineHarness.scene()?.activeCamera?.target.asArray());
  await page.evaluate(id => window.paintingLineHarness.store.getState().selectEntity(id), overlayMapId);
  await page.getByLabel('持久显示 ST/DC 控制点（取消选中后保留）').uncheck();
  await page.getByLabel(/显示高亮路径线段/).uncheck();
  await page.evaluate(() => window.paintingLineHarness.selectGenerator());
  await page.waitForFunction(id => {
    const scene = window.paintingLineHarness.scene();
    return scene?.meshes.every(mesh => typeof mesh.metadata?.paintingLineSegmentId !== 'string')
      && !scene.getMeshByName(`${id}_ST17_paintingLineDevice`);
  }, overlayMapId);
  console.log('STAGE overlays verified');

  if (!process.argv.includes('--overlays-only')) {
  console.log('STAGE import map');
  const mapEntityId = await page.evaluate(() => window.paintingLineHarness.importMap());
  await page.waitForFunction(() => window.paintingLineHarness.mapReady(), null, { timeout: 180000 });
  console.log('STAGE map ready');
  await page.getByLabel('涂装线内置路线').selectOption(`model:${mapEntityId}`);
  console.log('STAGE map selected');
  assert.equal(await page.getByLabel('涂装线模型主路线').inputValue(), 'main');
  assert.equal(await page.getByText(/来源节点：EQ_04_CarryTrack/).count(), 1);
  await page.getByLabel('初始行程 (m)').fill('50');
  await startPreview();
  console.log('STAGE map preview');
  await page.evaluate(() => window.paintingLineHarness.camera());
  await page.waitForTimeout(200);
  const modelRouteError = await page.evaluate(() => window.paintingLineHarness.routeError());
  assert.ok(modelRouteError.every(error => error < 0.001), `线体主路线轮轨误差：${JSON.stringify(modelRouteError)}`);
  await page.screenshot({ path: path.join(output, 'model-line.png') });
  measurements.model = { routeError: modelRouteError, mapEntityId, trackId: 'main' };
  await stopPreview();

  await page.getByLabel('模拟速度 (m/s)').fill('0.6');
  const mqttBeforeSimulation = await page.evaluate(() => window.paintingLineHarness.store.getState().scene.mqttConfig);
  await page.getByRole('button', { name: '模拟运行', exact: true }).click();
  assert.equal(await page.evaluate(() => window.paintingLineHarness.store.getState().runtimeMode), 'edit');
  const before = await page.evaluate(() => window.paintingLineHarness.wheelCenters());
  const imageBefore = await page.locator('canvas').first().screenshot();
  await page.waitForTimeout(500);
  const after = await page.evaluate(() => window.paintingLineHarness.wheelCenters());
  const imageAfter = await page.locator('canvas').first().screenshot();
  assert.notDeepEqual(after, before, '编辑态模拟必须改变真实模型节点位置');
  assert.ok(!imageBefore.equals(imageAfter), '编辑态模拟必须改变实际 WebGL 像素');
  await page.getByRole('button', { name: '停止模拟', exact: true }).click();
  await page.waitForFunction(() => window.paintingLineHarness.parents()[0] === 'ZYF_EQ_TZXC');
  assert.deepEqual(await page.evaluate(() => window.paintingLineHarness.store.getState().scene.mqttConfig), mqttBeforeSimulation);
  await writeFile(path.join(output, 'viewer.scene.json'), await page.evaluate(() => window.paintingLineHarness.save()), 'utf8');
  assert.deepEqual(errors, []);
  const renderer = await page.evaluate(() => window.paintingLineHarness.renderer());
  await writeFile(path.join(output, 'result.json'), JSON.stringify({
    ok: true, renderer, measurements, before, after,
    pixelBytes: { before: imageBefore.length, after: imageAfter.length }, errors,
    simulation: 'edit-mode button; model movement and stop recovery; scene MQTT config unchanged',
    mqtt: 'local handshake-only fixture; no device telemetry',
  }, null, 2));
  await page.evaluate(() => window.paintingLineHarness.dispose());
  console.log('PASS: 涂装线 POI 拖放、真实 GLB、三路线轮轨约束、保存重开、退出恢复和 WebGL 动画。');
  } else {
    assert.deepEqual(errors, []);
    const renderer = await page.evaluate(() => window.paintingLineHarness.renderer());
    await writeFile(path.join(output, 'overlays-result.json'), JSON.stringify({
      ok: true, renderer, overlays: measurements.overlays, segmentSelection: measurements.segmentSelection,
      runtimeStopperClick: measurements.runtimeStopperClick,
      segmentFocus: measurements.segmentFocus, deviceFocus: measurements.deviceFocus, errors,
    }, null, 2));
    await page.evaluate(() => window.paintingLineHarness.dispose());
    console.log('PASS: 涂装线控制点持久显示、257 段路径、线段点击高亮与右侧属性联动。');
  }
  }
} catch (error) {
  if (page) await page.screenshot({ path: path.join(output, 'failure.png') });
  throw error;
} finally {
  await browser?.close();
  for (const socket of broker.clients) socket.terminate();
  await new Promise(resolve => broker.close(resolve));
  await server.close();
}
