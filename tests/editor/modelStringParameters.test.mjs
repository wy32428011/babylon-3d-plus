import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { build } from 'vite';

const execFileAsync = promisify(execFile);

function createMinimalGlbBuffer() {
  const gltf = {
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [] }],
    nodes: [],
  };
  const jsonBuffer = Buffer.from(JSON.stringify(gltf), 'utf8');
  const paddedJsonLength = Math.ceil(jsonBuffer.length / 4) * 4;
  const paddedJson = Buffer.alloc(paddedJsonLength, 0x20);
  jsonBuffer.copy(paddedJson);

  const totalLength = 12 + 8 + paddedJsonLength;
  const buffer = Buffer.alloc(totalLength);
  buffer.write('glTF', 0, 4, 'utf8');
  buffer.writeUInt32LE(2, 4);
  buffer.writeUInt32LE(totalLength, 8);
  buffer.writeUInt32LE(paddedJsonLength, 12);
  buffer.writeUInt32LE(0x4e4f534a, 16);
  paddedJson.copy(buffer, 20);
  return buffer;
}

test('编辑器读取并保留 string 类型模型脚本参数', async (t) => {
  const output = await fs.mkdtemp(path.resolve('node_modules/.string-parameter-'));
  t.after(async () => {
    if (path.dirname(output) !== path.resolve('node_modules') || !path.basename(output).startsWith('.string-parameter-')) throw Error('invalid fixture output');
    await fs.rm(output, { recursive: true, force: true });
  });
  // Vite 8 的开发 SSR runner 在此依赖链挂起；沿用参数恢复测试的实际 SSR 构建入口。
  await build({ configFile: false, publicDir: false, logLevel: 'silent', build: { ssr: true, outDir: output,
    rollupOptions: { input: { parameters: 'src/editor/model/modelParameters.ts', scanner: 'electron/ipc/modelPackageScanner.ts' },
      output: { entryFileNames: '[name].mjs' } } } });
  const [modelParameters, scanner] = await Promise.all(['parameters', 'scanner']
    .map(name => import(pathToFileURL(path.join(output, name + '.mjs')))));

  await t.test('显式 modelParameters schema 接受空字符串默认值并保留原始内容', () => {
    const config = modelParameters.normalizeModelParameterConfig({
      schema: 'babylon-editor.model-parameters',
      version: 1,
      parameters: [{
        key: 'displayText',
        label: '显示文本',
        type: 'string',
        defaultValue: '',
      }],
      bindings: [],
    });

    assert.ok(config);
    assert.deepEqual(config.parameters[0], {
      key: 'displayText',
      label: '显示文本',
      unit: undefined,
      type: 'string',
      defaultValue: '',
    });
    assert.equal(modelParameters.sanitizeModelParameterValue(config.parameters[0], '  A-01  '), '  A-01  ');
    assert.equal(modelParameters.sanitizeModelParameterValue(config.parameters[0], 123), '');
  });

  await t.test('仅含 parameterScripts 的模型包会生成 string 参数配置', async (subtest) => {
    const rootPath = await fs.mkdtemp(path.join(os.tmpdir(), 'babylon-string-parameter-'));
    subtest.after(async () => fs.rm(rootPath, { recursive: true, force: true }));

    const packagePath = path.join(rootPath, 'StringParameterModel');
    await fs.mkdir(packagePath, { recursive: true });
    await fs.writeFile(path.join(packagePath, 'StringParameterModel.glb'), createMinimalGlbBuffer());
    await fs.writeFile(path.join(packagePath, 'meta.json'), JSON.stringify({
      parameterScripts: [{
        fields: [
          { key: 'deviceName', label: '设备名称', type: 'string', defaultValue: '测试模型' },
          { key: 'displayText', label: '显示文本', type: 'string', defaultValue: 'A-01' },
        ],
      }],
    }, null, 2));

    const result = await scanner.scanModelPackage(packagePath);
    assert.ok(result.asset);
    assert.deepEqual(result.asset.parameterConfig?.parameters, [{
      key: 'displayText',
      label: '显示文本',
      type: 'string',
      defaultValue: 'A-01',
    }]);
  });

  await t.test('参数同步脚本会把普通 string 字段写入 modelParameters', async (subtest) => {
    const rootPath = await fs.mkdtemp(path.join(os.tmpdir(), 'babylon-string-sync-'));
    subtest.after(async () => fs.rm(rootPath, { recursive: true, force: true }));

    const packagePath = path.join(rootPath, 'StringParameterModel');
    await fs.mkdir(packagePath, { recursive: true });
    await fs.writeFile(path.join(packagePath, 'meta.json'), JSON.stringify({
      parameterScripts: [{
        fields: [
          { key: 'deviceName', label: '设备名称', type: 'string', defaultValue: '测试模型' },
          { key: 'displayText', label: '显示文本', type: 'string', defaultValue: '' },
        ],
      }],
    }, null, 2));

    await execFileAsync(process.execPath, [
      path.resolve('scripts/sync-model-parameters-from-scripts.mjs'),
      rootPath,
      '--write',
    ], { cwd: process.cwd() });

    const metadata = JSON.parse(await fs.readFile(path.join(packagePath, 'meta.json'), 'utf8'));
    assert.deepEqual(metadata.modelParameters.parameters, [{
      key: 'displayText',
      label: '显示文本',
      type: 'string',
      defaultValue: '',
    }]);
  });
});

function buildPlaceholderTestFields() {
  return [
    {
      key: 'codeText',
      label: '编号',
      type: 'string',
      defaultValue: '',
      placeholder: '  字段文本提示  ',
      configuration: { placeholder: '  配置文本提示  ' },
    },
    {
      key: 'panelWidth',
      label: '宽度',
      type: 'number',
      defaultValue: 1,
      placeholder: '   ',
      configuration: { placeholder: '  配置数字提示  ' },
    },
    {
      key: 'offsetPos',
      label: '偏移',
      type: 'vector3',
      defaultValue: { x: 0, y: 0, z: 0 },
      placeholder: 42,
      configuration: { placeholder: '  配置向量提示  ' },
    },
    {
      key: 'surfaceTex',
      label: '贴图',
      type: 'texture',
      defaultValue: 'tex.png',
      configuration: { placeholder: '  配置贴图提示  ' },
    },
    {
      key: 'enabledFlag',
      label: '启用',
      type: 'boolean',
      defaultValue: true,
      placeholder: '  字段开关提示  ',
    },
    {
      key: 'runMode',
      label: '模式',
      type: 'enum',
      defaultValue: 'auto',
      options: [{ value: 'auto', label: '自动' }],
      placeholder: '  字段选项提示  ',
    },
    {
      key: 'tintColor',
      label: '颜色',
      type: 'color',
      defaultValue: '#ffffff',
      placeholder: '  字段颜色提示  ',
    },
    {
      key: 'ignoredText',
      label: '忽略提示',
      type: 'string',
      defaultValue: '',
      placeholder: '   ',
      configuration: { placeholder: 999 },
    },
    {
      key: 'plainNumber',
      label: '无提示数字',
      type: 'number',
      defaultValue: 2,
    },
  ];
}

function assertPlaceholderMap(parameters) {
  const byKey = new Map(parameters.map((item) => [item.key, item]));
  assert.equal(byKey.get('codeText')?.placeholder, '字段文本提示');
  assert.equal(byKey.get('panelWidth')?.placeholder, '配置数字提示');
  assert.equal(byKey.get('offsetPos')?.placeholder, '配置向量提示');
  assert.equal(byKey.get('surfaceTex')?.placeholder, '配置贴图提示');
  assert.equal(byKey.get('enabledFlag')?.placeholder, '字段开关提示');
  assert.equal(byKey.get('runMode')?.placeholder, '字段选项提示');
  assert.equal(byKey.get('tintColor')?.placeholder, '字段颜色提示');
  assert.equal(Object.hasOwn(byKey.get('ignoredText'), 'placeholder'), false);
  assert.equal(Object.hasOwn(byKey.get('plainNumber'), 'placeholder'), false);
}

test('模型参数全链路读取、同步并渲染 placeholder 属性', async (t) => {
  const output = await fs.mkdtemp(path.resolve('node_modules/.string-parameter-'));
  const previousWindow = globalThis.window;
  globalThis.window ??= { addEventListener() {}, removeEventListener() {} };
  t.after(async () => {
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
    if (
      path.dirname(output) !== path.resolve('node_modules')
      || !path.basename(output).startsWith('.string-parameter-')
    ) {
      throw Error('invalid fixture output');
    }
    await fs.rm(output, { recursive: true, force: true });
  });

  await build({
    configFile: false,
    publicDir: false,
    logLevel: 'silent',
    ssr: { noExternal: ['@linkiez/dxf-renew', /^lodash\//] },
    build: {
      ssr: true,
      outDir: output,
      rollupOptions: {
        input: {
          parameters: 'src/editor/model/modelParameters.ts',
          scanner: 'electron/ipc/modelPackageScanner.ts',
          inspector: 'src/editor/panels/ModelParametersInspector.tsx',
        },
        output: { entryFileNames: '[name].mjs' },
      },
    },
  });
  const [modelParameters, scanner, inspector] = await Promise.all(
    ['parameters', 'scanner', 'inspector'].map((name) =>
      import(pathToFileURL(path.join(output, `${name}.mjs`)))),
  );

  await t.test('normalizeModelParameterConfig 读取并 trim 有效 placeholder', () => {
    const config = modelParameters.normalizeModelParameterConfig({
      schema: 'babylon-editor.model-parameters',
      version: 1,
      parameters: [
        {
          key: 'strWithPh',
          label: '文本',
          type: 'string',
          defaultValue: '',
          placeholder: '  请输入文本  ',
        },
        {
          key: 'numWithPh',
          label: '数值',
          type: 'number',
          defaultValue: 1,
          placeholder: '  请输入数值  ',
        },
        {
          key: 'vecWithPh',
          label: '向量',
          type: 'vector3',
          defaultValue: { x: 0, y: 0, z: 0 },
          placeholder: '  请输入坐标  ',
        },
        {
          key: 'texWithPh',
          label: '贴图',
          type: 'texture',
          defaultValue: 'tex.png',
          placeholder: '  请输入贴图  ',
        },
        { key: 'blankSpace', label: '空格', type: 'string', defaultValue: '', placeholder: '   ' },
        { key: 'emptyStr', label: '空串', type: 'string', defaultValue: '', placeholder: '' },
        { key: 'numPh', label: '数字', type: 'number', defaultValue: 0, placeholder: 123 },
        { key: 'boolPh', label: '布尔', type: 'boolean', defaultValue: false, placeholder: true },
        { key: 'nullPh', label: '空值', type: 'color', defaultValue: '#000000', placeholder: null },
        {
          key: 'objPh',
          label: '对象',
          type: 'enum',
          defaultValue: 'a',
          options: [{ value: 'a', label: 'A' }],
          placeholder: { text: 'bad' },
        },
      ],
      bindings: [],
    });

    assert.ok(config);
    const byKey = new Map(config.parameters.map((item) => [item.key, item]));
    assert.equal(byKey.get('strWithPh')?.placeholder, '请输入文本');
    assert.equal(byKey.get('numWithPh')?.placeholder, '请输入数值');
    assert.equal(byKey.get('vecWithPh')?.placeholder, '请输入坐标');
    assert.equal(byKey.get('texWithPh')?.placeholder, '请输入贴图');
    for (const key of ['blankSpace', 'emptyStr', 'numPh', 'boolPh', 'nullPh', 'objPh']) {
      assert.equal(Object.hasOwn(byKey.get(key), 'placeholder'), false, key);
    }
  });

  await t.test('scanModelPackage 读取 field/configuration 的 placeholder', async (subtest) => {
    const rootPath = await fs.mkdtemp(path.join(os.tmpdir(), 'babylon-ph-scan-'));
    subtest.after(async () => fs.rm(rootPath, { recursive: true, force: true }));

    const packagePath = path.join(rootPath, 'PlaceholderModel');
    await fs.mkdir(packagePath, { recursive: true });
    await fs.writeFile(path.join(packagePath, 'PlaceholderModel.glb'), createMinimalGlbBuffer());
    await fs.writeFile(path.join(packagePath, 'meta.json'), JSON.stringify({
      parameterScripts: [{ fields: buildPlaceholderTestFields() }],
    }, null, 2));

    const result = await scanner.scanModelPackage(packagePath);
    assert.ok(result.asset?.parameterConfig);
    assertPlaceholderMap(result.asset.parameterConfig.parameters);
  });

  await t.test('参数同步脚本同步 field/configuration 的 placeholder', async (subtest) => {
    const rootPath = await fs.mkdtemp(path.join(os.tmpdir(), 'babylon-ph-sync-'));
    subtest.after(async () => fs.rm(rootPath, { recursive: true, force: true }));

    const packagePath = path.join(rootPath, 'PlaceholderModel');
    await fs.mkdir(packagePath, { recursive: true });
    await fs.writeFile(path.join(packagePath, 'meta.json'), JSON.stringify({
      parameterScripts: [{ fields: buildPlaceholderTestFields() }],
    }, null, 2));

    await execFileAsync(process.execPath, [
      path.resolve('scripts/sync-model-parameters-from-scripts.mjs'),
      rootPath,
      '--write',
    ], { cwd: process.cwd() });

    const metadata = JSON.parse(await fs.readFile(path.join(packagePath, 'meta.json'), 'utf8'));
    assertPlaceholderMap(metadata.modelParameters.parameters);
  });

  await t.test('ModelParametersInspector 仅向支持控件输出 placeholder 属性', () => {
    const config = {
      schema: 'babylon-editor.model-parameters',
      version: 1,
      parameters: [
        { key: 'w', label: '宽度', type: 'number', defaultValue: 1, placeholder: '输入宽度' },
        { key: 'c', label: '编号', type: 'string', defaultValue: '', placeholder: '输入编号' },
        {
          key: 'v',
          label: '坐标',
          type: 'vector3',
          defaultValue: { x: 0, y: 0, z: 0 },
          placeholder: '输入坐标',
        },
        {
          key: 't',
          label: '自定义贴图',
          type: 'texture',
          defaultValue: '',
          placeholder: '输入贴图',
        },
        { key: 'wPlain', label: '裸数字', type: 'number', defaultValue: 1 },
        { key: 'cPlain', label: '裸文本', type: 'string', defaultValue: '' },
        {
          key: 'vPlain',
          label: '裸向量',
          type: 'vector3',
          defaultValue: { x: 0, y: 0, z: 0 },
        },
        { key: 'tPlain', label: '裸贴图', type: 'texture', defaultValue: '' },
        { key: 'col', label: '主色', type: 'color', defaultValue: '#ffffff', placeholder: '主色' },
        { key: 'flag', label: '开关', type: 'boolean', defaultValue: false, placeholder: '开关' },
        {
          key: 'mode',
          label: '模式',
          type: 'enum',
          defaultValue: 'a',
          options: [{ value: 'a', label: 'A' }],
          placeholder: '模式',
        },
        {
          key: 'tOpt',
          label: '可选贴图',
          type: 'texture',
          defaultValue: 'a.png',
          options: [{ value: 'a.png', label: 'A' }],
          placeholder: '可选贴图',
        },
      ],
      bindings: [],
    };
    const modelAsset = {
      sourcePath: 'C:/Models/PlaceholderModel.glb',
      sourceUrl: 'editor-asset://local/PlaceholderModel.glb',
      parameterConfig: config,
      parameterValues: modelParameters.createDefaultModelParameterValues(config),
    };
    const html = renderToStaticMarkup(
      createElement(inspector.ModelParametersInspector, { modelAsset }),
    );

    assert.match(html, /<span>宽度<\/span><input[^>]*type="number"[^>]*placeholder="输入宽度"/);
    assert.match(html, /<span>编号<\/span><input[^>]*type="text"[^>]*placeholder="输入编号"/);
    const texLabel = '<span class="texture-parameter-label">';
    assert.match(html, new RegExp(
      `${texLabel}自定义贴图<\\/span>[\\s\\S]*?<input[^>]*type="text"[^>]*placeholder="输入贴图"`,
    ));
    const vecMatch = html.match(/<fieldset[^>]*><legend>坐标<\/legend>[\s\S]*?<\/fieldset>/);
    assert.ok(vecMatch);
    assert.equal(vecMatch[0].match(/placeholder="输入坐标"/g)?.length, 3);

    const totalPlaceholders = html.match(/\bplaceholder="/g) ?? [];
    assert.equal(totalPlaceholders.length, 6);
    assert.match(html, /<span>裸数字<\/span><input(?![^>]*placeholder=)[^>]*>/);
    assert.match(html, /<span>裸文本<\/span><input(?![^>]*placeholder=)[^>]*>/);
    assert.match(html, new RegExp(
      `${texLabel}裸贴图<\\/span>(?:(?!<input).)*<input(?![^>]*placeholder=)[^>]*>`,
    ));
    const plainVec = html.match(/<fieldset[^>]*><legend>裸向量<\/legend>[\s\S]*?<\/fieldset>/);
    assert.ok(plainVec);
    assert.doesNotMatch(plainVec[0], /\bplaceholder=/);
    assert.match(html, /<span>主色<\/span><input(?![^>]*placeholder=)[^>]*type="color"[^>]*>/);
    assert.match(html, /<span>开关<\/span><input(?![^>]*placeholder=)[^>]*type="checkbox"[^>]*>/);
    assert.match(html, /<span>模式<\/span><select(?![^>]*placeholder=)[^>]*>/);
    assert.match(html, new RegExp(
      `${texLabel}可选贴图<\\/span>(?:(?!<select).)*<select(?![^>]*placeholder=)[^>]*>`,
    ));
  });
});
