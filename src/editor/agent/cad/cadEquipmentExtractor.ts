import type {
  CadEquipmentCategory,
  CadSelectionRegionBoundsMeters,
  CadSemanticRole,
  CadUnresolvedEvidenceItem,
  CadWarehouseRecognitionSummary,
} from '../../../../electron/shared/editorAgent.ts';
import type {
  CadAnalyzedLayer,
  CadAnnotationMeters,
  CadDrawingAnalysis,
  CadPointXZMeters,
  CadPolylineElementMeters,
  CadZoneFeatureMeters,
} from './analyzeImportedCad.ts';
import {
  extractWarehouseDeviceCode,
  recognizeWarehouseCadLayout,
  type WarehouseFlowDirection,
} from './cadWarehouseRecognizer.ts';

export type { CadEquipmentCategory };

export interface CadEquipmentWarehouseMeta {
  officialModelName: '横梁式货架' | '双立柱堆垛机' | '链条机_链条';
  columnCount?: number;
  cellWidthMeters?: number;
  cellDepthMeters?: number;
  doubleDeepEnabled?: boolean;
  deepSlotGapMeters?: number;
  railLengthMeters?: number;
  railStart?: CadPointXZMeters;
  railEnd?: CadPointXZMeters;
  flowDirection?: WarehouseFlowDirection;
  isStackerHandoffStation?: boolean;
  requiresBaffleDisable?: boolean;
  handoffStackerId?: string | null;
  handoffReason?: string | null;
}

export const CAD_EQUIPMENT_CATEGORY_LABELS: Readonly<Record<CadEquipmentCategory, string>> = {
  stacker: '堆垛机 (SRM)',
  conveyor: '输送机 / 线体',
  rack: '货架 / 立库库位',
  lift: '提升机 / 换层平台',
  shuttle_rgv: '穿梭车 / RGV',
  agv_station: 'AGV 站点 / 充电桩',
  robot_workstation: '机械臂 / 作业工作站',
  building_shell: '厂房建筑 / 结构外壳',
  generic_equipment: '通用自定义设备',
};

export interface CadExtractedDimensionsMeters {
  lengthMeters?: number;
  widthMeters?: number;
  heightMeters?: number;
  columns?: number;
  layers?: number;
  sourceAnnotationText?: string;
}

export type CadEquipmentRegionSource =
  | 'cad_zone'
  | 'cad_annotation'
  | 'spatial_quadrant'
  | 'user_selection';

export interface CadEquipmentFeatureMeters {
  featureId: string;
  groupKey: string;
  category: CadEquipmentCategory;
  categoryLabel: string;
  sourceKind: 'block_instance' | 'polyline_footprint' | 'conveyor_segment';
  layerName: string;
  blockName: string | null;
  displayLabel: string;
  center: CadPointXZMeters;
  groundYMeters: number;
  /** OBB 主轴长边（米）。 */
  lengthMeters: number;
  /** OBB 短边/进深（米）。 */
  depthMeters: number;
  /** Babylon 左手坐标系绕 +Y 轴航向角（弧度），对齐主轴长边方向。 */
  rotationY: number;
  /** 从附近文字标注提取出的设备编号（如 SRM-01 / CV-102 / RACK-A01）。 */
  extractedAssetCode: string | null;
  /** 从附近文字标注提取出的显式尺寸/层列规格（已归一化为米）。 */
  extractedDimensions: CadExtractedDimensionsMeters | null;
  /** 附近文字标签原文（最多 3 条）。 */
  nearbyAnnotations: string[];
  /** 所属 CAD 显式功能分区名（来自 ZONE 框或区域标题标注；纯九宫格方位回退时为 null）。 */
  zoneName: string | null;
  /** 始终非空的明确空间区域名称（优先 CAD 分区/区域标注，无标注时自动生成九宫格空间方位如“图纸西北区”）。 */
  regionName: string;
  /** 空间区域名称来源。 */
  regionSource: CadEquipmentRegionSource;
  /** 可选立库专项识别元数据（货架排跨数/净宽/双深、堆垛机导轨行程、链条机流向与交接站台挡板标志）。 */
  warehouseMeta?: CadEquipmentWarehouseMeta;
}

export interface CadEquipmentGroup {
  groupKey: string;
  category: CadEquipmentCategory;
  categoryLabel: string;
  layerName: string;
  blockName: string | null;
  displayName: string;
  sourceKind: 'block_instance' | 'polyline_footprint' | 'conveyor_segment';
  avgLengthMeters: number;
  avgDepthMeters: number;
  sampleAssetCodes: string[];
  zoneNames: string[];
  regionName: string;
  regionSource: CadEquipmentRegionSource;
  officialModelName?: '横梁式货架' | '双立柱堆垛机' | '链条机_链条' | null;
  handoffStationCount?: number;
  features: CadEquipmentFeatureMeters[];
}

export interface CadEquipmentExtractionReport {
  cadEntityId: string;
  drawingName: string;
  groundYMeters: number;
  totalFeatures: number;
  totalGroups: number;
  groups: CadEquipmentGroup[];
  features: CadEquipmentFeatureMeters[];
  unresolved?: CadUnresolvedEvidenceItem[];
  warehouseSummary?: CadWarehouseRecognitionSummary;
  warnings: string[];
}

const ARCHITECTURAL_ONLY_ROLES: ReadonlySet<CadSemanticRole> = new Set([
  'wall',
  'column',
  'floor_boundary',
  'door_opening',
  'agv_network',
  'security_fence',
  'zone_annotation',
]);

interface EquipmentCategoryRule {
  category: CadEquipmentCategory;
  priority: number;
  patterns: readonly RegExp[];
}

const EQUIPMENT_CATEGORY_RULES: readonly EquipmentCategoryRule[] = [
  {
    category: 'stacker',
    priority: 100,
    patterns: [
      /(?:^|[-_.\s])(?:srm|stacker|crane|asrs[-_.]?crane)(?:$|[-_.\s\d])/i,
      /堆垛机|巷道机|立库堆垛/u,
    ],
  },
  {
    category: 'lift',
    priority: 95,
    patterns: [
      /(?:^|[-_.\s])(?:lift|elevator|hoist|lifter|tztsj|hclift|lcp)(?:$|[-_.\s\d])/i,
      /提升机|升降机|换层|往复提升|螺旋提升|垂直输送/u,
    ],
  },
  {
    category: 'shuttle_rgv',
    priority: 92,
    patterns: [
      /(?:^|[-_.\s])(?:rgv|shuttle|ems|carrier|trolley)(?:$|[-_.\s\d])/i,
      /穿梭车|四向车|子母车|轨道小车|有轨车/u,
    ],
  },
  {
    category: 'agv_station',
    priority: 88,
    patterns: [
      /(?:^|[-_.\s])(?:agv[-_.]?(?:charg|park|stat|dock|wait)|amr)(?:$|[-_.\s\d])/i,
      /充电桩|充电位|agv站|接驳位|待命点|停泊位/u,
    ],
  },
  {
    category: 'robot_workstation',
    priority: 86,
    patterns: [
      /(?:^|[-_.\s])(?:robot|arm|palletizer|depalletizer|wrapper|kuka|abb|fanuc|workstation|ws)(?:$|[-_.\s\d])/i,
      /机械臂|机器人|码垛|拆垛|缠膜|工作站|拣选台|复核台|打包台|控制柜|电控柜/u,
    ],
  },
  {
    category: 'rack',
    priority: 82,
    patterns: [
      /(?:^|[-_.\s])(?:racks?|shel(?:f|ves)|storage|asrs|bins?|pallets?)(?:$|[-_.\s\d])/i,
      /货架|立库|库位|料架|高位架|密集架|托盘架/u,
    ],
  },
  {
    category: 'conveyor',
    priority: 80,
    patterns: [
      /(?:^|[-_.\s])(?:conv(?:eyor)?s?|cv|roller|chain|belt|transfer|turntable|diverter)(?:$|[-_.\s\d])/i,
      /输送|滚筒|链条|皮带|移载|顶升|转向机|线体|分拣线/u,
    ],
  },
  {
    category: 'building_shell',
    priority: 70,
    patterns: [/(?:^|[-_.\s])(?:building|shell|plant|workshop|factory)(?:$|[-_.\s\d])/i, /厂房|建筑外框/u],
  },
];

const ASSET_CODE_PATTERN =
  /\b([A-Z]{1,6}(?:[-_][A-Z0-9]{1,8}){1,3}|(?:SRM|CV|LIFT|RACK|RGV|AGV|ST|DC|EQ|ROB|WS|PLC|CH)\d{1,5}[A-Z]?)\b/i;

function roundMeters(value: number): number {
  return Number.isFinite(value) ? Math.round(value * 10000) / 10000 : 0;
}

function normalizeAngleRad(angle: number): number {
  if (!Number.isFinite(angle)) return 0;
  let a = angle;
  while (a > Math.PI) a -= Math.PI * 2;
  while (a <= -Math.PI) a += Math.PI * 2;
  return roundMeters(a);
}

/** 根据块名、图层名、邻近文本标注与图层语义角色分层推断设备细分类型（块名 > 图层名 > 邻近标注 > 图层角色）。 */
export function inferCadEquipmentCategory(params: {
  blockName?: string | null;
  layerName: string;
  layerRole: CadSemanticRole;
  nearbyTexts?: readonly string[];
}): CadEquipmentCategory {
  const matchFirst = (texts: readonly string[]): CadEquipmentCategory | null => {
    for (const rule of EQUIPMENT_CATEGORY_RULES) {
      if (texts.some((text) => rule.patterns.some((pat) => pat.test(text)))) {
        return rule.category;
      }
    }
    return null;
  };

  const blockText = params.blockName?.trim();
  if (blockText) {
    const byBlock = matchFirst([blockText]);
    if (byBlock) return byBlock;
  }

  const layerText = params.layerName.trim();
  if (layerText) {
    const byLayer = matchFirst([layerText]);
    if (byLayer) return byLayer;
  }

  const nearby = (params.nearbyTexts ?? []).map((t) => t.trim()).filter(Boolean);
  if (nearby.length > 0) {
    const byNearby = matchFirst(nearby);
    if (byNearby) return byNearby;
  }

  if (params.layerRole === 'rack_storage') return 'rack';
  if (params.layerRole === 'conveyor_path') return 'conveyor';
  return 'generic_equipment';
}

function parseNumericWithUnitToMeters(rawNum: string, rawUnit: string | undefined): number | null {
  const num = Number(rawNum);
  if (!Number.isFinite(num) || num <= 0) return null;
  const unit = (rawUnit ?? '').trim().toLowerCase();
  if (unit === 'mm' || unit === '毫米') return roundMeters(num * 0.001);
  if (unit === 'cm' || unit === '厘米') return roundMeters(num * 0.01);
  if (unit === 'm' || unit === '米') return roundMeters(num);
  // 未标注单位时按工业 CAD 习惯：>= 100 视为毫米，< 100 视为米
  return num >= 100 ? roundMeters(num * 0.001) : roundMeters(num);
}

/**
 * 从 CAD 邻近标注文本解析显式尺寸与层列规格：
 * 支持 `L=12500` / `W=1200` / `H=8500` / `1200×800×4500` / `12.5m` / `6层` / `18列` 等写法。
 */
export function parseCadAnnotationDimensions(
  texts: readonly string[],
): CadExtractedDimensionsMeters | null {
  let lengthMeters: number | undefined;
  let widthMeters: number | undefined;
  let heightMeters: number | undefined;
  let columns: number | undefined;
  let layers: number | undefined;
  let sourceAnnotationText: string | undefined;

  for (const raw of texts) {
    const text = raw.replace(/\s+/g, ' ').trim();
    if (!text) continue;
    let matchedAny = false;

    const lMatch = text.match(/(?:^|[^a-z])(?:L|长|长度)\s*[=:：]\s*(\d+(?:\.\d+)?)\s*(mm|cm|m|毫米|厘米|米)?/iu);
    if (lMatch) {
      const v = parseNumericWithUnitToMeters(lMatch[1], lMatch[2]);
      if (v && v >= 0.1 && v <= 500) {
        lengthMeters = v;
        matchedAny = true;
      }
    }

    const wMatch = text.match(/(?:^|[^a-z])(?:W|B|宽|宽度|进深)\s*[=:：]\s*(\d+(?:\.\d+)?)\s*(mm|cm|m|毫米|厘米|米)?/iu);
    if (wMatch) {
      const v = parseNumericWithUnitToMeters(wMatch[1], wMatch[2]);
      if (v && v >= 0.1 && v <= 200) {
        widthMeters = v;
        matchedAny = true;
      }
    }

    const hMatch = text.match(/(?:^|[^a-z])(?:H|高|高度|总高)\s*[=:：]\s*(\d+(?:\.\d+)?)\s*(mm|cm|m|毫米|厘米|米)?/iu);
    if (hMatch) {
      const v = parseNumericWithUnitToMeters(hMatch[1], hMatch[2]);
      if (v && v >= 0.1 && v <= 120) {
        heightMeters = v;
        matchedAny = true;
      }
    }

    const tripleMatch = text.match(
      /(\d+(?:\.\d+)?)\s*(mm|cm|m)?\s*[×xX*]\s*(\d+(?:\.\d+)?)\s*(mm|cm|m)?(?:\s*[×xX*]\s*(\d+(?:\.\d+)?)\s*(mm|cm|m)?)?/i,
    );
    if (tripleMatch) {
      const sharedUnit = tripleMatch[6] || tripleMatch[4] || tripleMatch[2];
      const v1 = parseNumericWithUnitToMeters(tripleMatch[1], tripleMatch[2] || sharedUnit);
      const v2 = parseNumericWithUnitToMeters(tripleMatch[3], tripleMatch[4] || sharedUnit);
      const v3 = tripleMatch[5]
        ? parseNumericWithUnitToMeters(tripleMatch[5], tripleMatch[6] || sharedUnit)
        : null;
      if (v1 && v2) {
        if (lengthMeters === undefined) lengthMeters = Math.max(v1, v2);
        if (widthMeters === undefined) widthMeters = Math.min(v1, v2);
        if (v3 && heightMeters === undefined) heightMeters = v3;
        matchedAny = true;
      }
    }

    const colMatch = text.match(/(\d{1,3})\s*(?:列|跨|bays?|cols?)/iu);
    if (colMatch) {
      const n = Number.parseInt(colMatch[1], 10);
      if (Number.isFinite(n) && n >= 1 && n <= 200) {
        columns = n;
        matchedAny = true;
      }
    }

    const layerMatch = text.match(/(\d{1,2})\s*(?:层|tiers?|levels?)/iu);
    if (layerMatch) {
      const n = Number.parseInt(layerMatch[1], 10);
      if (Number.isFinite(n) && n >= 1 && n <= 40) {
        layers = n;
        matchedAny = true;
      }
    }

    if (matchedAny && !sourceAnnotationText) {
      sourceAnnotationText = text;
    }
  }

  if (
    lengthMeters === undefined &&
    widthMeters === undefined &&
    heightMeters === undefined &&
    columns === undefined &&
    layers === undefined
  ) {
    return null;
  }

  return {
    ...(lengthMeters !== undefined ? { lengthMeters } : {}),
    ...(widthMeters !== undefined ? { widthMeters } : {}),
    ...(heightMeters !== undefined ? { heightMeters } : {}),
    ...(columns !== undefined ? { columns } : {}),
    ...(layers !== undefined ? { layers } : {}),
    ...(sourceAnnotationText ? { sourceAnnotationText } : {}),
  };
}

/** 从邻近文字标注中提取最可能的设备编号（兼容标准字母数字编号与立库 4 位数字站台编号，过滤纯尺寸表达式如 `L=12000`）。 */
export function extractAssetCodeFromAnnotations(texts: readonly string[]): string | null {
  for (const raw of texts) {
    const cleaned = raw.trim();
    if (!cleaned || cleaned.length > 48) continue;
    if (/^[LWHB]\s*[=:：]/i.test(cleaned)) continue;
    const match = cleaned.match(ASSET_CODE_PATTERN);
    if (match?.[1]) {
      const code = match[1].toUpperCase();
      if (!/^(?:MM|CM|DM|KM|M2|M3)$/i.test(code)) {
        return code;
      }
    }
  }
  return extractWarehouseDeviceCode(texts);
}

/** 对闭合多段线按最长边主轴计算真实 OBB 长、宽与航向角（避免旋转矩形只算轴对齐外接框导致失真）。 */
export function computePolylineObbMeters(poly: CadPolylineElementMeters): {
  center: CadPointXZMeters;
  lengthMeters: number;
  depthMeters: number;
  rotationY: number;
} {
  let longestEdgeLen = 0;
  let longestDx = 1;
  let longestDz = 0;
  for (let i = 0; i < poly.points.length - 1; i += 1) {
    const a = poly.points[i];
    const b = poly.points[i + 1];
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const len = Math.hypot(dx, dz);
    if (len > longestEdgeLen) {
      longestEdgeLen = len;
      longestDx = dx;
      longestDz = dz;
    }
  }

  if (longestEdgeLen < 0.05) {
    const swapped = poly.depthMeters > poly.widthMeters;
    return {
      center: { x: poly.centerX, z: poly.centerZ },
      lengthMeters: roundMeters(Math.max(poly.widthMeters, poly.depthMeters)),
      depthMeters: roundMeters(Math.min(poly.widthMeters, poly.depthMeters)),
      rotationY: swapped ? roundMeters(-Math.PI / 2) : 0,
    };
  }

  const ux = longestDx / longestEdgeLen;
  const uz = longestDz / longestEdgeLen;
  const vx = -uz;
  const vz = ux;

  let minU = Number.POSITIVE_INFINITY;
  let maxU = Number.NEGATIVE_INFINITY;
  let minV = Number.POSITIVE_INFINITY;
  let maxV = Number.NEGATIVE_INFINITY;
  for (const pt of poly.points) {
    const u = pt.x * ux + pt.z * uz;
    const v = pt.x * vx + pt.z * vz;
    if (u < minU) minU = u;
    if (u > maxU) maxU = u;
    if (v < minV) minV = v;
    if (v > maxV) maxV = v;
  }

  const spanU = Math.max(0.05, maxU - minU);
  const spanV = Math.max(0.05, maxV - minV);
  const midU = (minU + maxU) / 2;
  const midV = (minV + maxV) / 2;
  const cx = midU * ux + midV * vx;
  const cz = midU * uz + midV * vz;

  if (spanV > spanU) {
    return {
      center: { x: roundMeters(cx), z: roundMeters(cz) },
      lengthMeters: roundMeters(spanV),
      depthMeters: roundMeters(spanU),
      rotationY: normalizeAngleRad(Math.atan2(-vz, vx)),
    };
  }

  return {
    center: { x: roundMeters(cx), z: roundMeters(cz) },
    lengthMeters: roundMeters(spanU),
    depthMeters: roundMeters(spanV),
    rotationY: normalizeAngleRad(Math.atan2(-uz, ux)),
  };
}

function findNearbyAnnotations(
  center: CadPointXZMeters,
  halfLength: number,
  halfDepth: number,
  rotationY: number,
  layerName: string,
  annotations: readonly CadAnnotationMeters[],
  marginMeters = 1.0,
): string[] {
  // 按设备自身 OBB 旋转盒局部坐标系过滤，避免细长货架/输送机横向误捞相邻巷道设备的文字标注
  const ux = Math.cos(rotationY);
  const uz = -Math.sin(rotationY);
  const vx = -uz;
  const vz = ux;
  const layerLower = layerName.trim().toLowerCase();

  const scored: Array<{ text: string; rank: number }> = [];
  for (const ann of annotations) {
    const dx = ann.x - center.x;
    const dz = ann.z - center.z;
    const du = Math.abs(dx * ux + dz * uz);
    const dv = Math.abs(dx * vx + dz * vz);
    if (du > halfLength + marginMeters || dv > halfDepth + marginMeters) continue;

    const overflowU = Math.max(0, du - halfLength);
    const overflowV = Math.max(0, dv - halfDepth);
    const edgeDist = Math.hypot(overflowU, overflowV);
    const centerDist = Math.hypot(dx, dz);
    const sameLayerBonus = ann.layerName.trim().toLowerCase() === layerLower ? -0.35 : 0;
    scored.push({
      text: ann.text.trim(),
      rank: edgeDist * 2 + centerDist * 0.1 + sameLayerBonus,
    });
  }
  scored.sort((a, b) => a.rank - b.rank);
  const out: string[] = [];
  for (const item of scored) {
    if (item.text && !out.includes(item.text)) {
      out.push(item.text);
      if (out.length >= 3) break;
    }
  }
  return out;
}

const REGION_ANNOTATION_KEYWORD =
  /区|车间|库|产线|线体|工位|站|月台|收货|发货|暂存|分拣|装配|包装|拆盘|码垛|充电|通道|间|房|厅|zone|area|bay|workshop|dock|storage|line/iu;

function extractAnnotationZoneSeeds(
  annotations: readonly CadAnnotationMeters[],
  existingZones: readonly CadZoneFeatureMeters[],
): Array<{ name: string; x: number; z: number; radiusMeters: number }> {
  const occupiedNames = new Set(existingZones.map((z) => z.name.trim().toLowerCase()));
  const seeds: Array<{ name: string; x: number; z: number; radiusMeters: number }> = [];
  for (const ann of annotations) {
    const clean = ann.text.replace(/\s+/gu, ' ').trim();
    if (!clean || clean.length < 2 || clean.length > 26) continue;
    if (!REGION_ANNOTATION_KEYWORD.test(clean)) continue;
    if (/[LWHB]\s*[=:：]/i.test(clean) || /^[A-Z]{2,6}[-_]\d+/i.test(clean)) continue;
    const key = clean.toLowerCase();
    if (occupiedNames.has(key)) continue;
    occupiedNames.add(key);
    seeds.push({
      name: clean,
      x: ann.x,
      z: ann.z,
      radiusMeters: Math.max(12, Math.min(36, (ann.heightMeters || 0.5) * 18)),
    });
  }
  return seeds;
}

function resolveSpatialQuadrantName(
  center: CadPointXZMeters,
  drawing: CadDrawingAnalysis,
): string {
  const bounds = drawing.effectiveBoundsMeters;
  const spanX = bounds.size.x;
  const spanZ = bounds.size.z;
  if (spanX < 8 && spanZ < 8) {
    return '图纸核心区';
  }
  const rx = spanX > 1e-3 ? (center.x - bounds.min.x) / spanX : 0.5;
  const rz = spanZ > 1e-3 ? (center.z - bounds.min.z) / spanZ : 0.5;
  const col: 'west' | 'mid' | 'east' = rx < 0.34 ? 'west' : rx > 0.66 ? 'east' : 'mid';
  const row: 'south' | 'mid' | 'north' = rz < 0.34 ? 'south' : rz > 0.66 ? 'north' : 'mid';

  if (row === 'north' && col === 'west') return '图纸西北区';
  if (row === 'north' && col === 'mid') return '图纸北侧区';
  if (row === 'north' && col === 'east') return '图纸东北区';
  if (row === 'mid' && col === 'west') return '图纸西侧区';
  if (row === 'mid' && col === 'east') return '图纸东侧区';
  if (row === 'south' && col === 'west') return '图纸西南区';
  if (row === 'south' && col === 'mid') return '图纸南侧区';
  if (row === 'south' && col === 'east') return '图纸东南区';
  return '图纸中心区';
}

function isGenuineSpatialZone(zone: CadZoneFeatureMeters): boolean {
  const clean = zone.name.trim();
  if (!clean) return false;
  // 纯大写连字符设备号（如 MYSTERY-X9 / SRM-01 / EQ-02）不是空间功能区域名
  if (/^[A-Z]{2,10}[-_][A-Z0-9]{1,10}$/i.test(clean) && !REGION_ANNOTATION_KEYWORD.test(clean)) {
    return false;
  }
  const areaSqm = zone.widthMeters * zone.depthMeters;
  return REGION_ANNOTATION_KEYWORD.test(clean) || areaSqm >= 24;
}

function resolveFeatureRegionInfo(
  center: CadPointXZMeters,
  drawing: CadDrawingAnalysis,
  annotationZoneSeeds: ReadonlyArray<{ name: string; x: number; z: number; radiusMeters: number }>,
): { zoneName: string | null; regionName: string; regionSource: CadEquipmentRegionSource } {
  for (const zone of drawing.zones) {
    if (!isGenuineSpatialZone(zone)) continue;
    const halfW = zone.widthMeters / 2 + 0.5;
    const halfD = zone.depthMeters / 2 + 0.5;
    if (
      Math.abs(center.x - zone.center.x) <= halfW &&
      Math.abs(center.z - zone.center.z) <= halfD
    ) {
      return {
        zoneName: zone.name,
        regionName: zone.name,
        regionSource: 'cad_zone',
      };
    }
  }

  let bestSeed: { name: string; dist: number } | null = null;
  for (const seed of annotationZoneSeeds) {
    const dist = Math.hypot(center.x - seed.x, center.z - seed.z);
    if (dist <= seed.radiusMeters && (!bestSeed || dist < bestSeed.dist)) {
      bestSeed = { name: seed.name, dist };
    }
  }
  if (bestSeed) {
    return {
      zoneName: bestSeed.name,
      regionName: bestSeed.name,
      regionSource: 'cad_annotation',
    };
  }

  return {
    zoneName: null,
    regionName: resolveSpatialQuadrantName(center, drawing),
    regionSource: 'spatial_quadrant',
  };
}

function buildBlockGroupKey(
  layerName: string,
  blockName: string | null,
  explicitZoneName: string | null,
): string {
  const zoneSuffix = explicitZoneName ? `::zone:${explicitZoneName.trim().toLowerCase()}` : '';
  return blockName
    ? `blk::${blockName.trim().toLowerCase()}::${layerName.trim().toLowerCase()}${zoneSuffix}`
    : `layer_blk::${layerName.trim().toLowerCase()}${zoneSuffix}`;
}

function buildSizeClusterKey(
  layerName: string,
  lengthMeters: number,
  depthMeters: number,
  regionKeyForSplit: string,
): string {
  const quantize = (v: number) => Math.max(1, Math.round(v * 5));
  return `poly::${layerName.trim().toLowerCase()}::${quantize(lengthMeters)}x${quantize(depthMeters)}::${regionKeyForSplit.trim().toLowerCase()}`;
}

function shouldInspectLayerForEquipment(layer: CadAnalyzedLayer): boolean {
  if (!ARCHITECTURAL_ONLY_ROLES.has(layer.classification.role)) {
    return true;
  }
  // 现实 CAD 常把自定义设备外框与其编号文字画在同一图层，易被几何启发式暂归为 zone_annotation；
  // 只要不是显式分区/纯文字图层名且带有闭合轮廓或块实例，仍应放行提取设备特征。
  if (
    layer.classification.role === 'zone_annotation' &&
    layer.classification.matchedBy === 'geometry_heuristic' &&
    (layer.instances.length > 0 || layer.polylines.some((p) => p.closed))
  ) {
    return true;
  }
  // 即使所在图层被归类为建筑层，只要其内含带明确设备关键词的块实例，仍允许提取
  return layer.instances.some(
    (inst) =>
      inst.blockName &&
      EQUIPMENT_CATEGORY_RULES.some(
        (rule) =>
          rule.category !== 'building_shell' &&
          rule.patterns.some((pat) => pat.test(inst.blockName!)),
      ),
  );
}

const REGION_BOUND_EPSILON_METERS = 0.05;

function normalizeExtractorRegionBounds(
  raw: CadSelectionRegionBoundsMeters | null | undefined,
): { minX: number; maxX: number; minZ: number; maxZ: number; label: string } | null {
  if (!raw || typeof raw !== 'object') return null;
  if (
    !Number.isFinite(raw.minX) ||
    !Number.isFinite(raw.maxX) ||
    !Number.isFinite(raw.minZ) ||
    !Number.isFinite(raw.maxZ)
  ) {
    return null;
  }
  const minX = roundMeters(Math.min(raw.minX, raw.maxX));
  const maxX = roundMeters(Math.max(raw.minX, raw.maxX));
  const minZ = roundMeters(Math.min(raw.minZ, raw.maxZ));
  const maxZ = roundMeters(Math.max(raw.minZ, raw.maxZ));
  if (maxX - minX < 0.05 || maxZ - minZ < 0.05) return null;
  return {
    minX,
    maxX,
    minZ,
    maxZ,
    label: raw.label?.trim() || '框选区域',
  };
}

/**
 * Liang-Barsky 2D 线段裁剪算法：将穿越框选区域的开放输送线段精确裁剪到 XZ 矩形内。
 * 若线段完全在框外则返回 null；否则返回裁剪后的新起止点。
 */
export function clipSegmentToRegionBoundsXZ(
  a: CadPointXZMeters,
  b: CadPointXZMeters,
  bounds: Pick<CadSelectionRegionBoundsMeters, 'minX' | 'maxX' | 'minZ' | 'maxZ'>,
): [CadPointXZMeters, CadPointXZMeters] | null {
  const minX = Math.min(bounds.minX, bounds.maxX) - REGION_BOUND_EPSILON_METERS;
  const maxX = Math.max(bounds.minX, bounds.maxX) + REGION_BOUND_EPSILON_METERS;
  const minZ = Math.min(bounds.minZ, bounds.maxZ) - REGION_BOUND_EPSILON_METERS;
  const maxZ = Math.max(bounds.minZ, bounds.maxZ) + REGION_BOUND_EPSILON_METERS;

  const dx = b.x - a.x;
  const dz = b.z - a.z;
  let t0 = 0;
  let t1 = 1;

  const p = [-dx, dx, -dz, dz];
  const q = [a.x - minX, maxX - a.x, a.z - minZ, maxZ - a.z];

  for (let i = 0; i < 4; i += 1) {
    if (Math.abs(p[i]) < 1e-12) {
      if (q[i] < 0) return null;
    } else {
      const r = q[i] / p[i];
      if (p[i] < 0) {
        if (r > t1) return null;
        if (r > t0) t0 = r;
      } else {
        if (r < t0) return null;
        if (r < t1) t1 = r;
      }
    }
  }

  if (t1 < t0) return null;
  return [
    { x: roundMeters(a.x + t0 * dx), z: roundMeters(a.z + t0 * dz) },
    { x: roundMeters(a.x + t1 * dx), z: roundMeters(a.z + t1 * dz) },
  ];
}

function clipPolygonByHalfPlane(
  poly: readonly CadPointXZMeters[],
  isInside: (p: CadPointXZMeters) => boolean,
  intersect: (a: CadPointXZMeters, b: CadPointXZMeters) => CadPointXZMeters,
): CadPointXZMeters[] {
  if (poly.length === 0) return [];
  const out: CadPointXZMeters[] = [];
  let prev = poly[poly.length - 1];
  let prevIn = isInside(prev);
  for (let i = 0; i < poly.length; i += 1) {
    const cur = poly[i];
    const curIn = isInside(cur);
    if (curIn) {
      if (!prevIn) out.push(intersect(prev, cur));
      out.push(cur);
    } else if (prevIn) {
      out.push(intersect(prev, cur));
    }
    prev = cur;
    prevIn = curIn;
  }
  return out;
}

function computePolygonAreaXZ(poly: readonly CadPointXZMeters[]): number {
  if (poly.length < 3) return 0;
  let sum = 0;
  for (let i = 0; i < poly.length; i += 1) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    sum += a.x * b.z - b.x * a.z;
  }
  return Math.abs(sum) / 2;
}

/**
 * 判断设备真实旋转 OBB 是否命中用户框选的 CAD 矩形区域：
 * - 设备中心点位于选框内（带 0.05m 边界浮点容差），或
 * - 设备真实旋转 OBB 与选框矩形的精确交集面积（Sutherland-Hodgman 裁剪）占设备自身面积 >= 40%。
 */
export function isEquipmentFeatureInsideRegionBounds(
  feature: {
    center: CadPointXZMeters;
    lengthMeters: number;
    depthMeters: number;
    rotationY: number;
  },
  bounds: Pick<CadSelectionRegionBoundsMeters, 'minX' | 'maxX' | 'minZ' | 'maxZ'>,
): boolean {
  const minX = Math.min(bounds.minX, bounds.maxX);
  const maxX = Math.max(bounds.minX, bounds.maxX);
  const minZ = Math.min(bounds.minZ, bounds.maxZ);
  const maxZ = Math.max(bounds.minZ, bounds.maxZ);

  if (
    feature.center.x >= minX - REGION_BOUND_EPSILON_METERS &&
    feature.center.x <= maxX + REGION_BOUND_EPSILON_METERS &&
    feature.center.z >= minZ - REGION_BOUND_EPSILON_METERS &&
    feature.center.z <= maxZ + REGION_BOUND_EPSILON_METERS
  ) {
    return true;
  }

  const hl = Math.max(0.05, feature.lengthMeters) / 2;
  const hd = Math.max(0.05, feature.depthMeters) / 2;
  const featureArea = 4 * hl * hd;
  if (featureArea <= 1e-6) return false;

  const cos = Math.cos(feature.rotationY);
  const sin = Math.sin(feature.rotationY);

  // 快速外接 AABB 粗排，避免对完全远离选框的设备执行多边形裁剪
  const halfSpanX = hl * Math.abs(cos) + hd * Math.abs(sin);
  const halfSpanZ = hl * Math.abs(sin) + hd * Math.abs(cos);
  if (
    feature.center.x + halfSpanX < minX ||
    feature.center.x - halfSpanX > maxX ||
    feature.center.z + halfSpanZ < minZ ||
    feature.center.z - halfSpanZ > maxZ
  ) {
    return false;
  }

  // Babylon 左手坐标系绕 +Y 旋转：outX = lx*cos + lz*sin, outZ = -lx*sin + lz*cos
  const toWorld = (lx: number, lz: number): CadPointXZMeters => ({
    x: feature.center.x + lx * cos + lz * sin,
    z: feature.center.z - lx * sin + lz * cos,
  });

  let poly: CadPointXZMeters[] = [
    toWorld(-hl, -hd),
    toWorld(hl, -hd),
    toWorld(hl, hd),
    toWorld(-hl, hd),
  ];

  poly = clipPolygonByHalfPlane(
    poly,
    (p) => p.x >= minX,
    (a, b) => {
      const denom = b.x - a.x;
      const t = Math.abs(denom) < 1e-12 ? 0 : (minX - a.x) / denom;
      return { x: minX, z: a.z + t * (b.z - a.z) };
    },
  );
  if (poly.length < 3) return false;

  poly = clipPolygonByHalfPlane(
    poly,
    (p) => p.x <= maxX,
    (a, b) => {
      const denom = b.x - a.x;
      const t = Math.abs(denom) < 1e-12 ? 0 : (maxX - a.x) / denom;
      return { x: maxX, z: a.z + t * (b.z - a.z) };
    },
  );
  if (poly.length < 3) return false;

  poly = clipPolygonByHalfPlane(
    poly,
    (p) => p.z >= minZ,
    (a, b) => {
      const denom = b.z - a.z;
      const t = Math.abs(denom) < 1e-12 ? 0 : (minZ - a.z) / denom;
      return { x: a.x + t * (b.x - a.x), z: minZ };
    },
  );
  if (poly.length < 3) return false;

  poly = clipPolygonByHalfPlane(
    poly,
    (p) => p.z <= maxZ,
    (a, b) => {
      const denom = b.z - a.z;
      const t = Math.abs(denom) < 1e-12 ? 0 : (maxZ - a.z) / denom;
      return { x: a.x + t * (b.x - a.x), z: maxZ };
    },
  );
  if (poly.length < 3) return false;

  const interArea = computePolygonAreaXZ(poly);
  return interArea / featureArea >= 0.4;
}

/**
 * L0 深度 CAD 设备特征提取器：
 * 从已分析的 `CadDrawingAnalysis` 中提取全部块实例设备、未建块设备闭合轮廓与输送线段，
 * 自动完成 OBB 主轴角解算、邻近编号/尺寸标注关联、功能分区归属、可选框选区域裁剪与同类设备归组。
 */
export function extractCadEquipmentFeatures(
  drawing: CadDrawingAnalysis,
  options: {
    layerFilter?: readonly string[];
    zoneNameFilter?: string | null;
    categoryFilter?: readonly CadEquipmentCategory[];
    regionBounds?: CadSelectionRegionBoundsMeters | null;
    includeConveyorSegments?: boolean;
    maxFeatures?: number;
  } = {},
): CadEquipmentExtractionReport {
  const warnings = [...drawing.warnings];
  const maxFeatures = Math.max(1, Math.min(2000, options.maxFeatures ?? 600));
  const layerAllowSet = options.layerFilter?.length
    ? new Set(options.layerFilter.map((l) => l.trim().toLowerCase()))
    : null;
  const categoryAllowSet = options.categoryFilter?.length
    ? new Set(options.categoryFilter)
    : null;
  const zoneNeedle = options.zoneNameFilter?.trim().toLowerCase() || null;
  const activeRegionBounds = normalizeExtractorRegionBounds(options.regionBounds);

  const features: CadEquipmentFeatureMeters[] = [];
  let filteredOutByRegionCount = 0;
  const usedCodeSet = new Set<string>();
  const annotationZoneSeeds = extractAnnotationZoneSeeds(drawing.annotations, drawing.zones);

  // 运行立库 CAD 专项识别器（叉号货格排/双深、堆垛机巷道导轨、配对导轨链条机+7顶点流向箭头+交接站台、未匹配证据项）
  const warehouseReport = recognizeWarehouseCadLayout(drawing);
  const absorbedPolylineKeys = new Set<string>();
  const absorbedBlockKeys = new Set<string>();
  for (const r of warehouseReport.rackRows) {
    for (const k of r.consumedPolylineKeys) absorbedPolylineKeys.add(k);
    for (const bk of r.consumedBlockKeys) absorbedBlockKeys.add(bk);
  }
  for (const s of warehouseReport.stackers) {
    if (s.recognitionSource !== 'block_with_rail') {
      for (const k of s.consumedPolylineKeys) absorbedPolylineKeys.add(k);
    }
  }
  for (const c of warehouseReport.chainConveyors) {
    if (c.recognitionSource === 'paired_rails_and_arrow') {
      for (const k of c.consumedPolylineKeys) absorbedPolylineKeys.add(k);
      for (const bk of c.consumedBlockKeys) absorbedBlockKeys.add(bk);
    }
  }
  // 将被识别为 7 顶点流向箭头与立柱帽的微小多边形排除出普通封闭轮廓，防止把箭头误作设备
  for (const k of warehouseReport.consumedPolylineKeys) {
    if (
      !warehouseReport.chainConveyors.some(
        (c) => c.recognitionSource === 'conveyor_footprint_or_block' && c.consumedPolylineKeys.includes(k),
      )
    ) {
      absorbedPolylineKeys.add(k);
    }
  }

  const blockStackerEnrichment = new Map<string, (typeof warehouseReport.stackers)[number]>();
  for (const s of warehouseReport.stackers) {
    if (s.recognitionSource === 'block_with_rail') {
      for (const bk of s.consumedBlockKeys) blockStackerEnrichment.set(bk, s);
    }
  }
  const blockConveyorEnrichment = new Map<string, (typeof warehouseReport.chainConveyors)[number]>();
  const polyConveyorEnrichment = new Map<string, (typeof warehouseReport.chainConveyors)[number]>();
  for (const c of warehouseReport.chainConveyors) {
    if (c.recognitionSource === 'conveyor_footprint_or_block') {
      for (const bk of c.consumedBlockKeys) blockConveyorEnrichment.set(bk, c);
      for (const pk of c.consumedPolylineKeys) polyConveyorEnrichment.set(pk, c);
    }
  }
  // 将流向箭头块、立柱帽块等纯辅助块也纳入 absorbedBlockKeys，避免被当成独立设备重复摆放
  for (const bk of warehouseReport.consumedBlockKeys) {
    if (!blockStackerEnrichment.has(bk) && !blockConveyorEnrichment.has(bk)) {
      absorbedBlockKeys.add(bk);
    }
  }

  const claimAssetCode = (rawCode: string | null): string | null => {
    if (!rawCode) return null;
    if (!usedCodeSet.has(rawCode)) {
      usedCodeSet.add(rawCode);
      return rawCode;
    }
    return null;
  };

  const applyRegionOverride = (regionInfo: {
    zoneName: string | null;
    regionName: string;
    regionSource: CadEquipmentRegionSource;
  }): {
    zoneName: string | null;
    regionName: string;
    regionSource: CadEquipmentRegionSource;
  } => {
    if (activeRegionBounds && !regionInfo.zoneName) {
      return {
        zoneName: null,
        regionName: activeRegionBounds.label,
        regionSource: 'user_selection',
      };
    }
    return regionInfo;
  };

  const pushFeature = (
    feature: Omit<CadEquipmentFeatureMeters, 'featureId' | 'extractedAssetCode' | 'displayLabel'> & {
      rawExtractedCode: string | null;
      formatDisplayLabel: (claimedCode: string | null) => string;
    },
  ) => {
    if (features.length >= maxFeatures) return;
    if (categoryAllowSet && !categoryAllowSet.has(feature.category)) return;
    if (zoneNeedle) {
      const hitZone = feature.zoneName?.toLowerCase().includes(zoneNeedle) ?? false;
      const hitRegion = feature.regionName.toLowerCase().includes(zoneNeedle);
      if (!hitZone && !hitRegion) {
        return;
      }
    }
    const { rawExtractedCode, formatDisplayLabel, ...rest } = feature;
    const claimedCode = claimAssetCode(rawExtractedCode);
    features.push({
      ...rest,
      featureId: `cad_eq_${features.length + 1}`,
      extractedAssetCode: claimedCode,
      displayLabel: formatDisplayLabel(claimedCode),
    });
  };

  // 0. 注入立库专项合成设备特征（横梁式货架排、无块巷道导轨堆垛机、配对平行双轨链条机）
  for (const rackRow of warehouseReport.rackRows) {
    if (features.length >= maxFeatures) break;
    if (layerAllowSet && !layerAllowSet.has(rackRow.layerName.trim().toLowerCase())) continue;
    if (
      activeRegionBounds &&
      !isEquipmentFeatureInsideRegionBounds(
        {
          center: rackRow.center,
          lengthMeters: rackRow.totalLengthMeters,
          depthMeters: rackRow.totalDepthMeters,
          rotationY: rackRow.rotationY,
        },
        activeRegionBounds,
      )
    ) {
      filteredOutByRegionCount += 1;
      continue;
    }
    const regionInfo = applyRegionOverride(
      resolveFeatureRegionInfo(rackRow.center, drawing, annotationZoneSeeds),
    );
    const extractedDimensions = parseCadAnnotationDimensions(rackRow.nearbyAnnotations);
    const zonePart = regionInfo.zoneName
      ? `::zone:${regionInfo.zoneName.trim().toLowerCase()}`
      : `::${regionInfo.regionName.trim().toLowerCase()}`;
    const deepSuffix = rackRow.doubleDeepEnabled ? 'double' : 'single';
    pushFeature({
      groupKey: `wh_rack::${rackRow.layerName.trim().toLowerCase()}::${deepSuffix}${zonePart}`,
      category: 'rack',
      categoryLabel: CAD_EQUIPMENT_CATEGORY_LABELS.rack,
      sourceKind: 'polyline_footprint',
      layerName: rackRow.layerName,
      blockName: null,
      rawExtractedCode: rackRow.extractedAssetCode,
      formatDisplayLabel: (code) =>
        `${code ? `横梁式货架 (${code})` : '横梁式货架'} · ${rackRow.columnCount}跨${rackRow.doubleDeepEnabled ? '双深' : '单排'}`,
      center: rackRow.center,
      groundYMeters: rackRow.groundYMeters,
      lengthMeters: rackRow.totalLengthMeters,
      depthMeters: rackRow.totalDepthMeters,
      rotationY: rackRow.rotationY,
      extractedDimensions: {
        ...(extractedDimensions ?? {}),
        columns: extractedDimensions?.columns ?? rackRow.columnCount,
      },
      nearbyAnnotations: rackRow.nearbyAnnotations,
      zoneName: regionInfo.zoneName,
      regionName: regionInfo.regionName,
      regionSource: regionInfo.regionSource,
      warehouseMeta: {
        officialModelName: '横梁式货架',
        columnCount: rackRow.columnCount,
        cellWidthMeters: rackRow.cellWidthMeters,
        cellDepthMeters: rackRow.cellDepthMeters,
        doubleDeepEnabled: rackRow.doubleDeepEnabled,
        deepSlotGapMeters: rackRow.deepSlotGapMeters,
      },
    });
  }

  for (const stacker of warehouseReport.stackers) {
    if (stacker.recognitionSource === 'block_with_rail') continue;
    if (features.length >= maxFeatures) break;
    if (layerAllowSet && !layerAllowSet.has(stacker.layerName.trim().toLowerCase())) continue;
    if (
      activeRegionBounds &&
      !isEquipmentFeatureInsideRegionBounds(
        {
          center: stacker.center,
          lengthMeters: stacker.railLengthMeters,
          depthMeters: stacker.widthMeters,
          rotationY: stacker.rotationY,
        },
        activeRegionBounds,
      )
    ) {
      filteredOutByRegionCount += 1;
      continue;
    }
    const regionInfo = applyRegionOverride(
      resolveFeatureRegionInfo(stacker.center, drawing, annotationZoneSeeds),
    );
    const extractedDimensions = parseCadAnnotationDimensions(stacker.nearbyAnnotations);
    pushFeature({
      groupKey: `wh_stacker::${stacker.layerName.trim().toLowerCase()}::${regionInfo.regionName.trim().toLowerCase()}`,
      category: 'stacker',
      categoryLabel: CAD_EQUIPMENT_CATEGORY_LABELS.stacker,
      sourceKind: 'polyline_footprint',
      layerName: stacker.layerName,
      blockName: null,
      rawExtractedCode: stacker.extractedAssetCode,
      formatDisplayLabel: (code) =>
        `${code ? `双立柱堆垛机 (${code})` : '双立柱堆垛机'} · 轨长 ${stacker.railLengthMeters.toFixed(1)}m`,
      center: stacker.center,
      groundYMeters: stacker.groundYMeters,
      lengthMeters: stacker.railLengthMeters,
      depthMeters: stacker.widthMeters,
      rotationY: stacker.rotationY,
      extractedDimensions,
      nearbyAnnotations: stacker.nearbyAnnotations,
      zoneName: regionInfo.zoneName,
      regionName: regionInfo.regionName,
      regionSource: regionInfo.regionSource,
      warehouseMeta: {
        officialModelName: '双立柱堆垛机',
        railLengthMeters: stacker.railLengthMeters,
        railStart: stacker.railStart,
        railEnd: stacker.railEnd,
      },
    });
  }

  for (const chain of warehouseReport.chainConveyors) {
    if (chain.recognitionSource !== 'paired_rails_and_arrow') continue;
    if (features.length >= maxFeatures) break;
    if (layerAllowSet && !layerAllowSet.has(chain.layerName.trim().toLowerCase())) continue;
    if (
      activeRegionBounds &&
      !isEquipmentFeatureInsideRegionBounds(
        {
          center: chain.center,
          lengthMeters: chain.lengthMeters,
          depthMeters: chain.widthMeters,
          rotationY: chain.rotationY,
        },
        activeRegionBounds,
      )
    ) {
      filteredOutByRegionCount += 1;
      continue;
    }
    const regionInfo = applyRegionOverride(
      resolveFeatureRegionInfo(chain.center, drawing, annotationZoneSeeds),
    );
    const extractedDimensions = parseCadAnnotationDimensions(chain.nearbyAnnotations);
    const roleTag = chain.isStackerHandoffStation ? 'handoff' : 'normal';
    pushFeature({
      groupKey: `wh_chain::${chain.layerName.trim().toLowerCase()}::${roleTag}::${regionInfo.regionName.trim().toLowerCase()}`,
      category: 'conveyor',
      categoryLabel: CAD_EQUIPMENT_CATEGORY_LABELS.conveyor,
      sourceKind: 'polyline_footprint',
      layerName: chain.layerName,
      blockName: null,
      rawExtractedCode: chain.extractedAssetCode,
      formatDisplayLabel: (code) => {
        const base = code ? `链条机 (${code})` : '链条机';
        return chain.isStackerHandoffStation ? `${base} [交接站台·关挡板A/B]` : base;
      },
      center: chain.center,
      groundYMeters: chain.groundYMeters,
      lengthMeters: chain.lengthMeters,
      depthMeters: chain.widthMeters,
      rotationY: chain.rotationY,
      extractedDimensions,
      nearbyAnnotations: chain.nearbyAnnotations,
      zoneName: regionInfo.zoneName,
      regionName: regionInfo.regionName,
      regionSource: regionInfo.regionSource,
      warehouseMeta: {
        officialModelName: '链条机_链条',
        flowDirection: chain.flowDirection,
        isStackerHandoffStation: chain.isStackerHandoffStation,
        requiresBaffleDisable: chain.requiresBaffleDisable,
        handoffStackerId: chain.handoffStackerId,
        handoffReason: chain.handoffReason,
      },
    });
  }

  for (const layer of drawing.layers) {
    if (layerAllowSet && !layerAllowSet.has(layer.layerName.trim().toLowerCase())) {
      continue;
    }
    if (!shouldInspectLayerForEquipment(layer)) {
      continue;
    }

    // 1. 提取 DXF INSERT 块实例设备（保留原始块名、真实长宽与旋转角，跳过已被立库货架排/箭头/双轨合成消费的块）
    for (let instIdx = 0; instIdx < layer.instances.length; instIdx += 1) {
      const inst = layer.instances[instIdx];
      if (features.length >= maxFeatures) break;
      const bKey = `blk::${layer.layerName}::${instIdx}`;
      if (absorbedBlockKeys.has(bKey)) continue;
      const enrichedStacker = blockStackerEnrichment.get(bKey);
      const enrichedChain = blockConveyorEnrichment.get(bKey);
      const major = Math.max(0.2, inst.widthMeters, inst.depthMeters);
      const minor = Math.max(0.2, Math.min(inst.widthMeters, inst.depthMeters));
      const swapped = inst.depthMeters > inst.widthMeters;
      const baseRotY = normalizeAngleRad(swapped ? inst.rotationY - Math.PI / 2 : inst.rotationY);
      const rotY =
        enrichedChain && enrichedChain.flowDirection === 'unidirectional'
          ? enrichedChain.rotationY
          : baseRotY;
      const center: CadPointXZMeters = { x: inst.centerX, z: inst.centerZ };
      // 空间框选过滤前置到标注检索与编号认领之前，既加速又彻底防止框外设备抢占编号
      if (
        activeRegionBounds &&
        !isEquipmentFeatureInsideRegionBounds(
          {
            center,
            lengthMeters: roundMeters(major),
            depthMeters: roundMeters(minor),
            rotationY: rotY,
          },
          activeRegionBounds,
        )
      ) {
        filteredOutByRegionCount += 1;
        continue;
      }
      const nearby = findNearbyAnnotations(
        center,
        major / 2,
        minor / 2,
        rotY,
        layer.layerName,
        drawing.annotations,
      );
      const category = inferCadEquipmentCategory({
        blockName: inst.blockName,
        layerName: layer.layerName,
        layerRole: layer.classification.role,
        nearbyTexts: nearby,
      });
      const rawExtractedCode = extractAssetCodeFromAnnotations(nearby);
      const extractedDimensions = parseCadAnnotationDimensions(nearby);
      const regionInfo = applyRegionOverride(
        resolveFeatureRegionInfo(center, drawing, annotationZoneSeeds),
      );
      const blockLabel = inst.blockName?.trim() || layer.layerName;

      const warehouseMeta: CadEquipmentWarehouseMeta | undefined = enrichedStacker
        ? {
            officialModelName: '双立柱堆垛机',
            railLengthMeters: enrichedStacker.railLengthMeters,
            railStart: enrichedStacker.railStart,
            railEnd: enrichedStacker.railEnd,
          }
        : enrichedChain
          ? {
              officialModelName: '链条机_链条',
              flowDirection: enrichedChain.flowDirection,
              isStackerHandoffStation: enrichedChain.isStackerHandoffStation,
              requiresBaffleDisable: enrichedChain.requiresBaffleDisable,
              handoffStackerId: enrichedChain.handoffStackerId,
              handoffReason: enrichedChain.handoffReason,
            }
          : undefined;

      pushFeature({
        groupKey: buildBlockGroupKey(
          layer.layerName,
          inst.blockName ?? null,
          regionInfo.zoneName,
        ),
        category,
        categoryLabel: CAD_EQUIPMENT_CATEGORY_LABELS[category],
        sourceKind: 'block_instance',
        layerName: layer.layerName,
        blockName: inst.blockName?.trim() || null,
        rawExtractedCode,
        formatDisplayLabel: (code) => (code ? `${blockLabel} (${code})` : blockLabel),
        center,
        groundYMeters: drawing.groundYMeters,
        lengthMeters: roundMeters(major),
        depthMeters: roundMeters(minor),
        rotationY: rotY,
        extractedDimensions,
        nearbyAnnotations: nearby,
        zoneName: regionInfo.zoneName,
        regionName: regionInfo.regionName,
        regionSource: regionInfo.regionSource,
        ...(warehouseMeta ? { warehouseMeta } : {}),
      });
    }

    // 2. 提取非块闭合设备轮廓（矩形/设备框），跳过已被立库货架排/箭头消费的碎片，并叠加交接站台拓扑富化
    for (let pIdx = 0; pIdx < layer.polylines.length; pIdx += 1) {
      const poly = layer.polylines[pIdx];
      if (features.length >= maxFeatures) break;
      if (!poly.closed) continue;
      const pKey = `poly::${layer.layerName}::${pIdx}`;
      if (absorbedPolylineKeys.has(pKey)) continue;
      const obb = computePolylineObbMeters(poly);
      // 过滤极小图元（如螺丝/符号点）与覆盖全图的巨大外框
      if (obb.lengthMeters < 0.35 || obb.depthMeters < 0.25) continue;
      const drawingSpan = Math.max(
        drawing.effectiveBoundsMeters.size.x,
        drawing.effectiveBoundsMeters.size.z,
      );
      if (
        drawingSpan >= 10 &&
        obb.lengthMeters >= drawingSpan * 0.88 &&
        obb.depthMeters >=
          Math.min(drawing.effectiveBoundsMeters.size.x, drawing.effectiveBoundsMeters.size.z) *
            0.85
      ) {
        continue;
      }
      if (activeRegionBounds && !isEquipmentFeatureInsideRegionBounds(obb, activeRegionBounds)) {
        filteredOutByRegionCount += 1;
        continue;
      }

      const enrichedChain = polyConveyorEnrichment.get(pKey);
      const effectiveRotY =
        enrichedChain && enrichedChain.flowDirection === 'unidirectional'
          ? enrichedChain.rotationY
          : obb.rotationY;

      const nearby = findNearbyAnnotations(
        obb.center,
        obb.lengthMeters / 2,
        obb.depthMeters / 2,
        effectiveRotY,
        layer.layerName,
        drawing.annotations,
      );
      const category = inferCadEquipmentCategory({
        blockName: null,
        layerName: layer.layerName,
        layerRole: layer.classification.role,
        nearbyTexts: nearby,
      });
      const rawExtractedCode = extractAssetCodeFromAnnotations(nearby);
      const extractedDimensions = parseCadAnnotationDimensions(nearby);
      const regionInfo = applyRegionOverride(
        resolveFeatureRegionInfo(obb.center, drawing, annotationZoneSeeds),
      );

      pushFeature({
        groupKey: buildSizeClusterKey(
          layer.layerName,
          obb.lengthMeters,
          obb.depthMeters,
          regionInfo.regionName,
        ),
        category,
        categoryLabel: CAD_EQUIPMENT_CATEGORY_LABELS[category],
        sourceKind: 'polyline_footprint',
        layerName: layer.layerName,
        blockName: null,
        rawExtractedCode,
        formatDisplayLabel: (code) =>
          code
            ? `${layer.layerName} (${code})`
            : `${layer.layerName} (${obb.lengthMeters.toFixed(1)}×${obb.depthMeters.toFixed(1)}m)`,
        center: obb.center,
        groundYMeters: drawing.groundYMeters,
        lengthMeters: obb.lengthMeters,
        depthMeters: obb.depthMeters,
        rotationY: effectiveRotY,
        extractedDimensions,
        nearbyAnnotations: nearby,
        zoneName: regionInfo.zoneName,
        regionName: regionInfo.regionName,
        regionSource: regionInfo.regionSource,
        ...(enrichedChain
          ? {
              warehouseMeta: {
                officialModelName: '链条机_链条',
                flowDirection: enrichedChain.flowDirection,
                isStackerHandoffStation: enrichedChain.isStackerHandoffStation,
                requiresBaffleDisable: enrichedChain.requiresBaffleDisable,
                handoffStackerId: enrichedChain.handoffStackerId,
                handoffReason: enrichedChain.handoffReason,
              },
            }
          : {}),
      });
    }

    // 3. 若该图层是输送线路径且由开放折线绘出，可将其分解为可摆放参数化输送机的线段
    if (
      options.includeConveyorSegments !== false &&
      layer.classification.role === 'conveyor_path'
    ) {
      for (let pIdx = 0; pIdx < layer.polylines.length; pIdx += 1) {
        const poly = layer.polylines[pIdx];
        if (poly.closed || features.length >= maxFeatures) continue;
        const pKey = `poly::${layer.layerName}::${pIdx}`;
        if (absorbedPolylineKeys.has(pKey)) continue;
        for (let i = 0; i < poly.points.length - 1; i += 1) {
          if (features.length >= maxFeatures) break;
          let a = poly.points[i];
          let b = poly.points[i + 1];
          const origSegLen = roundMeters(Math.hypot(b.x - a.x, b.z - a.z));
          let wasClippedToShorter = false;
          if (activeRegionBounds) {
            const clipped = clipSegmentToRegionBoundsXZ(a, b, activeRegionBounds);
            if (!clipped) {
              filteredOutByRegionCount += 1;
              continue;
            }
            [a, b] = clipped;
            wasClippedToShorter = roundMeters(Math.hypot(b.x - a.x, b.z - a.z)) < origSegLen - 0.1;
          }
          const dx = b.x - a.x;
          const dz = b.z - a.z;
          const segLen = roundMeters(Math.hypot(dx, dz));
          if (segLen < 0.5) continue;
          const center: CadPointXZMeters = {
            x: roundMeters((a.x + b.x) / 2),
            z: roundMeters((a.z + b.z) / 2),
          };
          const rotY = normalizeAngleRad(Math.atan2(-dz, dx));
          const nearby = findNearbyAnnotations(
            center,
            segLen / 2,
            0.6,
            rotY,
            layer.layerName,
            drawing.annotations,
          );
          const rawExtractedCode = extractAssetCodeFromAnnotations(nearby);
          const rawExtractedDims = parseCadAnnotationDimensions(nearby);
          // 输送线段已被用户框选区域截短时，丢弃大于裁剪长度的整线原总长标注，防止拟合结果超出选框
          const extractedDimensions =
            wasClippedToShorter &&
            rawExtractedDims?.lengthMeters !== undefined &&
            rawExtractedDims.lengthMeters > segLen + 0.25
              ? (() => {
                  const rest = { ...rawExtractedDims };
                  delete rest.lengthMeters;
                  return Object.keys(rest).some((k) => k !== 'sourceAnnotationText') ? rest : null;
                })()
              : rawExtractedDims;
          const regionInfo = applyRegionOverride(
            resolveFeatureRegionInfo(center, drawing, annotationZoneSeeds),
          );
          const convZoneSuffix = regionInfo.zoneName
            ? `::zone:${regionInfo.zoneName.trim().toLowerCase()}`
            : '';

          pushFeature({
            groupKey: `conv_line::${layer.layerName.trim().toLowerCase()}${convZoneSuffix}`,
            category: 'conveyor',
            categoryLabel: CAD_EQUIPMENT_CATEGORY_LABELS.conveyor,
            sourceKind: 'conveyor_segment',
            layerName: layer.layerName,
            blockName: null,
            rawExtractedCode,
            formatDisplayLabel: (code) =>
              code ? `输送段 (${code})` : `${layer.layerName} 输送段`,
            center,
            groundYMeters: drawing.groundYMeters,
            lengthMeters: segLen,
            depthMeters: extractedDimensions?.widthMeters ?? 0.9,
            rotationY: rotY,
            extractedDimensions,
            nearbyAnnotations: nearby,
            zoneName: regionInfo.zoneName,
            regionName: regionInfo.regionName,
            regionSource: regionInfo.regionSource,
          });
        }
      }
    }
  }

  // 按 groupKey 归组统计
  const groupMap = new Map<string, CadEquipmentFeatureMeters[]>();
  for (const feat of features) {
    const list = groupMap.get(feat.groupKey) ?? [];
    list.push(feat);
    groupMap.set(feat.groupKey, list);
  }

  const groups: CadEquipmentGroup[] = [];
  for (const [groupKey, list] of groupMap) {
    const first = list[0];
    const avgLen = roundMeters(list.reduce((s, f) => s + f.lengthMeters, 0) / list.length);
    const avgDepth = roundMeters(list.reduce((s, f) => s + f.depthMeters, 0) / list.length);
    const codes = list
      .map((f) => f.extractedAssetCode)
      .filter((c): c is string => Boolean(c))
      .slice(0, 6);
    const zoneNames = [
      ...new Set(list.map((f) => f.zoneName).filter((z): z is string => Boolean(z))),
    ];
    const regionCounts = new Map<
      string,
      { count: number; source: CadEquipmentRegionSource }
    >();
    for (const f of list) {
      const prev = regionCounts.get(f.regionName);
      regionCounts.set(f.regionName, {
        count: (prev?.count ?? 0) + 1,
        source: prev?.source === 'cad_zone' ? 'cad_zone' : f.regionSource,
      });
    }
    let dominantRegionName = first.regionName;
    let dominantRegionSource: CadEquipmentRegionSource = first.regionSource;
    let bestRegCount = -1;
    for (const [rName, meta] of regionCounts) {
      if (meta.count > bestRegCount) {
        bestRegCount = meta.count;
        dominantRegionName = rName;
        dominantRegionSource = meta.source;
      }
    }
    const officialModelName =
      list.find((f) => f.warehouseMeta?.officialModelName)?.warehouseMeta?.officialModelName ?? null;
    const handoffStationCount = list.filter(
      (f) => f.warehouseMeta?.isStackerHandoffStation === true,
    ).length;
    const displayName = first.blockName
      ? `${first.blockName} [${first.categoryLabel}]`
      : officialModelName
        ? `${officialModelName}${handoffStationCount > 0 ? ' · 堆垛机交接站台' : ''} (${avgLen.toFixed(1)}×${avgDepth.toFixed(1)}m)`
        : `${first.layerName} · ${first.categoryLabel} (${avgLen.toFixed(1)}×${avgDepth.toFixed(1)}m)`;

    groups.push({
      groupKey,
      category: first.category,
      categoryLabel: first.categoryLabel,
      layerName: first.layerName,
      blockName: first.blockName,
      displayName,
      sourceKind: first.sourceKind,
      avgLengthMeters: avgLen,
      avgDepthMeters: avgDepth,
      sampleAssetCodes: codes,
      zoneNames,
      regionName: dominantRegionName,
      regionSource: dominantRegionSource,
      ...(officialModelName ? { officialModelName } : {}),
      ...(handoffStationCount > 0 ? { handoffStationCount } : {}),
      features: list,
    });
  }

  // 按实例数倒序排，最核心设备排在前面
  groups.sort((a, b) => b.features.length - a.features.length);

  // 按框选区域过滤未匹配证据项并补充立库告警
  const filteredUnresolved = activeRegionBounds
    ? warehouseReport.unresolved.filter((item) => {
        if (!item.positionMeters) return false;
        return (
          item.positionMeters.x >= activeRegionBounds.minX - REGION_BOUND_EPSILON_METERS &&
          item.positionMeters.x <= activeRegionBounds.maxX + REGION_BOUND_EPSILON_METERS &&
          item.positionMeters.z >= activeRegionBounds.minZ - REGION_BOUND_EPSILON_METERS &&
          item.positionMeters.z <= activeRegionBounds.maxZ + REGION_BOUND_EPSILON_METERS
        );
      })
    : warehouseReport.unresolved;

  for (const w of warehouseReport.warnings) {
    if (!warnings.includes(w)) warnings.push(w);
  }

  const effectiveWarehouseSummary: CadWarehouseRecognitionSummary | undefined =
    warehouseReport.rackRows.length > 0 ||
    warehouseReport.stackers.length > 0 ||
    warehouseReport.chainConveyors.length > 0 ||
    filteredUnresolved.length > 0
      ? {
          rackRowCount: features.filter((f) => f.warehouseMeta?.officialModelName === '横梁式货架')
            .length,
          doubleDeepRackRowCount: features.filter(
            (f) => f.warehouseMeta?.doubleDeepEnabled === true,
          ).length,
          stackerCount: features.filter((f) => f.warehouseMeta?.officialModelName === '双立柱堆垛机')
            .length,
          chainConveyorCount: features.filter(
            (f) => f.warehouseMeta?.officialModelName === '链条机_链条',
          ).length,
          handoffStationCount: features.filter(
            (f) => f.warehouseMeta?.isStackerHandoffStation === true,
          ).length,
          autoClosedBaffleCount: 0,
          unresolvedCount: filteredUnresolved.length,
        }
      : undefined;

  if (features.length === 0) {
    if (activeRegionBounds) {
      const spanW = roundMeters(activeRegionBounds.maxX - activeRegionBounds.minX);
      const spanD = roundMeters(activeRegionBounds.maxZ - activeRegionBounds.minZ);
      warnings.push(
        `在框选区域「${activeRegionBounds.label}」（${spanW.toFixed(1)}m × ${spanD.toFixed(1)}m，X: ${activeRegionBounds.minX.toFixed(1)}~${activeRegionBounds.maxX.toFixed(1)}m, Z: ${activeRegionBounds.minZ.toFixed(1)}~${activeRegionBounds.maxZ.toFixed(1)}m）内未提取到可识别的设备块、闭合轮廓或输送段${filteredOutByRegionCount > 0 ? `（区域外存在 ${filteredOutByRegionCount} 处图纸设备）` : ''}；请扩大或调整框选范围，或切回全图识别。`,
      );
    } else {
      warnings.push(
        `未在图纸「${drawing.drawingName}」中提取到可识别的设备块或封闭设备轮廓；请确认 DXF 包含设备块 (INSERT) 或封闭多段线，或在对话中指定图层名。`,
      );
    }
  }

  return {
    cadEntityId: drawing.cadEntityId,
    drawingName: drawing.drawingName,
    groundYMeters: drawing.groundYMeters,
    totalFeatures: features.length,
    totalGroups: groups.length,
    groups,
    features,
    ...(filteredUnresolved.length > 0 ? { unresolved: filteredUnresolved } : {}),
    ...(effectiveWarehouseSummary ? { warehouseSummary: effectiveWarehouseSummary } : {}),
    warnings,
  };
}
