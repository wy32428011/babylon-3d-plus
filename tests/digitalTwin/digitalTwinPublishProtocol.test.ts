import assert from 'node:assert/strict';
import test from 'node:test';
import {
  assertSnapshotModelVersions,
  collectDigitalTwinResourceIds,
  createPendingChunkIndexes,
  parseDataPlatformResourceKey,
} from '../../electron/ipc/digitalTwinPublishProtocol.ts';

test('从模型、环境、组合模型及生成器引用中提取数据中台资源 ID', () => {
  const scene = JSON.stringify({
    version: 3,
    scene: {
      entities: {
        a: { components: { modelAsset: { sourcePath: 'C:/cache/Assets/Models/Model-101-Pump/main.glb' } } },
        b: { components: { modelAsset: { sourceUrl: 'editor-asset://local/C%3A%5Ccache%5CAssets%5CModels%5CComboModels%5CCombo-303-Line%5Cmain.glb' } } },
        c: { components: { modelGenerator: { defaultTarget: { kind: 'model', packagePath: 'C:/cache/Assets/Models/Model-202-Box' }, rules: [] } } },
      },
      sceneSettings: {
        environment: { packagePath: 'C:/cache/Assets/Environments/Env-404-Factory' },
      },
      metadata: {
        description: '普通说明文字 C:/cache/Assets/Models/Model-999-NotReferenced/main.glb 不应被识别为资源引用',
      },
    },
  });
  assert.deepEqual(collectDigitalTwinResourceIds([scene]), {
    modelIds: ['101', '202'],
    envModelIds: ['404'],
    comboModelIds: ['303'],
  });
});

test('资源键只接受稳定数据中台目录命名', () => {
  assert.deepEqual(parseDataPlatformResourceKey('D:/Assets/Models/Model-12-Pump/main.glb'), { type: 'MODEL', id: '12' });
  assert.deepEqual(parseDataPlatformResourceKey('D:/Assets/Models/ComboModels/Combo-34-Line'), { type: 'COMBO_MODEL', id: '34' });
  assert.deepEqual(parseDataPlatformResourceKey('D:/Assets/Environments/Env-56-Factory'), { type: 'ENV_MODEL', id: '56' });
  assert.equal(parseDataPlatformResourceKey('D:/Assets/Models/MyModel/main.glb'), null);
});

test('超过一百万个节点的场景仍完整扫描尾部资源引用', () => {
  const content = JSON.stringify({
    scene: {
      metadata: Array.from({ length: 1_000_001 }, () => 0),
      resources: [
        { sourcePath: 'Assets/Models/Model-9007199254740993/main.glb' },
        { packagePath: 'Assets/Environments/Env-404-Factory' },
        { scriptPaths: ['Assets/Models/ComboModels/Combo-303-Line/runtime.ts'] },
        { sourcePath: 'Assets/Models/Model-202/main.glb' },
      ],
    },
  });
  assert.deepEqual(collectDigitalTwinResourceIds([content]), {
    modelIds: ['202', '9007199254740993'],
    envModelIds: ['404'],
    comboModelIds: ['303'],
  });
});

test('多个场景的累计节点超过一百万时仍完整合并并去重资源', () => {
  const createScene = (id: string) => JSON.stringify({
    scene: {
      metadata: Array.from({ length: 500_001 }, () => 0),
      model: { sourcePath: `Assets/Models/Model-${id}/main.glb` },
    },
  });
  assert.deepEqual(collectDigitalTwinResourceIds([createScene('101'), createScene('202'), createScene('101')]), {
    modelIds: ['101', '202'],
    envModelIds: [],
    comboModelIds: [],
  });
});

test('断点分片规划跳过已上传分片并保持有界索引', () => {
  assert.deepEqual(createPendingChunkIndexes(35, 10, [1, 3, 99, -1, 1]), [0, 2]);
  assert.deepEqual(createPendingChunkIndexes(0, 10, []), []);
  assert.throws(() => createPendingChunkIndexes(10, 0, []), /分片大小/);
});


test('结构化数据中台环境模型身份直接进入发布资源 ID', () => {
  const ids = collectDigitalTwinResourceIds([JSON.stringify({
    version: 3,
    scene: {
      sceneSettings: {
        environment: {
          source: 'data-platform',
          resourceType: 'ENV_MODEL',
          dataPlatformResourceId: '9007199254740993',
          dataPlatformSourceKey: 'a'.repeat(64),
          dataPlatformRevision: '7',
        },
      },
    },
  })]);
  assert.deepEqual(ids.envModelIds, ['9007199254740993']);
});

test('组合根和解组成员按相同固定版本去重，并提交内容摘要', () => {
  const identity={schemaVersion:1,libraryId:'library',revision:'version-1',resourceId:'2053001280000000001',resourceType:'ENV_MODEL',packagePath:'Assets/Compositions/library/version-1'};
  const contentSha256='a'.repeat(64);
  const scene={entities:{root:{isFolder:true,composition:{...identity,instanceId:'instance',contentSha256}},member:{components:{modelAsset:{sourceSnapshot:{contentSha256,composition:true,compositionResource:identity}}}}}};
  const result=collectDigitalTwinResourceIds([JSON.stringify({version:5,scene})]);
  assert.deepEqual(result.compositionVersions,[{id:identity.resourceId,revision:identity.revision,contentSha256}]);
  assert.deepEqual(result.envModelIds,[]);
});

test('组合发布拒绝未同步身份和同版本不同摘要', () => {
  const composition={schemaVersion:1,instanceId:'instance',libraryId:'library',revision:'version-1',contentSha256:'a'.repeat(64)};
  assert.throws(()=>collectDigitalTwinResourceIds([JSON.stringify({scene:{entities:{root:{isFolder:true,composition}}}})]),/尚未同步/);
  const first={isFolder:true,composition:{...composition,resourceId:'1'}};
  const second={isFolder:true,composition:{...first.composition,contentSha256:'b'.repeat(64)}};
  assert.throws(()=>collectDigitalTwinResourceIds([JSON.stringify({scene:{entities:{first,second}}})]),/摘要不一致/);
});

function inspection(versionId: string, contentSha256 = 'b'.repeat(64)) {
  return {
    schemaVersion: 1,
    model: {
      dataPlatformModel: { sourceKey: 'a'.repeat(64), kind: 'model', resourceId: '101', modelPath: 'main.glb' },
      versionId, contentSha256,
      sourcePath: 'C:/fixed/Assets/Models/Model-101-Pump/main.glb',
      metaPath: 'C:/fixed/Assets/Models/Model-101-Pump/meta.json',
    },
    device: { namespace: 'factory', deviceType: 'pump', deviceNo: 'P-1' },
  };
}

const inspectionScene = (...bindings: ReturnType<typeof inspection>[]) => JSON.stringify({
  scene: { entities: Object.fromEntries(bindings.map((binding, index) => [index, {
    components: { modelAsset: { sourcePath: 'C:/latest/Assets/Models/Model-101-Pump/main.glb', inspection: binding } },
  }])) },
});

test('同一模型的最新版本和多个高模固定版本分别收集且稳定排序', () => {
  const resources = collectDigitalTwinResourceIds([inspectionScene(inspection('10'), inspection('1'), inspection('1'))]);
  assert.deepEqual(resources.modelIds, ['101']);
  assert.deepEqual(resources.modelVersions, [{ modelId: '101', versionId: '1' }, { modelId: '101', versionId: '10' }]);
});

test('固定高模缺少版本身份、设备映射或存在冲突时不能发布', () => {
  assert.throws(() => collectDigitalTwinResourceIds([inspectionScene(inspection('0'))]), /固定版本身份/);
  assert.throws(() => collectDigitalTwinResourceIds([inspectionScene(inspection('1'), inspection('1', 'c'.repeat(64)))]), /摘要不一致/);
  const unbound = inspection('1');
  unbound.device.deviceNo = '';
  assert.throws(() => collectDigitalTwinResourceIds([inspectionScene(unbound)]), /设备映射/);
});

test('固定高模快照需要中台能力、精确版本集合及原始文件摘要', () => {
  const requested = [{ modelId: '101', versionId: '1' }];
  const file = (role: string) => ({ role, fileName: role, fileUrl: '/' + role, fileId: role, sha256: 'a'.repeat(64), size: '123' });
  const snapshot = { modelVersionsSupported: true, resources: [
    { kind: 'model', resourceId: '101', revision: 'latest', files: [] },
    { kind: 'modelVersion', resourceId: '101', versionId: '1', revision: 'fixed', files: [file('model'), file('metadata')] },
  ] };
  assert.doesNotThrow(() => assertSnapshotModelVersions(requested, snapshot, structuredClone(snapshot)));
  assert.throws(() => assertSnapshotModelVersions(requested, { ...snapshot, modelVersionsSupported: undefined }), /不支持/);
  assert.throws(() => assertSnapshotModelVersions(requested, { ...snapshot, resources: [snapshot.resources[0]] }), /回显/);
  assert.throws(() => assertSnapshotModelVersions(requested, { ...snapshot, resources: [...snapshot.resources, snapshot.resources[1]] }), /回显/);
  const changed = structuredClone(snapshot);
  changed.resources[1].files[0].sha256 = 'b'.repeat(64);
  assert.throws(() => assertSnapshotModelVersions(requested, changed, snapshot), /发生变化/);
  changed.resources[1].files[0].sha256 = '';
  assert.throws(() => assertSnapshotModelVersions(requested, changed), /摘要/);
});

test('模型生成器组合目标在已同步中台时并入 compositionVersions，并兼容无 resourceId 的本地旧组合', () => {
  const shaA = 'a'.repeat(64);
  const shaB = 'b'.repeat(64);
  const sceneWithGeneratorCompositions = JSON.stringify({
    version: 6,
    scene: {
      entities: {
        gen: {
          components: {
            modelGenerator: {
              defaultTarget: {
                kind: 'composition',
                libraryId: 'comp-local',
                revision: 'rev-local',
                displayName: '纯本地组合',
              },
              rules: [
                {
                  id: 'rule-1',
                  target: {
                    kind: 'composition',
                    libraryId: 'comp-synced',
                    revision: 'rev-synced',
                    displayName: '已同步组合',
                  },
                },
              ],
            },
          },
        },
      },
    },
  });

  // 不传解析器或本地组合无 resourceId 时兼容放行，不阻断发布。
  const localOnly = collectDigitalTwinResourceIds([sceneWithGeneratorCompositions]);
  assert.equal(localOnly.compositionVersions, undefined);

  // 已同步中台组合通过解析器补齐后进入 compositionVersions。
  const synced = collectDigitalTwinResourceIds([sceneWithGeneratorCompositions], {
    resolveGeneratorComposition: (libraryId, revision) => (
      libraryId === 'comp-synced' && revision === 'rev-synced'
        ? { resourceId: '888', contentSha256: shaA }
        : null
    ),
  });
  assert.deepEqual(synced.compositionVersions, [
    { id: '888', revision: 'rev-synced', contentSha256: shaA },
  ]);

  // 与普通组合实例引用同一 resourceId+revision 但摘要不一致时抛错。
  const conflictingScene = JSON.stringify({
    version: 6,
    scene: {
      entities: {
        folder: {
          isFolder: true,
          composition: {
            schemaVersion: 1,
            instanceId: 'inst-1',
            libraryId: 'comp-synced',
            revision: 'rev-synced',
            resourceId: '888',
            resourceType: 'ENV_MODEL',
            contentSha256: shaB,
          },
          components: {},
        },
        gen: {
          components: {
            modelGenerator: {
              defaultTarget: {
                kind: 'composition',
                libraryId: 'comp-synced',
                revision: 'rev-synced',
                displayName: '已同步组合',
              },
              rules: [],
            },
          },
        },
      },
    },
  });
  assert.throws(
    () => collectDigitalTwinResourceIds([conflictingScene], {
      resolveGeneratorComposition: () => ({ resourceId: '888', contentSha256: shaA }),
    }),
    /内容摘要不一致/,
  );
});
