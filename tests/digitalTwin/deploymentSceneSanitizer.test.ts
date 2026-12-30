import assert from 'node:assert/strict';
import test from 'node:test';
import {
  removeOptionalEditorOnlyUrls,
  sanitizeDeploymentSceneUrls,
} from '../../electron/ipc/deploymentSceneSanitizer.ts';
import {
  extractDataPlatformMountPrefix,
  isControlledDataPlatformRelativeUrl,
  resolveDigitalTwinRuntimeConfigEndpointUrl,
  resolveRuntimePublishedUrl,
  sanitizeDataPlatformUrlForPublish,
} from '../../electron/shared/dataPlatformPublishedUrl.ts';

test('部署场景清理所有编辑器专用缩略图', () => {
  const sceneFile = {
    scene: {
      sceneSettings: {
        environment: { thumbnailUrl: 'editor-only-environment-thumbnail' },
      },
      entities: {
        model: {
          components: {
            modelGenerator: {
              defaultTarget: { thumbnailUrl: 'editor-only-model-thumbnail' },
            },
          },
        },
      },
    },
  };

  removeOptionalEditorOnlyUrls(sceneFile);

  assert.equal('thumbnailUrl' in sceneFile.scene.sceneSettings.environment, false);
  assert.equal('thumbnailUrl' in sceneFile.scene.entities.model.components.modelGenerator.defaultTarget, false);
});

test('部署场景清理会递归处理数组中的编辑器缩略图', () => {
  const sceneFile = {
    assets: [
      { thumbnailUrl: 'editor-only-1' },
      { thumbnailUrl: 'editor-only-2' },
    ],
  };

  removeOptionalEditorOnlyUrls(sceneFile);

  assert.deepEqual(sceneFile, { assets: [{}, {}] });
});

test('受控站内中台相对路径校验放行合法路由与中台受控路径，拒绝任意相对路径和穿越', () => {
  for (const valid of [
    '/#/bigscreen-designer/published/202',
    '/#/bigscreen-designer/published/202?assetCode=A1',
    '/#/bigscreen-designer/preview/202',
    '/#/visual-apps/303/published?v=2',
    '/bigscreen-designer/published/202',
    '/api/v1/files/1001/content',
    '/api/v1/videos/1002/content',
    '/api/v1/dataflow/open/inventory/parent?storageKey=all',
    '/api/v1/data-sources/fetch',
    '/api/v1/datasets/1003/rows',
    '/api/v1/digital-twin/runtime-config/detail',
    '/digital-twin/projects/123/',
    '/subpath/#/bigscreen-designer/published/202',
  ]) {
    assert.equal(isControlledDataPlatformRelativeUrl(valid), true, valid);
  }

  for (const invalid of [
    '/relative',
    '/a.mp4',
    '//evil.com/api/v1/files/1',
    '/api/v1/files/../secret',
    '/api/v1/files/%2e%2e/secret',
    '/api/v1/files/',
    '/digital-twin/',
    'javascript:alert(1)',
    '/#/bigscreen-designer/published/202\r\n',
    '/#/bigscreen-designer/published/..',
  ]) {
    assert.equal(isControlledDataPlatformRelativeUrl(invalid), false, invalid);
  }
});

test('发布态 URL 清洗剥离内网 origin、自动将 preview 转为 published，并保留第三方外网 URL', () => {
  assert.equal(
    sanitizeDataPlatformUrlForPublish('http://192.168.1.10:8000/#/bigscreen-designer/published/202'),
    '/#/bigscreen-designer/published/202',
  );
  assert.equal(
    sanitizeDataPlatformUrlForPublish('http://192.168.1.10:8000/#/bigscreen-designer/preview/202?theme=dark&k=1'),
    '/#/bigscreen-designer/published/202?theme=dark&k=1',
  );
  assert.equal(
    sanitizeDataPlatformUrlForPublish('http://127.0.0.1:8001/bigscreen-designer/preview/202?mode=live'),
    '/#/bigscreen-designer/published/202?mode=live',
  );
  assert.equal(
    sanitizeDataPlatformUrlForPublish('http://192.168.1.10:8000/?project=1#/bigscreen-designer/preview/202?a=2'),
    '/?project=1#/bigscreen-designer/published/202?a=2',
  );
  assert.equal(
    sanitizeDataPlatformUrlForPublish('http://10.0.0.8:8000/#/visual-apps/303/published?tab=1'),
    '/#/visual-apps/303/published?tab=1',
  );
  assert.equal(
    sanitizeDataPlatformUrlForPublish('/#/bigscreen-designer/preview/202?a=1'),
    '/#/bigscreen-designer/published/202?a=1',
  );
  assert.equal(
    sanitizeDataPlatformUrlForPublish('http://192.168.1.10:8000/api/v1/videos/55/content?dl=1'),
    '/api/v1/videos/55/content?dl=1',
  );
  assert.equal(
    sanitizeDataPlatformUrlForPublish('http://127.0.0.1:8086/cdp/api/v1/files/88/content'),
    '/api/v1/files/88/content',
  );
  assert.equal(
    sanitizeDataPlatformUrlForPublish('http://172.16.0.5:8000/digital-twin/projects/99/?view=top'),
    '/digital-twin/projects/99/?view=top',
  );
  assert.equal(
    sanitizeDataPlatformUrlForPublish('https://edit-cdp.corp.com/api/v1/dataflow/open/inventory/parent?k=1', {
      knownPlatformOrigins: ['https://edit-cdp.corp.com'],
      skipScreenRouteRewrite: true,
    }),
    '/api/v1/dataflow/open/inventory/parent?k=1',
  );

  // 第三方外网 URL 保持原样不变
  assert.equal(
    sanitizeDataPlatformUrlForPublish('https://cdn.thirdparty.example/videos/demo.mp4'),
    'https://cdn.thirdparty.example/videos/demo.mp4',
  );
  assert.equal(
    sanitizeDataPlatformUrlForPublish('https://api.external.example/inventory?zone=A', {
      skipScreenRouteRewrite: true,
    }),
    'https://api.external.example/inventory?zone=A',
  );
});

test('DIST 场景 URL 清洗覆盖所有内嵌大屏、视频、场景跳转与 Fetch，并保留第三方外网地址', () => {
  const referenceMap = new Map<string, string>();
  const sceneFile = {
    scene: {
      sceneSettings: {
        viewportScreen: {
          projectId: '1',
          screenId: '10',
          screenUrl: 'http://192.168.50.10:8000/#/bigscreen-designer/preview/10?hud=1',
          renderMode: 'iframe',
        },
      },
      fetchConfig: {
        url: 'http://192.168.50.10:8000/api/v1/dataflow/open/inventory/parent?storageKey=all',
        apiKey: '',
        method: 'POST',
      },
      entities: {
        screen3d: {
          components: {
            dataPlatformScreen: {
              projectId: '1',
              screenId: '20',
              screenUrl: 'http://127.0.0.1:8001/#/bigscreen-designer/published/20',
              renderMode: 'iframe',
            },
          },
        },
        marker: {
          components: {
            chartMarker: {
              contentType: 'video',
              videoUrl: 'http://192.168.50.10:8000/api/v1/videos/30/content',
              clickEvents: [
                {
                  type: 'left-click',
                  actions: [
                    {
                      type: 'theme',
                      screen: {
                        projectId: '1',
                        screenId: '40',
                        name: '工站主题',
                        screenUrl: 'http://192.168.50.10:8000/#/bigscreen-designer/preview/40?from=3d',
                      },
                    },
                    {
                      type: 'scene-switch',
                      url: 'http://192.168.50.10:8000/digital-twin/projects/2/',
                      target: 'same-window',
                    },
                    {
                      type: 'scene-switch',
                      url: 'https://portal.thirdparty.example/scene/2',
                      target: 'new-window',
                    },
                  ],
                },
              ],
            },
          },
        },
        deviceBoard: {
          components: {
            deviceFloatingBoard: {
              screen: {
                projectId: '1',
                screenId: '50',
                name: 'AGV 大屏',
                screenUrl: 'http://10.1.2.3:8000/#/bigscreen-designer/preview/50',
              },
            },
          },
        },
        alarm: {
          components: {
            alarmManager: {
              associationType: 'third-party',
              contentUrl: 'https://monitor.thirdparty.example/alarm',
              theme: {
                projectId: '1',
                screenId: '60',
                name: '告警大屏',
                screenUrl: 'http://192.168.50.10:8000/#/visual-apps/60/published',
              },
              warehouseTheme: null,
              markerScreen: {
                projectId: '1',
                screenId: '61',
                name: '告警立标大屏',
                screenUrl: 'http://192.168.50.10:8000/#/bigscreen-designer/preview/61',
              },
              marker: {
                videoUrl: 'https://cdn.thirdparty.example/alarm.mp4',
                clickEvents: [],
              },
            },
          },
        },
      },
    },
  };

  const summary = sanitizeDeploymentSceneUrls(sceneFile, {
    knownPlatformOrigins: ['http://192.168.50.10:8000'],
    referenceMap,
  });

  assert.equal(summary.convertedPreviewScreenCount, 4);
  assert.equal(summary.relativizedUrlCount, 9);
  assert.equal(sceneFile.scene.sceneSettings.viewportScreen.screenUrl, '/#/bigscreen-designer/published/10?hud=1');
  assert.equal(sceneFile.scene.fetchConfig.url, '/api/v1/dataflow/open/inventory/parent?storageKey=all');
  assert.equal(sceneFile.scene.entities.screen3d.components.dataPlatformScreen.screenUrl, '/#/bigscreen-designer/published/20');
  assert.equal(sceneFile.scene.entities.marker.components.chartMarker.videoUrl, '/api/v1/videos/30/content');
  assert.equal(
    (sceneFile.scene.entities.marker.components.chartMarker.clickEvents[0].actions[0] as { screen: { screenUrl: string } }).screen.screenUrl,
    '/#/bigscreen-designer/published/40?from=3d',
  );
  assert.equal(
    (sceneFile.scene.entities.marker.components.chartMarker.clickEvents[0].actions[1] as { url: string }).url,
    '/digital-twin/projects/2/',
  );
  assert.equal(
    (sceneFile.scene.entities.marker.components.chartMarker.clickEvents[0].actions[2] as { url: string }).url,
    'https://portal.thirdparty.example/scene/2',
  );
  assert.equal(sceneFile.scene.entities.deviceBoard.components.deviceFloatingBoard.screen.screenUrl, '/#/bigscreen-designer/published/50');
  assert.equal(sceneFile.scene.entities.alarm.components.alarmManager.contentUrl, 'https://monitor.thirdparty.example/alarm');
  assert.equal(sceneFile.scene.entities.alarm.components.alarmManager.theme.screenUrl, '/#/visual-apps/60/published');
  assert.equal(sceneFile.scene.entities.alarm.components.alarmManager.markerScreen.screenUrl, '/#/bigscreen-designer/published/61');
  assert.equal(sceneFile.scene.entities.alarm.components.alarmManager.marker.videoUrl, 'https://cdn.thirdparty.example/alarm.mp4');
  assert.equal(
    referenceMap.get('http://192.168.50.10:8000/#/bigscreen-designer/preview/10?hud=1'),
    '/#/bigscreen-designer/published/10?hud=1',
  );
});

test('外网子路径反代推导与运行期旧包兼容解析', () => {
  assert.equal(extractDataPlatformMountPrefix('https://outer.example.com/digital-twin/projects/123/'), '');
  assert.equal(extractDataPlatformMountPrefix('https://outer.example.com/subpath/digital-twin/projects/123/'), '/subpath');
  assert.equal(extractDataPlatformMountPrefix('https://outer.example.com/a/b/digital-twin/releases/123/4/index.html'), '/a/b');
  assert.equal(extractDataPlatformMountPrefix('https://outer.example.com/subpath/digital-twin/projects/123/inspection.html'), '/subpath');
  assert.equal(extractDataPlatformMountPrefix('https://outer.example.com/subpath/editor/projects/123/'), '/subpath');
  assert.equal(extractDataPlatformMountPrefix('https://outer.example.com/viewer/index.html'), '');

  assert.equal(
    resolveDigitalTwinRuntimeConfigEndpointUrl(
      '/api/v1/digital-twin/runtime-config/detail',
      'https://outer.example.com/digital-twin/projects/123/',
    ).href,
    'https://outer.example.com/api/v1/digital-twin/runtime-config/detail',
  );
  assert.equal(
    resolveDigitalTwinRuntimeConfigEndpointUrl(
      '/api/v1/digital-twin/runtime-config/detail',
      'https://outer.example.com/subpath/digital-twin/projects/123/',
    ).href,
    'https://outer.example.com/subpath/api/v1/digital-twin/runtime-config/detail',
  );
  assert.equal(
    resolveDigitalTwinRuntimeConfigEndpointUrl(
      '/subpath/api/v1/digital-twin/runtime-config/detail',
      'https://outer.example.com/subpath/digital-twin/projects/123/',
    ).href,
    'https://outer.example.com/subpath/api/v1/digital-twin/runtime-config/detail',
  );

  // 老发布包残留的内网预览地址在外网运行期自动恢复为同源发布地址
  assert.equal(
    resolveRuntimePublishedUrl('http://192.168.1.20:8000/#/bigscreen-designer/preview/88?mode=live', {
      publishedRuntime: true,
      pageBaseUrl: 'https://outer.example.com/digital-twin/projects/123/',
    }),
    'https://outer.example.com/#/bigscreen-designer/published/88?mode=live',
  );
  assert.equal(
    resolveRuntimePublishedUrl('http://192.168.1.20:8000/#/bigscreen-designer/preview/88?mode=live', {
      publishedRuntime: true,
      pageBaseUrl: 'https://outer.example.com/subpath/digital-twin/projects/123/',
    }),
    'https://outer.example.com/subpath/#/bigscreen-designer/published/88?mode=live',
  );
  // 编辑态不改写编辑期预览地址
  assert.equal(
    resolveRuntimePublishedUrl('http://192.168.1.20:8000/#/bigscreen-designer/preview/88?mode=live', {
      publishedRuntime: false,
      pageBaseUrl: 'http://127.0.0.1:5173/',
    }),
    'http://192.168.1.20:8000/#/bigscreen-designer/preview/88?mode=live',
  );
});
