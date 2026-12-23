import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { hashModelRuntimeConfiguration } from '../electron/shared/modelRuntimeCapabilities.ts';
import { scanModelPackages } from './scan-model-script-patterns.mjs';

const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true });
const decodeStrictUtf8 = (bytes) => {
  const text = UTF8_DECODER.decode(bytes);
  return text.startsWith('\uFEFF') ? text.slice(1) : text;
};
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const inside = (root, file) => { const relative = path.relative(root, file); return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative)); };
function json(value) {
  if (typeof value === 'number') { assert.ok(Number.isFinite(value)); return Object.is(value, -0) ? '-0' : JSON.stringify(value); }
  if (!value || typeof value !== 'object') return JSON.stringify(value);
  return Array.isArray(value) ? '[' + value.map(json).join(',') + ']'
    : '{' + Object.entries(value).map(([key, item]) => JSON.stringify(key) + ':' + json(item)).join(',') + '}';
}

function readGlbHeaderJson(bytes) {
  assert.ok(bytes.length >= 20 && bytes.readUInt32LE(0) === 0x46546c67 && bytes.readUInt32LE(4) === 2, '仅支持GLB2');
  assert.equal(bytes.readUInt32LE(8), bytes.length);
  const size = bytes.readUInt32LE(12);
  assert.ok(size <= 64 * 1024 ** 2 && size % 4 === 0 && 20 + size <= bytes.length);
  assert.equal(bytes.readUInt32LE(16), 0x4e4f534a);
  return { size, json: JSON.parse(decodeStrictUtf8(bytes.subarray(20, 20 + size))) };
}

/** 仅替换 GLB JSON 块中的声明，原二进制及所有后续块逐字节保留。 */
export function embedRuntimeCapabilities(bytes, capability) {
  const { size, json: original } = readGlbHeaderJson(bytes);
  const updated = structuredClone(original);
  assert.ok(updated.asset && typeof updated.asset === 'object' && !Array.isArray(updated.asset));
  assert.ok(updated.asset.extras == null || (typeof updated.asset.extras === 'object' && !Array.isArray(updated.asset.extras)));
  updated.asset.extras = { ...updated.asset.extras, runtimeCapabilities: capability };
  const text = Buffer.from(json(updated));
  const padded = Buffer.alloc(Math.ceil(text.length / 4) * 4, 0x20); text.copy(padded);
  const output = Buffer.concat([bytes.subarray(0, 12), Buffer.alloc(8), padded, bytes.subarray(20 + size)]);
  output.writeUInt32LE(output.length, 8); output.writeUInt32LE(padded.length, 12); output.writeUInt32LE(0x4e4f534a, 16);
  const comparison = structuredClone(updated);
  if (original.asset.extras === undefined) delete comparison.asset.extras;
  else comparison.asset.extras = structuredClone(original.asset.extras);
  assert.deepEqual(comparison, original, '声明不得改变模型语义');
  assert.ok(output.subarray(20 + padded.length).equals(bytes.subarray(20 + size)), '二进制块必须保持');
  return output;
}

/**
 * 批量只读审核目录内所有模型包，输出“只读几何候选”、“只读材质候选”、
 * “cloneDetachedModelMaterial 迁移候选”的完整审核报告与手工声明建议；
 * 绝不自动篡改或静默写入任何生产模型包。
 */
export async function auditModelPackagesForCapabilities(targets) {
  const scanReport = await scanModelPackages(targets);
  const recommendations = scanReport.packages.map(pkg => {
    const flags = [];
    if (pkg.categories.readonlyGeometryCandidate) flags.push('--acknowledge-readonly-geometry');
    if (pkg.categories.readonlyMaterialCandidate) flags.push('--acknowledge-readonly-materials');
    return {
      packageDir: pkg.packageDir,
      glbFile: pkg.glbFile,
      alreadyDeclared: pkg.alreadyDeclared,
      categories: pkg.categories,
      materialSummary: pkg.materialSummary,
      materialCloneSummary: pkg.materialCloneSummary,
      riskReasons: pkg.riskReasons,
      recommendedAction: pkg.recommendedAction,
      suggestedDeclarationFlags: flags,
    };
  });
  return {
    ...scanReport,
    mutatedPackages: 0,
    authorDeclarationRequired: true,
    recommendations,
  };
}

/** 显式作者契约工具，不根据扫描结果自动宣称任意脚本只读。原包不写入，目标必须全新。 */
export async function declareReadonlyPackage({
  scene,
  entityId,
  output,
  acknowledgeReadonlyGeometry = false,
  acknowledgeReadonlyMaterials = false,
}) {
  assert.ok(
    acknowledgeReadonlyGeometry === true || acknowledgeReadonlyMaterials === true,
    '必须显式确认至少一项只读声明（--acknowledge-readonly-geometry 或 --acknowledge-readonly-materials）',
  );
  const document = JSON.parse(decodeStrictUtf8(await fs.readFile(scene)));
  const model = document.scene?.entities?.[entityId]?.components?.modelAsset;
  assert.ok(model && typeof model.sourcePath === 'string' && /\.glb$/i.test(model.sourcePath), '请选择本地GLB模型实体');
  const sourceFile = path.resolve(model.sourcePath), root = path.dirname(sourceFile), target = path.resolve(output);
  assert.ok(!inside(root, target) && !inside(target, root), '新目录不能与原模型包互相包含');
  assert.equal((await fs.lstat(root)).isSymbolicLink(), false, '源包不能是Junction');
  const files = [];
  let totalBytes = 0;
  async function collect(directory) {
    for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
      const file = path.join(directory, entry.name), stat = await fs.lstat(file);
      assert.equal(stat.isSymbolicLink(), false, '模型包不能包含符号链接/Junction');
      if (stat.isDirectory()) await collect(file);
      else {
        assert.ok(stat.isFile()); files.push(file); totalBytes += stat.size;
        assert.ok(files.length <= 4096 && totalBytes <= 512 * 1024 ** 2, '候选包超出工具预算');
      }
    }
  }
  await collect(root);
  const scripts = {};
  for (const script of model.scriptAssets ?? []) {
    const file = path.resolve(script.path);
    assert.ok(inside(root, file) && files.includes(file), '脚本必须位于完整原包内');
    assert.equal(script.name, path.basename(file));
    assert.ok(!Object.hasOwn(scripts, script.name), '脚本名必须唯一');
    scripts[script.name] = hash(new TextEncoder().encode(decodeStrictUtf8(await fs.readFile(file))));
  }
  const sourceBytes = await fs.readFile(sourceFile);
  if (acknowledgeReadonlyMaterials) {
    assert.equal(Object.keys(scripts).length, 0, '带外置脚本的模型禁止声明 materials: "shared-readonly"');
    assert.equal((model.parameterScriptMetadata ?? []).length, 0, '含参数脚本元数据的模型禁止声明只读材质');
    assert.equal((model.animationScriptMetadata ?? []).length, 0, '含动画脚本元数据的模型禁止声明只读材质');
    const { json: glbJson } = readGlbHeaderJson(sourceBytes);
    assert.equal(Array.isArray(glbJson.animations) ? glbJson.animations.length : 0, 0, '含动画的 GLB 禁止声明只读材质');
  }
  const capability = {
    version: 1,
    geometry: acknowledgeReadonlyGeometry ? 'shared-readonly' : 'owned',
    materials: acknowledgeReadonlyMaterials ? 'shared-readonly' : 'owned',
    configurationSha256: await hashModelRuntimeConfiguration(model),
    scripts,
  };
  const candidate = embedRuntimeCapabilities(sourceBytes, capability);
  const metadataPath = path.join(root, 'meta.json');
  const metadata = files.includes(metadataPath) ? JSON.parse(decodeStrictUtf8(await fs.readFile(metadataPath))) : {};
  assert.ok(metadata && typeof metadata === 'object' && !Array.isArray(metadata));
  await fs.mkdir(target);
  for (const file of files) {
    const destination = path.join(target, path.relative(root, file));
    await fs.mkdir(path.dirname(destination), { recursive: true });
    await fs.copyFile(file, destination, 1);
  }
  await fs.writeFile(path.join(target, path.basename(sourceFile)), candidate);
  await fs.writeFile(path.join(target, 'meta.json'), json({ ...metadata, runtimeCapabilities: capability }) + '\n');
  assert.equal(hash(await fs.readFile(sourceFile)), hash(sourceBytes), '原GLB必须不变');
  return { output: target, runtimeCapabilities: capability, sourceSha256: hash(sourceBytes), candidateSha256: hash(candidate),
    binaryPreserved: true, authorDeclarationOnly: true, requiresBehaviorAcceptance: true };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      audit: { type: 'boolean', default: false },
      scene: { type: 'string' },
      entity: { type: 'string' },
      output: { type: 'string' },
      'acknowledge-readonly-geometry': { type: 'boolean', default: false },
      'acknowledge-readonly-materials': { type: 'boolean', default: false },
    },
  });
  if (values.audit) {
    assert.ok(positionals.length > 0, '--audit 模式下请至少传入一个模型包目录或 GLB 路径');
    console.log(JSON.stringify(await auditModelPackagesForCapabilities(positionals), null, 2));
  } else {
    assert.ok(values.scene && values.entity && values.output, '--scene、--entity、--output必填（或使用 --audit <目录...> 执行只读批量诊断）');
    console.log(JSON.stringify(await declareReadonlyPackage({
      scene: values.scene,
      entityId: values.entity,
      output: values.output,
      acknowledgeReadonlyGeometry: values['acknowledge-readonly-geometry'],
      acknowledgeReadonlyMaterials: values['acknowledge-readonly-materials'],
    }), null, 2));
  }
}
