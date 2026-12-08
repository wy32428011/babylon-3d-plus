import assert from 'node:assert/strict';
import { readFileSync, existsSync, statSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import ts from 'typescript';
import { createServer } from 'vite';

const fixture = [
  '0', 'SECTION', '2', 'HEADER', '9', '$INSUNITS', '70', '4', '0', 'ENDSEC',
  '0', 'SECTION', '2', 'ENTITIES',
  '0', 'LINE', '8', 'OUTLINE', '10', '0', '20', '0', '11', '1000', '21', '2000',
  '0', 'ENDSEC', '0', 'EOF', '',
].join('\n');

async function createCadServer(t, parserGate) {
  const transformed = [];
  const server = await createServer({ configFile: false, root: process.cwd(),
    server: { middlewareMode: true, hmr: false, watch: null }, optimizeDeps: { noDiscovery: true },
    ssr: { noExternal: ['@linkiez/dxf-renew'] },
    plugins: [{ name: 'cad-lazy-module-observer',
      async load(id) {
        if (id.endsWith('/cadReferenceParser.ts') && parserGate) {
          parserGate.started();
          await parserGate.wait;
        }
        return null;
      },
      transform(_source, id) { transformed.push(id.replaceAll('\\', '/')); return null; },
    }],
  });
  t.after(() => server.close());
  return { server, transformed };
}

test('纯几何、缓存、Worker分流及流式模块不加载精确解析器，小文件实际解析才加载', async t => {
  const { server, transformed } = await createCadServer(t);
  const client = await server.ssrLoadModule('/src/editor/cad/cadReferenceWorkerClient.ts');
  const core = await server.ssrLoadModule('/src/editor/cad/cadReferenceCore.ts');
  const stream = await server.ssrLoadModule('/src/editor/cad/cadReferenceLargeDxf.ts');
  assert.equal(typeof core.convertParsedCadReferenceDxf, 'function');
  assert.equal(typeof stream.parseCadReferenceDxfStream, 'function');
  assert.equal(client.shouldParseCadReferenceDxfInWorker(1024), false);
  assert.ok(!transformed.some(id => /cadReferenceParser|@linkiez\/dxf-renew/.test(id)), transformed.join('\n'));
  const result = await client.parseCadReferenceDxfForImport({ sourceUrl: 'cad://small', fileSizeBytes: 1024,
    readSmallFileText: async () => fixture, onProgress() {} });
  assert.equal(result.polylineCount, 1);
  assert.equal(result.pointCount, 2);
  assert.equal(result.unitScaleToMeters, 0.001);
  assert.deepEqual(result.bounds.size, { x: 1, y: 0, z: 2 });
  assert.ok(transformed.some(id => id.endsWith('/cadReferenceParser.ts')));
  assert.ok(transformed.some(id => id.includes('@linkiez/dxf-renew')));
});

test('同步兼容入口保留解析结果、单位覆盖和与生产Core共用的一次性缓存', async t => {
  const { server } = await createCadServer(t);
  const facade = await server.ssrLoadModule('/src/editor/cad/cadReference.ts');
  const core = await server.ssrLoadModule('/src/editor/cad/cadReferenceCore.ts');
  const parsed = facade.parseCadReferenceDxf(fixture);
  assert.equal(parsed instanceof Promise, false);
  assert.equal(parsed.unitScaleToMeters, 0.001);
  assert.deepEqual(parsed.bounds.size, { x: 1, y: 0, z: 2 });
  assert.deepEqual(facade.parseCadReferenceDxf(fixture, { unitScaleToMeters: 1 }).bounds.size, { x: 1000, y: 0, z: 2000 });
  facade.rememberCadReferenceParseResult('cad://shared-cache', parsed);
  assert.equal(core.consumeCadReferenceParseResult('cad://shared-cache', 0.001), parsed);
  assert.equal(facade.consumeCadReferenceParseResult('cad://shared-cache', 0.001), null);
});

test('精确解析器下载期间取消后不继续解析小文件', async t => {
  const started = Promise.withResolvers(), gate = Promise.withResolvers();
  const { server } = await createCadServer(t, { started: started.resolve, wait: gate.promise });
  const client = await server.ssrLoadModule('/src/editor/cad/cadReferenceWorkerClient.ts');
  const controller = new AbortController();
  const result = client.parseCadReferenceDxfForImport({ sourceUrl: 'cad://cancel', fileSizeBytes: 1024,
    signal: controller.signal, readSmallFileText: async () => 'not a valid DXF', onProgress() {} });
  const rejection = assert.rejects(result, { name: 'AbortError' });
  await started.promise;
  controller.abort();
  gate.resolve();
  await rejection;
});

function staticDependencyGraph(entry) {
  const files = new Set(), external = new Set(), pending = [path.resolve(entry)];
  while (pending.length) {
    const file = pending.pop();
    if (files.has(file)) continue;
    files.add(file);
    const ast = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
    for (const statement of ast.statements) {
      if (!ts.isImportDeclaration(statement) && !ts.isExportDeclaration(statement)) continue;
      if (!statement.moduleSpecifier || !ts.isStringLiteral(statement.moduleSpecifier) || statement.isTypeOnly) continue;
      const clause = ts.isImportDeclaration(statement) ? statement.importClause : statement.exportClause;
      if (clause?.isTypeOnly) continue;
      const bindings = clause?.namedBindings ?? clause;
      if (!clause?.name && bindings && (ts.isNamedImports(bindings) || ts.isNamedExports(bindings))
        && bindings.elements.length && bindings.elements.every(item => item.isTypeOnly)) continue;
      const specifier = statement.moduleSpecifier.text;
      if (!specifier.startsWith('.')) { external.add(specifier); continue; }
      const resolved = path.resolve(path.dirname(file), specifier);
      const candidates = [resolved, ...['.ts', '.tsx', '.cts', '.js', '/index.ts', '/index.tsx'].map(extension => resolved + extension)];
      if (resolved.endsWith('.js')) candidates.unshift(resolved.slice(0, -3) + '.ts');
      const target = candidates.find(candidate => existsSync(candidate) && statSync(candidate).isFile());
      if (target && /\.[cm]?[jt]sx?$/.test(target)) pending.push(target);
    }
  }
  return { files: [...files].map(file => file.replaceAll('\\', '/')), external };
}

test('真实生产入口静态依赖图不再到达兼容facade、精确解析器或第三方DXF parser', t => {
  for (const entry of ['src/editor/store/editorStore.ts', 'src/runtime/babylon/SceneRuntime.ts', 'src/editor/cad/cadReference.worker.ts']) {
    const graph = staticDependencyGraph(entry);
    assert.ok(!graph.files.some(file => /\/cadReference(?:Parser)?\.ts$/.test(file)), entry);
    assert.ok(!graph.external.has('@linkiez/dxf-renew'), entry);
    t.diagnostic(`${entry}: ${graph.files.length} 个静态源码模块，DXF parser 不可达`);
  }
});

function createOutlierDxfFixture({ outlierX, outlierY, includeAnnotation = false }) {
  const blockLines = [];
  for (let index = 0; index < 40; index += 1) {
    blockLines.push(
      '0', 'LINE', '8', 'MAIN_BLOCK',
      '10', String(index * 10), '20', '0',
      '11', String(index * 10), '21', '200',
    );
  }
  const directLines = [];
  for (let index = 0; index < 20; index += 1) {
    directLines.push(
      '0', 'LINE', '8', 'MAIN_DIRECT',
      '10', String(2_200_000 + index * 20), '20', '700000',
      '11', String(2_200_000 + index * 20), '21', '700200',
    );
  }
  const annotation = includeAnnotation
    ? ['0', 'TEXT', '8', 'LABEL', '10', '2200200', '20', '700100', '40', '20', '1', 'MAIN_TAG']
    : [];
  return [
    '0', 'SECTION', '2', 'HEADER', '9', '$INSUNITS', '70', '4', '0', 'ENDSEC',
    '0', 'SECTION', '2', 'BLOCKS',
    '0', 'BLOCK', '8', '0', '2', 'UNIT_CELL', '3', 'UNIT_CELL', '70', '0', '10', '0', '20', '0',
    ...blockLines,
    '0', 'ENDBLK',
    '0', 'ENDSEC',
    '0', 'SECTION', '2', 'ENTITIES',
    '0', 'INSERT', '8', 'MAIN_INSERT', '2', 'UNIT_CELL', '10', '2200000', '20', '700000',
    ...directLines,
    '0', 'LINE', '8', 'STRAY_OUTLIER',
    '10', String(outlierX), '20', String(outlierY),
    '11', String(outlierX), '21', String(outlierY + 100),
    ...annotation,
    '0', 'ENDSEC', '0', 'EOF', '',
  ].join('\n');
}

function createBalancedTwoClusterDxfFixture() {
  const lines = [];
  for (let index = 0; index < 30; index += 1) {
    lines.push(
      '0', 'LINE', '8', 'WEST',
      '10', String(index * 10), '20', '0',
      '11', String(index * 10), '21', '100',
      '0', 'LINE', '8', 'EAST',
      '10', String(10_000 + index * 10), '20', '0',
      '11', String(10_000 + index * 10), '21', '100',
    );
  }
  return [
    '0', 'SECTION', '2', 'HEADER', '9', '$INSUNITS', '70', '6', '0', 'ENDSEC',
    '0', 'SECTION', '2', 'ENTITIES',
    ...lines,
    '0', 'ENDSEC', '0', 'EOF', '',
  ].join('\n');
}

function openDxfTextAsResponse(text) {
  const bytes = new TextEncoder().encode(text);
  return () => Promise.resolve(new Response(bytes, { headers: { 'content-length': String(bytes.byteLength) } }));
}

test('存在极少量远方或原点离群飞线时，三条解析路径均以主图居中、保留全部图元并对齐标注原点', async t => {
  const { server } = await createCadServer(t);
  const exactMod = await server.ssrLoadModule('/src/editor/cad/cadReference.ts');
  const largeMod = await server.ssrLoadModule('/src/editor/cad/cadReferenceLargeDxf.ts');

  for (const [label, outlierX, outlierY] of [['远方飞线', 5_350_000, 1_615_000], ['原点残余线', 0, 0]]) {
    const dxf = createOutlierDxfFixture({ outlierX, outlierY, includeAnnotation: true });
    const exact = exactMod.parseCadReferenceDxf(dxf);
    const large = largeMod.parseLargeCadReferenceDxf(dxf);
    const stream = await largeMod.parseCadReferenceDxfStream(openDxfTextAsResponse(dxf), { includeAnnotations: true });

    for (const [mode, result] of [['exact', exact], ['large', large], ['stream', stream]]) {
      assert.equal(result.polylineCount, 61, `${label}/${mode} 不得丢弃离群图元`);
      assert.equal(result.pointCount, 122, `${label}/${mode} 点数必须完整保留`);
      assert.ok(result.contentBounds, `${label}/${mode} 必须输出主体聚焦包围盒 contentBounds`);
      assert.deepEqual(result.contentBounds.center, { x: 0, y: 0.01, z: 0 });
      assert.ok(Math.abs(result.contentBounds.size.x - 0.39) < 1e-4, `${label}/${mode} 主体宽度应贴合主图`);
      assert.ok(Math.abs(result.contentBounds.size.z - 0.2) < 1e-4, `${label}/${mode} 主体深度应贴合主图`);

      const mainLayer = result.layers.find(layer => layer.name === 'MAIN_DIRECT');
      assert.ok(mainLayer, `${label}/${mode} 必须保留主图图层`);
      for (let offset = 0; offset < mainLayer.positions.length; offset += 3) {
        assert.ok(Math.abs(mainLayer.positions[offset]) <= 0.25, `${label}/${mode} 主图 X 应贴近场景原点`);
        assert.ok(Math.abs(mainLayer.positions[offset + 2]) <= 0.25, `${label}/${mode} 主图 Z 应贴近场景原点`);
      }
      assert.ok(result.bounds.size.x > 1000, `${label}/${mode} 全图 bounds 仍真实反映离群线跨度`);
    }

    assert.deepEqual(stream.contentBounds, exact.contentBounds, `${label} stream 与 exact contentBounds 必须一致`);
    assert.deepEqual(large.contentBounds, exact.contentBounds, `${label} large 与 exact contentBounds 必须一致`);
    assert.ok(stream.agvMapOrigin && Math.abs(stream.agvMapOrigin.x - 2200.195) < 1e-3);
    assert.ok(stream.agvMapOrigin && Math.abs(stream.agvMapOrigin.y - 700.1) < 1e-3);
    assert.equal(stream.annotations?.length, 1);
    assert.ok(Math.abs(stream.annotations[0].x - (2200.2 - stream.agvMapOrigin.x)) < 1e-6);
    assert.ok(Math.abs(stream.annotations[0].y - (700.1 - stream.agvMapOrigin.y)) < 1e-6);
  }
});

test('双厂区均衡分布图纸不误触发离群过滤，保持完整几何中心', async t => {
  const { server } = await createCadServer(t);
  const exactMod = await server.ssrLoadModule('/src/editor/cad/cadReference.ts');
  const largeMod = await server.ssrLoadModule('/src/editor/cad/cadReferenceLargeDxf.ts');
  const dxf = createBalancedTwoClusterDxfFixture();

  const exact = exactMod.parseCadReferenceDxf(dxf);
  const large = largeMod.parseLargeCadReferenceDxf(dxf);
  const stream = await largeMod.parseCadReferenceDxfStream(openDxfTextAsResponse(dxf));

  for (const result of [exact, large, stream]) {
    assert.equal(result.contentBounds, undefined);
    assert.deepEqual(result.bounds.center, { x: 0, y: 0.01, z: 0 });
    assert.ok(Math.abs(result.bounds.size.x - 10_290) < 1e-6);
    assert.ok(Math.abs(result.bounds.size.z - 100) < 1e-6);
  }
});
