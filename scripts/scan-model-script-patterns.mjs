import { readFile, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

/**
 * 外置参数化脚本（*.model.ts）与模型包的只读静态诊断扫描器：严禁改写任何脚本或模型包。
 * 用途：
 * 1) 标出逐帧遍历、强制刷新矩阵、重绘动态纹理、getter 副作用、启动期直接材质 .clone() 等热点；
 * 2) 批量分类候选模型包：“只读几何候选”、“只读材质候选”、“cloneDetachedModelMaterial 迁移候选”，
 *    输出精确的 material.clone( 命中点与风险原因供作者人工审核与实测回归。
 * 所有结论均为静态启发式提示，不是运行时安全证明，也不自动修改任何资产。
 */

export const RULES = {
  'per-frame-scene-traversal': '逐帧回调中遍历场景全部网格/节点，或按祖先链反复判断',
  'per-frame-force-world-matrix': '逐帧强制重算世界矩阵或求逆',
  'per-frame-texture-update': '逐帧重绘/上传动态纹理',
  'getter-side-effect': 'getter 内含写入、自增或集合修改，行为依赖被读取的次数',
  'onstart-repeated-material-clone': '初始化阶段（constructor/onStart）直接调用材质 .clone()，可能触发全场 SubMesh dirty 扫描，建议改用 cloneDetachedModelMaterial 或声明只读材质',
  'onstart-material-creation-in-loop': '循环内创建或克隆材质，大场景重复实例化会放大初始化卡顿，建议提取到循环外或复用只读材质',
};

const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true });
const FRAME_OBSERVABLES = new Set(['onBeforeRenderObservable', 'onAfterRenderObservable', 'onBeforeActiveMeshesEvaluationObservable']);
const FRAME_REGISTRARS = new Set(['registerBeforeRender', 'registerAfterRender']);
const FRAME_METHODS = new Set(['onUpdate']);
const INIT_METHODS = new Set(['onStart']);
const LOOP_CALLBACK_METHODS = new Set(['forEach', 'map']);
const MATERIAL_CONSTRUCTOR_NAMES = new Set(['PBRMaterial', 'StandardMaterial', 'MultiMaterial']);
const MATERIAL_TOKENS = new Set(['mat', 'material', 'materials', 'pbr', 'std']);
const NON_MATERIAL_TOKENS = new Set([
  'matrix',
  'matrices',
  'color',
  'colors',
  'vector',
  'vec',
  'quat',
  'quaternion',
  'transform',
  'texture',
  'textures',
  'anim',
  'animation',
  'mesh',
  'meshes',
  'node',
  'nodes',
  'bounds',
  'box',
  'sphere',
  'plane',
  'ray',
  'camera',
  'light',
  'position',
  'rotation',
  'scaling',
  'scale',
]);
const SCENE_COLLECTIONS = new Set(['meshes', 'transformNodes', 'rootNodes', 'lights', 'materials']);
const TRAVERSAL_CALLS = new Set(['getChildMeshes', 'getDescendants', 'isDescendantOf', 'getChildTransformNodes']);
const MUTATING_METHODS = new Set(['push', 'add', 'set', 'delete', 'splice', 'pop', 'shift', 'unshift', 'clear']);
const GEOMETRY_MUTATION_CALLS = new Set([
  'setVerticesData',
  'updateVerticesData',
  'setIndices',
  'updateIndices',
  'bakeTransformIntoVertices',
  'bakeCurrentTransformIntoVertices',
  'makeGeometryUnique',
  'setPositionsForCPUSkinning',
  'thinInstanceSetBuffer',
  'thinInstanceAdd',
  'thinInstanceAddSelf',
  'thinInstanceSetMatrixAt',
  'removeVerticesData',
  'flipFaces',
  'applyToMesh',
]);
const MATERIAL_PROPERTY_MUTATIONS = new Set([
  'albedoColor',
  'diffuseColor',
  'emissiveColor',
  'specularColor',
  'ambientColor',
  'albedoTexture',
  'diffuseTexture',
  'emissiveTexture',
  'bumpTexture',
  'metallicTexture',
  'alpha',
  'roughness',
  'metallic',
  'wireframe',
  'backFaceCulling',
  'transparencyMode',
  'material',
]);
const BINDING_MATERIAL_WRITE_PROPERTIES = new Set(['baseColor', 'emissiveColor', 'alpha', 'baseTexture']);

function decodeStrictUtf8(bytes) {
  const text = UTF8_DECODER.decode(bytes);
  return text.startsWith('\uFEFF') ? text.slice(1) : text;
}

function lineOf(source, node) {
  return source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
}

function calleeName(call) {
  const expression = call.expression;
  if (ts.isIdentifier(expression)) return expression.text;
  if (ts.isPropertyAccessExpression(expression)) return expression.name.text;
  return null;
}

function splitIdentifierTokens(name) {
  return String(name ?? '')
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')
    .split(/[^A-Za-z0-9]+/)
    .map(token => token.replace(/\d+$/, '').toLowerCase())
    .filter(Boolean);
}

/** 收集文件内所有具名函数/方法，供“帧回调可达”分析使用（只做同文件、按名称的保守近似）。 */
function collectNamedFunctions(sourceFile) {
  const functions = new Map();
  const add = (name, node) => { if (name && node) (functions.get(name) ?? functions.set(name, []).get(name)).push(node); };
  const visit = (node) => {
    if (ts.isFunctionDeclaration(node) && node.name) add(node.name.text, node);
    else if (ts.isMethodDeclaration(node) && ts.isIdentifier(node.name)) add(node.name.text, node);
    else if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer
      && (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer))) add(node.name.text, node.initializer);
    else if (ts.isPropertyAssignment(node) && ts.isIdentifier(node.name)
      && (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer))) add(node.name.text, node.initializer);
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return functions;
}

/** 找出帧回调入口：onUpdate 方法，以及传给帧 Observable/registerBeforeRender 的回调。 */
function collectFrameRoots(sourceFile, functions) {
  const roots = new Set();
  for (const name of FRAME_METHODS) for (const node of functions.get(name) ?? []) roots.add(node);
  const visit = (node) => {
    if (ts.isCallExpression(node)) {
      const expression = node.expression;
      const method = ts.isPropertyAccessExpression(expression) ? expression.name.text : null;
      const viaObservable = method === 'add' && ts.isPropertyAccessExpression(expression.expression)
        && FRAME_OBSERVABLES.has(expression.expression.name.text);
      const viaRegistrar = method !== null && FRAME_REGISTRARS.has(method);
      if (viaObservable || viaRegistrar) {
        const callback = node.arguments[0];
        if (callback && (ts.isArrowFunction(callback) || ts.isFunctionExpression(callback))) roots.add(callback);
        else if (callback && ts.isIdentifier(callback)) for (const fn of functions.get(callback.text) ?? []) roots.add(fn);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return roots;
}

/** 从帧入口出发，沿同文件内按名称的直接调用扩展出“每帧可能执行”的函数集合。 */
function expandFrameScope(roots, functions) {
  const scope = new Set(roots);
  const queue = [...roots];
  while (queue.length) {
    const fn = queue.pop();
    const visit = (node) => {
      if (node !== fn && (ts.isFunctionLike(node) && !ts.isArrowFunction(node) && !ts.isFunctionExpression(node))) return;
      if (ts.isCallExpression(node)) {
        const name = calleeName(node);
        for (const target of (name ? functions.get(name) : null) ?? []) {
          if (!scope.has(target)) { scope.add(target); queue.push(target); }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(fn);
  }
  return scope;
}

function isInside(node, scope) {
  for (let current = node.parent; current; current = current.parent) if (scope.has(current)) return true;
  return false;
}

function pushFinding(findings, sourceFile, fileName, rule, node, detail) {
  findings.push({ file: fileName, rule, line: lineOf(sourceFile, node), message: RULES[rule], detail });
}

function collectInitRoots(sourceFile, functions) {
  const roots = new Set();
  for (const name of INIT_METHODS) for (const node of functions.get(name) ?? []) roots.add(node);
  const visit = (node) => {
    if (ts.isConstructorDeclaration(node) && node.body) roots.add(node);
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return roots;
}

function isInsideLoop(node) {
  for (let current = node.parent; current; current = current.parent) {
    if (
      ts.isForStatement(current)
      || ts.isForOfStatement(current)
      || ts.isForInStatement(current)
      || ts.isWhileStatement(current)
      || ts.isDoStatement(current)
    ) return true;
    if (
      (ts.isArrowFunction(current) || ts.isFunctionExpression(current))
      && current.parent
      && ts.isCallExpression(current.parent)
      && current.parent.arguments[0] === current
      && ts.isPropertyAccessExpression(current.parent.expression)
      && LOOP_CALLBACK_METHODS.has(current.parent.expression.name.text)
    ) return true;
  }
  return false;
}

/** 识别直接包裹在 cloneDetachedModelMaterial(...) 内，或处于其旧宿主回退分支中的 material.clone(...)。 */
function isWrappedByDetachedMaterialClone(callNode) {
  for (let current = callNode.parent; current; current = current.parent) {
    if (ts.isCallExpression(current) && calleeName(current) === 'cloneDetachedModelMaterial') return true;
    if (ts.isConditionalExpression(current)) {
      const cond = current.condition;
      const isGuard = ts.isBinaryExpression(cond)
        && ts.isTypeOfExpression(cond.left)
        && ts.isIdentifier(cond.left.expression)
        && cond.left.expression.text === 'cloneDetachedModelMaterial';
      if (isGuard) return true;
    }
    if (ts.isBlock(current) || ts.isSourceFile(current)) break;
  }
  return false;
}

function unwrapExpression(expression) {
  let current = expression;
  while (
    ts.isParenthesizedExpression(current)
    || ts.isAsExpression(current)
    || ts.isNonNullExpression(current)
  ) {
    current = current.expression;
  }
  return current;
}

/** 按标识符词元精确判定材质接收者，避免把 worldMatrix.clone() 或 material.albedoColor.clone() 误判为材质克隆。 */
function matchesMaterialReceiver(expression) {
  const unwrapped = unwrapExpression(expression);
  let targetName = null;
  if (ts.isIdentifier(unwrapped)) targetName = unwrapped.text;
  else if (ts.isPropertyAccessExpression(unwrapped)) targetName = unwrapped.name.text;
  if (!targetName) return false;
  const tokens = splitIdentifierTokens(targetName);
  if (!tokens.length) return false;
  const lastToken = tokens[tokens.length - 1];
  if (NON_MATERIAL_TOKENS.has(lastToken)) return false;
  if (tokens.some(token => NON_MATERIAL_TOKENS.has(token))) return false;
  return tokens.some(token => MATERIAL_TOKENS.has(token));
}

function isMaterialCloneCall(node) {
  return ts.isCallExpression(node)
    && ts.isPropertyAccessExpression(node.expression)
    && node.expression.name.text === 'clone'
    && matchesMaterialReceiver(node.expression.expression);
}

function isMaterialNewExpression(node) {
  if (!ts.isNewExpression(node)) return false;
  const expr = node.expression;
  const name = ts.isIdentifier(expr)
    ? expr.text
    : ts.isPropertyAccessExpression(expr)
      ? expr.name.text
      : null;
  return name !== null && MATERIAL_CONSTRUCTOR_NAMES.has(name);
}

/** 扫描一份脚本源码，返回按行号排序的提示列表。 */
export function scanModelScriptSource(sourceText, fileName = 'script.model.ts') {
  const sourceFile = ts.createSourceFile(fileName, sourceText, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const functions = collectNamedFunctions(sourceFile);
  const frameScope = expandFrameScope(collectFrameRoots(sourceFile, functions), functions);
  const initScope = expandFrameScope(collectInitRoots(sourceFile, functions), functions);
  const findings = [];

  const visit = (node) => {
    const perFrame = frameScope.size > 0 && isInside(node, frameScope);
    const inInit = initScope.size > 0 && isInside(node, initScope);
    if (perFrame && ts.isPropertyAccessExpression(node) && SCENE_COLLECTIONS.has(node.name.text)
      && /(^|[.\s)])(scene|getScene\(\))$/.test(node.expression.getText(sourceFile).replace(/\?$/, ''))) {
      pushFinding(findings, sourceFile, fileName, 'per-frame-scene-traversal', node, node.getText(sourceFile));
    }
    if (perFrame && ts.isCallExpression(node)) {
      const name = calleeName(node);
      if (name && TRAVERSAL_CALLS.has(name)) pushFinding(findings, sourceFile, fileName, 'per-frame-scene-traversal', node, name + '()');
      if (name === 'computeWorldMatrix' && node.arguments[0]?.kind === ts.SyntaxKind.TrueKeyword) {
        pushFinding(findings, sourceFile, fileName, 'per-frame-force-world-matrix', node, 'computeWorldMatrix(true)');
      }
      if (name && /^invert(ToRef)?$/.test(name)) pushFinding(findings, sourceFile, fileName, 'per-frame-force-world-matrix', node, name + '()');
      if (name === 'update' && ts.isPropertyAccessExpression(node.expression) && /texture/i.test(node.expression.expression.getText(sourceFile))) {
        pushFinding(findings, sourceFile, fileName, 'per-frame-texture-update', node, node.expression.getText(sourceFile) + '()');
      }
    }
    if (isMaterialCloneCall(node) && !isWrappedByDetachedMaterialClone(node)) {
      if (inInit) {
        pushFinding(findings, sourceFile, fileName, 'onstart-repeated-material-clone', node, node.getText(sourceFile));
      }
      if (isInsideLoop(node)) {
        pushFinding(findings, sourceFile, fileName, 'onstart-material-creation-in-loop', node, node.getText(sourceFile));
      }
    } else if (isMaterialNewExpression(node) && isInsideLoop(node)) {
      pushFinding(findings, sourceFile, fileName, 'onstart-material-creation-in-loop', node, node.getText(sourceFile));
    }
    if (ts.isGetAccessor(node) && node.body) {
      const locals = new Set();
      const collectLocals = (inner) => {
        if (ts.isVariableDeclaration(inner) && ts.isIdentifier(inner.name)) locals.add(inner.name.text);
        ts.forEachChild(inner, collectLocals);
      };
      collectLocals(node.body);
      const effects = [];
      const inspect = (inner) => {
        const isAssignment = ts.isBinaryExpression(inner)
          && inner.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && inner.operatorToken.kind <= ts.SyntaxKind.LastAssignment;
        const isUpdate = (ts.isPrefixUnaryExpression(inner) || ts.isPostfixUnaryExpression(inner))
          && (inner.operator === ts.SyntaxKind.PlusPlusToken || inner.operator === ts.SyntaxKind.MinusMinusToken);
        const target = isAssignment ? inner.left : isUpdate ? inner.operand : null;
        if (target && !(ts.isIdentifier(target) && locals.has(target.text))) effects.push(inner.getText(sourceFile));
        if (ts.isCallExpression(inner) && ts.isPropertyAccessExpression(inner.expression)
          && MUTATING_METHODS.has(inner.expression.name.text)
          && !(ts.isIdentifier(inner.expression.expression) && locals.has(inner.expression.expression.text))) effects.push(inner.getText(sourceFile));
        ts.forEachChild(inner, inspect);
      };
      inspect(node.body);
      if (effects.length) pushFinding(findings, sourceFile, fileName, 'getter-side-effect', node, effects[0]);
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return findings.sort((a, b) => a.line - b.line || a.rule.localeCompare(b.rule));
}

/**
 * 静态分析单个模型脚本的几何写入、材质写入与直接 material.clone() 命中点，
 * 供批量审核候选模型包（只读几何候选 / cloneDetachedModelMaterial 迁移候选）。
 */
export function analyzeModelScriptCapabilities(sourceText, fileName = 'script.model.ts') {
  const sourceFile = ts.createSourceFile(fileName, sourceText, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const functions = collectNamedFunctions(sourceFile);
  const initScope = expandFrameScope(collectInitRoots(sourceFile, functions), functions);
  const geometryMutationSignals = [];
  const materialMutationSignals = [];
  const materialCloneHits = [];
  let alreadyDetachedCloneCount = 0;

  const visit = (node) => {
    if (ts.isCallExpression(node)) {
      const name = calleeName(node);
      if (name === 'cloneDetachedModelMaterial') {
        alreadyDetachedCloneCount += 1;
      } else if (isMaterialCloneCall(node)) {
        if (!isWrappedByDetachedMaterialClone(node)) {
          const argCount = node.arguments.length;
          const inInit = initScope.size > 0 && isInside(node, initScope);
          const inLoop = isInsideLoop(node);
          const receiverText = node.expression.expression.getText(sourceFile);
          materialCloneHits.push({
            file: fileName,
            line: lineOf(sourceFile, node),
            receiver: receiverText,
            detail: node.getText(sourceFile).replace(/\s+/g, ' '),
            inInit,
            inLoop,
            argCount,
            canMigrateToDetachedClone: argCount === 1,
          });
        }
      }
      if (name && GEOMETRY_MUTATION_CALLS.has(name)) {
        geometryMutationSignals.push({
          file: fileName,
          line: lineOf(sourceFile, node),
          call: name,
          detail: node.getText(sourceFile).replace(/\s+/g, ' ').slice(0, 120),
        });
      }
    } else if (isMaterialNewExpression(node)) {
      materialMutationSignals.push({
        file: fileName,
        line: lineOf(sourceFile, node),
        detail: node.getText(sourceFile).replace(/\s+/g, ' ').slice(0, 120),
      });
    } else if (
      ts.isBinaryExpression(node)
      && node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment
      && node.operatorToken.kind <= ts.SyntaxKind.LastAssignment
      && ts.isPropertyAccessExpression(node.left)
      && MATERIAL_PROPERTY_MUTATIONS.has(node.left.name.text)
    ) {
      materialMutationSignals.push({
        file: fileName,
        line: lineOf(sourceFile, node),
        detail: node.left.getText(sourceFile).replace(/\s+/g, ' ').slice(0, 120),
      });
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);

  const riskReasons = [];
  if (geometryMutationSignals.length > 0) {
    riskReasons.push(`检测到 ${geometryMutationSignals.length} 处几何/顶点写入调用（如 ${geometryMutationSignals[0].call}）`);
  }
  if (materialCloneHits.length > 0) {
    riskReasons.push(`存在 ${materialCloneHits.length} 处未迁移的直接材质 .clone() 调用`);
  }
  if (materialMutationSignals.length > 0) {
    riskReasons.push(`存在 ${materialMutationSignals.length} 处材质属性赋值或新建材质`);
  }

  return {
    file: fileName,
    heuristicOnly: true,
    requiresRuntimeVerification: true,
    readonlyGeometryCandidate: geometryMutationSignals.length === 0,
    detachedMaterialCloneMigrationCandidate: materialCloneHits.some(hit => hit.canMigrateToDetachedClone),
    alreadyDetachedCloneCount,
    geometryMutationSignals,
    materialMutationSignals,
    materialCloneHits,
    riskReasons,
  };
}

/** 轻量只读解析 GLB 头部 JSON，不改动源文件，提取动画/骨骼/Morph/材质/声明信息。 */
function inspectGlbHeaderJson(bytes) {
  if (bytes.length < 20 || bytes.readUInt32LE(0) !== 0x46546c67 || bytes.readUInt32LE(4) !== 2) {
    return { valid: false, error: '不是有效的 GLB 2.0 文件' };
  }
  const declaredTotal = bytes.readUInt32LE(8);
  const jsonChunkLength = bytes.readUInt32LE(12);
  const jsonChunkType = bytes.readUInt32LE(16);
  if (declaredTotal !== bytes.length || jsonChunkType !== 0x4e4f534a || 20 + jsonChunkLength > bytes.length) {
    return { valid: false, error: 'GLB JSON 块头无效或文件截断' };
  }
  const json = JSON.parse(decodeStrictUtf8(bytes.subarray(20, 20 + jsonChunkLength)));
  const animationsCount = Array.isArray(json.animations) ? json.animations.length : 0;
  const skinsCount = Array.isArray(json.skins) ? json.skins.length : 0;
  const meshes = Array.isArray(json.meshes) ? json.meshes : [];
  const materials = Array.isArray(json.materials) ? json.materials : [];
  let morphTargetPrimitiveCount = 0;
  const referencedMaterialIndices = new Set();
  for (const mesh of meshes) {
    for (const primitive of Array.isArray(mesh?.primitives) ? mesh.primitives : []) {
      if (Array.isArray(primitive?.targets) && primitive.targets.length > 0) morphTargetPrimitiveCount += 1;
      if (Number.isInteger(primitive?.material) && primitive.material >= 0 && primitive.material < materials.length) {
        referencedMaterialIndices.add(primitive.material);
      }
    }
  }
  const referencedMaterialNames = [...referencedMaterialIndices].map(index => String(materials[index]?.name ?? `material#${index}`));
  const hasGpuInstancing = Array.isArray(json.extensionsUsed) && json.extensionsUsed.includes('EXT_mesh_gpu_instancing');
  return {
    valid: true,
    animationsCount,
    skinsCount,
    morphTargetPrimitiveCount,
    meshCount: meshes.length,
    materialCount: materials.length,
    referencedMaterialCount: referencedMaterialIndices.size,
    referencedMaterialNames,
    hasGpuInstancing,
    runtimeCapabilities: json.asset?.extras?.runtimeCapabilities ?? null,
  };
}

function collectWritableMaterialTargetsFromMeta(meta) {
  const writableMaterialNames = new Set();
  const writableMeshNames = new Set();
  const configs = [meta?.modelParameters, meta?.parameterConfig].filter(item => item && typeof item === 'object');
  const collectBindings = (bindings) => {
    for (const binding of Array.isArray(bindings) ? bindings : []) {
      const kind = binding?.target?.kind;
      const name = binding?.target?.name;
      if (typeof name !== 'string' || !name) continue;
      if (kind === 'material') writableMaterialNames.add(name);
      else if (kind === 'mesh' && BINDING_MATERIAL_WRITE_PROPERTIES.has(binding?.property)) writableMeshNames.add(name);
    }
  };
  for (const config of configs) {
    collectBindings(config.bindings);
    for (const rule of Array.isArray(config.rules) ? config.rules : []) {
      collectBindings(rule?.set);
    }
  }
  return { writableMaterialNames, writableMeshNames };
}

async function collectPackageDirs(target, results = new Set()) {
  const info = await stat(target);
  if (info.isFile()) {
    if (/\.glb$/i.test(target)) results.add(path.dirname(target));
    return results;
  }
  const entries = await readdir(target, { withFileTypes: true });
  let hasGlbHere = false;
  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
    const full = path.join(target, entry.name);
    if (entry.isFile() && /\.glb$/i.test(entry.name)) {
      hasGlbHere = true;
    } else if (entry.isDirectory()) {
      await collectPackageDirs(full, results);
    }
  }
  if (hasGlbHere) results.add(target);
  return results;
}

async function collectScriptFiles(target) {
  const info = await stat(target);
  if (info.isFile()) return [target];
  const files = [];
  for (const entry of await readdir(target, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
    const full = path.join(target, entry.name);
    if (entry.isDirectory()) files.push(...await collectScriptFiles(full));
    else if (/\.model\.ts$/i.test(entry.name)) files.push(full);
  }
  return files;
}

/** 扫描多个文件/目录；返回逐文件结果与规则汇总。 */
export async function scanModelScripts(targets) {
  const files = [...new Set((await Promise.all(targets.map(collectScriptFiles))).flat())].sort();
  const results = [];
  for (const file of files) {
    const text = decodeStrictUtf8(await readFile(file));
    results.push({ file, findings: scanModelScriptSource(text, file) });
  }
  const summary = Object.fromEntries(Object.keys(RULES).map(rule => [rule, 0]));
  for (const result of results) for (const finding of result.findings) summary[finding.rule] += 1;
  return { scannedFiles: files.length, filesWithFindings: results.filter(result => result.findings.length).length, summary, results };
}

/**
 * 批量诊断模型包目录（严格只读，绝不修改任何模型包文件）：
 * 自动分类“只读几何候选”、“只读材质候选”、“cloneDetachedModelMaterial 迁移候选”，
 * 并输出精确 material.clone( 命中点与阻断风险原因。
 */
export async function scanModelPackages(targets) {
  const packageDirs = new Set();
  for (const target of targets) await collectPackageDirs(target, packageDirs);
  const sortedDirs = [...packageDirs].sort();
  const packages = [];

  for (const packageDir of sortedDirs) {
    const entries = await readdir(packageDir, { withFileTypes: true });
    const glbFiles = entries
      .filter(entry => entry.isFile() && /\.glb$/i.test(entry.name))
      .map(entry => path.join(packageDir, entry.name))
      .sort();
    const scriptFiles = entries
      .filter(entry => entry.isFile() && /\.ts$/i.test(entry.name) && !/\.d\.ts$/i.test(entry.name))
      .map(entry => path.join(packageDir, entry.name))
      .sort();
    const metaPath = entries.some(entry => entry.isFile() && entry.name.toLowerCase() === 'meta.json')
      ? path.join(packageDir, 'meta.json')
      : null;

    let meta = null;
    const riskReasons = [];
    if (metaPath) {
      try {
        meta = JSON.parse(decodeStrictUtf8(await readFile(metaPath)));
      } catch (error) {
        riskReasons.push(`meta.json 解析失败：${error instanceof Error ? error.message : String(error)}`);
      }
    }

    const primaryGlb = glbFiles[0] ?? null;
    let glbInfo = null;
    if (primaryGlb) {
      try {
        glbInfo = inspectGlbHeaderJson(await readFile(primaryGlb));
        if (!glbInfo.valid) riskReasons.push(glbInfo.error);
      } catch (error) {
        glbInfo = { valid: false, error: error instanceof Error ? error.message : String(error) };
        riskReasons.push(`GLB 头部解析失败：${glbInfo.error}`);
      }
    }
    if (glbFiles.length > 1) {
      riskReasons.push(`目录包含 ${glbFiles.length} 个 GLB 文件，仅按主文件 ${path.basename(primaryGlb)} 分析`);
    }

    const scriptAnalyses = [];
    for (const scriptFile of scriptFiles) {
      const sourceText = decodeStrictUtf8(await readFile(scriptFile));
      scriptAnalyses.push(analyzeModelScriptCapabilities(sourceText, scriptFile));
    }

    const hasMetaScriptReferences = Boolean(
      (Array.isArray(meta?.parameterScripts) && meta.parameterScripts.length > 0)
      || (Array.isArray(meta?.animationScripts) && meta.animationScripts.length > 0),
    );
    const hasScripts = scriptFiles.length > 0 || hasMetaScriptReferences;

    if (glbInfo?.valid) {
      if (glbInfo.skinsCount > 0) riskReasons.push(`GLB 含 ${glbInfo.skinsCount} 个骨骼蒙皮（首版不准入只读共享）`);
      if (glbInfo.morphTargetPrimitiveCount > 0) {
        riskReasons.push(`GLB 含 ${glbInfo.morphTargetPrimitiveCount} 处 MorphTarget（首版不准入只读共享）`);
      }
      if (glbInfo.hasGpuInstancing) riskReasons.push('GLB 含 EXT_mesh_gpu_instancing 内嵌实例（首版不准入只读共享）');
      if (glbInfo.animationsCount > 0) riskReasons.push(`GLB 含 ${glbInfo.animationsCount} 组动画（禁止只读材质共享）`);
    }

    const geometryMutationSignals = scriptAnalyses.flatMap(item => item.geometryMutationSignals);
    const materialCloneHits = scriptAnalyses.flatMap(item => item.materialCloneHits);
    const alreadyDetachedCalls = scriptAnalyses.reduce((sum, item) => sum + item.alreadyDetachedCloneCount, 0);
    for (const analysis of scriptAnalyses) {
      for (const reason of analysis.riskReasons) riskReasons.push(`${path.basename(analysis.file)}: ${reason}`);
    }

    const { writableMaterialNames } = collectWritableMaterialTargetsFromMeta(meta);
    const referencedMaterialNames = glbInfo?.valid ? glbInfo.referencedMaterialNames : [];
    const sharableMaterialCount = referencedMaterialNames.filter(name => !writableMaterialNames.has(name)).length;

    const glbSupportsReadonlyStructure = Boolean(
      glbInfo?.valid
      && glbInfo.skinsCount === 0
      && glbInfo.morphTargetPrimitiveCount === 0
      && !glbInfo.hasGpuInstancing,
    );

    const readonlyGeometryCandidate = glbSupportsReadonlyStructure && geometryMutationSignals.length === 0;
    const readonlyMaterialCandidate = Boolean(
      glbSupportsReadonlyStructure
      && !hasScripts
      && glbInfo.animationsCount === 0
      && sharableMaterialCount > 0,
    );
    const detachedMaterialCloneCandidate = materialCloneHits.some(hit => hit.canMigrateToDetachedClone);

    if (hasScripts && !readonlyMaterialCandidate) {
      riskReasons.push('带脚本模型不支持只读材质共享（须走 cloneDetachedModelMaterial 或独立材质）');
    } else if (!hasScripts && glbInfo?.valid && sharableMaterialCount === 0 && glbInfo.referencedMaterialCount > 0) {
      riskReasons.push('全部引用材质均被声明式 bindings/rules 写入，无可共享只读材质');
    }

    const existingCapabilities = {
      meta: meta?.runtimeCapabilities ?? null,
      glb: glbInfo?.valid ? glbInfo.runtimeCapabilities : null,
    };
    const alreadyDeclared = Boolean(existingCapabilities.meta && existingCapabilities.glb);

    let recommendedAction = '保持现状（需人工核查阻断项）';
    if (detachedMaterialCloneCandidate) {
      recommendedAction = '优先将脚本中的单参数 material.clone() 迁移为 cloneDetachedModelMaterial 兼容回退范式并做实测回归';
    } else if (readonlyGeometryCandidate && readonlyMaterialCandidate) {
      recommendedAction = '无脚本无动画候选：人工核对后可通过 declare:model-readonly --acknowledge-readonly-geometry --acknowledge-readonly-materials 生成全新候选包';
    } else if (readonlyGeometryCandidate) {
      recommendedAction = '只读几何候选：人工确认全生命周期/全参数不改顶点后，通过 declare:model-readonly --acknowledge-readonly-geometry 生成全新候选包';
    } else if (readonlyMaterialCandidate) {
      recommendedAction = '只读材质候选：人工确认无动画且非写入材质稳定后，通过 declare:model-readonly --acknowledge-readonly-materials 生成全新候选包';
    }

    packages.push({
      packageDir,
      glbFile: primaryGlb,
      metaFile: metaPath,
      scriptFiles,
      hasScripts,
      alreadyDeclared,
      existingCapabilities,
      glbSummary: glbInfo,
      categories: {
        readonlyGeometryCandidate,
        readonlyMaterialCandidate,
        detachedMaterialCloneCandidate,
      },
      materialSummary: {
        referencedMaterialCount: referencedMaterialNames.length,
        writableBindingMaterialCount: writableMaterialNames.size,
        estimatedSharableMaterialCount: sharableMaterialCount,
      },
      materialCloneSummary: {
        totalRawCloneCalls: materialCloneHits.length,
        initRawCloneCalls: materialCloneHits.filter(hit => hit.inInit).length,
        loopRawCloneCalls: materialCloneHits.filter(hit => hit.inLoop).length,
        migratableSingleArgCalls: materialCloneHits.filter(hit => hit.canMigrateToDetachedClone).length,
        alreadyDetachedCalls,
        hits: materialCloneHits,
      },
      riskReasons,
      recommendedAction,
    });
  }

  return {
    mode: 'package-capability-audit',
    readOnly: true,
    heuristicOnly: true,
    totalPackages: packages.length,
    summary: {
      readonlyGeometryCandidates: packages.filter(item => item.categories.readonlyGeometryCandidate).length,
      readonlyMaterialCandidates: packages.filter(item => item.categories.readonlyMaterialCandidate).length,
      detachedMaterialCloneCandidates: packages.filter(item => item.categories.detachedMaterialCloneCandidate).length,
      alreadyDeclared: packages.filter(item => item.alreadyDeclared).length,
      totalRawMaterialCloneHits: packages.reduce((sum, item) => sum + item.materialCloneSummary.totalRawCloneCalls, 0),
      totalMigratableCloneHits: packages.reduce((sum, item) => sum + item.materialCloneSummary.migratableSingleArgCalls, 0),
    },
    packages,
  };
}

function formatText(report) {
  const lines = [`扫描 ${report.scannedFiles} 个脚本，${report.filesWithFindings} 个有提示。`];
  for (const [rule, count] of Object.entries(report.summary)) lines.push(`  ${rule}: ${count}  （${RULES[rule]}）`);
  for (const { file, findings } of report.results) {
    for (const finding of findings) lines.push(`${file}:${finding.line}  [${finding.rule}]  ${finding.detail}`);
  }
  lines.push('注意：静态启发式提示，不是运行时证明；脚本本身不会被修改。');
  return lines.join('\n');
}

function formatPackageReportText(report) {
  const lines = [
    `模型包批量只读诊断：共扫描 ${report.totalPackages} 个模型包（严格只读，不修改任何资产）。`,
    `  只读几何候选: ${report.summary.readonlyGeometryCandidates}`,
    `  只读材质候选: ${report.summary.readonlyMaterialCandidates}`,
    `  cloneDetachedModelMaterial 迁移候选: ${report.summary.detachedMaterialCloneCandidates}（未迁移 material.clone() 共 ${report.summary.totalRawMaterialCloneHits} 处，单参可迁移 ${report.summary.totalMigratableCloneHits} 处）`,
    `  已声明 runtimeCapabilities: ${report.summary.alreadyDeclared}`,
  ];
  for (const pkg of report.packages) {
    const tags = [];
    if (pkg.categories.readonlyGeometryCandidate) tags.push('readonly-geometry');
    if (pkg.categories.readonlyMaterialCandidate) tags.push('readonly-materials');
    if (pkg.categories.detachedMaterialCloneCandidate) tags.push('detached-material-clone');
    if (!tags.length) tags.push('blocked');
    lines.push(`\n[${tags.join(', ')}] ${pkg.packageDir}`);
    lines.push(`  建议：${pkg.recommendedAction}`);
    if (pkg.materialCloneSummary.hits.length) {
      for (const hit of pkg.materialCloneSummary.hits) {
        lines.push(`  material.clone 命中：${hit.file}:${hit.line} (${hit.inInit ? 'init' : 'runtime'}${hit.inLoop ? ',loop' : ''}, args=${hit.argCount}) ${hit.detail}`);
      }
    }
    if (pkg.riskReasons.length) {
      lines.push(`  风险/约束：${pkg.riskReasons.join('；')}`);
    }
  }
  lines.push('\n注意：静态启发式审核报告，不会自动改写或认证任何生产模型包。');
  return lines.join('\n');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const json = args.includes('--json');
  const failOnFindings = args.includes('--fail-on-findings');
  const packagesMode = args.includes('--packages');
  const targets = args.filter(arg => !arg.startsWith('--'));
  if (!targets.length) {
    console.error('用法：node scripts/scan-model-script-patterns.mjs <文件或目录...> [--packages] [--json] [--fail-on-findings]');
    process.exitCode = 2;
  } else if (packagesMode) {
    const report = await scanModelPackages(targets);
    console.log(json ? JSON.stringify(report, null, 2) : formatPackageReportText(report));
    if (failOnFindings && report.summary.totalRawMaterialCloneHits > 0) process.exitCode = 1;
  } else {
    const report = await scanModelScripts(targets);
    console.log(json ? JSON.stringify(report, null, 2) : formatText(report));
    if (failOnFindings && report.filesWithFindings) process.exitCode = 1;
  }
}
