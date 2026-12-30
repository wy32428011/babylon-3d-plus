import assert from 'node:assert/strict';
import test from 'node:test';
import { createRuntimeMqttConfig, isSafeBrowserMqttAddress as isSafeExportBrowserMqttAddress } from '../../electron/ipc/deploymentExportAuditAndRewrite.ts';
import {
  assertNoSensitiveRuntimeConfig,
  isSafeBrowserMqttAddress,
  isSafeRootRelativeRuntimePath,
  isSensitiveRuntimeConfigKey,
  resolveBrowserFetchUrl,
  resolveBrowserMqttUrl,
  resolveRuntimeBrowserUrl,
} from '../../src/player/runtimeConfigSecurity.ts';
import { importIsolatedTypeScriptModules } from '../helpers/extensionlessTypeScriptTestBootstrap.ts';

const [runtimeConfigModule, effectDataRuntimeModule] = await importIsolatedTypeScriptModules<readonly [
  typeof import('../../src/player/runtimeConfig'),
  typeof import('../../src/runtime/effects/EffectDataRuntime'),
]>([
  'src/player/runtimeConfig.ts',
  'src/runtime/effects/EffectDataRuntime.ts',
]);

const basePlayerConfig = (runtimeConfigEndpoint?: string): any => ({
  version: runtimeConfigEndpoint ? 2 : 1,
  page: { title: 'Viewer', loadingText: 'Loading', backgroundColor: '#10141c' },
  paths: { scene: './project/scene.json', assetManifest: './project/asset-manifest.json', assetBase: './project/assets/' },
  viewer: { showGrid: false, allowCameraControl: true, showStatusOverlay: true },
  mqtt: {
    enabled: false,
    ip: '',
    address: '',
    topic: '',
    subscriptions: [],
    simulatorEnabled: false,
    simulatorAssetCode: '',
    simulatorScenario: 'idle',
    simulatorIntervalMs: 1000,
  },
  ...(runtimeConfigEndpoint ? { digitalTwin: { projectId: '1001', runtimeConfigEndpoint } } : {}),
});

test('运行配置敏感字段识别覆盖空格、分隔符和常见令牌后缀', () => {
  for (const key of ['api key', 'api_key', 'refresh-token', 'mqttPassword', 'client.secret', 'service credentials']) {
    assert.equal(isSensitiveRuntimeConfigKey(key), true, key);
  }
  for (const key of ['telemetryInterval', 'tokenExpirySeconds', 'credentialMode']) {
    assert.equal(isSensitiveRuntimeConfigKey(key), false, key);
  }
});

test('运行配置敏感字段递归校验覆盖对象与数组', () => {
  assert.doesNotThrow(() => assertNoSensitiveRuntimeConfig({ telemetry: [{ interval: 1000 }] }, 'config'));
  assert.throws(
    () => assertNoSensitiveRuntimeConfig({ nested: [{ 'refresh-token': 'secret' }] }, 'config'),
    /不能包含密码、令牌、API Key 或凭据/,
  );
});

test('特效服务根地址与 Fetch apiBaseUrl 解耦：带查询参数与业务路径的 apiBaseUrl 不再阻断启动', () => {
  const projectRuntimeConfig = runtimeConfigModule.parseDigitalTwinProjectRuntimeConfig({
    success: true,
    data: {
      projectId: '1001',
      apiBaseUrl: 'http://wms.internal:9000/api/v1/shelf/stock?warehouse=A&zone=1',
      mqttBrokerUrl: null,
      runtimeEnabled: true,
      configJson: JSON.stringify({ integration: { allowedParentOrigins: ['http://172.30.40.151:8080'] } }),
    },
  });

  assert.equal(projectRuntimeConfig.apiBaseUrl, 'http://wms.internal:9000/api/v1/shelf/stock?warehouse=A&zone=1');

  const resolved = runtimeConfigModule.resolveEffectDataServiceBaseUrl(
    basePlayerConfig('/api/v1/digital-twin/runtime-config/detail'),
    projectRuntimeConfig,
    'http://172.30.40.151:8087/',
  );
  assert.equal(resolved, 'http://172.30.40.151:8087');

  assert.doesNotThrow(() => {
    effectDataRuntimeModule.configureEffectDataTransport({ apiBaseUrl: resolved });
  });
  effectDataRuntimeModule.configureEffectDataTransport(null);
});

test('项目运行配置 apiBaseUrl 保留 GET 业务查询参数（含末尾斜杠值）且继续拦截敏感参数', () => {
  const withTrailingSlashParam = runtimeConfigModule.parseDigitalTwinProjectRuntimeConfig({
    success: true,
    data: {
      projectId: '1001',
      apiBaseUrl: 'http://wms.internal:9000/api/v1/shelf/stock?warehouse=A&path=/zone-1/',
      mqttBrokerUrl: null,
      runtimeEnabled: true,
    },
  });
  assert.equal(
    withTrailingSlashParam.apiBaseUrl,
    'http://wms.internal:9000/api/v1/shelf/stock?warehouse=A&path=/zone-1/',
  );

  const withoutQuery = runtimeConfigModule.parseDigitalTwinProjectRuntimeConfig({
    success: true,
    data: {
      projectId: '1001',
      apiBaseUrl: 'http://wms.internal:9000/api/v1/shelf/stock/',
      mqttBrokerUrl: null,
      runtimeEnabled: true,
    },
  });
  assert.equal(withoutQuery.apiBaseUrl, 'http://wms.internal:9000/api/v1/shelf/stock');

  assert.throws(
    () => runtimeConfigModule.parseDigitalTwinProjectRuntimeConfig({
      success: true,
      data: {
        projectId: '1001',
        apiBaseUrl: 'http://wms.internal:9000/api/v1/shelf/stock?apiKey=secret',
        runtimeEnabled: true,
      },
    }),
    /不能包含敏感查询参数/,
  );
});

test('特效服务根地址按 runtimeConfigEndpoint 推导子路径与跨源根地址，非数字孪生部署返回 null', () => {
  assert.equal(
    runtimeConfigModule.resolveEffectDataServiceBaseUrl(
      basePlayerConfig('/cdp/api/v1/digital-twin/runtime-config/detail'),
      null,
      'http://172.30.40.151:8087/viewer/index.html',
    ),
    'http://172.30.40.151:8087/cdp',
  );
  assert.equal(
    runtimeConfigModule.resolveEffectDataServiceBaseUrl(
      basePlayerConfig('https://cdp.example.com/platform/api/v1/digital-twin/runtime-config/detail?v=2'),
      null,
      'http://172.30.40.151:8087/',
    ),
    'https://cdp.example.com/platform',
  );
  assert.equal(
    runtimeConfigModule.resolveEffectDataServiceBaseUrl(
      basePlayerConfig('./runtime-fixture'),
      null,
      'http://172.30.40.151:8087/viewer/',
    ),
    'http://172.30.40.151:8087',
  );
  assert.equal(
    runtimeConfigModule.resolveEffectDataServiceBaseUrl(
      basePlayerConfig(),
      null,
      'http://172.30.40.151:8087/',
    ),
    null,
  );
  assert.equal(
    runtimeConfigModule.resolveEffectDataServiceBaseUrl(
      basePlayerConfig('/api/v1/digital-twin/runtime-config/detail'),
      null,
      'https://outer.example.com/subpath/digital-twin/projects/1001/',
    ),
    'https://outer.example.com/subpath',
  );
  assert.equal(
    resolveBrowserFetchUrl(
      '/api/v1/dataflow/open/inventory/parent?storageKey=all',
      'https://outer.example.com/subpath/digital-twin/projects/1001/',
    ),
    'https://outer.example.com/subpath/api/v1/dataflow/open/inventory/parent?storageKey=all',
  );
  assert.equal(
    resolveBrowserMqttUrl(
      '/mqtt?client=viewer',
      'https://outer.example.com/subpath/digital-twin/projects/1001/',
    ),
    'wss://outer.example.com/subpath/mqtt?client=viewer',
  );
});

test('项目扩展配置 configJson.effects.apiBaseUrl 可显式覆盖特效服务根地址并拒绝凭据和查询参数', () => {
  const projectRuntimeConfig = runtimeConfigModule.parseDigitalTwinProjectRuntimeConfig({
    success: true,
    data: {
      projectId: '1001',
      apiBaseUrl: 'https://biz.internal/fetch?warehouse=1',
      runtimeEnabled: true,
      configJson: JSON.stringify({ effects: { apiBaseUrl: 'https://effects.internal/cdp/' } }),
    },
  });

  assert.equal(
    runtimeConfigModule.resolveEffectDataServiceBaseUrl(
      basePlayerConfig('/api/v1/digital-twin/runtime-config/detail'),
      projectRuntimeConfig,
      'http://172.30.40.151:8087/',
    ),
    'https://effects.internal/cdp',
  );

  for (const invalidUrl of [
    'https://user:pass@effects.internal',
    'https://effects.internal/?foo=1',
    'https://effects.internal/#hash',
    'ftp://effects.internal',
  ]) {
    assert.throws(
      () => runtimeConfigModule.parseDigitalTwinEffectDataBaseUrl({ effects: { apiBaseUrl: invalidUrl } }),
      /无凭据、无查询参数和无片段的 HTTP\(S\) 地址/,
    );
  }
});

test('项目运行配置支持合法同源根相对路径并保留查询参数，且不把根路径误删为空串', () => {
  const parsed = runtimeConfigModule.parseDigitalTwinProjectRuntimeConfig({
    success: true,
    data: {
      projectId: '1001',
      mqttBrokerUrl: '/mqtt',
      apiBaseUrl: '/api/v1/dataflow/open/inventory/parent?storageKey=all',
      runtimeEnabled: true,
    },
  });
  assert.equal(parsed.mqttBrokerUrl, '/mqtt');
  assert.equal(parsed.apiBaseUrl, '/api/v1/dataflow/open/inventory/parent?storageKey=all');

  const rootAndTrailingSlash = runtimeConfigModule.parseDigitalTwinProjectRuntimeConfig({
    success: true,
    data: {
      projectId: '1001',
      mqttBrokerUrl: '/',
      apiBaseUrl: '/api/v1/shelf/stock/',
      runtimeEnabled: true,
    },
  });
  assert.equal(rootAndTrailingSlash.mqttBrokerUrl, '/');
  assert.equal(rootAndTrailingSlash.apiBaseUrl, '/api/v1/shelf/stock');

  const relativeWithQuerySlash = runtimeConfigModule.parseDigitalTwinProjectRuntimeConfig({
    success: true,
    data: {
      projectId: '1001',
      mqttBrokerUrl: ' /ws/mqtt?client=viewer ',
      apiBaseUrl: '/api/v1/shelf/stock?warehouse=A&path=/zone-1/',
      runtimeEnabled: true,
    },
  });
  assert.equal(relativeWithQuerySlash.mqttBrokerUrl, '/ws/mqtt?client=viewer');
  assert.equal(relativeWithQuerySlash.apiBaseUrl, '/api/v1/shelf/stock?warehouse=A&path=/zone-1/');

  const blankValues = runtimeConfigModule.parseDigitalTwinProjectRuntimeConfig({
    success: true,
    data: {
      projectId: '1001',
      mqttBrokerUrl: '   ',
      apiBaseUrl: '   ',
      runtimeEnabled: true,
    },
  });
  assert.equal(blankValues.mqttBrokerUrl, null);
  assert.equal(blankValues.apiBaseUrl, null);
});

test('项目运行配置与根相对路径校验拒绝协议相对地址、路径穿越、非法字符、片段及敏感查询参数', () => {
  const invalidPaths = [
    '//evil.com/mqtt',
    '/./mqtt',
    '/a/./b',
    '/a/.',
    '/%2e/mqtt',
    '/%252e/b',
    '/%25252e/b',
    '/../mqtt',
    '/api/../secret',
    '/api/%2e%2e/secret',
    '/api/%2E%2E/secret',
    '/api/%2e%2e%2fsecret',
    '/api/%252e%252e/secret',
    '/api/%25252e%25252e/secret',
    '/%00/mqtt',
    '/%0a/mqtt',
    '/%2500/mqtt',
    '/mqtt\r\n',
    '\t/mqtt',
    '/mqtt#hash',
    '/mqtt\\evil',
    '/mqtt bad',
    '/mqtt\u0000',
    '/mqtt\u007f',
    '/api/%ZZ',
    '/mqtt?token=1',
    '/api/v1/inventory?api_key=secret',
    '/api/v1/inventory?refresh-token=abc',
  ];

  for (const invalidPath of invalidPaths) {
    assert.equal(isSafeRootRelativeRuntimePath(invalidPath), false, invalidPath);
    assert.equal(isSafeBrowserMqttAddress(invalidPath), false, invalidPath);
    assert.equal(isSafeExportBrowserMqttAddress(invalidPath), false, invalidPath);
    assert.throws(
      () => runtimeConfigModule.parseDigitalTwinProjectRuntimeConfig({
        success: true,
        data: {
          projectId: '1001',
          mqttBrokerUrl: invalidPath,
          runtimeEnabled: true,
        },
      }),
      /.+/,
      `mqttBrokerUrl should reject: ${invalidPath}`,
    );
    assert.throws(
      () => runtimeConfigModule.parseDigitalTwinProjectRuntimeConfig({
        success: true,
        data: {
          projectId: '1001',
          apiBaseUrl: invalidPath,
          runtimeEnabled: true,
        },
      }),
      /.+/,
      `apiBaseUrl should reject: ${invalidPath}`,
    );
  }

  assert.throws(
    () => runtimeConfigModule.parseDigitalTwinProjectRuntimeConfig({
      success: true,
      data: {
        projectId: '1001',
        mqttBrokerUrl: '/mqtt?token=1',
        runtimeEnabled: true,
      },
    }),
    /不能包含敏感查询参数/,
  );
});

test('浏览器相对运行地址解析支持 HTTP→WS、HTTPS→WSS、保留查询参数并拒绝不安全相对路径', () => {
  assert.equal(
    resolveBrowserMqttUrl('/mqtt', 'http://192.168.1.20:8000/digital-twin/1001/index.html'),
    'ws://192.168.1.20:8000/mqtt',
  );
  assert.equal(
    resolveBrowserMqttUrl('/mqtt?client=viewer', 'https://10.0.0.5:8443/digital-twin/1001/'),
    'wss://10.0.0.5:8443/mqtt?client=viewer',
  );
  assert.equal(
    resolveBrowserMqttUrl('/mqtt', 'https://twin.internal/digital-twin/1001/'),
    'wss://twin.internal/mqtt',
  );
  assert.equal(
    resolveBrowserFetchUrl(
      '/api/v1/dataflow/open/inventory/parent?storageKey=all',
      'http://192.168.1.20:8000/digital-twin/1001/index.html',
    ),
    'http://192.168.1.20:8000/api/v1/dataflow/open/inventory/parent?storageKey=all',
  );
  assert.equal(
    resolveBrowserFetchUrl(
      '/api/v1/dataflow/open/inventory/parent?storageKey=all',
      'https://10.0.0.5:8443/digital-twin/1001/',
    ),
    'https://10.0.0.5:8443/api/v1/dataflow/open/inventory/parent?storageKey=all',
  );
  assert.equal(
    resolveRuntimeBrowserUrl('wss://broker.example.test:8084/mqtt', 'mqtt', 'http://192.168.1.20:8000/'),
    'wss://broker.example.test:8084/mqtt',
  );
  assert.equal(
    resolveBrowserMqttUrl('/mqtt'),
    '/mqtt',
  );

  for (const invalidPath of ['//evil.com/mqtt', '/../mqtt', '/%2e%2e/mqtt', '/mqtt#hash', '/mqtt?token=1']) {
    assert.throws(
      () => resolveBrowserMqttUrl(invalidPath, 'https://10.0.0.5:8443/digital-twin/1001/'),
      /.+/,
      invalidPath,
    );
  }
});

test('parsePlayerRuntimeConfig 与导出 createRuntimeMqttConfig 均支持同源相对 MQTT 地址并拦截不安全地址', () => {
  const originalDocument = globalThis.document;
  (globalThis as { document?: { baseURI: string } }).document = {
    baseURI: 'https://10.0.0.5:8443/digital-twin/1001/index.html',
  };
  try {
    const rawConfig = {
      ...basePlayerConfig('/api/v1/digital-twin/runtime-config/detail'),
      mqtt: {
        ...basePlayerConfig().mqtt,
        enabled: true,
        address: '/mqtt',
        simulatorScenario: 'cycle',
        subscriptions: [{ topic: 'factory/+/joint', qos: 0, adapter: { kind: 'epv' } }],
      },
    };
    const parsed = runtimeConfigModule.parsePlayerRuntimeConfig(rawConfig);
    assert.equal(parsed.mqtt.address, '/mqtt');

    const rootAddress = runtimeConfigModule.parsePlayerRuntimeConfig({
      ...rawConfig,
      mqtt: { ...rawConfig.mqtt, address: '/' },
    });
    assert.equal(rootAddress.mqtt.address, '/');

    for (const badAddress of [
      '//evil.com/mqtt',
      '/./mqtt',
      '/../mqtt',
      '/%2e%2e/mqtt',
      '/%25252e%25252e/mqtt',
      '/mqtt\r\n',
      '\t/mqtt',
      '/mqtt#hash',
      '/mqtt?token=1',
    ]) {
      assert.throws(
        () => runtimeConfigModule.parsePlayerRuntimeConfig({
          ...rawConfig,
          mqtt: { ...rawConfig.mqtt, address: badAddress },
        }),
        /runtime-config\.mqtt\.address/,
        badAddress,
      );
    }
  } finally {
    if (originalDocument === undefined) delete (globalThis as { document?: unknown }).document;
    else globalThis.document = originalDocument;
  }

  const exportWarnings: string[] = [];
  const exported = createRuntimeMqttConfig({
    enabled: true,
    ip: '',
    address: '/mqtt',
    topic: 'factory/+/joint',
    subscriptions: [{ topic: 'factory/+/joint', qos: 0, adapter: { kind: 'epv' } }],
    simulatorEnabled: true,
    simulatorAssetCode: 'DDJ1',
    simulatorScenario: 'cycle',
    simulatorIntervalMs: 500,
  }, exportWarnings);
  assert.equal(exported.enabled, true);
  assert.equal(exported.address, '/mqtt');
  assert.deepEqual(exportWarnings, []);

  const unsafeWarnings: string[] = [];
  const exportedUnsafe = createRuntimeMqttConfig({
    enabled: true,
    ip: '',
    address: '//evil.com/mqtt',
    topic: 'factory/+/joint',
    subscriptions: [{ topic: 'factory/+/joint', qos: 0, adapter: { kind: 'epv' } }],
    simulatorEnabled: false,
    simulatorAssetCode: '',
    simulatorScenario: 'cycle',
    simulatorIntervalMs: 500,
  }, unsafeWarnings);
  assert.equal(exportedUnsafe.enabled, false);
  assert.equal(exportedUnsafe.address, '');
  assert.equal(unsafeWarnings.length, 1);
});

test('applyDigitalTwinRuntimeConfig 在中台覆盖与 runtimeConfig === null 时均解析同源相对 MQTT 地址', () => {
  const createConfigWithMqtt = (address: string) => ({
    ...basePlayerConfig('/api/v1/digital-twin/runtime-config/detail'),
    mqtt: {
      ...basePlayerConfig().mqtt,
      enabled: true,
      address,
      simulatorScenario: 'cycle' as const,
      subscriptions: [{ topic: 'factory/+/joint', qos: 0 as const, adapter: { kind: 'epv' as const } }],
    },
  });

  // 1. 中台下发相对路径：HTTP → ws://，HTTPS → wss://
  const httpApplied = runtimeConfigModule.applyDigitalTwinRuntimeConfig(
    createConfigWithMqtt('ws://192.168.60.154:8083/mqtt'),
    {
      projectId: '1001',
      mqttBrokerUrl: '/mqtt',
      apiBaseUrl: null,
      runtimeEnabled: true,
      config: {},
    },
    'http://192.168.1.20:8000/digital-twin/1001/index.html',
  );
  assert.equal(httpApplied.mqtt.address, 'ws://192.168.1.20:8000/mqtt');
  assert.equal(httpApplied.mqtt.enabled, true);

  const httpsApplied = runtimeConfigModule.applyDigitalTwinRuntimeConfig(
    createConfigWithMqtt('ws://192.168.60.154:8083/mqtt'),
    {
      projectId: '1001',
      mqttBrokerUrl: '/ws/mqtt?client=twin',
      apiBaseUrl: null,
      runtimeEnabled: true,
      config: {},
    },
    'https://10.0.0.5:8443/digital-twin/1001/index.html',
  );
  assert.equal(httpsApplied.mqtt.address, 'wss://10.0.0.5:8443/ws/mqtt?client=twin');
  assert.equal(httpsApplied.mqtt.enabled, true);

  // 2. runtimeConfig === null 但发布包自身 mqtt.address 为 '/mqtt'，也必须解析为 ws(s)://
  const standaloneApplied = runtimeConfigModule.applyDigitalTwinRuntimeConfig(
    createConfigWithMqtt('/mqtt'),
    null,
    'https://10.0.0.5:8443/viewer/index.html',
  );
  assert.equal(standaloneApplied.mqtt.address, 'wss://10.0.0.5:8443/mqtt');
  assert.equal(standaloneApplied.mqtt.enabled, true);

  // 3. runtimeConfig.mqttBrokerUrl === null 时回退包内 '/mqtt' 并解析
  const fallbackApplied = runtimeConfigModule.applyDigitalTwinRuntimeConfig(
    createConfigWithMqtt('/mqtt'),
    {
      projectId: '1001',
      mqttBrokerUrl: null,
      apiBaseUrl: null,
      runtimeEnabled: true,
      config: {},
    },
    'http://192.168.1.20:8000/digital-twin/1001/',
  );
  assert.equal(fallbackApplied.mqtt.address, 'ws://192.168.1.20:8000/mqtt');
  assert.equal(fallbackApplied.mqtt.enabled, true);

  // 4. runtimeConfig === null 且包内已经是绝对 ws:// URL，保持原引用不变
  const absoluteConfig = createConfigWithMqtt('ws://broker.internal:8083/mqtt');
  const unchanged = runtimeConfigModule.applyDigitalTwinRuntimeConfig(
    absoluteConfig,
    null,
    'https://10.0.0.5:8443/viewer/index.html',
  );
  assert.equal(unchanged, absoluteConfig);

  // 5. 项目已停用时继续阻断启动
  assert.throws(
    () => runtimeConfigModule.applyDigitalTwinRuntimeConfig(
      createConfigWithMqtt('/mqtt'),
      {
        projectId: '1001',
        mqttBrokerUrl: '/mqtt',
        apiBaseUrl: null,
        runtimeEnabled: false,
        config: {},
      },
      'https://10.0.0.5:8443/viewer/index.html',
    ),
    /已在数据中台停用/,
  );
});
