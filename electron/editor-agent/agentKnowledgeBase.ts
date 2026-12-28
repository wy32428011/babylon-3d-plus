import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  checkEditorAgentQuota,
  EDITOR_AGENT_PRIVATE_DOC_MAX_BYTES,
  getEditorAgentQuotaLimit,
  getEditorAgentUtf8ByteLength,
  isAllowedEditorAgentPrivateDocFileName,
  type EditorAgentKnowledgeCategory,
  type EditorAgentKnowledgeCitation,
  type EditorAgentKnowledgeHit,
  type EditorAgentKnowledgeListDocsRequest,
  type EditorAgentKnowledgeListDocsResult,
  type EditorAgentKnowledgeScope,
  type EditorAgentKnowledgeSearchRequest,
  type EditorAgentKnowledgeSearchResult,
  type EditorAgentPrivateKnowledgeDocSaveRequest,
  type EditorAgentPrivateKnowledgeDocSaveResult,
  type EditorAgentPrivateKnowledgeDocSummary,
} from '../shared/editorAgent.ts';
import type { AgentLicenseService } from './agentLicenseService.ts';
import {
  assertSafeModelEndpointUrl,
  buildEmbeddingsUrl,
  buildModelGatewayAuthHeaders,
  type AgentModelConfigStore,
} from './agentModelConfigStore.ts';
import {
  COMPILED_BUILTIN_DOC_CHUNKS,
  COMPILED_BUILTIN_DOCS_COUNT,
} from './builtinDocsKnowledgeChunks.ts';

const PRIVATE_KNOWLEDGE_FILE = 'private-knowledge-docs.json';
const CHUNK_TARGET_CHARS = 520;
const EMBEDDING_TIMEOUT_MS = 8_000;
const RRF_K = 60;

interface KnowledgeChunkRecord {
  chunkId: string;
  docId: string;
  sourceDoc: string;
  sourceKind: 'BUILTIN' | 'PRIVATE';
  scope: EditorAgentKnowledgeScope;
  projectScopeId: string | null;
  category: EditorAgentKnowledgeCategory;
  title: string;
  tags: readonly string[];
  content: string;
  embedding?: number[] | null;
}

interface StoredPrivateDocRecord {
  docId: string;
  title: string;
  fileName: string;
  category: EditorAgentKnowledgeCategory;
  scope: EditorAgentKnowledgeScope;
  projectScopeId: string | null;
  byteLength: number;
  updatedAt: string;
  chunks: Array<{
    chunkId: string;
    title: string;
    tags: string[];
    content: string;
    embedding?: number[] | null;
  }>;
}

interface StoredPrivateDocsEnvelope {
  version: 1;
  docs: StoredPrivateDocRecord[];
}

export interface AgentKnowledgeBaseOptions {
  userDataDir?: string;
  storageDir?: string;
  modelConfigStore?: AgentModelConfigStore | null;
  allowLoopback?: boolean;
  dnsLookup?: (hostname: string) => Promise<readonly string[]>;
  fetchImpl?: typeof fetch;
}

const CORE_REDLINE_KNOWLEDGE_CHUNKS: readonly KnowledgeChunkRecord[] = [
  {
    chunkId: 'kb-cad-meter-contract',
    docId: 'builtin-core-cad',
    sourceDoc: 'AGENTS.md#cad-units',
    sourceKind: 'BUILTIN',
    scope: 'GLOBAL',
    projectScopeId: null,
    category: 'cad_units',
    title: 'CAD 导入与三维环境搭建米制单位契约',
    tags: ['cad', 'dxf', '单位', '米制', 'meter', 'insunits', '毫米', 'mm', '墙高', '图层'],
    content:
      '编辑器三维场景统一采用米（1.0 = 1m）为权威物理单位。解析 DXF/CAD 图纸时优先读取 $INSUNITS 与 $MEASUREMENT，无显式单位时按工业图纸惯例以毫米（0.001 倍缩放）换算为米。CAD 环境搭建默认墙高 6m、墙厚 0.24m；支持门洞自动切墙、安全光墙、可仿真 AgvSpawner 路网与图层角色覆盖规则。',
  },
  {
    chunkId: 'kb-parametric-dual-system',
    docId: 'builtin-core-parametric',
    sourceDoc: 'docs/parametric-authoring-workbench.md',
    sourceKind: 'BUILTIN',
    scope: 'GLOBAL',
    projectScopeId: null,
    category: 'parametric',
    title: '场景参数化模型与参数化工作台双体系规范',
    tags: ['参数化', 'parametric', 'parameterValues', 'ModelParameterConfig', '单位换算', '工作台'],
    content:
      '编辑器支持两类参数化体系：(1) 场景实体的 ModelParameterConfig / parameterValues（支持 number、string、color、boolean、enum、vector3、texture 类型及 min/max/step/unit 约束）；(2) 参数化工作台 AuthoringProject 的 AuthoringParameter 与 GeometryRule（stretch/array/translate/visibility）。智能体调整尺寸前必须执行类型与上下界预检，并将 mm/cm 自动换算为米制，经 CommandHistory 单步原子写入。',
  },
  {
    chunkId: 'kb-hybrid-lighting-guide',
    docId: 'builtin-core-lighting',
    sourceDoc: 'docs/hybrid-lighting.md',
    sourceKind: 'BUILTIN',
    scope: 'GLOBAL',
    projectScopeId: null,
    category: 'hybrid_lighting',
    title: 'Babylon 实时阴影与 Blender/Cycles 混合光照规范',
    tags: ['光照', '阴影', 'shadow', 'ShadowGenerator', 'CascadedShadowGenerator', '烘焙', 'Cycles', 'IBL'],
    content:
      '实时光源、ENV/IBL 与直接光阴影使用 Babylon 原生 ShadowGenerator / CascadedShadowGenerator；间接光（GI）由 Blender/Cycles 离线烘焙生成独立光照贴图资产。挂有遥测或动画的运动设备绝不能误标为 lighting.mobility = "static"，打开旧场景绝不自动触发 Blender。',
  },
  {
    chunkId: 'kb-model-runtime-optimization',
    docId: 'builtin-core-opt',
    sourceDoc: 'docs/babylon-model-runtime-optimization.md',
    sourceKind: 'BUILTIN',
    scope: 'GLOBAL',
    projectScopeId: null,
    category: 'model_optimization',
    title: '模型资源、KTX2 纹理与 Thin Instance 实例化优化准则',
    tags: ['模型优化', '减面', 'drawcall', 'ktx2', '纹理', 'thinInstance', '实例化', '缩放异常'],
    content:
      '模型性能优化需重点审计：(1) 单资产高顶点/三角面密度与过多子网格材质拆分；(2) 大尺寸未压缩贴图（推荐在资产/DIST 管线转为 KTX2 压缩纹理降低显存）；(3) 重复摆放的相同 modelAsset 是否满足 editModeModelThinInstances 的共享几何与材质隔离条件；(4) 缩放比例 >=100 或 <=0.01 的毫米/米制错位异常。严禁编造虚假“健康分”，严禁静默开启默认关闭的实验开关。',
  },
  {
    chunkId: 'kb-scene-document-command-redline',
    docId: 'builtin-core-redline',
    sourceDoc: 'AGENTS.md#constraints',
    sourceKind: 'BUILTIN',
    scope: 'GLOBAL',
    projectScopeId: null,
    category: 'scene_architecture',
    title: 'SceneDocument 权威状态源与 Ctrl+Z 可撤销编辑红线',
    tags: ['SceneDocument', 'CommandHistory', 'undo', 'redo', '撤销', 'confirmToken', '安全红线'],
    content:
      'SceneDocument 是可持久化场景数据的唯一权威来源，Babylon 对象仅承载运行时渲染状态。智能体所有场景修改（L2 写操作）必须先产出 L1 无副作用预览并签发一次性 confirmToken 交由用户人工二次确认；确认后必须通过 src/editor/commands 与 CommandHistory.executeCommand 封装为单步原子命令，确保随时可通过 Ctrl+Z 完整撤销。',
  },
];

const ALL_BUILTIN_CHUNKS: readonly KnowledgeChunkRecord[] = [
  ...CORE_REDLINE_KNOWLEDGE_CHUNKS,
  ...COMPILED_BUILTIN_DOC_CHUNKS.map(
    (item): KnowledgeChunkRecord => ({
      chunkId: item.chunkId,
      docId: `builtin-${item.sourceDoc}`,
      sourceDoc: item.sourceDoc,
      sourceKind: 'BUILTIN',
      scope: 'GLOBAL',
      projectScopeId: null,
      category: item.category,
      title: item.title,
      tags: item.tags,
      content: item.content,
    }),
  ),
];

function writeFileAtomically(filePath: string, content: string): void {
  mkdirSync(path.dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tempPath, content, { encoding: 'utf8', mode: 0o600 });
  renameSync(tempPath, filePath);
}

function tokenizeQuery(text: string): string[] {
  const normalized = text.trim().toLowerCase();
  if (!normalized) return [];
  const wordTokens = normalized.match(/[a-z0-9_.$]+|[\u4e00-\u9fa5]{2,}/g) ?? [];
  const cjkBigrams: string[] = [];
  const cjkRuns = normalized.match(/[\u4e00-\u9fa5]{2,}/g) ?? [];
  for (const run of cjkRuns) {
    for (let i = 0; i < run.length - 1; i += 1) {
      cjkBigrams.push(run.slice(i, i + 2));
    }
  }
  return [...new Set([...wordTokens, ...cjkBigrams])];
}

function cosineSimilarity(a: readonly number[], b: readonly number[]): number {
  if (a.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom > 1e-12 ? dot / denom : 0;
}

function chunkPlainTextDocument(title: string, rawText: string): Array<{ title: string; tags: string[]; content: string }> {
  const normalized = rawText.replace(/\r\n/g, '\n').trim();
  const paragraphs = normalized
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);

  const chunks: Array<{ title: string; tags: string[]; content: string }> = [];
  let acc = '';
  let sectionTitle = title;

  const flush = () => {
    const clean = acc.trim();
    if (!clean) return;
    const tags = tokenizeQuery(`${sectionTitle} ${clean.slice(0, 120)}`).slice(0, 12);
    chunks.push({
      title: sectionTitle,
      tags,
      content: clean,
    });
    acc = '';
  };

  for (const para of paragraphs) {
    const headingMatch = /^#{1,3}\s+(.+)$/m.exec(para);
    if (headingMatch && para.split('\n').length === 1) {
      flush();
      sectionTitle = `${title} · ${headingMatch[1].trim()}`;
      continue;
    }
    if (acc.length + para.length + 2 > CHUNK_TARGET_CHARS && acc.length > 0) {
      flush();
    }
    if (para.length > CHUNK_TARGET_CHARS * 1.6) {
      flush();
      for (let offset = 0; offset < para.length; offset += CHUNK_TARGET_CHARS) {
        const slice = para.slice(offset, offset + CHUNK_TARGET_CHARS).trim();
        if (slice) {
          chunks.push({
            title: sectionTitle,
            tags: tokenizeQuery(`${sectionTitle} ${slice.slice(0, 100)}`).slice(0, 12),
            content: slice,
          });
        }
      }
      continue;
    }
    acc = acc ? `${acc}\n${para}` : para;
  }
  flush();

  if (chunks.length === 0 && normalized) {
    chunks.push({
      title,
      tags: tokenizeQuery(title).slice(0, 8),
      content: normalized.slice(0, CHUNK_TARGET_CHARS),
    });
  }
  return chunks.slice(0, 120);
}

/**
 * 编辑器双层可控领域知识库 2.0（受 agent.knowledge 功能项门控）：
 * 1. 内置层：62 篇 docs/ 权威工程规范编译切片（只读不可篡改）；
 * 2. 私有层：支持企业 CAD 图层字典、资产编码台账、PLC/MQTT 点位表（.md/.txt/.json/.csv/.yaml <=2MB UTF-8），
 *    严格按 GLOBAL / PROJECT 作用域隔离，遵守 maxPrivateKnowledgeDocs 授权配额；
 * 3. 检索层：支持词法检索 + 可选 /v1/embeddings 向量 RRF（Reciprocal Rank Fusion）混合检索，离线或超时零报错降级。
 */
export class AgentKnowledgeBase {
  private readonly licenseService: AgentLicenseService;
  private readonly privateFilePath: string | null;
  private readonly modelConfigStore: AgentModelConfigStore | null;
  private readonly allowLoopback: boolean;
  private readonly dnsLookup?: (hostname: string) => Promise<readonly string[]>;
  private readonly fetchImpl: typeof fetch;
  private readonly privateDocs = new Map<string, StoredPrivateDocRecord>();

  constructor(licenseService: AgentLicenseService, options: AgentKnowledgeBaseOptions = {}) {
    this.licenseService = licenseService;
    const resolvedDir =
      options.storageDir ??
      (options.userDataDir ? path.join(options.userDataDir, 'editor-agent') : null);
    this.privateFilePath = resolvedDir
      ? path.join(path.resolve(resolvedDir), PRIVATE_KNOWLEDGE_FILE)
      : null;
    this.modelConfigStore = options.modelConfigStore ?? null;
    this.allowLoopback =
      options.allowLoopback ??
      process.env.TWIN_EDITOR_AGENT_ALLOW_LOOPBACK?.trim().toLowerCase() !== 'false';
    this.dnsLookup = options.dnsLookup;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
    this.loadPrivateDocsFromDisk();
  }

  /** 对外同步词法检索接口：强制校验 agent.knowledge 授权。 */
  search(request: EditorAgentKnowledgeSearchRequest): EditorAgentKnowledgeSearchResult {
    this.licenseService.assertFeatures(['agent.knowledge']);
    return this.searchLexicalInternal(request);
  }

  /** 对外异步混合检索接口（供 IPC 与弹窗测试调用）：强制校验 agent.knowledge 授权后执行词法 + Embedding RRF 混合检索。 */
  async searchHybrid(
    request: EditorAgentKnowledgeSearchRequest,
  ): Promise<EditorAgentKnowledgeSearchResult> {
    this.licenseService.assertFeatures(['agent.knowledge']);
    return this.searchHybridIfLicensed(request);
  }

  /** 供编排器在确认当前授权含 agent.knowledge 时静默构建提示词上下文；未授权时返回空列表。 */
  searchIfLicensed(request: EditorAgentKnowledgeSearchRequest): EditorAgentKnowledgeHit[] {
    if (!this.licenseService.hasFeature('agent.knowledge')) {
      return [];
    }
    return this.searchLexicalInternal(request).hits;
  }

  /**
   * 异步 RRF 混合检索（词法 + 可选 /v1/embeddings 向量）：
   * 未开启 Embedding 或网络超时异常时零报错静默回退纯词法检索。
   */
  async searchHybridIfLicensed(
    request: EditorAgentKnowledgeSearchRequest,
  ): Promise<EditorAgentKnowledgeSearchResult> {
    if (!this.licenseService.hasFeature('agent.knowledge')) {
      return { hits: [], citations: [], retrievalMode: 'lexical' };
    }
    const lexical = this.searchLexicalInternal({
      ...request,
      topK: Math.max(request.topK ?? 4, 8),
    });
    const topK =
      typeof request.topK === 'number' && Number.isFinite(request.topK)
        ? Math.min(10, Math.max(1, Math.round(request.topK)))
        : 4;
    const query = typeof request.query === 'string' ? request.query.trim() : '';

    const candidates = this.collectScopedCandidateChunks(request.category, request.projectScopeId);
    const hasEmbeddedChunks = candidates.some(
      (c) => Array.isArray(c.embedding) && c.embedding.length > 0,
    );
    if (!query || !hasEmbeddedChunks) {
      const sliced = lexical.hits.slice(0, topK);
      return {
        hits: sliced,
        citations: this.toCitations(sliced),
        retrievalMode: 'lexical',
      };
    }

    const queryVec = await this.computeEmbeddingsSafe([query]);
    if (!queryVec || !queryVec[0] || queryVec[0].length === 0) {
      const sliced = lexical.hits.slice(0, topK);
      return {
        hits: sliced,
        citations: this.toCitations(sliced),
        retrievalMode: 'lexical',
      };
    }

    const qEmbedding = queryVec[0];
    const lexicalRankById = new Map<string, number>();
    lexical.hits.forEach((h, idx) => lexicalRankById.set(h.chunkId, idx + 1));

    const vectorScored = candidates
      .filter((c) => Array.isArray(c.embedding) && c.embedding.length === qEmbedding.length)
      .map((c) => ({
        chunk: c,
        sim: cosineSimilarity(qEmbedding, c.embedding!),
      }))
      .filter((item) => item.sim > 0.15)
      .sort((a, b) => b.sim - a.sim);

    if (vectorScored.length === 0) {
      const sliced = lexical.hits.slice(0, topK);
      return {
        hits: sliced,
        citations: this.toCitations(sliced),
        retrievalMode: 'lexical',
      };
    }

    const vectorRankById = new Map<string, number>();
    vectorScored.forEach((v, idx) => vectorRankById.set(v.chunk.chunkId, idx + 1));

    const chunkById = new Map<string, KnowledgeChunkRecord>();
    for (const c of candidates) chunkById.set(c.chunkId, c);

    const allRankedIds = new Set<string>([
      ...lexicalRankById.keys(),
      ...vectorRankById.keys(),
    ]);
    const fused: EditorAgentKnowledgeHit[] = [];

    for (const id of allRankedIds) {
      const chunk = chunkById.get(id);
      if (!chunk) continue;
      const lRank = lexicalRankById.get(id);
      const vRank = vectorRankById.get(id);
      const rrfScore =
        (lRank ? 1 / (RRF_K + lRank) : 0) + (vRank ? 1 / (RRF_K + vRank) : 0);
      fused.push({
        chunkId: chunk.chunkId,
        category: chunk.category,
        title: chunk.title,
        content: chunk.content,
        score: Number((rrfScore * 100).toFixed(3)),
        tags: [...chunk.tags],
        sourceKind: chunk.sourceKind,
        sourceDoc: chunk.sourceDoc,
        scope: chunk.scope,
      });
    }

    fused.sort((a, b) => b.score - a.score);
    const hits = fused.slice(0, topK);
    return {
      hits,
      citations: this.toCitations(hits),
      retrievalMode: 'hybrid_rrf',
    };
  }

  listDocs(request: EditorAgentKnowledgeListDocsRequest = {}): EditorAgentKnowledgeListDocsResult {
    const status = this.licenseService.assertFeatures(['agent.knowledge']);
    const scopeId =
      typeof request.projectScopeId === 'string' && request.projectScopeId.trim()
        ? request.projectScopeId.trim()
        : null;

    const privateDocs = [...this.privateDocs.values()]
      .filter((doc) => doc.scope === 'GLOBAL' || (scopeId !== null && doc.projectScopeId === scopeId))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .map((doc) => this.toDocSummary(doc));

    return {
      builtinDocCount: COMPILED_BUILTIN_DOCS_COUNT,
      builtinChunkCount: ALL_BUILTIN_CHUNKS.length,
      privateDocs,
      quotaMaxPrivateDocs: getEditorAgentQuotaLimit(status, 'maxPrivateKnowledgeDocs'),
    };
  }

  async savePrivateDoc(
    request: EditorAgentPrivateKnowledgeDocSaveRequest,
  ): Promise<EditorAgentPrivateKnowledgeDocSaveResult> {
    const status = this.licenseService.assertFeatures(['agent.knowledge']);
    const fileName = typeof request.fileName === 'string' ? request.fileName.trim() : '';
    if (!isAllowedEditorAgentPrivateDocFileName(fileName)) {
      return {
        ok: false,
        errorCode: 'KNOWLEDGE_DOC_FORMAT_INVALID',
        errorMessage: '私有知识库仅支持上传 .md / .txt / .json / .csv / .yaml / .yml 纯文本文档。',
        doc: null,
      };
    }

    const rawContent = typeof request.content === 'string' ? request.content : '';
    if (rawContent.includes('\u0000')) {
      return {
        ok: false,
        errorCode: 'KNOWLEDGE_DOC_BINARY_REJECTED',
        errorMessage: '私有知识库文档包含非法二进制空字节，请确认文件为合法 UTF-8 纯文本。',
        doc: null,
      };
    }
    const cleanContent = rawContent.charCodeAt(0) === 0xfeff ? rawContent.slice(1) : rawContent;
    if (!cleanContent.trim()) {
      return {
        ok: false,
        errorCode: 'KNOWLEDGE_DOC_EMPTY',
        errorMessage: '私有知识库文档内容不能为空。',
        doc: null,
      };
    }

    const byteLength = getEditorAgentUtf8ByteLength(cleanContent);
    if (byteLength > EDITOR_AGENT_PRIVATE_DOC_MAX_BYTES) {
      return {
        ok: false,
        errorCode: 'KNOWLEDGE_DOC_TOO_LARGE',
        errorMessage: '单个私有知识库文档大小不能超过 2MB。',
        doc: null,
      };
    }

    const existingId =
      typeof request.docId === 'string' && this.privateDocs.has(request.docId.trim())
        ? request.docId.trim()
        : null;
    const nextDocCount = existingId ? this.privateDocs.size : this.privateDocs.size + 1;
    const quotaCheck = checkEditorAgentQuota(
      status,
      'maxPrivateKnowledgeDocs',
      nextDocCount,
      '私有知识库文档上限',
    );
    if (!quotaCheck.ok) {
      return {
        ok: false,
        errorCode: 'EDITOR_AGENT_LICENSE_QUOTA_EXCEEDED',
        errorMessage: quotaCheck.errorMessage,
        doc: null,
      };
    }

    const scope: EditorAgentKnowledgeScope = request.scope === 'PROJECT' ? 'PROJECT' : 'GLOBAL';
    const projectScopeId =
      scope === 'PROJECT' &&
      typeof request.projectScopeId === 'string' &&
      request.projectScopeId.trim()
        ? request.projectScopeId.trim()
        : null;
    if (scope === 'PROJECT' && !projectScopeId) {
      return {
        ok: false,
        errorCode: 'KNOWLEDGE_PROJECT_SCOPE_REQUIRED',
        errorMessage: '选择「当前工程专属」隔离模式时必须具有有效的工程/场景上下文。',
        doc: null,
      };
    }

    const docId = existingId ?? `pdoc_${randomUUID()}`;
    const title =
      typeof request.title === 'string' && request.title.trim()
        ? request.title.trim().slice(0, 120)
        : path.basename(fileName).replace(/\.[^.]+$/, '').slice(0, 120) || '私有工程知识台账';
    const category: EditorAgentKnowledgeCategory = request.category ?? 'scene_architecture';

    const rawChunks = chunkPlainTextDocument(title, cleanContent);
    const embeddings = await this.computeEmbeddingsSafe(rawChunks.map((c) => c.content));

    const nowIso = new Date().toISOString();
    const record: StoredPrivateDocRecord = {
      docId,
      title,
      fileName: path.basename(fileName),
      category,
      scope,
      projectScopeId,
      byteLength,
      updatedAt: nowIso,
      chunks: rawChunks.map((item, idx) => ({
        chunkId: `${docId}_chk_${idx + 1}`,
        title: item.title,
        tags: item.tags,
        content: item.content,
        embedding: embeddings?.[idx] ?? null,
      })),
    };

    this.privateDocs.set(docId, record);
    this.persistPrivateDocsSafe();

    return {
      ok: true,
      errorCode: null,
      errorMessage: null,
      doc: this.toDocSummary(record),
    };
  }

  deletePrivateDoc(docId: string): boolean {
    this.licenseService.assertFeatures(['agent.knowledge']);
    const cleanId = typeof docId === 'string' ? docId.trim() : '';
    if (!cleanId || cleanId.startsWith('builtin-')) {
      return false;
    }
    const existed = this.privateDocs.delete(cleanId);
    if (existed) {
      this.persistPrivateDocsSafe();
    }
    return existed;
  }

  private collectScopedCandidateChunks(
    categoryFilter: EditorAgentKnowledgeCategory | undefined,
    projectScopeId: string | null | undefined,
  ): KnowledgeChunkRecord[] {
    const cleanScope =
      typeof projectScopeId === 'string' && projectScopeId.trim()
        ? projectScopeId.trim()
        : null;

    const privateChunks: KnowledgeChunkRecord[] = [];
    for (const doc of this.privateDocs.values()) {
      // 严格工程级隔离：PROJECT 专属文档绝不向其他工程或未指定工程泄露！
      if (doc.scope === 'PROJECT') {
        if (!cleanScope || doc.projectScopeId !== cleanScope) {
          continue;
        }
      }
      if (categoryFilter && doc.category !== categoryFilter) continue;
      for (const chk of doc.chunks) {
        privateChunks.push({
          chunkId: chk.chunkId,
          docId: doc.docId,
          sourceDoc: doc.fileName,
          sourceKind: 'PRIVATE',
          scope: doc.scope,
          projectScopeId: doc.projectScopeId,
          category: doc.category,
          title: chk.title,
          tags: chk.tags,
          content: chk.content,
          embedding: chk.embedding,
        });
      }
    }

    const builtinChunks = categoryFilter
      ? ALL_BUILTIN_CHUNKS.filter((item) => item.category === categoryFilter)
      : ALL_BUILTIN_CHUNKS;

    // 私有台账放在候选前方，同分优先命中企业专属规范
    return [...privateChunks, ...builtinChunks];
  }

  private searchLexicalInternal(
    request: EditorAgentKnowledgeSearchRequest,
  ): EditorAgentKnowledgeSearchResult {
    const query = typeof request.query === 'string' ? request.query.trim() : '';
    const topK =
      typeof request.topK === 'number' && Number.isFinite(request.topK)
        ? Math.min(12, Math.max(1, Math.round(request.topK)))
        : 3;

    const candidates = this.collectScopedCandidateChunks(
      request.category,
      request.projectScopeId,
    );

    if (!query) {
      const hits = candidates.slice(0, topK).map((chunk, index) => ({
        chunkId: chunk.chunkId,
        category: chunk.category,
        title: chunk.title,
        content: chunk.content,
        score: Number((1 - index * 0.05).toFixed(3)),
        tags: [...chunk.tags],
        sourceKind: chunk.sourceKind,
        sourceDoc: chunk.sourceDoc,
        scope: chunk.scope,
      }));
      return {
        hits,
        citations: this.toCitations(hits),
        retrievalMode: 'lexical',
      };
    }

    const tokens = tokenizeQuery(query);
    const lowerQuery = query.toLowerCase();

    const scored: EditorAgentKnowledgeHit[] = [];
    for (const chunk of candidates) {
      const titleLower = chunk.title.toLowerCase();
      const contentLower = chunk.content.toLowerCase();
      const tagsLower = chunk.tags.map((t) => t.toLowerCase());

      let score = 0;
      if (titleLower.includes(lowerQuery)) score += 6;
      if (contentLower.includes(lowerQuery)) score += 4;

      for (const token of tokens) {
        if (tagsLower.some((tag) => tag === token || tag.includes(token))) {
          score += 3;
        }
        if (titleLower.includes(token)) {
          score += 2.5;
        }
        if (contentLower.includes(token)) {
          score += 1;
        }
      }

      if (score > 0 && chunk.sourceKind === 'PRIVATE') {
        score += 1.2;
      }

      if (score > 0) {
        scored.push({
          chunkId: chunk.chunkId,
          category: chunk.category,
          title: chunk.title,
          content: chunk.content,
          score: Number(score.toFixed(3)),
          tags: [...chunk.tags],
          sourceKind: chunk.sourceKind,
          sourceDoc: chunk.sourceDoc,
          scope: chunk.scope,
        });
      }
    }

    scored.sort((a, b) => b.score - a.score);
    const hits = scored.slice(0, topK);
    return {
      hits,
      citations: this.toCitations(hits),
      retrievalMode: 'lexical',
    };
  }

  private toCitations(hits: readonly EditorAgentKnowledgeHit[]): EditorAgentKnowledgeCitation[] {
    return hits.map((hit) => ({
      chunkId: hit.chunkId,
      title: hit.title,
      sourceKind: hit.sourceKind ?? 'BUILTIN',
      sourceDoc: hit.sourceDoc ?? 'docs/',
      scope: hit.scope ?? 'GLOBAL',
      score: hit.score,
    }));
  }

  private toDocSummary(record: StoredPrivateDocRecord): EditorAgentPrivateKnowledgeDocSummary {
    return {
      docId: record.docId,
      title: record.title,
      fileName: record.fileName,
      category: record.category,
      scope: record.scope,
      projectScopeId: record.projectScopeId,
      chunkCount: record.chunks.length,
      byteLength: record.byteLength,
      hasEmbeddings: record.chunks.some(
        (c) => Array.isArray(c.embedding) && c.embedding.length > 0,
      ),
      updatedAt: record.updatedAt,
    };
  }

  private async computeEmbeddingsSafe(inputs: string[]): Promise<number[][] | null> {
    if (!this.modelConfigStore || inputs.length === 0) return null;
    const { snapshot, apiKey } = this.modelConfigStore.resolveRuntimeCredentials();
    const effectiveModelName =
      snapshot.embeddingModelName?.trim() || snapshot.modelName?.trim() || '';
    if (!snapshot.enableEmbeddings || !snapshot.baseUrl || !effectiveModelName) {
      return null;
    }

    try {
      const endpoint = buildEmbeddingsUrl(snapshot.baseUrl);
      await assertSafeModelEndpointUrl(endpoint, {
        allowLoopback: this.allowLoopback,
        dnsLookup: this.dnsLookup,
      });

      const { headers: authHeaders } = buildModelGatewayAuthHeaders({
        authType: snapshot.authType,
        apiKey,
        apiKeyHeaderName: snapshot.apiKeyHeaderName,
        providerType: snapshot.providerType,
      });
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        ...authHeaders,
      };

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), EMBEDDING_TIMEOUT_MS);
      let response: Response;
      try {
        response = await this.fetchImpl(endpoint, {
          method: 'POST',
          headers,
          redirect: 'error',
          signal: controller.signal,
          body: JSON.stringify({
            model: effectiveModelName,
            input: inputs.slice(0, 64),
          }),
        });
      } finally {
        clearTimeout(timer);
      }

      if (!response.ok) return null;
      const parsed = (await response.json()) as {
        data?: Array<{ index?: number; embedding?: number[] }>;
      };
      if (!Array.isArray(parsed?.data)) return null;
      const out: number[][] = [];
      for (const item of parsed.data) {
        if (
          Array.isArray(item.embedding) &&
          item.embedding.length > 0 &&
          item.embedding.every((v) => typeof v === 'number' && Number.isFinite(v))
        ) {
          out.push(item.embedding);
        } else {
          return null;
        }
      }
      return out.length === Math.min(inputs.length, 64) ? out : null;
    } catch {
      // 任何离线或超时异常均零报错静默降级为纯词法检索
      return null;
    }
  }

  private loadPrivateDocsFromDisk(): void {
    if (!this.privateFilePath || !existsSync(this.privateFilePath)) return;
    try {
      const parsed = JSON.parse(
        readFileSync(this.privateFilePath, 'utf8'),
      ) as Partial<StoredPrivateDocsEnvelope>;
      if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.docs)) return;
      for (const doc of parsed.docs) {
        if (doc && typeof doc.docId === 'string' && Array.isArray(doc.chunks)) {
          this.privateDocs.set(doc.docId, doc);
        }
      }
    } catch {
      // 忽略损坏文件
    }
  }

  private persistPrivateDocsSafe(): void {
    if (!this.privateFilePath) return;
    try {
      const envelope: StoredPrivateDocsEnvelope = {
        version: 1,
        docs: [...this.privateDocs.values()],
      };
      writeFileAtomically(this.privateFilePath, `${JSON.stringify(envelope, null, 2)}\n`);
    } catch {
      // 忽略磁盘写入异常
    }
  }
}
