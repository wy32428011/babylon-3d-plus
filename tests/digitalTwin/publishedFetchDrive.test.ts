import assert from 'node:assert/strict';
import test from 'node:test';

import type { FetchConfig } from '../../src/editor/model/SceneDocument.ts';
import type { DigitalTwinProjectRuntimeConfig } from '../../src/player/runtimeConfig.ts';
import {
  resolvePublishedFetchConfig,
  startPublishedFetchDrive,
} from '../../src/player/publishedFetchDrive.ts';

const PUBLISHED_FETCH_CONFIG: FetchConfig = {
  url: 'https://published.example.test/inventory',
  apiKey: 'editor-only-api-key',
  method: 'GET',
  syncIntervalSeconds: 30,
};

function createRuntimeConfig(apiBaseUrl: string | null): DigitalTwinProjectRuntimeConfig {
  return {
    projectId: '2054201280000000001',
    mqttBrokerUrl: null,
    apiBaseUrl,
    runtimeEnabled: true,
    config: {},
  };
}

test('发布 Viewer 在中台未配置地址时保留包内 Fetch 地址，但不下发编辑器 API Key', () => {
  assert.deepEqual(
    resolvePublishedFetchConfig(PUBLISHED_FETCH_CONFIG, createRuntimeConfig(null)),
    { url: 'https://published.example.test/inventory', apiKey: '', method: 'GET', syncIntervalSeconds: 30 },
  );
});

test('发布 Viewer 缺少中台运行配置时也不向浏览器传递编辑器 API Key', () => {
  assert.deepEqual(
    resolvePublishedFetchConfig(PUBLISHED_FETCH_CONFIG, null),
    { url: 'https://published.example.test/inventory', apiKey: '', method: 'GET', syncIntervalSeconds: 30 },
  );
});

test('发布 Viewer 使用数据中台实时 Fetch 地址覆盖包内默认地址', () => {
  assert.deepEqual(
    resolvePublishedFetchConfig(PUBLISHED_FETCH_CONFIG, createRuntimeConfig('https://platform.example.test/current-inventory')),
    { url: 'https://platform.example.test/current-inventory', apiKey: '', method: 'GET', syncIntervalSeconds: 30 },
  );
});

test('发布 Viewer 用中台地址覆盖时仍保留包内定时同步间隔', () => {
  const resolved = resolvePublishedFetchConfig(
    PUBLISHED_FETCH_CONFIG,
    createRuntimeConfig('https://platform.example.test/current-inventory'),
  );

  assert.equal(resolved.syncIntervalSeconds, 30);
});

test('发布 Viewer 启动运行态后触发有效的 Fetch 数据驱动', async () => {
  const calls: FetchConfig[] = [];
  const runtime = {
    handleFetchDriveEvent: async (config: FetchConfig) => {
      calls.push(config);
    },
  };
  const effectiveConfig = resolvePublishedFetchConfig(
    PUBLISHED_FETCH_CONFIG,
    createRuntimeConfig('https://platform.example.test/current-inventory'),
  );

  await startPublishedFetchDrive(runtime, effectiveConfig);

  assert.deepEqual(calls, [effectiveConfig]);
});

test('发布 Viewer 在自身生命周期已取消时不再启动 Fetch 请求', async () => {
  const controller = new AbortController();
  let callCount = 0;
  const runtime = {
    handleFetchDriveEvent: async (_config: FetchConfig) => {
      callCount += 1;
    },
  };

  await startPublishedFetchDrive(runtime, PUBLISHED_FETCH_CONFIG);
  assert.equal(callCount, 1);

  controller.abort();
  await startPublishedFetchDrive(runtime, PUBLISHED_FETCH_CONFIG, controller.signal);
  assert.equal(callCount, 1);
});

test('发布 Viewer 将中台或包内的同源相对 Fetch 地址按当前页面 origin 解析并保留查询参数', () => {
  const fromRuntimeHttp = resolvePublishedFetchConfig(
    PUBLISHED_FETCH_CONFIG,
    createRuntimeConfig('/api/v1/dataflow/open/inventory/parent?storageKey=all'),
    'http://192.168.1.20:8000/digital-twin/2054201280000000001/index.html',
  );
  assert.deepEqual(fromRuntimeHttp, {
    url: 'http://192.168.1.20:8000/api/v1/dataflow/open/inventory/parent?storageKey=all',
    apiKey: '',
    method: 'GET',
    syncIntervalSeconds: 30,
  });

  const fromPackageHttps = resolvePublishedFetchConfig(
    { ...PUBLISHED_FETCH_CONFIG, url: '/api/v1/inventory?zone=A', method: 'POST' },
    null,
    'https://10.0.0.5:8443/digital-twin/2054201280000000001/',
  );
  assert.deepEqual(fromPackageHttps, {
    url: 'https://10.0.0.5:8443/api/v1/inventory?zone=A',
    apiKey: '',
    method: 'POST',
    syncIntervalSeconds: 30,
  });

  const withoutBaseUrl = resolvePublishedFetchConfig(
    PUBLISHED_FETCH_CONFIG,
    createRuntimeConfig('/api/v1/dataflow/open/inventory/parent?storageKey=all'),
  );
  assert.equal(withoutBaseUrl.url, '/api/v1/dataflow/open/inventory/parent?storageKey=all');

  for (const invalidPath of ['//evil.com/inventory', '/../secret', '/api/%2e%2e/secret', '/api/inv#hash', '/api/inv?token=1']) {
    assert.throws(
      () => resolvePublishedFetchConfig(
        PUBLISHED_FETCH_CONFIG,
        createRuntimeConfig(invalidPath),
        'https://10.0.0.5:8443/digital-twin/1/',
      ),
      /.+/,
      invalidPath,
    );
  }
});

test('发布 Viewer 兼容旧发布包残留的内网中台 Fetch 地址以及外网子路径反代前缀', () => {
  const legacyIntranetFetch = resolvePublishedFetchConfig(
    {
      ...PUBLISHED_FETCH_CONFIG,
      url: 'http://192.168.1.20:8000/api/v1/dataflow/open/inventory/parent?storageKey=all',
    },
    null,
    'https://outer.example.com/digital-twin/projects/123/',
  );
  assert.equal(
    legacyIntranetFetch.url,
    'https://outer.example.com/api/v1/dataflow/open/inventory/parent?storageKey=all',
  );

  const subpathLegacyFetch = resolvePublishedFetchConfig(
    {
      ...PUBLISHED_FETCH_CONFIG,
      url: 'http://192.168.1.20:8000/api/v1/dataflow/open/inventory/parent?storageKey=all',
    },
    null,
    'https://outer.example.com/subpath/digital-twin/projects/123/',
  );
  assert.equal(
    subpathLegacyFetch.url,
    'https://outer.example.com/subpath/api/v1/dataflow/open/inventory/parent?storageKey=all',
  );

  const subpathRelativeRuntimeFetch = resolvePublishedFetchConfig(
    PUBLISHED_FETCH_CONFIG,
    createRuntimeConfig('/api/v1/dataflow/open/inventory/parent?storageKey=all'),
    'https://outer.example.com/subpath/digital-twin/releases/123/5/',
  );
  assert.equal(
    subpathRelativeRuntimeFetch.url,
    'https://outer.example.com/subpath/api/v1/dataflow/open/inventory/parent?storageKey=all',
  );
});
