import type { CadSemanticRole } from '../../../../electron/shared/editorAgent.ts';

export type { CadSemanticRole };
export type ActiveCadSemanticRole = Exclude<CadSemanticRole, 'unclassified'>;

export const CAD_SEMANTIC_ROLE_LABELS: Readonly<Record<CadSemanticRole, string>> = {
  wall: '墙体与隔断',
  column: '建筑立柱',
  floor_boundary: '地面与外框边界',
  rack_storage: '库位与货架',
  conveyor_path: '输送与通道路径',
  zone_annotation: '功能分区与标注',
  door_opening: '门窗开口与门洞',
  agv_network: 'AGV 导引拓扑路网',
  security_fence: '电子安全光墙围栏',
  unclassified: '未分类参考层',
};

export interface CadLayerGeometryMetrics {
  entityCount: number;
  polylineCount: number;
  pointCount: number;
  instanceCount: number;
  closedPolylineCount: number;
  openPolylineCount: number;
  circleLikeCount: number;
  rectangleLikeCount: number;
  annotationCount: number;
  hasAgvRoutes: boolean;
  layerSpanXMeters: number;
  layerSpanZMeters: number;
  drawingSpanXMeters: number;
  drawingSpanZMeters: number;
  avgElementWidthMeters: number;
  avgElementDepthMeters: number;
  maxPolylineLengthMeters: number;
  avgPolylineLengthMeters: number;
  /** 实例或闭合图元的行列规整度（0 ~ 1）。 */
  gridRegularityScore: number;
  /** 尺寸小于 0.35m 的机械紧固件/底板碎图元占比（0 ~ 1），用于防止把机械细碎图元误判为建筑立柱。 */
  smallFragmentRatio?: number;
  /** 图元宽度中位数（米）。 */
  medianElementWidthMeters?: number;
  /** 图元进深中位数（米）。 */
  medianElementDepthMeters?: number;
  /** 穿透匿名块内部收集到的高频非 0 子图层名列表。 */
  dominantSubLayerNames?: readonly string[];
}

export interface CadGeometryHeuristicMatch {
  matched: boolean;
  confidence: number;
  reason: string;
}

export interface CadSemanticRule {
  id: string;
  role: ActiveCadSemanticRole;
  label: string;
  priority: number;
  namePatterns: readonly (string | RegExp)[];
  geometryHeuristic?: (metrics: CadLayerGeometryMetrics) => CadGeometryHeuristicMatch | null;
}

export interface CadLayerClassificationResult {
  layerName: string;
  role: CadSemanticRole;
  roleLabel: string;
  matchedBy: 'override' | 'layer_name' | 'geometry_heuristic' | 'unclassified';
  ruleId: string | null;
  confidence: number;
  reason: string;
}

export interface CadLayerClassifierOptions {
  customRules?: readonly CadSemanticRule[];
  replaceDefaults?: boolean;
  layerRoleOverrides?: Readonly<Record<string, CadSemanticRole>>;
}

export interface CadLayerRuleRegistry {
  readonly rules: readonly CadSemanticRule[];
  readonly overrides: Readonly<Record<string, CadSemanticRole>>;
  classify: (
    layerName: string,
    metrics?: Partial<CadLayerGeometryMetrics>,
  ) => CadLayerClassificationResult;
}

const IGNORED_SYSTEM_LAYER_PATTERN = /^(?:defpoints|ashade|viewport|vport|xref[-_.]?frame)$/i;

/** 常见机械/CAD 通用绘图线型层（如 0、粗实线层、细实线层、中心线层、ACAD0、EB0、打孔层），不可轻易靠启发式整层判为建筑立柱。 */
export const GENERIC_DRAFTING_LAYER_PATTERN =
  /^(?:0|acad0|cdraft0|eb0(?:_\d+)?|layer\s*\d+|粗实线(?:层)?(?:_\d+)?|细实线(?:层)?(?:_\d+)?|中心线(?:层)?(?:_\d+)?|虚线(?:层)?(?:_\d+)?|剖面线(?:层)?(?:_\d+)?|\d*(?:轮廓|中心|粗|细)(?:实)?线(?:层)?|leader[-_.\s].*|隐藏\s*\(iso\)|可见\s*\(iso\)|01\.?大板打孔)$/iu;

/** 货架结构部件子图层名（如立柱片/横梁/水平交叉/背交叉），避免「立柱片」误命中建筑结构柱。 */
const RACK_COMPONENT_LAYER_PATTERN =
  /立柱片|frame立柱|beam横梁|水平交叉|背交叉|货架|库位|储位|立库|货格|托盘位|料架|高位架|密集库|多穿|货物/iu;

function createEmptyGeometryMetrics(
  partial?: Partial<CadLayerGeometryMetrics>,
): CadLayerGeometryMetrics {
  return {
    entityCount: partial?.entityCount ?? 0,
    polylineCount: partial?.polylineCount ?? 0,
    pointCount: partial?.pointCount ?? 0,
    instanceCount: partial?.instanceCount ?? 0,
    closedPolylineCount: partial?.closedPolylineCount ?? 0,
    openPolylineCount: partial?.openPolylineCount ?? 0,
    circleLikeCount: partial?.circleLikeCount ?? 0,
    rectangleLikeCount: partial?.rectangleLikeCount ?? 0,
    annotationCount: partial?.annotationCount ?? 0,
    hasAgvRoutes: partial?.hasAgvRoutes ?? false,
    layerSpanXMeters: partial?.layerSpanXMeters ?? 0,
    layerSpanZMeters: partial?.layerSpanZMeters ?? 0,
    drawingSpanXMeters: partial?.drawingSpanXMeters ?? 0,
    drawingSpanZMeters: partial?.drawingSpanZMeters ?? 0,
    avgElementWidthMeters: partial?.avgElementWidthMeters ?? 0,
    avgElementDepthMeters: partial?.avgElementDepthMeters ?? 0,
    maxPolylineLengthMeters: partial?.maxPolylineLengthMeters ?? 0,
    avgPolylineLengthMeters: partial?.avgPolylineLengthMeters ?? 0,
    gridRegularityScore: partial?.gridRegularityScore ?? 0,
    smallFragmentRatio: partial?.smallFragmentRatio ?? 0,
    medianElementWidthMeters: partial?.medianElementWidthMeters ?? partial?.avgElementWidthMeters ?? 0,
    medianElementDepthMeters: partial?.medianElementDepthMeters ?? partial?.avgElementDepthMeters ?? 0,
    dominantSubLayerNames: partial?.dominantSubLayerNames ?? [],
  };
}

/**
 * 默认可扩展 CAD 图层语义与几何启发式规则表。
 * 兼顾中英文主流 CAD 图层命名习惯，并在无固定图层习惯（如 0 / Layer1）时回退几何特征识别。
 */
export const DEFAULT_CAD_SEMANTIC_RULES: readonly CadSemanticRule[] = [
  {
    id: 'builtin_door_opening',
    role: 'door_opening',
    label: '建筑门窗与通行门洞',
    priority: 98,
    namePatterns: [
      /(?:^|[-_.$|\s])(?:a[-_.]?)?(?:doors?|openings?|gates?|shutters?)(?:$|[-_.$|\s\d])/i,
      /门洞|房门|大门|卷帘门|快速门|防火门|通道门/u,
    ],
  },
  {
    id: 'builtin_security_fence',
    role: 'security_fence',
    label: '电子安全光墙与隔离围栏',
    priority: 97,
    namePatterns: [
      /(?:^|[-_.$|\s])(?:safe(?:ty)?[-_.]?(?:fence|wall|zone)|light[-_.]?wall|guard[-_.]?fence)(?:$|[-_.$|\s\d])/i,
      /安全光墙|安全围栏|电子围栏|隔离光墙|防护围栏/u,
    ],
  },
  {
    id: 'builtin_agv_network',
    role: 'agv_network',
    label: 'AGV 可仿真拓扑路网',
    priority: 96,
    namePatterns: [
      /(?:^|[-_.$|\s])(?:agv[-_.]?(?:map|net|network|topo|graph))(?:$|[-_.$|\s\d])/i,
      /agv路网|agv拓扑|导引路网/u,
    ],
  },
  {
    id: 'builtin_zone_annotation',
    role: 'zone_annotation',
    label: '功能分区与标注',
    priority: 97,
    namePatterns: [
      /(?:^|[-_.$|\s])(?:zones?|areas?|regions?|texts?|mtexts?|notes?|ann(?:o|otations?)?|dim(?:ension)?s?|acaddim|labels?)(?:$|[-_.$|\s\d])/i,
      /分区|区域|功能区|工位区|暂存区|收发货区|标注|文字|说明|尺寸/u,
    ],
    geometryHeuristic: (metrics) => {
      if (metrics.annotationCount > 0 && metrics.polylineCount <= metrics.annotationCount * 3) {
        return {
          matched: true,
          confidence: 0.74,
          reason: `包含 ${metrics.annotationCount} 处图纸文本标注或分区框`,
        };
      }
      return null;
    },
  },
  {
    id: 'builtin_rack_storage',
    role: 'rack_storage',
    label: '货架与库位阵列',
    priority: 96,
    namePatterns: [
      /(?:^|[-_.$|\s])(?:racks?|shel(?:f|ves)|storage|bins?|slots?|pallets?|asrs|wh[-_.]?rack)(?:$|[-_.$|\s\d])/i,
      RACK_COMPONENT_LAYER_PATTERN,
    ],
    geometryHeuristic: (metrics) => {
      const candidateCount = Math.max(metrics.instanceCount, metrics.rectangleLikeCount);
      if (candidateCount < 4) return null;
      const major = Math.max(metrics.avgElementWidthMeters, metrics.avgElementDepthMeters);
      const minor = Math.min(metrics.avgElementWidthMeters, metrics.avgElementDepthMeters);
      if (major < 0.9 || major > 45 || minor < 0.45 || minor > 8) return null;
      const aspect = major / Math.max(0.01, minor);
      if (metrics.instanceCount >= 4 && (aspect >= 1.25 || metrics.gridRegularityScore >= 0.45)) {
        return {
          matched: true,
          confidence: 0.78,
          reason: `检测到 ${metrics.instanceCount} 个重复矩形块实例阵列（平均 ${major.toFixed(2)}m × ${minor.toFixed(2)}m），符合货架/库位排布特征`,
        };
      }
      if (metrics.rectangleLikeCount >= 6 && aspect >= 1.4 && metrics.gridRegularityScore >= 0.45) {
        return {
          matched: true,
          confidence: 0.72,
          reason: `检测到 ${metrics.rectangleLikeCount} 个成排矩形轮廓（平均 ${major.toFixed(2)}m × ${minor.toFixed(2)}m），符合库位阵列特征`,
        };
      }
      return null;
    },
  },
  {
    id: 'builtin_column',
    role: 'column',
    label: '建筑结构立柱',
    priority: 94,
    namePatterns: [
      /(?:^|[-_.$|\s])(?:s[-_.]?)?col(?:umn)?s?(?:$|[-_.$|\s\d])/i,
      /(?:^|[-_.$|\s])pillars?(?:$|[-_.$|\s\d])/i,
      /(?:钢柱|结构柱|厂房柱|方柱|圆柱|建筑柱|柱网|(?<!立)柱(?!片)|立柱(?!片|成品|周转|埋弧|焊接|钳工|烤火))/u,
    ],
    geometryHeuristic: (metrics) => {
      const repeatCount = Math.max(metrics.closedPolylineCount, metrics.instanceCount);
      if (repeatCount < 4) return null;
      // 机械总装图上单层出现数百上千个机械细碎零件/孔洞，绝非建筑结构柱网
      if (repeatCount > 260) return null;
      if ((metrics.smallFragmentRatio ?? 0) >= 0.35) return null;
      const w = metrics.medianElementWidthMeters || metrics.avgElementWidthMeters;
      const d = metrics.medianElementDepthMeters || metrics.avgElementDepthMeters;
      if (w < 0.35 || w > 1.85 || d < 0.35 || d > 1.85) return null;
      const aspect = Math.max(w, d) / Math.max(0.01, Math.min(w, d));
      if (aspect > 1.85) return null;
      if (metrics.circleLikeCount >= 4 || metrics.gridRegularityScore >= 0.42) {
        return {
          matched: true,
          confidence: 0.8,
          reason: `检测到 ${repeatCount} 个近似等尺寸小截面闭合图元/块实例（约 ${w.toFixed(2)}m × ${d.toFixed(2)}m），符合立柱网格特征`,
        };
      }
      return null;
    },
  },
  {
    id: 'builtin_conveyor_path',
    role: 'conveyor_path',
    label: '输送线与 AGV 路径',
    priority: 85,
    namePatterns: [
      /(?:^|[-_.$|\s])(?:conveyors?|conv|agv|rgv|ems|paths?|tracks?|rails?|routes?|aisles?|ndc8_[a-z0-9_]+)(?:$|[-_.$|\s\d])/i,
      /(?:^|[-_.$|\s])prod[-_.]?lines?(?:$|[-_.$|\s\d])/i,
      /输送|线体|滚筒|链条线|路径|路线|轨道|导引|磁条|巷道|通道线/u,
    ],
    geometryHeuristic: (metrics) => {
      if (metrics.hasAgvRoutes) {
        return {
          matched: true,
          confidence: 0.95,
          reason: '图层关联已解析的 AGV 导引路网轨迹',
        };
      }
      if (
        metrics.openPolylineCount >= 2 &&
        metrics.openPolylineCount >= metrics.closedPolylineCount * 2 &&
        metrics.maxPolylineLengthMeters >= 4 &&
        metrics.instanceCount === 0
      ) {
        const coversWholeDrawing =
          metrics.drawingSpanXMeters > 0 &&
          metrics.drawingSpanZMeters > 0 &&
          metrics.layerSpanXMeters >= metrics.drawingSpanXMeters * 0.92 &&
          metrics.layerSpanZMeters >= metrics.drawingSpanZMeters * 0.92;
        if (!coversWholeDrawing) {
          return {
            matched: true,
            confidence: 0.65,
            reason: `以连续开放路径折线为主（${metrics.openPolylineCount} 条，最长 ${metrics.maxPolylineLengthMeters.toFixed(1)}m），符合输送/通道中心线特征`,
          };
        }
      }
      return null;
    },
  },
  {
    id: 'builtin_wall',
    role: 'wall',
    label: '建筑墙体与隔断',
    priority: 80,
    namePatterns: [
      /(?:^|[-_.$|\s])(?:a[-_.]?)?walls?(?:$|[-_.$|\s\d])/i,
      /(?:^|[-_.$|\s])(?:part(?:ition)?s?|masonry|parapet|struct[-_.]?wall)(?:$|[-_.$|\s\d])/i,
      /墙|隔断|隔墙|墙体|内墙|外墙|围护|幕墙/u,
    ],
    geometryHeuristic: (metrics) => {
      if (metrics.instanceCount > 2 || metrics.polylineCount < 1) return null;
      if (metrics.closedPolylineCount < 1 && metrics.polylineCount < 3) return null;
      if (metrics.maxPolylineLengthMeters < 6 || metrics.avgPolylineLengthMeters < 2.2) {
        return null;
      }
      const spanMax = Math.max(metrics.layerSpanXMeters, metrics.layerSpanZMeters);
      if (spanMax < 6) return null;
      if (metrics.closedPolylineCount <= 2 && metrics.polylineCount <= 3) {
        const isOuterEnvelope =
          metrics.drawingSpanXMeters > 0 &&
          metrics.drawingSpanZMeters > 0 &&
          metrics.layerSpanXMeters >= metrics.drawingSpanXMeters * 0.9 &&
          metrics.layerSpanZMeters >= metrics.drawingSpanZMeters * 0.9 &&
          metrics.closedPolylineCount >= 1 &&
          metrics.openPolylineCount === 0;
        if (isOuterEnvelope) return null;
      }
      return {
        matched: true,
        confidence: 0.68,
        reason: `包含长跨度线性围护结构（共 ${metrics.polylineCount} 段，最长 ${metrics.maxPolylineLengthMeters.toFixed(1)}m），符合墙体/隔断特征`,
      };
    },
  },
  {
    id: 'builtin_floor_boundary',
    role: 'floor_boundary',
    label: '地面与外框轮廓',
    priority: 75,
    namePatterns: [
      /(?:^|[-_.$|\s])(?:floor|boundary|bound|outline|perimeter|footprint|slab|bldg[-_.]?line)(?:$|[-_.$|\s\d])/i,
      /外框|地面|地坪|边界|外轮廓|红线|厂房轮廓|车间范围/u,
    ],
    geometryHeuristic: (metrics) => {
      if (
        metrics.closedPolylineCount >= 1 &&
        metrics.polylineCount <= 6 &&
        metrics.instanceCount === 0 &&
        metrics.drawingSpanXMeters >= 4 &&
        metrics.drawingSpanZMeters >= 4 &&
        metrics.layerSpanXMeters >= metrics.drawingSpanXMeters * 0.88 &&
        metrics.layerSpanZMeters >= metrics.drawingSpanZMeters * 0.88
      ) {
        return {
          matched: true,
          confidence: 0.76,
          reason: `大型闭合轮廓覆盖全图主体范围（${metrics.layerSpanXMeters.toFixed(1)}m × ${metrics.layerSpanZMeters.toFixed(1)}m），符合车间地面外框特征`,
        };
      }
      return null;
    },
  },
];

function extractCandidateLayerNames(rawLayerName: string): string[] {
  const trimmed = rawLayerName.trim();
  if (!trimmed) return ['0'];
  const candidates = [trimmed];
  const strippedXref = trimmed.replace(/^.*(?:\$\d+\$|\|)/u, '').trim();
  if (strippedXref && strippedXref !== trimmed) {
    candidates.push(strippedXref);
  }
  return candidates;
}

function matchesPattern(candidates: readonly string[], pattern: string | RegExp): boolean {
  if (typeof pattern === 'string') {
    const needle = pattern.trim().toLowerCase();
    if (!needle) return false;
    return candidates.some((candidate) => candidate.toLowerCase().includes(needle));
  }
  return candidates.some((candidate) => pattern.test(candidate));
}

function lookupOverride(
  layerName: string,
  overrides?: Readonly<Record<string, CadSemanticRole>>,
): CadSemanticRole | null {
  if (!overrides) return null;
  if (Object.hasOwn(overrides, layerName)) {
    return overrides[layerName];
  }
  const normalizedTarget = layerName.trim().toLowerCase();
  for (const [key, role] of Object.entries(overrides)) {
    if (key.trim().toLowerCase() === normalizedTarget) {
      return role;
    }
  }
  return null;
}

/** 创建可复用的 CAD 图层语义分类注册表，支持追加企业自定义规则与单图层角色覆盖。 */
export function createCadLayerRuleRegistry(
  options: CadLayerClassifierOptions = {},
): CadLayerRuleRegistry {
  const baseRules = options.replaceDefaults ? [] : DEFAULT_CAD_SEMANTIC_RULES;
  const mergedRules = [...(options.customRules ?? []), ...baseRules].sort(
    (left, right) => right.priority - left.priority,
  );
  const overrides = { ...(options.layerRoleOverrides ?? {}) };

  return {
    rules: mergedRules,
    overrides,
    classify: (layerName, partialMetrics) => {
      const normalizedLayerName = layerName.trim() || '0';
      const overrideRole = lookupOverride(normalizedLayerName, overrides);
      if (overrideRole) {
        return {
          layerName: normalizedLayerName,
          role: overrideRole,
          roleLabel: CAD_SEMANTIC_ROLE_LABELS[overrideRole],
          matchedBy: 'override',
          ruleId: 'user_override',
          confidence: 1,
          reason: `用户显式指定图层角色为「${CAD_SEMANTIC_ROLE_LABELS[overrideRole]}」`,
        };
      }

      const candidates = extractCandidateLayerNames(normalizedLayerName);
      if (candidates.some((name) => IGNORED_SYSTEM_LAYER_PATTERN.test(name))) {
        return {
          layerName: normalizedLayerName,
          role: 'unclassified',
          roleLabel: CAD_SEMANTIC_ROLE_LABELS.unclassified,
          matchedBy: 'unclassified',
          ruleId: null,
          confidence: 0,
          reason: 'CAD 系统辅助图层，默认不生成三维场景实体',
        };
      }

      for (const rule of mergedRules) {
        if (matchesPattern(candidates, rule.namePatterns[0] ?? '') ||
            rule.namePatterns.slice(1).some((pattern) => matchesPattern(candidates, pattern))) {
          return {
            layerName: normalizedLayerName,
            role: rule.role,
            roleLabel: CAD_SEMANTIC_ROLE_LABELS[rule.role],
            matchedBy: 'layer_name',
            ruleId: rule.id,
            confidence: 0.92,
            reason: `图层名称匹配规则「${rule.label}」`,
          };
        }
      }

      if (partialMetrics) {
        const metrics = createEmptyGeometryMetrics(partialMetrics);
        const isGenericDraftingLayer = candidates.some((name) =>
          GENERIC_DRAFTING_LAYER_PATTERN.test(name),
        );
        let bestMatch: {
          rule: CadSemanticRule;
          heuristic: CadGeometryHeuristicMatch;
          score: number;
        } | null = null;

        for (const rule of mergedRules) {
          if (!rule.geometryHeuristic) continue;
          // 机械/通用线型草图层（粗实线/细实线/中心线/ACAD0/EB0 等，排除纯 '0' 兼容无命名规范建筑图）存在混合图元时，不盲目整层猜为建筑立柱或货架
          if (
            rule.role === 'column' &&
            isGenericDraftingLayer &&
            normalizedLayerName !== '0' &&
            ((metrics.openPolylineCount > metrics.closedPolylineCount && metrics.instanceCount < 4) ||
              (metrics.smallFragmentRatio ?? 0) >= 0.15 ||
              metrics.entityCount > 120)
          ) {
            continue;
          }
          if (
            rule.role === 'rack_storage' &&
            isGenericDraftingLayer &&
            ((metrics.smallFragmentRatio ?? 0) >= 0.25 || metrics.entityCount > 500)
          ) {
            continue;
          }
          const heuristic = rule.geometryHeuristic(metrics);
          if (!heuristic?.matched) continue;
          const clampedConfidence = Math.min(1, Math.max(0, heuristic.confidence));
          const score = clampedConfidence * 100 + rule.priority * 0.05;
          if (!bestMatch || score > bestMatch.score) {
            bestMatch = {
              rule,
              heuristic: { ...heuristic, confidence: clampedConfidence },
              score,
            };
          }
        }

        if (bestMatch) {
          return {
            layerName: normalizedLayerName,
            role: bestMatch.rule.role,
            roleLabel: CAD_SEMANTIC_ROLE_LABELS[bestMatch.rule.role],
            matchedBy: 'geometry_heuristic',
            ruleId: bestMatch.rule.id,
            confidence: bestMatch.heuristic.confidence,
            reason: bestMatch.heuristic.reason,
          };
        }
      }

      return {
        layerName: normalizedLayerName,
        role: 'unclassified',
        roleLabel: CAD_SEMANTIC_ROLE_LABELS.unclassified,
        matchedBy: 'unclassified',
        ruleId: null,
        confidence: 0,
        reason: '未命中命名与几何特征规则，可通过图层角色覆盖映射指定用途',
      };
    },
  };
}

/** 对单个 CAD 图层执行语义分类（命名规则优先，无固定图层习惯时回退几何启发式）。 */
export function classifyCadLayer(
  layerName: string,
  metrics?: Partial<CadLayerGeometryMetrics>,
  options?: CadLayerClassifierOptions,
): CadLayerClassificationResult {
  return createCadLayerRuleRegistry(options).classify(layerName, metrics);
}
