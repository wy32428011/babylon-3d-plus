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
    chunkId: 'kb-cad-warehouse-handoff-rules',
    docId: 'builtin-core-cad-warehouse',
    sourceDoc: 'docs/cad-warehouse-modeling-workflow.md#handoff-baffle',
    sourceKind: 'BUILTIN',
    scope: 'GLOBAL',
    projectScopeId: null,
    category: 'cad_units',
    title: 'ZENDING CAD 立库建模五步流程、三大件识别与交接站台挡板必查规则',
    tags: [
      '立库',
      'cad',
      'dxf',
      '横梁式货架',
      '双立柱堆垛机',
      '链条机',
      '交接站台',
      '显示挡板a',
      '显示挡板b',
      'showplatea',
      'showplateb',
      'babylon',
      '偏航角',
      'unresolved',
    ],
    content:
      '立库 CAD 建模遵循五步法：确定基底（未保存手改先另存副本）→ 识别并校准（叉号货格拼接横梁式货架 columnCount/cellWidth/cellDepth/doubleDeepEnabled；巷道机罩与导轨提取双立柱堆垛机 railStart/railEnd 拟合 bodyLength；配对导轨+7顶点流向箭头+4位数字编号识别链条机，未匹配块/孤立编号/图例保留在 unresolved 证据）→ 摆放与补齐 → 加载复核 → 诚实交付。最高优先级硬规：堆垛机上下架交接站台默认必须关闭链条机两侧挡边（「显示挡板A」showPlateA=false、「显示挡板B」showPlateB=false），生成后逐台复核，普通输送段按各自设计保留。Babylon 左手系偏航角 R_y(x,z)=(x cosψ+z sinψ,-x sinψ+z cosψ)，实体偏航=局部轴角−CAD世界方向角。',
  },
  {
    chunkId: 'kb-warehouse-validation-poi-controls',
    docId: 'builtin-core-warehouse-validation',
    sourceDoc: 'docs/cad-warehouse-modeling-workflow.md#validation-poi',
    sourceKind: 'BUILTIN',
    scope: 'GLOBAL',
    projectScopeId: null,
    category: 'twin_telemetry',
    title: '立库场景复核（RGV/翻转线/满载入库）、POI 货格点击与编辑器按键规范',
    tags: [
      'rgv',
      '翻转线',
      '满载入库',
      'led',
      '门架',
      'poi',
      '点击单元',
      '内置货格',
      '图表立标',
      '模型生成器',
      '绕库巡检',
      '手动漫游',
      '快捷键',
      '按键',
      '框选cad区域摆模型',
      'ctrl+shift+a',
      '0.4.39',
    ],
    content:
      '场景复核须取落脚处完成地坪标高而非全厂房最低点；满载入库计入托盘自身高度并核查堆垛机伸叉、托盘搭梁宽度、RGV 短停、缠膜机转台带货扫掠、翻转线铰轴包络与 LED 门架净口，严格区分原生回放、网格扫掠与待查项。POI 点击货格须先启用横梁式货架「启用内置货格」再配「点击单元(click-cell)」，同时保留普通「点击(click)」兜底整排；图表立标「对象聚焦」需在改删模型后复查引用；模型生成器需查默认与空载规则本地解析。编辑器按键（0.4.27+ / 0.4.39 智能体增强）：普通编辑模式左键短点/Ctrl+左键多选（普通编辑模式无左拖框选），0.4.39 支持 Ctrl+Shift+A 唤起智能体，在智能体 CAD 模式下点击「📐 框选CAD区域摆模型」后支持左键拉框并弹窗选模（Esc 优先取消框选）；右键环绕旋转，中键或 Ctrl+左键平移，E/R/T 移动旋转缩放，F 聚焦，Shift+拖轴阵列，F1 录巡检点。',
  },
  {
    chunkId: 'kb-publish-recover-models-5steps',
    docId: 'builtin-core-publish-recover',
    sourceDoc: 'docs/cad-warehouse-modeling-workflow.md#publish-resources',
    sourceKind: 'BUILTIN',
    scope: 'GLOBAL',
    projectScopeId: null,
    category: 'publish_history',
    title: '数据中台发布报错 digital-twin-publish:recoverModels 五步复核规范',
    tags: [
      'recovermodels',
      'digital-twin-publish',
      '发布',
      '缺少可用场景模型',
      '数据中台',
      '模型库',
      'sourcePath',
      'scriptAssets',
      '定制模型',
    ],
    content:
      '遇到 digital-twin-publish:recoverModels 报「缺少可用场景模型，无法识别数据中台模型」或定制模型编辑器可见发布缺失时按五步处理：(1) 另存工作副本，定位报错模型包及全部共享实体、点击绑定与模型生成器引用；(2) 核查文件存在性，排除外部交付目录/盘符路径与临时目录；(3) 将含主 GLB/meta.json/脚本的完整定制包放入独立无重名目录，经「模型库 → 导入模型文件夹」纳入当前项目 Assets/Models；(4) 同步重连所有共享实体与绑定/生成器的 sourcePath、sourceUrl、assetRevision 与 scriptAssets，保留原实体 ID、编号、坐标、参数与手改；(5) 重新打开另存并分别报告编辑器回读、本地检查、打包和发布状态。',
  },
  {
    chunkId: 'kb-gis-spatial-redlines',
    docId: 'builtin-core-gis-spatial',
    sourceDoc: 'docs/gis-integration.md',
    sourceKind: 'BUILTIN',
    scope: 'GLOBAL',
    projectScopeId: null,
    category: 'gis_spatial',
    title: 'GIS 地理实景融合、室外 GPS 电子围栏与离线发布核心红线',
    tags: [
      'gis',
      'wgs84',
      'gcj02',
      '3d-tiles',
      'b3dm',
      'geojson',
      '挖洞',
      '压平',
      'gps',
      '电子围栏',
      'publishedUrl',
      'gis-fly-in',
    ],
    content:
      '场景 GIS 配置持久化于 SceneDocument.sceneSettings.gis（v1 契约，未启用 GIS 的旧场景绝不补写字段保持零漂移）。坐标引擎支持 WGS-84 与 GCJ-02 双向纠偏、双精度 ECEF→ENU 局部米制投影及 NOAA 真实太阳角计算。室外 GPS/北斗遥测车辆（coordinateMode: "geo-wgs84" | "geo-gcj02"）在光照烘焙中必须保持 lighting.mobility = "dynamic" 防止地面黑残影；启用 GIS 时大视距由 gisCameraAdaptation 动态托管（最高 50km 底图半径），豁免室内 4000m 视距裁剪告警。SOURCE/DIST 发布时：<=16 MiB 本地 GeoJSON 随包进入 Assets/Gis/；大体积本地离线瓦片目录与本地 3D Tiles 不打入压缩包，须配置 publishedUrlTemplate / publishedUrl，否则导出时剥离本机路径并告警。所有智能体 GIS 配准、太阳角同步与光墙提取必须经 confirmToken 确认并封装为单条复合 Command 支持一次 Ctrl+Z 全回滚。编辑器 GIS 面板同时内置「GIS + Blender 1:1 环境建模工作台」，支持依据真实地理锚点与本机 Blender 4+/5.2+ 一键生成白天/蓝调夜景 1:1 米制环境模型。',
  },
  {
    chunkId: 'kb-gis-blender-1to1-modeling',
    docId: 'builtin-core-gis-blender-modeling',
    sourceDoc: 'docs/gis-integration.md#gis-blender-1to1-modeling',
    sourceKind: 'BUILTIN',
    scope: 'GLOBAL',
    projectScopeId: null,
    category: 'gis_spatial',
    title: 'GIS + Blender 1:1 真实地理环境建模与无人机航拍漫游工作台',
    tags: [
      'gis',
      'blender',
      '1:1',
      '环境建模',
      'overture',
      'osm',
      'srtm',
      'enu',
      '蓝调夜景',
      '光伏',
      '航拍',
      'fpv',
      '正射校核',
    ],
    content:
      '「场景设置 → 地理与 GIS（实景融合）→ GIS + Blender 1:1 环境建模工作台」内置七步闭环管线：(1) Step 1 支持地名检索/经纬度解析并可编辑同步场景 GIS 锚点，锁定唯一 WGS-84 局部 ENU 米制原点（1 Blender unit = 1 m）；(2) Step 2 融合场景 GeoJSON、OSM Overpass、可选 Overture Maps（DuckDB 或本地导入 GeoJSON）、Esri/Google/高德正射卫星底图与 OpenTopoData SRTM 30m 9×9 高程基线采样；(3) Step 3 执行拆迁幽灵框剔除、Hero 重叠框与多源碎片去重、2D 多边形水体挖孔与防穿模树木排除掩膜，生成 gis/processed/audit_feed_complete.png 50m/100m 网格审计图并提供交互式 2D ENU 预览拾取地图；(4) Step 4–5 复用共享本机 Blender 引擎配置与并发租约锁，生成 1:1 夜景发光贴图与独立压暗贴图（导出 .glb 100% 直连 ShaderNodeTexImage 防变白），构建实心女儿墙、实心围墙、3D 跨河拱/梁桥、Hero 双坡/四坡屋顶、悬浮 3D 光伏板与真 3D 立体字招牌；(5) Step 6 输出打包 .blend、白天/蓝调夜景 .glb、top_ortho.png 零位移校核（dx=0, dy=0 px）及 8–10 个无遮挡透视机位，按 lengthUnit="meter" 导入工程环境库并支持自由切换白天/夜景变体 1:1 应用；(6) Step 7 支持 360° 呼吸环绕与低空 FPV 14 向净空碰撞预检（--dry-check, >= 2.0 m）与 ffmpeg MP4 压制；工作区缓存位于 .babylon-editor/gis-modeling/<slug>/（已从工程冲突备份排除）。',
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
