import { containsAsciiControlCharacters, containsAsciiControlCharactersOr } from '../shared/asciiControlCharacters.ts';
import { CURRENT_SCENE_FILE_VERSION, isSupportedSceneFileVersion } from '../shared/sceneFileVersion.js';
import { createHash } from 'node:crypto';
import { createReadStream, promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { collectSceneResourceReferences, collectLightingPolicyResourceModels, collectLocalSceneResourceFields, visitSceneResourceValues } from '../shared/sceneResourceTraversal.js';
import { migrateSceneLightingDocument } from '../shared/sceneLightingConfig.js';
import { readUtf8File } from '../shared/strictUtf8.js';
import { captureSceneLightingBakeRelocation } from '../shared/sceneLightingBakeRelocation.js';
import { validateSceneLightingBakeSnapshot } from '../shared/sceneLightingBakeContract.js';
import { isLightingLightmapMipEncoding } from '../shared/sceneLightingLightmapMips.ts';
import { encodeAssetUrl } from './assetRegistry.js';
import { createDataPlatformModelRuntimeRevision, getPinnedModelScriptOrderPath, readDataPlatformModelIndex, type DataPlatformModelIndex } from './dataPlatformModelIndex.js';
import { scanModelPackage, validateGlbModelFile } from './modelPackageScanner.js';
import { createSourceResourcePlan } from './digitalTwinSourceResourcePlan.js';

type JsonObject = Record<string, unknown>;
export type LocalSceneResourceKind = 'model' | 'combo' | 'environment' | 'skybox' | 'other';
export type LocalSceneResourceIssue = { resourceKind: LocalSceneResourceKind; resourceId?: string; sourcePath?: string; message: string };
export type MissingLocalSceneResource = {
  resourceKind: LocalSceneResourceKind; resourceId?: string; sourcePath: string;
  sourceValues: string[]; jsonPaths: string[]; expectedRevision?: string; packagePath?: string;
  required: boolean; reason: string;
};
export type RecoverLocalSceneResourcePathsOptions = {
  sceneContent: string; workspaceRoot: string; sceneFilePath?: string; projectRoot?: string | null;
  sourceKey?: string | null; signal?: AbortSignal; additionalMappings?: ReadonlyMap<string, string>;
  isOriginalPathAllowed?: (filePath: string) => boolean;
  /** 多阶段恢复由调用方针对原场景在最终提交前统一验证；中间副本保留原烘焙内容和签名。 */
  lightingBakeRelocation?: 'defer';
};
export type LocalSceneResourceRecoveryResult = {
  sceneContent: string; resolvedFiles: string[]; restoredReferenceCount: number;
  issues: LocalSceneResourceIssue[]; missing: MissingLocalSceneResource[];
};
type ResourceOwner = { value: JsonObject; kind: LocalSceneResourceKind; resourceId?: string; revision?: string; rootPath?: string; rebuildable: boolean; fixedInspection?: boolean };
type Reference = {
  owner: ResourceOwner; parent: JsonObject | unknown[]; key: string | number; jsonPath: string;
  value: string; sourcePath: string; suffix: string; url: boolean; directory: boolean; required: boolean; relative: boolean;
};
type Candidate = { file: string; root: string; sourceKey?: string };
type Resolution = { file?: string; isFile?: boolean; supportingFiles?: string[]; error?: string; sourceKey?: string };
const SHA256 = /^[a-f\d]{64}$/i;
const MAX_REFERENCES = 100_000;
const MAX_PACKAGE_FILES = 4096;
const object = (value: unknown): JsonObject | undefined => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as JsonObject : undefined;
const identityKey = (value: string) => path.resolve(value).toLowerCase();
const cancel = (signal?: AbortSignal) => { if (signal?.aborted) throw new Error('本地场景资源恢复已取消。'); };
const isInside = (root: string, target: string) => {
  const relative = path.relative(root, target);
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
};

/** 只恢复明确资源字段；先校验全部候选，再一次性改写内存副本，不写场景文件或共享缓存。 */
export async function recoverLocalSceneResourcePaths(options: RecoverLocalSceneResourcePathsOptions): Promise<LocalSceneResourceRecoveryResult> {
  cancel(options.signal);
  const parsed: unknown = JSON.parse(options.sceneContent), envelope = object(parsed);
  const originalDocument = object(envelope?.scene) ?? envelope;
  if (!originalDocument || !object(originalDocument.entities)) throw new Error('本地场景缺少有效 entities 对象。');
  const document = migrateSceneLightingDocument(originalDocument);
  const envelopeUpgrade = object(envelope?.scene) && isSupportedSceneFileVersion(envelope?.version)
    && envelope.version !== CURRENT_SCENE_FILE_VERSION;
  const canonical = object(envelope?.scene) ? { ...envelope, ...(envelopeUpgrade ? { version: CURRENT_SCENE_FILE_VERSION } : {}), scene: document } : document;
  const restoreLighting = options.lightingBakeRelocation === 'defer' ? null : captureSceneLightingBakeRelocation(document);
  const references = collectReferences(document, options.sceneFilePath);
  if (references.length > MAX_REFERENCES) throw new Error('本地场景资源引用数量超过 100000 项限制。');
  const groups = new Map<string, Reference[]>();
  for (const reference of references) {
    // 同文件在不同资源身份下引用时分别验证；磁盘校验与版本计算仍共享缓存。
    const key = JSON.stringify([reference.sourcePath.toLowerCase(), reference.owner.kind, reference.owner.resourceId,
      reference.owner.revision, reference.owner.value.dataPlatformModel, reference.owner.value.fileSizeBytes, reference.directory,
      reference.owner.fixedInspection, reference.owner.value.versionId, reference.owner.value.contentSha256]);
    const group = groups.get(key) ?? []; group.push(reference); groups.set(key, group);
  }
  const resolver = new ResourceResolver(options, collectSavedPinnedScriptOrders(references));
  const resolutions = new Map<Reference[], Resolution>();
  const queue = [...groups.values()]; let cursor = 0;
  await Promise.all(Array.from({ length: Math.min(4, queue.length) }, async () => {
    for (;;) {
      cancel(options.signal); const group = queue[cursor++]; if (!group) return;
      resolutions.set(group, await resolver.resolve(group[0]));
    }
  }));
  cancel(options.signal);
  const resolvedFiles = new Set<string>(), issues: LocalSceneResourceIssue[] = [], missing: MissingLocalSceneResource[] = [];
  let restoredReferenceCount = 0;
  for (const group of queue) {
    const result = resolutions.get(group)!; const first = group[0];
    if (!result.file) {
      // 缺失派生 ENV 可由已恢复原图重建；此处不冒充就绪，后续天空准备仍受首帧门控。
      if (first.owner.rebuildable) continue;
      const reason = result.error ?? '原资源不存在，当前工作区中没有可验证的对应文件。';
      issues.push({ resourceKind: first.owner.kind, resourceId: first.owner.resourceId, sourcePath: first.sourcePath, message: reason });
      missing.push({ resourceKind: first.owner.kind, resourceId: first.owner.resourceId, sourcePath: first.sourcePath,
        sourceValues: [...new Set(group.map(item => item.value))], jsonPaths: group.map(item => item.jsonPath),
        expectedRevision: /\/scene-model-versions\/[a-f\d]{64}\/([a-f\d]{64})(?:\/|$)/i.exec(first.sourcePath.replace(/\\/g, '/'))?.[1].toLowerCase()
          ?? first.owner.revision,
        packagePath: first.owner.rootPath, required: group.some(item => item.required), reason });
      continue;
    }
    if (result.isFile) resolvedFiles.add(result.file);
    for (const file of result.supportingFiles ?? []) resolvedFiles.add(file);
    for (const reference of group) {
      // 原文件可用时保留原序列化值及 URL，不产生仅因斜杠形式改变的场景变更。
      if (!reference.relative && identityKey(reference.sourcePath) === identityKey(result.file)) continue;
      (reference.parent as JsonObject)[reference.key] = reference.url ? `${encodeAssetUrl(result.file)}${reference.suffix}` : result.file;
      restoredReferenceCount += 1;
      const identity = object(reference.owner.value.dataPlatformModel);
      if (result.sourceKey && identity && !reference.owner.fixedInspection) identity.sourceKey = result.sourceKey;
    }
  }
  if (restoreLighting && !restoreLighting(document)) throw new Error('本地资源恢复改变了光照烘焙的输入或产物身份，已停止提交恢复结果。');
  return { sceneContent: restoredReferenceCount || document !== originalDocument || envelopeUpgrade ? JSON.stringify(canonical) : options.sceneContent,
    resolvedFiles: [...resolvedFiles], restoredReferenceCount, issues, missing };
}

function collectReferences(document: JsonObject, sceneFilePath?: string): Reference[] {
  const result: Reference[] = [], owners = new Set<JsonObject>();
  const paths = new WeakMap<object, string>();
  visitSceneResourceValues(document, (value, location) => {
    if (value && typeof value === 'object') paths.set(value, location.path);
  });
  const add = (value: JsonObject, kind: LocalSceneResourceKind, rebuildable = false, fixedInspection = false) => {
    if (owners.has(value)) return; owners.add(value);
    const source = [value.sourcePath, value.sourceUrl, value.packagePath, value.activeVariantUrl, value.url].find(item => typeof item === 'string') as string | undefined;
    const identity = object(value.dataPlatformModel);
    const inferred = source ? inferResourceIdentity(decodeLocalReference(source)?.file ?? source) : undefined;
    const rawMeta = fixedInspection && typeof value.metaPath === 'string' ? decodeLocalReference(value.metaPath)?.file : undefined;
    const metaPath = rawMeta && !path.isAbsolute(rawMeta) && sceneFilePath ? path.resolve(path.dirname(sceneFilePath), rawMeta) : rawMeta;
    const owner: ResourceOwner = { value, kind: identity?.kind === 'combo' ? 'combo' : inferred?.kind ?? kind,
      resourceId: stringValue(identity?.resourceId) ?? stringValue(value.dataPlatformResourceId) ?? inferred?.resourceId,
      revision: value.format === 'env' ? stringValue(value.sha256) : stringValue(value.assetRevision) ?? stringValue(value.dataPlatformRevision),
      rootPath: fixedInspection && metaPath ? path.dirname(metaPath) : stringValue(value.packagePath), rebuildable, fixedInspection };
    const addField = (parent: JsonObject | unknown[], key: string | number, directory: boolean, required: boolean) => {
      const value = (parent as JsonObject)[key]; if (typeof value !== 'string') return;
      const decoded = decodeLocalReference(value); if (!decoded) return;
      let sourcePath = decoded.file;
      const relative = !path.isAbsolute(sourcePath) && !path.win32.isAbsolute(sourcePath);
      const hasParentTraversal = sourcePath.replace(/\\/g, '/').split('/').includes('..');
      if (!hasParentTraversal && !sourcePath.includes('\0') && relative) {
        if (!/^(?:\.\/)?Assets\//i.test(sourcePath.replace(/\\/g, '/')) || !sceneFilePath) return;
        sourcePath = path.resolve(path.dirname(sceneFilePath), sourcePath);
      }
      result.push({ owner, parent, key, jsonPath: `${paths.get(parent) ?? paths.get(owner.value)}.${key}`, value,
        sourcePath, suffix: decoded.suffix, url: decoded.url, directory, relative,
        required });
    };
    for (const field of collectLocalSceneResourceFields(value)) addField(field.parent, field.key, field.directory, field.required);
  };
  const lighting = object(object(document.sceneSettings)?.lighting);
  const lightingResult = object(lighting?.result);
  if (lightingResult && validateSceneLightingBakeSnapshot(lightingResult) && Array.isArray(lightingResult.assets)) {
    for (const raw of lightingResult.assets) { const asset = object(raw); if (asset) add(asset, 'other'); }
  }
  // 路径规则还要服务未来新增实例；完整身份规则的旧地址只是提示，不要求旧缓存继续存在。
  for (const model of collectLightingPolicyResourceModels(document, false)) add(model, 'model');
  const collected = collectSceneResourceReferences(document);
  for (const { asset } of collected.models) add(asset, 'model');
  for (const { model } of collected.inspections) add(model, 'model', false, true);
  for (const { deviceType } of collected.clickEventBindings) add(deviceType, 'model');
  for (const { environment } of collected.environments) add(environment, 'environment');
  for (const { value, kind, rebuildable } of collected.entityResources) add(value, kind, rebuildable);
  return result;
}

function stringValue(value: unknown): string | undefined { return typeof value === 'string' && value.trim() ? value : undefined; }
function decodeLocalReference(value: string): { file: string; suffix: string; url: boolean } | undefined {
  if (/^editor-asset:/i.test(value)) {
    try {
      const url = new URL(value);
      if (url.hostname !== 'local' || url.username || url.password || url.port || url.pathname.length < 2) throw new Error('资产 URL 无效');
      return { file: decodeURIComponent(url.pathname.slice(1)), suffix: url.search + url.hash, url: true };
    }
    catch { return { file: '\0无效资产 URL', suffix: '', url: true }; }
  }
  if (/^file:/i.test(value)) {
    try { const url = new URL(value); return { file: fileURLToPath(url), suffix: url.search + url.hash, url: true }; }
    catch { return { file: '\0无效文件 URL', suffix: '', url: true }; }
  }
  if (/^[a-z][a-z\d+.-]*:/i.test(value) && !/^[a-z]:[\\/]/i.test(value)) return undefined;
  if (/^(?:[a-z]:[\\/]|\/|\\|(?:\.\/)?Assets[\\/])/i.test(value)) return { file: value, suffix: '', url: false };
  return undefined;
}
function inferResourceIdentity(file: string): { kind: LocalSceneResourceKind; resourceId: string } | undefined {
  const normalized = file.replace(/\\/g, '/');
  const match = /(?:^|\/)(Model|Combo|Env|Skybox)-(\d{1,64})(?:-|\/|$)/i.exec(normalized);
  if (match) return { kind: ({ model: 'model', combo: 'combo', env: 'environment', skybox: 'skybox' } as const)[match[1].toLowerCase() as 'model'], resourceId: match[2] };
  const environment = /\/data-platform-cache\/environments\/[^/]+\/(\d{1,64})\//i.exec(normalized);
  return environment ? { kind: 'environment', resourceId: environment[1] } : undefined;
}

function normalizePinnedScriptNames(value: unknown): string[] | undefined {
  if (!Array.isArray(value) || value.length > MAX_PACKAGE_FILES) return undefined;
  const names: string[] = [];
  for (const name of value) {
    if (typeof name !== 'string' || path.win32.basename(name) !== name || name.includes(':') || containsAsciiControlCharacters(name)
      || !/\.ts$/i.test(name) || /\.d\.ts$/i.test(name)) return undefined;
    names.push(name);
  }
  return new Set(names.map(name => name.toLowerCase())).size === names.length ? names : undefined;
}

/** 旧缓存没有顺序记录时，使用保存的模型脚本名作为校验线索。 */
function collectSavedPinnedScriptOrders(references: readonly Reference[]): Map<string, string[]> {
  const result = new Map<string, string[]>();
  const seen = new Set<ResourceOwner>();
  for (const { owner, sourcePath } of references) {
    if (seen.has(owner) || (owner.kind !== 'model' && owner.kind !== 'combo') || owner.fixedInspection) continue;
    const scripts = owner.value.scriptAssets;
    if (!Array.isArray(scripts) || !scripts.length) continue;
    const revision = /\/scene-model-versions\/[a-f\d]{64}\/([a-f\d]{64})\//i.exec(sourcePath.replace(/\\/g, '/'))?.[1].toLowerCase();
    if (!revision) continue;
    seen.add(owner);
    if (result.has(revision)) continue;
    const names = normalizePinnedScriptNames(scripts.map(script => {
      const file = object(script)?.path;
      return typeof file === 'string' ? path.win32.basename(file) : undefined;
    }));
    if (names) result.set(revision, names);
  }
  return result;
}

class ResourceResolver {
  private readonly files = new Map<string, Promise<{ real: string; isFile: boolean; size: number }>>();
  private readonly models = new Map<string, Promise<void>>();
  private readonly versions = new Map<string, Promise<{ layout: string; files: string[] }>>();
  private readonly hashes = new Map<string, Promise<string>>();
  private readonly gltfFiles = new Map<string, Promise<string[]>>();
  private readonly inspections = new Map<string, Promise<string[]>>();
  private sharedIndex?: Promise<DataPlatformModelIndex | null>;
  private readonly workspace: string;
  private readonly project: string | null;
  constructor(
    private readonly options: RecoverLocalSceneResourcePathsOptions,
    private readonly savedScriptOrders: ReadonlyMap<string, string[]>,
  ) {
    this.workspace = path.resolve(options.workspaceRoot);
    this.project = options.projectRoot ? path.resolve(options.projectRoot) : null;
  }

  async resolve(reference: Reference): Promise<Resolution> {
    cancel(this.options.signal);
    try { this.validateSource(reference); } catch (error) { return { error: message(error) }; }
    const original = path.resolve(reference.sourcePath);
    const failures: string[] = [];
    if (!this.options.isOriginalPathAllowed || this.options.isOriginalPathAllowed(original)) {
      try { return await this.validateCandidate(reference, { file: original, root: this.originalBoundary(original) }); }
      catch (error) { if (!isMissing(error)) failures.push(message(error)); }
    }
    const candidates = this.candidates(reference);
    const valid = new Map<string, Resolution>();
    for (const candidate of candidates) {
      cancel(this.options.signal);
      try { const result = await this.validateCandidate(reference, candidate); valid.set(identityKey(result.file!), result); }
      catch (error) { if (!isMissing(error)) failures.push(message(error)); }
    }
    if (valid.size === 1) return [...valid.values()][0];
    if (valid.size > 1) return { error: '当前工作区和项目目录存在多个有效候选，资源位置有歧义，未自动替换。' };
    if (!reference.owner.fixedInspection && !this.options.additionalMappings?.has(reference.sourcePath) && !this.options.additionalMappings?.has(reference.value)) {
      try {
        const indexed = await this.indexedCandidate(reference);
        if (indexed) return await this.validateCandidate(reference, indexed);
      } catch (error) { if (!isMissing(error)) failures.push(message(error)); }
    }
    return { error: failures[0] ?? '原资源不存在或未获读取授权，当前工作区中没有可验证的对应文件。' };
  }

  private validateSource(reference: Reference): void {
    const normalized = reference.sourcePath.replace(/\\/g, '/');
    if (containsAsciiControlCharacters(normalized) || normalized.split('/').some(part => part === '..' || part === '.')) throw new Error('资源路径包含不安全的路径穿越或控制字符。');
    if (reference.owner.fixedInspection) {
      const model = reference.owner.value, identity = object(model.dataPlatformModel);
      if (identity?.kind !== 'model' || typeof identity.sourceKey !== 'string' || !SHA256.test(identity.sourceKey)
        || typeof identity.resourceId !== 'string' || !/^[1-9]\d{0,63}$/.test(identity.resourceId)
        || typeof identity.modelPath !== 'string' || !identity.modelPath || typeof model.versionId !== 'string' || !/^[1-9]\d{0,63}$/.test(model.versionId)
        || typeof model.contentSha256 !== 'string' || !SHA256.test(model.contentSha256) || !reference.owner.rootPath) {
        throw new Error('巡检高模固定版本身份无效。');
      }
      if (this.options.sourceKey && identity.sourceKey !== this.options.sourceKey) throw new Error('巡检高模来源与当前数据中台不一致。');
      const localModel = typeof model.sourcePath === 'string' ? decodeLocalReference(model.sourcePath)?.file : undefined;
      const relativeModel = localModel && path.isAbsolute(localModel) ? path.relative(reference.owner.rootPath, localModel).replace(/\\/g, '/') : identity.modelPath;
      if (relativeModel !== identity.modelPath.replace(/\\/g, '/') || /(?:^|\/)\.\.?(?:\/|$)/.test(relativeModel)) throw new Error('巡检高模模型路径与固定身份不一致。');
    }
    const bakeAsset = reference.owner.value;
    if (['geometry', 'lightmap', 'probes'].includes(String(bakeAsset.kind)) && typeof bakeAsset.url === 'string') {
      // 扩展名必须与已知kind/codec成对匹配；不能把新产物恢复放宽成任意bin读取。
      const mip = bakeAsset.kind === 'lightmap' && isLightingLightmapMipEncoding(bakeAsset.encoding);
      const encodingValid = bakeAsset.kind === 'lightmap'
        ? bakeAsset.encoding === undefined || bakeAsset.encoding === 'rgbm-gamma' || mip
        : bakeAsset.kind === 'geometry' ? bakeAsset.encoding === undefined || bakeAsset.encoding === 'json' || bakeAsset.encoding === 'binary-v1'
          : bakeAsset.encoding === undefined;
      const extension = bakeAsset.kind === 'lightmap' ? mip ? '.bin' : '.png' : bakeAsset.kind === 'geometry' && bakeAsset.encoding === 'binary-v1' ? '.bin' : '.json';
      if (!encodingValid || !/(?:^|\/)Assets\/LightingBakes\/[^/]+\/.+/i.test(normalized) || path.extname(normalized).toLowerCase() !== extension) throw new Error('光照烘焙产物路径或类型无效。');
    }
    const inferred = inferResourceIdentity(normalized);
    if (inferred && reference.owner.resourceId && (inferred.resourceId !== reference.owner.resourceId || inferred.kind !== reference.owner.kind)) throw new Error('资源身份与文件路径中的类型或 ID 不一致。');
    const identity = object(reference.owner.value.dataPlatformModel);
    if (inferred && identity?.kind && identity.kind !== inferred.kind) throw new Error('资源身份声明的类型与文件路径不一致。');
    const pinned = /\/scene-model-versions\/([a-f\d]{64})\/([a-f\d]{64})\//i.exec(normalized);
    if (pinned && reference.owner.revision && SHA256.test(reference.owner.revision) && reference.owner.revision.toLowerCase() !== pinned[2].toLowerCase()) throw new Error('场景模型资源版本与固定缓存目录指纹不一致。');
    const sourceKey = identity?.sourceKey;
    if (pinned && typeof sourceKey === 'string' && sourceKey.toLowerCase() !== pinned[1].toLowerCase()) throw new Error('场景模型来源身份与固定缓存路径不一致。');
  }

  private originalBoundary(file: string): string {
    if (isInside(this.workspace, file)) return this.workspace;
    if (this.project && isInside(this.project, file)) return this.project;
    const normalized = file.replace(/\\/g, '/');
    const anchor = /\/(?:Platforms\/[a-f\d]{64}\/Projects\/[^/]+|Projects\/[^/]+|SharedResources)(?:\/|$)/i.exec(normalized);
    return anchor ? path.resolve(normalized.slice(0, anchor.index + anchor[0].length)) : path.dirname(file);
  }

  private candidates(reference: Reference): Candidate[] {
    const result: Candidate[] = [], seen = new Set<string>();
    const add = (file: string, root: string, sourceKey?: string) => {
      const resolved = path.resolve(file), key = identityKey(resolved);
      if (isInside(root, resolved) && !seen.has(key)) { seen.add(key); result.push({ file: resolved, root, sourceKey }); }
    };
    const mapped = this.options.additionalMappings?.get(reference.sourcePath)
      ?? this.options.additionalMappings?.get(reference.value);
    if (mapped) {
      const decoded = decodeLocalReference(mapped)?.file ?? mapped;
      const root = [this.workspace, this.project].find(root => root && isInside(root, path.resolve(decoded)));
      if (root) add(decoded, root);
      else return [{ file: path.resolve(decoded), root: this.workspace }];
      return result;
    }
    const normalized = reference.sourcePath.replace(/\\/g, '/');
    const anchor = /(?:^|\/)((?:Platforms\/[a-f\d]{64}\/Projects\/[^/]+|Projects\/[^/]+|SharedResources)(?:\/.*|$))/i.exec(normalized);
    if (anchor) {
      add(path.join(this.workspace, ...anchor[1].split('/')), this.workspace);
      if (this.options.sourceKey && SHA256.test(this.options.sourceKey)) {
        const migrated = anchor[1].replace(/(\.babylon-editor\/scene-model-versions\/)[a-f\d]{64}(\/[a-f\d]{64}\/)/i, `$1${this.options.sourceKey}$2`);
        if (migrated !== anchor[1]) add(path.join(this.workspace, ...migrated.split('/')), this.workspace);
      }
    }
    if (this.project) {
      const assets = /(?:^|\/)(Assets\/(?:Models|Environments|Skyboxes|Cad|Images|Compositions|LightingBakes)(?:\/.*|$))/i.exec(normalized);
      // 固定版本共享包只能按完整版本结构恢复，不能退回项目内同名的可变包。
      if (assets && !/\/(?:SharedResources|scene-model-versions)\//i.test(normalized)) add(path.join(this.project, ...assets[1].split('/')), this.project);
    }
    return result;
  }

  private async indexedCandidate(reference: Reference): Promise<Candidate | undefined> {
    const normalized = reference.sourcePath.replace(/\\/g, '/');
    const pinned = /\/scene-model-versions\/[a-f\d]{64}\/([a-f\d]{64})\/Assets\/Models\/(?:ComboModels\/)?(?:Model|Combo)-\d+(?:-[^/]+)?(?:\/(.*))?$/i.exec(normalized);
    if (pinned && reference.owner.resourceId && this.options.sourceKey) {
      const index = await this.readSharedIndex();
      const entry = index?.entries.find(entry => entry.kind === reference.owner.kind && entry.resourceId === reference.owner.resourceId && entry.runtimeRevision === pinned[1].toLowerCase());
      if (entry) return { file: path.join(this.workspace, 'SharedResources', entry.packageRelativePath, pinned[2] ?? ''), root: this.workspace, sourceKey: index!.sourceKey };
    }
    return undefined;
  }

  private readSharedIndex(): Promise<DataPlatformModelIndex | null> {
    if (!this.sharedIndex) this.sharedIndex = (async () => {
      const sharedRoot = path.join(this.workspace, 'SharedResources');
      try {
        await this.requireFile(this.workspace, path.join(sharedRoot, '.babylon-editor', 'data-platform-model-index.json'), false);
        const index = await readDataPlatformModelIndex(sharedRoot);
        return index.sourceKey === this.options.sourceKey ? index : null;
      } catch (error) {
        if (isMissing(error)) return null;
        throw error;
      }
    })();
    return this.sharedIndex;
  }

  private async requireFile(root: string, file: string, directory: boolean): Promise<{ real: string; isFile: boolean; size: number }> {
    const key = JSON.stringify([identityKey(root), identityKey(file), directory]);
    let cached = this.files.get(key);
    if (!cached) {
      cached = (async () => {
        if (!isInside(root, file)) throw new Error('候选资源路径不安全：超出当前工作区或项目目录。');
        const [realRoot, realFile, stat] = await Promise.all([fs.realpath(root), fs.realpath(file), fs.lstat(file)]);
        if (!isInside(realRoot, realFile) || stat.isSymbolicLink() || (directory ? !stat.isDirectory() : !stat.isFile())) throw new Error('候选资源不安全：符号链接越界或不是预期的普通文件/目录。');
        if (!directory && stat.size === 0) throw new Error('候选资源文件为空。');
        return { real: realFile, isFile: stat.isFile(), size: stat.size };
      })(); this.files.set(key, cached);
    }
    return cached;
  }

  private async validateCandidate(reference: Reference, candidate: Candidate): Promise<Resolution> {
    const identity = inferResourceIdentity(candidate.file);
    if (identity && reference.owner.resourceId && (identity.resourceId !== reference.owner.resourceId || identity.kind !== reference.owner.kind)) throw new Error('候选资源身份与原场景类型或 ID 不一致。');
    const stat = await this.requireFile(candidate.root, candidate.file, reference.directory);
    cancel(this.options.signal);
    const normalized = candidate.file.replace(/\\/g, '/');
    const pinned = /\/scene-model-versions\/([a-f\d]{64})\/([a-f\d]{64})\/(Assets\/Models\/(?:ComboModels\/)?(?:Model|Combo)-\d+(?:-[^/]+)?)(?:\/(.*))?$/i.exec(normalized);
    const oldPinned = /\/scene-model-versions\/[a-f\d]{64}\/([a-f\d]{64})\/Assets\/Models\/(?:ComboModels\/)?(?:Model|Combo)-\d+(?:-[^/]+)?(?:\/|$)/i.exec(reference.sourcePath.replace(/\\/g, '/'));
    let verifiedPackageRoot: string | undefined;
    if (pinned || oldPinned) {
      const packageMatch = /^(.*\/Assets\/Models\/(?:ComboModels\/)?(?:Model|Combo)-\d+(?:-[^/]+)?)(?:\/(.*))?$/i.exec(normalized);
      const packageRoot = packageMatch ? path.resolve(packageMatch[1]) : reference.directory ? candidate.file : path.dirname(candidate.file);
      const verified = await this.verifyPinnedPackage(packageRoot, oldPinned?.[1] ?? pinned![2], candidate.root);
      verifiedPackageRoot = packageRoot;
      // runtimeRevision 包含主模型、元数据与脚本；不让额外变体借用主模型的指纹。
      if (stat.isFile && reference.required && !verified.files.some(file => identityKey(file) === identityKey(candidate.file))) throw new Error('候选文件不是固定版本指纹覆盖的模型或脚本。');
      const layout = /-([a-f\d]{12})(?:\/|$)/i.exec(reference.sourcePath.replace(/\\/g, '/'));
      if (!reference.required && layout && layout[1].toLowerCase() !== verified.layout) throw new Error('候选缩略图与原固定包布局版本不同。');
    }
    const extension = path.extname(candidate.file).toLowerCase();
    const inspectionRelative = reference.owner.fixedInspection ? path.relative(reference.owner.rootPath!, reference.sourcePath) : '';
    if (reference.owner.fixedInspection && (!inspectionRelative || inspectionRelative.startsWith('..') || path.isAbsolute(inspectionRelative))) {
      throw new Error('巡检高模文件不在固定资源包内。');
    }
    const packageRoot = inspectionRelative ? inspectionRelative.split(path.sep).reduce(dir => path.dirname(dir), candidate.file) : undefined;
    const supportingFiles = stat.isFile && extension === '.gltf'
      ? await this.verifyGltf(candidate.file, stat.size, verifiedPackageRoot ?? packageRoot) : [];
    if (reference.owner.fixedInspection) {
      if (!packageRoot || !isInside(packageRoot, candidate.file)) throw new Error('巡检高模候选路径无效。');
      const key = identityKey(packageRoot) + '\0' + reference.owner.value.contentSha256;
      let check = this.inspections.get(key);
      if (!check) {
        check = (async () => {
          await this.requireFile(candidate.root, packageRoot, true);
          const plan = await createSourceResourcePlan([{ sourcePath: packageRoot, destinationRelativePath: 'Assets/Models/inspection' }], packageRoot,
            this.options.signal ?? new AbortController().signal);
          if (plan.bundles[0].contentSha256 !== reference.owner.value.contentSha256) throw new Error('巡检高模候选完整资源包内容摘要不一致。');
          return plan.files.map(file => file.sourcePath);
        })();
        this.inspections.set(key, check);
      }
      supportingFiles.push(...await check);
    }
    if (stat.isFile && extension === '.glb') {
      let checked = this.models.get(stat.real);
      if (!checked) { checked = validateGlbModelFile(candidate.file).then(ok => { if (!ok) throw new Error('候选 GLB 模型文件结构无效。'); }); this.models.set(stat.real, checked); }
      await checked;
    }
    const bakeAsset = reference.owner.value;
    if (stat.isFile && ['geometry', 'lightmap', 'probes'].includes(String(bakeAsset.kind)) && typeof bakeAsset.url === 'string') {
      if (bakeAsset.byteLength !== stat.size) throw new Error('候选光照烘焙资产大小与原结果不同。');
      if (typeof bakeAsset.sha256 === 'string' && await this.hash(stat.real) !== bakeAsset.sha256.toLowerCase()) throw new Error('候选光照烘焙资产内容校验失败。');
    }
    if (stat.isFile && reference.owner.kind === 'skybox' && reference.required) await this.verifySkyboxHeader(candidate.file, extension);
    if (stat.isFile && reference.owner.kind === 'environment' && reference.required && extension === '.glb'
      && typeof reference.owner.value.fileSizeBytes === 'number' && reference.owner.value.fileSizeBytes > 0
      && reference.owner.value.fileSizeBytes !== stat.size) throw new Error('候选环境模型文件大小与原场景版本不一致。');
    if (stat.isFile && reference.owner.kind === 'skybox' && reference.owner.revision && SHA256.test(reference.owner.revision) && reference.required) {
      if (await this.hash(stat.real) !== reference.owner.revision.toLowerCase()) throw new Error('候选天空盒内容与场景记录的 SHA-256 版本不一致。');
    }
    cancel(this.options.signal);
    return { file: candidate.file, isFile: stat.isFile, supportingFiles, sourceKey: pinned?.[1] ?? candidate.sourceKey };
  }

  private verifyPinnedPackage(packageRoot: string, expectedRevision: string, boundary: string): Promise<{ layout: string; files: string[] }> {
    const key = `${identityKey(packageRoot)}\0${expectedRevision}`;
    let result = this.versions.get(key);
    if (!result) {
      result = (async () => {
        await this.requireFile(boundary, packageRoot, true);
        const entries = await fs.readdir(packageRoot, { withFileTypes: true });
        if (entries.length > MAX_PACKAGE_FILES) throw new Error('模型版本包文件数量超出限制。');
        if (entries.some(entry => entry.isSymbolicLink())) throw new Error('模型版本包不能包含符号链接。');
        const scan = await scanModelPackage(packageRoot), asset = scan.asset;
        if (!asset?.metadataPath) throw new Error('模型版本包缺少可验证的主模型或元数据。');
        const scriptNames = await this.readPinnedScriptOrder(packageRoot) ?? this.savedScriptOrders.get(expectedRevision.toLowerCase());
        const scriptPaths = scriptNames?.map(name => path.join(packageRoot, name)) ?? asset.scriptPaths ?? [];
        for (const file of [asset.path, asset.metadataPath, ...scriptPaths, ...(asset.thumbnailPath ? [asset.thumbnailPath] : [])]) {
          await this.requireFile(packageRoot, file, false);
        }
        const revision = await createDataPlatformModelRuntimeRevision({ modelPath: asset.path, metadataPath: asset.metadataPath,
          scriptPaths, thumbnailPath: asset.thumbnailPath });
        if (revision.runtimeRevision !== expectedRevision.toLowerCase()) throw new Error('候选模型包内容与场景固定版本不一致。');
        // 新版固定包的布局指纹包含缩略图，避免只校验主模型就接受已被改写的资源。
        const layout = createHash('sha256').update(JSON.stringify({ mainFile: path.basename(asset.path),
          thumbnailPath: asset.thumbnailPath ? path.relative(packageRoot, asset.thumbnailPath).replace(/\\/g, '/') : null,
          thumbnailRevision: revision.thumbnailRevision })).digest('hex').slice(0, 12);
        cancel(this.options.signal);
        return { layout, files: [asset.path, asset.metadataPath, ...scriptPaths] };
      })(); this.versions.set(key, result);
    }
    return result;
  }

  private async readPinnedScriptOrder(packageRoot: string): Promise<string[] | undefined> {
    const file = getPinnedModelScriptOrderPath(packageRoot);
    try {
      const { real, size } = await this.requireFile(path.dirname(packageRoot), file, false);
      if (size > 1024 * 1024) throw new Error('固定模型脚本顺序记录超出大小限制。');
      const names = normalizePinnedScriptNames(JSON.parse(await readUtf8File(real, '固定模型脚本顺序记录')));
      if (!names) throw new Error('固定模型脚本顺序记录格式无效。');
      return names;
    } catch (error) {
      if (isMissing(error)) return undefined;
      throw error;
    }
  }

  private async verifySkyboxHeader(file: string, extension: string): Promise<void> {
    if (extension !== '.exr' && extension !== '.hdr') return;
    const handle = await fs.open(file, 'r');
    try {
      const header = Buffer.alloc(16); const { bytesRead } = await handle.read(header, 0, header.length, 0);
      if (extension === '.exr' && (bytesRead < 8 || header.readUInt32LE(0) !== 0x01312f76)) throw new Error('候选 EXR 天空盒文件格式无效。');
      if (extension === '.hdr' && !/^#\?(?:RADIANCE|RGBE)/.test(header.toString('ascii'))) throw new Error('候选 HDR 天空盒文件格式无效。');
    } finally { await handle.close(); }
  }

  private verifyGltf(file: string, size: number, verifiedPackageRoot?: string): Promise<string[]> {
    const boundary = verifiedPackageRoot ?? path.dirname(file);
    const cacheKey = `${identityKey(file)}\0${identityKey(boundary)}`;
    let result = this.gltfFiles.get(cacheKey);
    if (!result) {
      result = (async () => {
        if (size > 64 * 1024 * 1024) throw new Error('glTF JSON 超过 64 MiB 限制。');
        const document = object(JSON.parse(await readUtf8File(file, '候选 glTF 文件', { signal: this.options.signal })));
        if (!document || object(document.asset)?.version !== '2.0') throw new Error('候选 glTF 文件格式无效。');
        const root = path.dirname(file), dependencies = new Set<string>();
        for (const key of ['buffers', 'images']) for (const entry of Array.isArray(document[key]) ? document[key] : []) {
          const uri = object(entry)?.uri;
          if (typeof uri !== 'string' || /^data:/i.test(uri)) continue;
          let decoded: string; try { decoded = decodeURIComponent(uri); } catch { throw new Error(`glTF 依赖 URI 不安全：${uri}`); }
          if (!decoded || containsAsciiControlCharactersOr(decoded, "#?\\") || /^(?:[a-z][a-z\d+.-]*:|\/)/i.test(decoded)) throw new Error(`glTF 依赖 URI 不安全：${uri}`);
          const dependency = path.resolve(root, decoded);
          // 只在已验证的模型包边界内允许 ../；独立 glTF 仍以自身目录为边界，真实越界和 Junction 继续拒绝。
          try { await this.requireFile(boundary, dependency, false); }
          catch (error) { throw new Error(`glTF 依赖文件不可用（${uri}）：${message(error)}`, { cause: error }); }
          dependencies.add(dependency);
        }
        return [...dependencies];
      })(); this.gltfFiles.set(cacheKey, result);
    }
    return result;
  }

  private hash(file: string): Promise<string> {
    let result = this.hashes.get(file);
    if (!result) {
      result = (async () => {
        const hash = createHash('sha256');
        for await (const chunk of createReadStream(file, { signal: this.options.signal })) { cancel(this.options.signal); hash.update(chunk); }
        return hash.digest('hex');
      })(); this.hashes.set(file, result);
    }
    return result;
  }
}
function isMissing(error: unknown): boolean { return error instanceof Error && 'code' in error && (error.code === 'ENOENT' || error.code === 'ENOTDIR'); }
function message(error: unknown): string { return error instanceof Error ? error.message : String(error); }
