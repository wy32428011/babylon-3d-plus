import type {
  CadUnresolvedEvidenceItem,
  CadWarehouseRecognitionSummary,
} from '../../../../electron/shared/editorAgent.ts';
import {
  computeBabylonYawFromCadDirection,
  type CadAnnotationMeters,
  type CadDrawingAnalysis,
  type CadPointXZMeters,
  type CadPolylineElementMeters,
} from './analyzeImportedCad.ts';

/** ZENDING 横梁式货架实测默认立柱 X/Z 向厚度（米），对应 `newshelf.model.ts` 中柱中心距 = cellWidth + 0.052。 */
export const DEFAULT_BEAM_RACK_POST_WIDTH_METERS = 0.052;

export type WarehouseFlowDirection = 'unidirectional' | 'bidirectional' | 'unknown';

export interface WarehouseRackRowRecognition {
  id: string;
  officialModelName: '横梁式货架';
  layerName: string;
  center: CadPointXZMeters;
  groundYMeters: number;
  /** 货架排沿列向总长（米）。 */
  totalLengthMeters: number;
  /** 货架排进深总宽（米；双深时为背靠背合体深度）。 */
  totalDepthMeters: number;
  /** Babylon 左手系绕 +Y 偏航角（弧度），对齐货架排长轴。 */
  rotationY: number;
  /** 连续跨数 / 列数（对应 `columnCount`）。 */
  columnCount: number;
  /** 单跨中心距（米）。 */
  bayCenterPitchMeters: number;
  /** 单跨净宽（米，对应 `cellWidth`）。 */
  cellWidthMeters: number;
  /** 单排货格净深（米，对应 `cellDepth`）。 */
  cellDepthMeters: number;
  /** 是否识别为背靠背对称双货位（对应 `doubleDeepEnabled`）。 */
  doubleDeepEnabled: boolean;
  /** 双深背靠背净间隔（米，对应 `deepSlotGap`）。 */
  deepSlotGapMeters: number;
  /** 识别依据来源（叉号货格拼接 / 规则货格队列）。 */
  recognitionSource: 'crossed_bay_cluster' | 'rack_bay_cluster';
  /** 被该货架排消费吸收的原始闭合多段线索引键（避免重复输出碎片）。 */
  consumedPolylineKeys: string[];
  /** 被该货架排消费吸收的块实例索引键（例如块内叉号货格）。 */
  consumedBlockKeys: string[];
  extractedAssetCode: string | null;
  nearbyAnnotations: string[];
  warnings: string[];
}

export interface WarehouseStackerRecognition {
  id: string;
  officialModelName: '双立柱堆垛机';
  layerName: string;
  blockName: string | null;
  center: CadPointXZMeters;
  groundYMeters: number;
  /** 轨道有效起止世界点（米）。 */
  railStart: CadPointXZMeters;
  railEnd: CadPointXZMeters;
  /** 轨道有效长度（米，对应 `bodyLength`）。 */
  railLengthMeters: number;
  /** 巷道/机身宽度（米）。 */
  widthMeters: number;
  /** Babylon 左手系绕 +Y 偏航角（弧度），沿导轨方向。 */
  rotationY: number;
  /** 关联的左右相邻货架排 ID。 */
  adjacentRackRowIds: string[];
  extractedAssetCode: string | null;
  nearbyAnnotations: string[];
  recognitionSource: 'block_with_rail' | 'aisle_chassis_and_rail' | 'rail_between_racks';
  consumedPolylineKeys: string[];
  consumedBlockKeys: string[];
}

export interface WarehouseChainConveyorRecognition {
  id: string;
  officialModelName: '链条机_链条';
  layerName: string;
  blockName: string | null;
  center: CadPointXZMeters;
  groundYMeters: number;
  lengthMeters: number;
  widthMeters: number;
  /** Babylon 左手系绕 +Y 偏航角（弧度），单向流向时严格按 7 顶点箭头锁定朝向。 */
  rotationY: number;
  flowDirection: WarehouseFlowDirection;
  /** 是否被拓扑判定为堆垛机上架/下架交接站台。 */
  isStackerHandoffStation: boolean;
  /** 交接站台必须关闭「显示挡板A」(showPlateA) 与「显示挡板B」(showPlateB)。 */
  requiresBaffleDisable: boolean;
  handoffStackerId: string | null;
  handoffReason: string | null;
  extractedAssetCode: string | null;
  nearbyAnnotations: string[];
  recognitionSource: 'paired_rails_and_arrow' | 'conveyor_footprint_or_block';
  consumedPolylineKeys: string[];
  consumedBlockKeys: string[];
}

export interface WarehouseCadRecognitionReport {
  cadEntityId: string;
  drawingName: string;
  rackRows: WarehouseRackRowRecognition[];
  stackers: WarehouseStackerRecognition[];
  chainConveyors: WarehouseChainConveyorRecognition[];
  unresolved: CadUnresolvedEvidenceItem[];
  consumedPolylineKeys: Set<string>;
  consumedBlockKeys: Set<string>;
  warnings: string[];
  summary: CadWarehouseRecognitionSummary;
}

interface Segment2D {
  key: string;
  layerName: string;
  a: CadPointXZMeters;
  b: CadPointXZMeters;
  midX: number;
  midZ: number;
  dx: number;
  dz: number;
  length: number;
  angleRad: number;
}

interface BayRectCandidate {
  key: string;
  blockKey?: string;
  layerName: string;
  poly: CadPolylineElementMeters | null;
  center: CadPointXZMeters;
  /** 规范化矩形长边、短边与主轴单位向量 */
  uX: number;
  uZ: number;
  vX: number;
  vZ: number;
  spanU: number;
  spanV: number;
  corners: [CadPointXZMeters, CadPointXZMeters, CadPointXZMeters, CadPointXZMeters];
  hasCrossDiagonals: boolean;
  isRackLayer: boolean;
}

interface FlowArrowFeature {
  center: CadPointXZMeters;
  dirX: number;
  dirZ: number;
  sizeMeters: number;
  layerName: string;
  polyKey: string;
}

const SKIP_EQUIPMENT_LAYER_ROLES = new Set([
  'wall',
  'column',
  'floor_boundary',
  'door_opening',
  'agv_network',
  'security_fence',
]);

const RACK_LAYER_HINT = /rack|shelf|shelves|storage|asrs|货架|立库|库位|料架/iu;
/** 仅用于识别显式堆垛机设备块/命名（不包含泛化词 rail/track/轨道，避免误抢 CHAIN_RAIL 等输送导轨块）。 */
const STACKER_EQUIPMENT_HINT = /srm|stacker|crane|ddj|堆垛机|巷道机/iu;
/** 用于放行可能绘制堆垛机轨道长线的图层名。 */
const STACKER_RAIL_LAYER_HINT = /srm|stacker|crane|ddj|堆垛机|巷道机|轨道|rail|track/iu;
const CONVEYOR_HINT = /conv|chain|roller|ssx|ssj|ltsx|gtsx|链条|输送|滚筒|站台|接驳/iu;
const HANDOFF_TEXT_HINT = /交接|上下架|上架|下架|入库口|出库口|站台|移载口|handoff|i\/o/iu;
const LEGEND_TEXT_HINT = /图例|说明|备注|图注|legend|notes?|remark|版本说明|设计说明/iu;

const STANDARD_DEVICE_CODE_REGEX =
  /\b([A-Z]{1,6}(?:[-_][A-Z0-9]{1,8}){1,3}|(?:SRM|CV|LIFT|RACK|RGV|AGV|ST|DC|EQ|ROB|WS|PLC|CH)\d{1,5}[A-Z]?)\b/i;

function roundM(value: number): number {
  return Number.isFinite(value) ? Math.round(value * 10000) / 10000 : 0;
}

function normalizeAngleRad(angle: number): number {
  if (!Number.isFinite(angle)) return 0;
  let a = angle;
  while (a > Math.PI) a -= Math.PI * 2;
  while (a <= -Math.PI) a += Math.PI * 2;
  return roundM(a);
}

/** 将无向线段角度归一到 `[0, π)` 便于平行度比较。 */
function normalizeUndirectedAngle(angle: number): number {
  let a = angle % Math.PI;
  if (a < 0) a += Math.PI;
  return a;
}

function undirectedAngleDiffRad(a: number, b: number): number {
  const diff = Math.abs(normalizeUndirectedAngle(a) - normalizeUndirectedAngle(b));
  return Math.min(diff, Math.PI - diff);
}

function makePolylineKey(layerName: string, polyIndex: number): string {
  return `poly::${layerName}::${polyIndex}`;
}

function makeBlockKey(layerName: string, instIndex: number): string {
  return `blk::${layerName}::${instIndex}`;
}

/**
 * 从立库 CAD 文字标注中提取设备编号：
 * - 支持标准字母数字编号（如 `SRM-01`、`CV-102`、`RACK-A01`）
 * - 支持立库图纸高频 4 位纯数字站台/设备编号（如 `1001`、`2014`，自动过滤尺寸如 `1200mm`、`L=1200`、年份如 `2025年`）。
 */
export function extractWarehouseDeviceCode(texts: readonly string[]): string | null {
  for (const raw of texts) {
    const cleaned = raw.replace(/\s+/gu, ' ').trim();
    if (!cleaned || cleaned.length > 48) continue;
    if (/^[LWHB]\s*[=:：]/i.test(cleaned)) continue;
    const stdMatch = cleaned.match(STANDARD_DEVICE_CODE_REGEX);
    if (stdMatch?.[1]) {
      const code = stdMatch[1].toUpperCase();
      if (!/^(?:MM|CM|DM|KM|M2|M3)$/i.test(code)) {
        return code;
      }
    }
  }
  for (const raw of texts) {
    const cleaned = raw.replace(/\s+/gu, ' ').trim();
    if (!cleaned || cleaned.length > 24) continue;
    if (
      /(?:mm|cm|m\b|毫米|厘米|米|年|层|列|跨|kg|t\b|[×xX*]|[=:：])/iu.test(cleaned) ||
      /\b\d{4}[-/.]\d{1,2}(?:[-/.]\d{1,2})?\b/.test(cleaned)
    ) {
      continue;
    }
    const fourDigit = cleaned.match(/(?:^|[^\d])(\d{4})(?:$|[^\d])/);
    if (fourDigit?.[1]) {
      return fourDigit[1];
    }
  }
  return null;
}

function findNearbyTextsObb(
  center: CadPointXZMeters,
  halfLen: number,
  halfDepth: number,
  rotationY: number,
  annotations: readonly CadAnnotationMeters[],
  marginMeters = 1.6,
): string[] {
  const ux = Math.cos(rotationY);
  const uz = -Math.sin(rotationY);
  const vx = -uz;
  const vz = ux;
  const scored: Array<{ text: string; dist: number }> = [];
  for (const ann of annotations) {
    const dx = ann.x - center.x;
    const dz = ann.z - center.z;
    const du = Math.abs(dx * ux + dz * uz);
    const dv = Math.abs(dx * vx + dz * vz);
    if (du > halfLen + marginMeters || dv > halfDepth + marginMeters) continue;
    const overU = Math.max(0, du - halfLen);
    const overV = Math.max(0, dv - halfDepth);
    scored.push({
      text: ann.text.trim(),
      dist: Math.hypot(overU, overV),
    });
  }
  scored.sort((a, b) => a.dist - b.dist);
  const out: string[] = [];
  for (const item of scored) {
    if (item.text && !out.includes(item.text)) {
      out.push(item.text);
      if (out.length >= 4) break;
    }
  }
  return out;
}

function computeClosedPolygonAreaXZ(points: readonly CadPointXZMeters[]): number {
  if (points.length < 3) return 0;
  let sum = 0;
  for (let i = 0; i < points.length; i += 1) {
    const cur = points[i];
    const next = points[(i + 1) % points.length];
    sum += cur.x * next.z - next.x * cur.z;
  }
  return Math.abs(sum) * 0.5;
}

function extractRectObbGeometry(poly: CadPolylineElementMeters): {
  center: CadPointXZMeters;
  uX: number;
  uZ: number;
  vX: number;
  vZ: number;
  spanU: number;
  spanV: number;
  corners: [CadPointXZMeters, CadPointXZMeters, CadPointXZMeters, CadPointXZMeters];
} | null {
  if (!poly.closed || poly.points.length < 4) return null;
  let longestLen = 0;
  let ldx = 1;
  let ldz = 0;
  for (let i = 0; i < poly.points.length - 1; i += 1) {
    const dx = poly.points[i + 1].x - poly.points[i].x;
    const dz = poly.points[i + 1].z - poly.points[i].z;
    const len = Math.hypot(dx, dz);
    if (len > longestLen) {
      longestLen = len;
      ldx = dx;
      ldz = dz;
    }
  }
  if (longestLen < 0.05) return null;

  let uX = ldx / longestLen;
  let uZ = ldz / longestLen;
  let vX = -uZ;
  let vZ = uX;

  let minU = Number.POSITIVE_INFINITY;
  let maxU = Number.NEGATIVE_INFINITY;
  let minV = Number.POSITIVE_INFINITY;
  let maxV = Number.NEGATIVE_INFINITY;
  for (const pt of poly.points) {
    const u = pt.x * uX + pt.z * uZ;
    const v = pt.x * vX + pt.z * vZ;
    if (u < minU) minU = u;
    if (u > maxU) maxU = u;
    if (v < minV) minV = v;
    if (v > maxV) maxV = v;
  }

  let spanU = maxU - minU;
  let spanV = maxV - minV;
  const obbArea = spanU * spanV;
  if (obbArea <= 1e-4) return null;
  // 校验多边形真实面积相对 OBB 填充度，排除梯形、L形或多边形非矩形误入货格候选
  const fillRatio = computeClosedPolygonAreaXZ(poly.points) / obbArea;
  if (fillRatio < 0.82) return null;

  const midU = (minU + maxU) / 2;
  const midV = (minV + maxV) / 2;
  const cx = midU * uX + midV * vX;
  const cz = midU * uZ + midV * vZ;

  if (spanV > spanU) {
    const tmpX = uX;
    const tmpZ = uZ;
    uX = vX;
    uZ = vZ;
    vX = -tmpX;
    vZ = -tmpZ;
    const tmpSpan = spanU;
    spanU = spanV;
    spanV = tmpSpan;
  }

  // 归一化 u 方向到半平面（uX > 0 或 uX == 0 且 uZ > 0）便于后续统一聚类
  if (uX < -1e-6 || (Math.abs(uX) <= 1e-6 && uZ < 0)) {
    uX = -uX;
    uZ = -uZ;
    vX = -vX;
    vZ = -vZ;
  }

  const hu = spanU / 2;
  const hv = spanV / 2;
  const corner = (su: number, sv: number): CadPointXZMeters => ({
    x: cx + su * hu * uX + sv * hv * vX,
    z: cz + su * hu * uZ + sv * hv * vZ,
  });

  return {
    center: { x: roundM(cx), z: roundM(cz) },
    uX,
    uZ,
    vX,
    vZ,
    spanU: roundM(spanU),
    spanV: roundM(spanV),
    corners: [corner(-1, -1), corner(1, -1), corner(1, 1), corner(-1, 1)],
  };
}

function hasCrossedDiagonalsInRect(
  corners: readonly [CadPointXZMeters, CadPointXZMeters, CadPointXZMeters, CadPointXZMeters],
  segments: readonly Segment2D[],
): { matched: boolean; diagonalKeys: string[] } {
  const diagLen = Math.hypot(corners[2].x - corners[0].x, corners[2].z - corners[0].z);
  const tol = Math.max(0.14, diagLen * 0.14);
  const matchPair = (p1: CadPointXZMeters, p2: CadPointXZMeters): Segment2D | null => {
    for (const seg of segments) {
      if (Math.abs(seg.length - diagLen) > tol * 2.2) continue;
      const d1 = Math.hypot(seg.a.x - p1.x, seg.a.z - p1.z);
      const d2 = Math.hypot(seg.b.x - p2.x, seg.b.z - p2.z);
      if (d1 <= tol && d2 <= tol) return seg;
      const r1 = Math.hypot(seg.a.x - p2.x, seg.a.z - p2.z);
      const r2 = Math.hypot(seg.b.x - p1.x, seg.b.z - p1.z);
      if (r1 <= tol && r2 <= tol) return seg;
    }
    return null;
  };
  const dA = matchPair(corners[0], corners[2]);
  if (!dA) return { matched: false, diagonalKeys: [] };
  const dB = matchPair(corners[1], corners[3]);
  if (!dB || dB.key === dA.key) return { matched: false, diagonalKeys: [] };
  return { matched: true, diagonalKeys: [dA.key, dB.key] };
}

/**
 * 识别 CAD 7 顶点标准流向箭头多边形（兼容闭合后 8 点重复首尾点及 6~10 顶点变体），
 * 通过识别相对质心最突出且两侧对称收拢的箭尖，输出归一化方向向量 `(dirX, dirZ)`。
 */
export function detectFlowArrowFromPolyline(
  poly: CadPolylineElementMeters,
  layerName: string,
  polyKey: string,
): FlowArrowFeature | null {
  if (!poly.closed) return null;
  const maxDim = Math.max(poly.widthMeters, poly.depthMeters);
  const minDim = Math.min(poly.widthMeters, poly.depthMeters);
  if (maxDim < 0.12 || maxDim > 1.8 || minDim < 0.06 || minDim > 1.4) return null;

  // 去掉闭合重复尾点
  const verts: CadPointXZMeters[] = [];
  for (const pt of poly.points) {
    if (
      verts.length === 0 ||
      Math.hypot(pt.x - verts[verts.length - 1].x, pt.z - verts[verts.length - 1].z) > 1e-4
    ) {
      verts.push(pt);
    }
  }
  if (
    verts.length > 2 &&
    Math.hypot(verts[0].x - verts[verts.length - 1].x, verts[0].z - verts[verts.length - 1].z) <=
      0.05
  ) {
    verts.pop();
  }
  // 标准单向流向箭头为 7 顶点（尾部 2 + 杆身 2 + 箭翼 2 + 箭尖 1），也兼容 3 顶点三角形箭头或 5~9 顶点变体
  if (verts.length !== 7 && verts.length !== 3) return null;

  let cx = 0;
  let cz = 0;
  for (const v of verts) {
    cx += v.x;
    cz += v.z;
  }
  cx /= verts.length;
  cz /= verts.length;

  // 计算每个顶点的内角尖锐度与到质心距离：箭尖满足锐角（cos(邻边夹角) 较大）且两侧邻边等长对称
  let bestTipIdx = -1;
  let bestScore = -1;
  for (let i = 0; i < verts.length; i += 1) {
    const prev = verts[(i - 1 + verts.length) % verts.length];
    const cur = verts[i];
    const next = verts[(i + 1) % verts.length];
    const e1x = prev.x - cur.x;
    const e1z = prev.z - cur.z;
    const e2x = next.x - cur.x;
    const e2z = next.z - cur.z;
    const l1 = Math.hypot(e1x, e1z);
    const l2 = Math.hypot(e2x, e2z);
    if (l1 < 1e-4 || l2 < 1e-4) continue;

    const symmetry = 1 - Math.abs(l1 - l2) / Math.max(l1, l2);
    if (symmetry < 0.72) continue;

    const cosAngle = (e1x * e2x + e1z * e2z) / (l1 * l2);
    // 箭尖夹角应小于 120°（cos > -0.5）且非 180° 共线（cos < 0.99）
    if (cosAngle < -0.5 || cosAngle > 0.99) continue;

    // 箭尖向外指向与（质心→箭尖）同向，而其两邻边（箭翼）位于质心后侧或垂直对称
    const outX = cur.x - cx;
    const outZ = cur.z - cz;
    const outLen = Math.hypot(outX, outZ);
    if (outLen < maxDim * 0.22) continue;

    const bisectorX = -(e1x / l1 + e2x / l2);
    const bisectorZ = -(e1z / l1 + e2z / l2);
    const bLen = Math.hypot(bisectorX, bisectorZ);
    if (bLen < 1e-4) continue;
    const alignDot = (outX * bisectorX + outZ * bisectorZ) / (outLen * bLen);
    if (alignDot < 0.75) continue;

    const score = outLen * (1 + symmetry) * (1 + cosAngle) * alignDot;
    if (score > bestScore) {
      bestScore = score;
      bestTipIdx = i;
    }
  }

  if (bestTipIdx < 0) return null;
  const tip = verts[bestTipIdx];
  const prev = verts[(bestTipIdx - 1 + verts.length) % verts.length];
  const next = verts[(bestTipIdx + 1) % verts.length];
  const wingMidX = (prev.x + next.x) / 2;
  const wingMidZ = (prev.z + next.z) / 2;
  const dx = tip.x - wingMidX;
  const dz = tip.z - wingMidZ;
  const len = Math.hypot(dx, dz);
  if (len < 1e-4) return null;

  return {
    center: { x: roundM(cx), z: roundM(cz) },
    dirX: dx / len,
    dirZ: dz / len,
    sizeMeters: roundM(maxDim),
    layerName,
    polyKey,
  };
}

interface RawSingleRackRow {
  layerName: string;
  bays: BayRectCandidate[];
  /** 货架排延伸轴单位向量（列向） */
  rowAxisX: number;
  rowAxisZ: number;
  /** 货架排进深轴单位向量 */
  depthAxisX: number;
  depthAxisZ: number;
  minU: number;
  maxU: number;
  avgV: number;
  center: CadPointXZMeters;
  totalLength: number;
  avgDepth: number;
  avgBayPitch: number;
  hasCrossedEvidence: boolean;
  consumedKeys: string[];
  consumedBlockKeys: string[];
  warnings: string[];
}

/** 合并同层共线且近邻/重叠的开放导轨短线段（解决分段绘制的堆垛机导轨被单段最小长度过滤的问题）。 */
function mergeCollinearRailSegments(segments: readonly Segment2D[]): Segment2D[] {
  if (segments.length <= 1) return [...segments];
  const byLayer = new Map<string, Segment2D[]>();
  for (const seg of segments) {
    const list = byLayer.get(seg.layerName) ?? [];
    list.push(seg);
    byLayer.set(seg.layerName, list);
  }

  const mergedOut: Segment2D[] = [];
  const angleTol = (4 * Math.PI) / 180;
  const latTol = 0.12;
  const gapTol = 0.35;

  for (const [layerName, layerSegs] of byLayer) {
    // 按无向角度分桶
    const dirBuckets: Array<{
      uX: number;
      uZ: number;
      angle: number;
      segs: Segment2D[];
    }> = [];
    for (const seg of layerSegs) {
      let placed = false;
      for (const bkt of dirBuckets) {
        if (undirectedAngleDiffRad(seg.angleRad, bkt.angle) <= angleTol) {
          bkt.segs.push(seg);
          placed = true;
          break;
        }
      }
      if (!placed) {
        let ux = seg.dx / seg.length;
        let uz = seg.dz / seg.length;
        if (ux < -1e-6 || (Math.abs(ux) <= 1e-6 && uz < 0)) {
          ux = -ux;
          uz = -uz;
        }
        dirBuckets.push({ uX: ux, uZ: uz, angle: Math.atan2(uz, ux), segs: [seg] });
      }
    }

    for (const bkt of dirBuckets) {
      const vx = -bkt.uZ;
      const vz = bkt.uX;
      interface ProjSeg {
        seg: Segment2D;
        v: number;
        uMin: number;
        uMax: number;
      }
      const projected: ProjSeg[] = bkt.segs.map((seg) => {
        const ua = seg.a.x * bkt.uX + seg.a.z * bkt.uZ;
        const ub = seg.b.x * bkt.uX + seg.b.z * bkt.uZ;
        const v = seg.midX * vx + seg.midZ * vz;
        return { seg, v, uMin: Math.min(ua, ub), uMax: Math.max(ua, ub) };
      });
      projected.sort((a, b) => a.v - b.v || a.uMin - b.uMin);

      const tracks: ProjSeg[][] = [];
      for (const item of projected) {
        let matchedTrack: ProjSeg[] | null = null;
        let bestV = Number.POSITIVE_INFINITY;
        for (const tr of tracks) {
          const avgV = tr.reduce((s, p) => s + p.v, 0) / tr.length;
          const dv = Math.abs(item.v - avgV);
          if (dv <= latTol && dv < bestV) {
            bestV = dv;
            matchedTrack = tr;
          }
        }
        if (matchedTrack) matchedTrack.push(item);
        else tracks.push([item]);
      }

      for (const tr of tracks) {
        tr.sort((a, b) => a.uMin - b.uMin);
        let curMin = tr[0].uMin;
        let curMax = tr[0].uMax;
        let curVSum = tr[0].v * tr[0].seg.length;
        let curLenWeight = tr[0].seg.length;
        let curCount = 1;
        let firstKey = tr[0].seg.key;

        const flush = () => {
          if (curCount === 1) {
            const single = tr.find((p) => p.seg.key === firstKey)!.seg;
            mergedOut.push(single);
            return;
          }
          const avgV = curVSum / Math.max(1e-6, curLenWeight);
          const a: CadPointXZMeters = {
            x: roundM(curMin * bkt.uX + avgV * vx),
            z: roundM(curMin * bkt.uZ + avgV * vz),
          };
          const b: CadPointXZMeters = {
            x: roundM(curMax * bkt.uX + avgV * vx),
            z: roundM(curMax * bkt.uZ + avgV * vz),
          };
          const dx = b.x - a.x;
          const dz = b.z - a.z;
          const len = Math.hypot(dx, dz);
          if (len >= 0.25) {
            mergedOut.push({
              key: `${firstKey}#merged${curCount}`,
              layerName,
              a,
              b,
              midX: (a.x + b.x) / 2,
              midZ: (a.z + b.z) / 2,
              dx,
              dz,
              length: len,
              angleRad: Math.atan2(dz, dx),
            });
          }
        };

        for (let i = 1; i < tr.length; i += 1) {
          const next = tr[i];
          if (next.uMin <= curMax + gapTol) {
            curMax = Math.max(curMax, next.uMax);
            curVSum += next.v * next.seg.length;
            curLenWeight += next.seg.length;
            curCount += 1;
          } else {
            flush();
            curMin = next.uMin;
            curMax = next.uMax;
            curVSum = next.v * next.seg.length;
            curLenWeight = next.seg.length;
            curCount = 1;
            firstKey = next.seg.key;
          }
        }
        flush();
      }
    }
  }

  return mergedOut;
}

function clusterBaysAlongAxis(
  bays: readonly BayRectCandidate[],
  axisX: number,
  axisZ: number,
  postWidthMeters: number,
): RawSingleRackRow[] {
  const depthX = -axisZ;
  const depthZ = axisX;

  interface ProjectedBay {
    bay: BayRectCandidate;
    u: number;
    v: number;
    bayAlongU: number;
    bayAlongV: number;
  }

  const projected: ProjectedBay[] = bays.map((bay) => {
    const dotUV = Math.abs(bay.uX * axisX + bay.uZ * axisZ);
    const bayAlongU = dotUV >= 0.7 ? bay.spanU : bay.spanV;
    const bayAlongV = dotUV >= 0.7 ? bay.spanV : bay.spanU;
    return {
      bay,
      u: bay.center.x * axisX + bay.center.z * axisZ,
      v: bay.center.x * depthX + bay.center.z * depthZ,
      bayAlongU,
      bayAlongV,
    };
  });

  // 按横向 v 坐标与单格进深分排，遍历已有 lanes 找最匹配行，避免异型进深插队劈断同一排
  projected.sort((a, b) => a.v - b.v || a.u - b.u);
  const lanes: Array<{ items: ProjectedBay[]; vSum: number; depthSum: number }> = [];
  for (const item of projected) {
    let bestLane: { items: ProjectedBay[]; vSum: number; depthSum: number } | null = null;
    let bestDelta = Number.POSITIVE_INFINITY;
    for (const lane of lanes) {
      const avgV = lane.vSum / lane.items.length;
      const avgD = lane.depthSum / lane.items.length;
      const dv = Math.abs(item.v - avgV);
      const dd = Math.abs(item.bayAlongV - avgD);
      if (dv <= 0.35 && dd <= 0.35 && dv < bestDelta) {
        bestDelta = dv;
        bestLane = lane;
      }
    }
    if (bestLane) {
      bestLane.items.push(item);
      bestLane.vSum += item.v;
      bestLane.depthSum += item.bayAlongV;
    } else {
      lanes.push({ items: [item], vSum: item.v, depthSum: item.bayAlongV });
    }
  }

  const rows: RawSingleRackRow[] = [];
  for (const laneWrapper of lanes) {
    const lane = laneWrapper.items;
    lane.sort((a, b) => a.u - b.u);
    // 在同一 lane 内按沿排向间隙切分为连续货架排（跨间净间隙 <= 0.48m）
    const runs: ProjectedBay[][] = [];
    for (const item of lane) {
      const curRun = runs[runs.length - 1];
      if (!curRun) {
        runs.push([item]);
        continue;
      }
      const prev = curRun[curRun.length - 1];
      const gap = item.u - prev.u - (item.bayAlongU + prev.bayAlongU) / 2;
      if (gap >= -0.25 && gap <= 0.48) {
        curRun.push(item);
      } else {
        runs.push([item]);
      }
    }

    for (const run of runs) {
      const hasCrossed = run.some((r) => r.bay.hasCrossDiagonals);
      // 至少 2 跨连续才自动归并为货架排（若只有 1 格且带有明确叉号并在货架层也可成单跨排）
      if (run.length < 2 && !(hasCrossed && run[0].bay.isRackLayer)) {
        continue;
      }
      const pitches: number[] = [];
      for (let i = 1; i < run.length; i += 1) {
        pitches.push(run[i].u - run[i - 1].u);
      }
      const avgBayLen =
        run.reduce((sum, r) => sum + r.bayAlongU, 0) / run.length;
      const avgDepth =
        run.reduce((sum, r) => sum + r.bayAlongV, 0) / run.length;
      const avgPitch =
        pitches.length > 0
          ? pitches.reduce((s, p) => s + p, 0) / pitches.length
          : avgBayLen + postWidthMeters;

      const rowWarnings: string[] = [];
      if (pitches.length >= 2) {
        const minP = Math.min(...pitches);
        const maxP = Math.max(...pitches);
        if (avgPitch > 0.1 && (maxP - minP) / avgPitch > 0.18) {
          rowWarnings.push(
            `货架排跨距存在明显波动（${minP.toFixed(2)}m ~ ${maxP.toFixed(2)}m，均值 ${avgPitch.toFixed(2)}m），落位后请人工复核跨数与柱距。`,
          );
        }
      }

      const minU = Math.min(...run.map((r) => r.u - r.bayAlongU / 2));
      const maxU = Math.max(...run.map((r) => r.u + r.bayAlongU / 2));
      const avgV = run.reduce((s, r) => s + r.v, 0) / run.length;
      const midU = (minU + maxU) / 2;

      rows.push({
        layerName: run[0].bay.layerName,
        bays: run.map((r) => r.bay),
        rowAxisX: axisX,
        rowAxisZ: axisZ,
        depthAxisX: depthX,
        depthAxisZ: depthZ,
        minU,
        maxU,
        avgV,
        center: {
          x: roundM(midU * axisX + avgV * depthX),
          z: roundM(midU * axisZ + avgV * depthZ),
        },
        totalLength: roundM(Math.max(0.5, maxU - minU)),
        avgDepth: roundM(avgDepth),
        avgBayPitch: roundM(avgPitch),
        hasCrossedEvidence: hasCrossed,
        consumedKeys: run.filter((r) => !r.bay.blockKey).map((r) => r.bay.key),
        consumedBlockKeys: run
          .map((r) => r.bay.blockKey)
          .filter((bk): bk is string => Boolean(bk)),
        warnings: rowWarnings,
      });
    }
  }

  return rows;
}

/**
 * ZENDING 立库专用 CAD 几何与拓扑识别器（对应 `zending-cad-workflow` 规范中的 `recognize.py` 核心逻辑）：
 * 1. 横梁式货架排：叉号货格方块 + 立柱帽厚度补偿 + 连续跨拼接 + 背靠背对称双货位（`doubleDeepEnabled`）；
 * 2. 双立柱堆垛机：巷道机罩/底架/块实例 + 轨道长直线段提取 `railStart`/`railEnd` 与有效行程 `railLengthMeters`；
 * 3. 同轴链条机与交接站台：配对平行导轨 + 7 顶点流向箭头（单/双向判定朝向） + 4 位数字编号 + 堆垛机交接站台拓扑判定（标记需关闭显示挡板A/B）；
 * 4. 未匹配证据项（`unresolved`）：孤立编号、未匹配块、图例说明与未归类轮廓完整保留。
 */
export function recognizeWarehouseCadLayout(
  drawing: CadDrawingAnalysis,
): WarehouseCadRecognitionReport {
  const warnings: string[] = [];
  const consumedPolylineKeys = new Set<string>();
  const consumedBlockKeys = new Set<string>();

  // 1. 收集全图 2 点直线段、小立柱帽、7 顶点流向箭头与候选货格矩形
  const allSegments: Segment2D[] = [];
  const postCapSizes: number[] = [];
  const flowArrows: FlowArrowFeature[] = [];
  const bayCandidates: BayRectCandidate[] = [];

  for (const layer of drawing.layers) {
    const role = layer.classification.role;
    const skipForEq = SKIP_EQUIPMENT_LAYER_ROLES.has(role);
    const isRackLayer = role === 'rack_storage' || RACK_LAYER_HINT.test(layer.layerName);

    layer.polylines.forEach((poly, pIdx) => {
      const pKey = makePolylineKey(layer.layerName, pIdx);

      // 开放直线段（用于叉号对角线、堆垛机导轨、链条机双轨检测）
      if (!poly.closed) {
        for (let i = 0; i < poly.points.length - 1; i += 1) {
          const a = poly.points[i];
          const b = poly.points[i + 1];
          const dx = b.x - a.x;
          const dz = b.z - a.z;
          const len = Math.hypot(dx, dz);
          if (len < 0.25) continue;
          allSegments.push({
            key: `${pKey}#seg${i}`,
            layerName: layer.layerName,
            a,
            b,
            midX: (a.x + b.x) / 2,
            midZ: (a.z + b.z) / 2,
            dx,
            dz,
            length: len,
            angleRad: Math.atan2(dz, dx),
          });
        }
        return;
      }

      // 闭合多段线：先检测 7 顶点流向箭头
      const arrow = detectFlowArrowFromPolyline(poly, layer.layerName, pKey);
      if (arrow) {
        flowArrows.push(arrow);
        consumedPolylineKeys.add(pKey);
        return;
      }

      if (skipForEq) return;

      // 检测货架立柱帽微小矩形（0.035m ~ 0.16m）
      if (
        isRackLayer &&
        poly.isRectangleLike &&
        poly.widthMeters >= 0.035 &&
        poly.widthMeters <= 0.16 &&
        poly.depthMeters >= 0.035 &&
        poly.depthMeters <= 0.16
      ) {
        postCapSizes.push((poly.widthMeters + poly.depthMeters) / 2);
        consumedPolylineKeys.add(pKey);
        return;
      }

      // 检测候选货格方块（矩形 0.55m ~ 3.5m）
      if (poly.isRectangleLike) {
        const obb = extractRectObbGeometry(poly);
        if (
          obb &&
          obb.spanU >= 0.55 &&
          obb.spanU <= 3.6 &&
          obb.spanV >= 0.55 &&
          obb.spanV <= 3.2 &&
          obb.spanU / Math.max(0.1, obb.spanV) <= 3.2
        ) {
          bayCandidates.push({
            key: pKey,
            layerName: layer.layerName,
            poly,
            center: obb.center,
            uX: obb.uX,
            uZ: obb.uZ,
            vX: obb.vX,
            vZ: obb.vZ,
            spanU: obb.spanU,
            spanV: obb.spanV,
            corners: obb.corners,
            hasCrossDiagonals: false,
            isRackLayer,
          });
        }
      }
    });
  }

  // 1b. 吸收 INSERT 块原型内预分析出的立柱帽、流向箭头、叉号货格方块（兼容块封装绘制的立库图纸）
  for (const layer of drawing.layers) {
    const role = layer.classification.role;
    const skipForEq = SKIP_EQUIPMENT_LAYER_ROLES.has(role);
    const isRackLayer = role === 'rack_storage' || RACK_LAYER_HINT.test(layer.layerName);

    layer.instances.forEach((inst, instIdx) => {
      const sem = inst.warehouseSemantic;
      if (!sem) return;
      const bKey = makeBlockKey(layer.layerName, instIdx);
      if (sem.isPostCap && isRackLayer) {
        postCapSizes.push(sem.postCapSizeMeters ?? DEFAULT_BEAM_RACK_POST_WIDTH_METERS);
        consumedBlockKeys.add(bKey);
        return;
      }
      if (sem.flowArrow) {
        flowArrows.push({
          center: sem.flowArrow.center,
          dirX: sem.flowArrow.dirX,
          dirZ: sem.flowArrow.dirZ,
          sizeMeters: sem.flowArrow.sizeMeters,
          layerName: layer.layerName,
          polyKey: bKey,
        });
        consumedBlockKeys.add(bKey);
        return;
      }
      if (sem.crossedBay && !skipForEq) {
        const cb = sem.crossedBay;
        bayCandidates.push({
          key: bKey,
          blockKey: bKey,
          layerName: layer.layerName,
          poly: null,
          center: cb.center,
          uX: cb.uX,
          uZ: cb.uZ,
          vX: cb.vX,
          vZ: cb.vZ,
          spanU: cb.spanU,
          spanV: cb.spanV,
          corners: cb.corners,
          hasCrossDiagonals: true,
          isRackLayer,
        });
      }
    });
  }

  // 实测立柱帽厚度（若无则用 ZENDING 横梁式货架实测默认值 0.052m）
  const measuredPostWidth =
    postCapSizes.length >= 2
      ? roundM(postCapSizes.reduce((s, v) => s + v, 0) / postCapSizes.length)
      : DEFAULT_BEAM_RACK_POST_WIDTH_METERS;

  // 2. 检测每个候选货格内部是否有两条交叉对角线（叉号货格）
  const diagSegments = allSegments.filter((s) => s.length >= 0.7 && s.length <= 5.2);
  const crossedSegmentKeys = new Set<string>();
  for (const cand of bayCandidates) {
    if (cand.hasCrossDiagonals) continue;
    const cross = hasCrossedDiagonalsInRect(cand.corners, diagSegments);
    if (cross.matched) {
      cand.hasCrossDiagonals = true;
      for (const dk of cross.diagonalKeys) crossedSegmentKeys.add(dk);
    }
  }

  // 仅保留带有叉号特征的货格，或明确在货架图层上的规则货格队列（>=2 个同层矩形）
  const rackLayerCounts = new Map<string, number>();
  for (const c of bayCandidates) {
    if (c.isRackLayer) {
      rackLayerCounts.set(c.layerName, (rackLayerCounts.get(c.layerName) ?? 0) + 1);
    }
  }
  const qualifiedBays = bayCandidates.filter(
    (c) => c.hasCrossDiagonals || (c.isRackLayer && (rackLayerCounts.get(c.layerName) ?? 0) >= 2),
  );

  // 按主方向角分组（支持水平 X 排、竖向 Z 排或斜交货架排）
  const rawRackRows: RawSingleRackRow[] = [];
  if (qualifiedBays.length > 0) {
    // 为每个方向簇同时测试沿 u 轴与沿 v 轴拼接，选择产生更长平均连续排数的方向
    const angleBuckets: Array<{ axisX: number; axisZ: number; bays: BayRectCandidate[] }> = [];
    for (const bay of qualifiedBays) {
      const ang = normalizeUndirectedAngle(Math.atan2(bay.uZ, bay.uX));
      let placed = false;
      for (const bkt of angleBuckets) {
        const bAng = normalizeUndirectedAngle(Math.atan2(bkt.axisZ, bkt.axisX));
        const diff = Math.min(Math.abs(ang - bAng), Math.PI - Math.abs(ang - bAng));
        const orthoDiff = Math.abs(diff - Math.PI / 2);
        if (diff <= (8 * Math.PI) / 180 || orthoDiff <= (8 * Math.PI) / 180) {
          bkt.bays.push(bay);
          placed = true;
          break;
        }
      }
      if (!placed) {
        angleBuckets.push({ axisX: bay.uX, axisZ: bay.uZ, bays: [bay] });
      }
    }

    for (const bucket of angleBuckets) {
      const rowsAlongU = clusterBaysAlongAxis(
        bucket.bays,
        bucket.axisX,
        bucket.axisZ,
        measuredPostWidth,
      );
      const rowsAlongV = clusterBaysAlongAxis(
        bucket.bays,
        -bucket.axisZ,
        bucket.axisX,
        measuredPostWidth,
      );
      const scoreRows = (rows: readonly RawSingleRackRow[]): number => {
        if (rows.length === 0) return 0;
        const totalBays = rows.reduce((s, r) => s + r.bays.length, 0);
        const avgCols = totalBays / rows.length;
        return totalBays * 10 + avgCols * 5;
      };
      const best = scoreRows(rowsAlongV) > scoreRows(rowsAlongU) ? rowsAlongV : rowsAlongU;
      rawRackRows.push(...best);
    }
  }

  // 3. 背靠背对称双货位（doubleDeepEnabled）合并判定
  const rackRows: WarehouseRackRowRecognition[] = [];
  const mergedRowIndices = new Set<number>();

  for (let i = 0; i < rawRackRows.length; i += 1) {
    if (mergedRowIndices.has(i)) continue;
    const rowA = rawRackRows[i];
    let partnerIdx = -1;
    let partnerGap = Number.POSITIVE_INFINITY;

    for (let j = i + 1; j < rawRackRows.length; j += 1) {
      if (mergedRowIndices.has(j)) continue;
      const rowB = rawRackRows[j];
      const angDiff = undirectedAngleDiffRad(
        Math.atan2(rowA.rowAxisZ, rowA.rowAxisX),
        Math.atan2(rowB.rowAxisZ, rowB.rowAxisX),
      );
      if (angDiff > (8 * Math.PI) / 180) continue;

      const depthRatio =
        Math.max(rowA.avgDepth, rowB.avgDepth) / Math.max(0.1, Math.min(rowA.avgDepth, rowB.avgDepth));
      if (depthRatio > 1.25) continue;

      const dcX = rowB.center.x - rowA.center.x;
      const dcZ = rowB.center.z - rowA.center.z;
      const lateralDist = Math.abs(dcX * rowA.depthAxisX + dcZ * rowA.depthAxisZ);
      const netGap = lateralDist - (rowA.avgDepth + rowB.avgDepth) / 2;
      if (netGap < -0.08 || netGap > 0.65) continue;

      // 真实 1D 投影区间交集重叠校验：防止把长排（如 10 跨）与局部短排（如 2 跨）错合并丢失货架
      const rowBCenterU = rowB.center.x * rowA.rowAxisX + rowB.center.z * rowA.rowAxisZ;
      const rowBMinU = rowBCenterU - rowB.totalLength / 2;
      const rowBMaxU = rowBCenterU + rowB.totalLength / 2;
      const overlap = Math.max(0, Math.min(rowA.maxU, rowBMaxU) - Math.max(rowA.minU, rowBMinU));
      const maxLen = Math.max(rowA.totalLength, rowB.totalLength);
      const minCols = Math.min(rowA.bays.length, rowB.bays.length);
      const maxCols = Math.max(rowA.bays.length, rowB.bays.length);
      if (overlap < maxLen * 0.65 || minCols < Math.ceil(maxCols * 0.65)) continue;

      if (netGap < partnerGap) {
        partnerGap = netGap;
        partnerIdx = j;
      }
    }

    const rowYaw = computeBabylonYawFromCadDirection(rowA.rowAxisX, rowA.rowAxisZ, 0);
    if (partnerIdx >= 0) {
      mergedRowIndices.add(i);
      mergedRowIndices.add(partnerIdx);
      const rowB = rawRackRows[partnerIdx];
      const rowBCenterU = rowB.center.x * rowA.rowAxisX + rowB.center.z * rowA.rowAxisZ;
      const rowBCenterV = rowB.center.x * rowA.depthAxisX + rowB.center.z * rowA.depthAxisZ;
      const mergedMinU = Math.min(rowA.minU, rowBCenterU - rowB.totalLength / 2);
      const mergedMaxU = Math.max(rowA.maxU, rowBCenterU + rowB.totalLength / 2);
      const combinedMidU = (mergedMinU + mergedMaxU) / 2;
      const combinedMidV = (rowA.avgV + rowBCenterV) / 2;
      const combinedCenter: CadPointXZMeters = {
        x: roundM(combinedMidU * rowA.rowAxisX + combinedMidV * rowA.depthAxisX),
        z: roundM(combinedMidU * rowA.rowAxisZ + combinedMidV * rowA.depthAxisZ),
      };
      const cols = Math.round((rowA.bays.length + rowB.bays.length) / 2);
      const pitch = roundM((rowA.avgBayPitch + rowB.avgBayPitch) / 2);
      const singleDepth = roundM((rowA.avgDepth + rowB.avgDepth) / 2);
      const gapMeters = roundM(Math.max(0, partnerGap));
      const totalDepth = roundM(singleDepth * 2 + gapMeters);
      const totalLen = roundM(Math.max(0.5, mergedMaxU - mergedMinU));
      const consumedKeys = [...rowA.consumedKeys, ...rowB.consumedKeys];
      const consumedBlocks = [...rowA.consumedBlockKeys, ...rowB.consumedBlockKeys];
      for (const k of consumedKeys) consumedPolylineKeys.add(k);
      for (const bk of consumedBlocks) consumedBlockKeys.add(bk);

      const nearby = findNearbyTextsObb(
        combinedCenter,
        totalLen / 2,
        totalDepth / 2,
        rowYaw,
        drawing.annotations,
        1.8,
      );
      const rowWarnings = [...rowA.warnings, ...rowB.warnings];
      if (rowA.bays.length !== rowB.bays.length) {
        rowWarnings.push(
          `背靠背双深货架排两侧跨数略有差异（${rowA.bays.length} 跨 vs ${rowB.bays.length} 跨），已取均值 ${cols} 跨，请人工复核端头。`,
        );
      }

      rackRows.push({
        id: `wh_rack_${rackRows.length + 1}`,
        officialModelName: '横梁式货架',
        layerName: rowA.layerName,
        center: combinedCenter,
        groundYMeters: drawing.groundYMeters,
        totalLengthMeters: totalLen,
        totalDepthMeters: totalDepth,
        rotationY: rowYaw,
        columnCount: cols,
        bayCenterPitchMeters: pitch,
        cellWidthMeters: roundM(Math.max(0.2, pitch - measuredPostWidth)),
        cellDepthMeters: roundM(Math.max(0.2, singleDepth - measuredPostWidth)),
        doubleDeepEnabled: true,
        deepSlotGapMeters: gapMeters,
        recognitionSource:
          rowA.hasCrossedEvidence || rowB.hasCrossedEvidence
            ? 'crossed_bay_cluster'
            : 'rack_bay_cluster',
        consumedPolylineKeys: consumedKeys,
        consumedBlockKeys: consumedBlocks,
        extractedAssetCode: extractWarehouseDeviceCode(nearby),
        nearbyAnnotations: nearby,
        warnings: rowWarnings,
      });
    } else {
      mergedRowIndices.add(i);
      for (const k of rowA.consumedKeys) consumedPolylineKeys.add(k);
      for (const bk of rowA.consumedBlockKeys) consumedBlockKeys.add(bk);
      const nearby = findNearbyTextsObb(
        rowA.center,
        rowA.totalLength / 2,
        rowA.avgDepth / 2,
        rowYaw,
        drawing.annotations,
        1.8,
      );
      rackRows.push({
        id: `wh_rack_${rackRows.length + 1}`,
        officialModelName: '横梁式货架',
        layerName: rowA.layerName,
        center: rowA.center,
        groundYMeters: drawing.groundYMeters,
        totalLengthMeters: rowA.totalLength,
        totalDepthMeters: rowA.avgDepth,
        rotationY: rowYaw,
        columnCount: rowA.bays.length,
        bayCenterPitchMeters: rowA.avgBayPitch,
        cellWidthMeters: roundM(Math.max(0.2, rowA.avgBayPitch - measuredPostWidth)),
        cellDepthMeters: roundM(Math.max(0.2, rowA.avgDepth - measuredPostWidth)),
        doubleDeepEnabled: false,
        deepSlotGapMeters: 0,
        recognitionSource: rowA.hasCrossedEvidence ? 'crossed_bay_cluster' : 'rack_bay_cluster',
        consumedPolylineKeys: [...rowA.consumedKeys],
        consumedBlockKeys: [...rowA.consumedBlockKeys],
        extractedAssetCode: extractWarehouseDeviceCode(nearby),
        nearbyAnnotations: nearby,
        warnings: [...rowA.warnings],
      });
    }
  }

  for (const r of rackRows) {
    for (const w of r.warnings) {
      if (!warnings.includes(w)) warnings.push(w);
    }
  }

  // 4. 双立柱堆垛机与巷道导轨识别（先合并同层共线短导轨线段，兼容分段绘制的堆垛机轨道）
  const stackers: WarehouseStackerRecognition[] = [];
  const eligibleRailBaseSegments = allSegments.filter(
    (seg) =>
      !crossedSegmentKeys.has(seg.key) &&
      seg.length >= 0.8 &&
      (seg.layerName === '0' ||
        STACKER_RAIL_LAYER_HINT.test(seg.layerName) ||
        !SKIP_EQUIPMENT_LAYER_ROLES.has(
          drawing.layers.find((l) => l.layerName === seg.layerName)?.classification.role ??
            'unclassified',
        )),
  );
  const longRailSegments = mergeCollinearRailSegments(eligibleRailBaseSegments).filter(
    (seg) => seg.length >= 4.5,
  );

  // 4a. 优先扫描显式堆垛机块实例或机罩轮廓，并吸附同巷道长导轨提取 railStart/railEnd
  for (const layer of drawing.layers) {
    if (SKIP_EQUIPMENT_LAYER_ROLES.has(layer.classification.role)) continue;
    layer.instances.forEach((inst, instIdx) => {
      const labelHay = `${inst.blockName ?? ''} ${layer.layerName}`;
      if (!STACKER_EQUIPMENT_HINT.test(labelHay)) return;
      const major = Math.max(0.5, inst.widthMeters, inst.depthMeters);
      const minor = Math.max(0.5, Math.min(inst.widthMeters, inst.depthMeters));
      const swapped = inst.depthMeters > inst.widthMeters;
      const rotY = normalizeAngleRad(swapped ? inst.rotationY - Math.PI / 2 : inst.rotationY);
      const axisX = Math.cos(rotY);
      const axisZ = -Math.sin(rotY);

      // 寻找穿过或紧邻该堆垛机中心的同向长导轨线段
      let matchedRail: Segment2D | null = null;
      for (const seg of longRailSegments) {
        if (undirectedAngleDiffRad(seg.angleRad, Math.atan2(axisZ, axisX)) > (8 * Math.PI) / 180) {
          continue;
        }
        const ux = seg.dx / seg.length;
        const uz = seg.dz / seg.length;
        const vx = -uz;
        const vz = ux;
        const dx = inst.centerX - seg.a.x;
        const dz = inst.centerZ - seg.a.z;
        const projU = dx * ux + dz * uz;
        const projV = Math.abs(dx * vx + dz * vz);
        if (projV <= 1.2 && projU >= -2.5 && projU <= seg.length + 2.5) {
          if (!matchedRail || seg.length > matchedRail.length) {
            matchedRail = seg;
          }
        }
      }

      const bKey = makeBlockKey(layer.layerName, instIdx);
      consumedBlockKeys.add(bKey);
      const railStart: CadPointXZMeters = matchedRail
        ? { x: roundM(matchedRail.a.x), z: roundM(matchedRail.a.z) }
        : {
            x: roundM(inst.centerX - (major / 2) * axisX),
            z: roundM(inst.centerZ - (major / 2) * axisZ),
          };
      const railEnd: CadPointXZMeters = matchedRail
        ? { x: roundM(matchedRail.b.x), z: roundM(matchedRail.b.z) }
        : {
            x: roundM(inst.centerX + (major / 2) * axisX),
            z: roundM(inst.centerZ + (major / 2) * axisZ),
          };
      const railLength = roundM(Math.hypot(railEnd.x - railStart.x, railEnd.z - railStart.z));
      const center: CadPointXZMeters = {
        x: roundM((railStart.x + railEnd.x) / 2),
        z: roundM((railStart.z + railEnd.z) / 2),
      };
      const finalYaw = matchedRail
        ? computeBabylonYawFromCadDirection(railEnd.x - railStart.x, railEnd.z - railStart.z, 0)
        : rotY;
      const nearby = findNearbyTextsObb(
        center,
        railLength / 2,
        Math.max(1.2, minor),
        finalYaw,
        drawing.annotations,
        2.0,
      );

      stackers.push({
        id: `wh_srm_${stackers.length + 1}`,
        officialModelName: '双立柱堆垛机',
        layerName: layer.layerName,
        blockName: inst.blockName ?? null,
        center,
        groundYMeters: drawing.groundYMeters,
        railStart,
        railEnd,
        railLengthMeters: railLength,
        widthMeters: roundM(minor),
        rotationY: finalYaw,
        adjacentRackRowIds: [],
        extractedAssetCode: extractWarehouseDeviceCode(nearby),
        nearbyAnnotations: nearby,
        recognitionSource: 'block_with_rail',
        consumedPolylineKeys: [],
        consumedBlockKeys: [bKey],
      });
    });
  }

  // 4b. 在平行货架排之间的标准巷道（净宽 1.1m ~ 3.8m）内自动查找导轨/机罩识别双立柱堆垛机
  const usedAislePairs = new Set<string>();
  for (let i = 0; i < rackRows.length; i += 1) {
    for (let j = i + 1; j < rackRows.length; j += 1) {
      const rA = rackRows[i];
      const rB = rackRows[j];
      const axisAx = Math.cos(rA.rotationY);
      const axisAz = -Math.sin(rA.rotationY);
      const axisBx = Math.cos(rB.rotationY);
      const axisBz = -Math.sin(rB.rotationY);
      if (
        undirectedAngleDiffRad(Math.atan2(axisAz, axisAx), Math.atan2(axisBz, axisBx)) >
        (8 * Math.PI) / 180
      ) {
        continue;
      }

      const depthAx = -axisAz;
      const depthAz = axisAx;
      const dcX = rB.center.x - rA.center.x;
      const dcZ = rB.center.z - rA.center.z;
      const centerLateral = Math.abs(dcX * depthAx + dcZ * depthAz);
      const aisleClearWidth = centerLateral - (rA.totalDepthMeters + rB.totalDepthMeters) / 2;
      if (aisleClearWidth < 1.1 || aisleClearWidth > 3.8) continue;

      const uA = rA.center.x * axisAx + rA.center.z * axisAz;
      const uB = rB.center.x * axisAx + rB.center.z * axisAz;
      const ovMinU = Math.max(uA - rA.totalLengthMeters / 2, uB - rB.totalLengthMeters / 2);
      const ovMaxU = Math.min(uA + rA.totalLengthMeters / 2, uB + rB.totalLengthMeters / 2);
      const overlap = Math.max(0, ovMaxU - ovMinU);
      const minLen = Math.min(rA.totalLengthMeters, rB.totalLengthMeters);
      if (overlap < minLen * 0.5) continue;

      const vA = rA.center.x * depthAx + rA.center.z * depthAz;
      const vB = rB.center.x * depthAx + rB.center.z * depthAz;
      const aisleMidU = (ovMinU + ovMaxU) / 2;
      const aisleMidV = (vA + vB) / 2;
      const aisleCenter: CadPointXZMeters = {
        x: roundM(aisleMidU * axisAx + aisleMidV * depthAx),
        z: roundM(aisleMidU * axisAz + aisleMidV * depthAz),
      };
      const aisleLength = Math.max(overlap, Math.min(rA.totalLengthMeters, rB.totalLengthMeters));
      const pairKey = `${rA.id}::${rB.id}`;
      if (usedAislePairs.has(pairKey)) continue;

      // 若该巷道内已被显式块识别出堆垛机，则只补全相邻货架关联，不重复创建
      const existingInAisle = stackers.find((s) => {
        const dx = s.center.x - aisleCenter.x;
        const dz = s.center.z - aisleCenter.z;
        const lat = Math.abs(dx * depthAx + dz * depthAz);
        const lon = Math.abs(dx * axisAx + dz * axisAz);
        return lat <= aisleClearWidth * 0.65 && lon <= aisleLength * 0.65;
      });
      if (existingInAisle) {
        if (!existingInAisle.adjacentRackRowIds.includes(rA.id)) {
          existingInAisle.adjacentRackRowIds.push(rA.id);
        }
        if (!existingInAisle.adjacentRackRowIds.includes(rB.id)) {
          existingInAisle.adjacentRackRowIds.push(rB.id);
        }
        usedAislePairs.add(pairKey);
        continue;
      }

      // 在巷道中心带内查找长导轨线段（优先 0 层或导轨层长直线段）
      let bestRail: Segment2D | null = null;
      for (const seg of longRailSegments) {
        if (undirectedAngleDiffRad(seg.angleRad, Math.atan2(axisAz, axisAx)) > (8 * Math.PI) / 180) {
          continue;
        }
        const dx = seg.midX - aisleCenter.x;
        const dz = seg.midZ - aisleCenter.z;
        const lat = Math.abs(dx * depthAx + dz * depthAz);
        const lon = Math.abs(dx * axisAx + dz * axisAz);
        if (lat <= aisleClearWidth * 0.45 && lon <= aisleLength * 0.65) {
          if (!bestRail || seg.length > bestRail.length) {
            bestRail = seg;
          }
        }
      }

      // 查找巷道内的堆垛机机罩/底架闭合轮廓
      const chassisKeys: string[] = [];
      let chassisLayer = bestRail?.layerName ?? '0';
      for (const layer of drawing.layers) {
        if (SKIP_EQUIPMENT_LAYER_ROLES.has(layer.classification.role)) continue;
        layer.polylines.forEach((poly, pIdx) => {
          const pKey = makePolylineKey(layer.layerName, pIdx);
          if (consumedPolylineKeys.has(pKey) || !poly.closed) return;
          const dx = poly.centerX - aisleCenter.x;
          const dz = poly.centerZ - aisleCenter.z;
          const lat = Math.abs(dx * depthAx + dz * depthAz);
          const lon = Math.abs(dx * axisAx + dz * axisAz);
          const maxD = Math.max(poly.widthMeters, poly.depthMeters);
          const minD = Math.min(poly.widthMeters, poly.depthMeters);
          if (
            lat <= aisleClearWidth * 0.45 &&
            lon <= aisleLength * 0.6 + 2.5 &&
            maxD >= 0.8 &&
            maxD <= 8.0 &&
            minD >= 0.45 &&
            minD <= aisleClearWidth * 0.98
          ) {
            chassisKeys.push(pKey);
            chassisLayer = layer.layerName;
          }
        });
      }

      if (!bestRail && chassisKeys.length === 0) continue;

      usedAislePairs.add(pairKey);
      for (const ck of chassisKeys) consumedPolylineKeys.add(ck);

      const railStart: CadPointXZMeters = bestRail
        ? { x: roundM(bestRail.a.x), z: roundM(bestRail.a.z) }
        : {
            x: roundM(aisleCenter.x - (aisleLength / 2) * axisAx),
            z: roundM(aisleCenter.z - (aisleLength / 2) * axisAz),
          };
      const railEnd: CadPointXZMeters = bestRail
        ? { x: roundM(bestRail.b.x), z: roundM(bestRail.b.z) }
        : {
            x: roundM(aisleCenter.x + (aisleLength / 2) * axisAx),
            z: roundM(aisleCenter.z + (aisleLength / 2) * axisAz),
          };
      const railLen = roundM(Math.hypot(railEnd.x - railStart.x, railEnd.z - railStart.z));
      const railMid: CadPointXZMeters = {
        x: roundM((railStart.x + railEnd.x) / 2),
        z: roundM((railStart.z + railEnd.z) / 2),
      };
      const yaw = computeBabylonYawFromCadDirection(
        railEnd.x - railStart.x,
        railEnd.z - railStart.z,
        0,
      );
      const nearby = findNearbyTextsObb(
        railMid,
        railLen / 2,
        aisleClearWidth / 2,
        yaw,
        drawing.annotations,
        1.8,
      );

      stackers.push({
        id: `wh_srm_${stackers.length + 1}`,
        officialModelName: '双立柱堆垛机',
        layerName: chassisLayer,
        blockName: null,
        center: railMid,
        groundYMeters: drawing.groundYMeters,
        railStart,
        railEnd,
        railLengthMeters: railLen,
        widthMeters: roundM(Math.min(1.6, aisleClearWidth * 0.72)),
        rotationY: yaw,
        adjacentRackRowIds: [rA.id, rB.id],
        extractedAssetCode: extractWarehouseDeviceCode(nearby),
        nearbyAnnotations: nearby,
        recognitionSource:
          chassisKeys.length > 0 ? 'aisle_chassis_and_rail' : 'rail_between_racks',
        consumedPolylineKeys: chassisKeys,
        consumedBlockKeys: [],
      });
    }
  }

  // 5. 同轴链条机识别（配对平行导轨线段 + 7 顶点流向箭头 + 4 位数字编号 + 堆垛机交接站台判定）
  const chainConveyors: WarehouseChainConveyorRecognition[] = [];
  const usedRailSegIndices = new Set<number>();

  // 候选链条机单轨线段：长度 0.8m ~ 6.0m，非已消费叉号对角线，非建筑墙层
  const chainRailCandidates = allSegments.filter((seg) => {
    if (crossedSegmentKeys.has(seg.key)) return false;
    if (seg.length < 0.8 || seg.length > 6.2) return false;
    const layerRole =
      drawing.layers.find((l) => l.layerName === seg.layerName)?.classification.role ??
      'unclassified';
    if (SKIP_EQUIPMENT_LAYER_ROLES.has(layerRole)) return false;
    return true;
  });

  const classifyHandoffRelation = (
    center: CadPointXZMeters,
    nearby: readonly string[],
  ): { isHandoff: boolean; stackerId: string | null; reason: string | null } => {
    for (const srm of stackers) {
      const rx = srm.railEnd.x - srm.railStart.x;
      const rz = srm.railEnd.z - srm.railStart.z;
      const rLen = Math.hypot(rx, rz);
      if (rLen < 0.5) continue;
      const ux = rx / rLen;
      const uz = rz / rLen;
      const vx = -uz;
      const vz = ux;

      const dx = center.x - srm.railStart.x;
      const dz = center.z - srm.railStart.z;
      const u = dx * ux + dz * uz;
      const v = Math.abs(dx * vx + dz * vz);

      // 端头接驳区：沿轨端头延伸 [-1.6m, +5.5m]，横向距巷道中心 <= 2.6m
      const distPastStart = -u;
      const distPastEnd = u - rLen;
      const srmLabel = srm.extractedAssetCode || srm.id;
      if (v <= 2.6 && distPastStart >= -1.6 && distPastStart <= 5.5) {
        return {
          isHandoff: true,
          stackerId: srm.id,
          reason: `紧邻堆垛机「${srmLabel}」轨道起点端（纵距 ${Math.max(0, distPastStart).toFixed(2)}m、横偏 ${v.toFixed(2)}m），判定为上下架交接站台`,
        };
      }
      if (v <= 2.6 && distPastEnd >= -1.6 && distPastEnd <= 5.5) {
        return {
          isHandoff: true,
          stackerId: srm.id,
          reason: `紧邻堆垛机「${srmLabel}」轨道末端（纵距 ${Math.max(0, distPastEnd).toFixed(2)}m、横偏 ${v.toFixed(2)}m），判定为上下架交接站台`,
        };
      }
      // 侧向端头紧邻接驳（且带文字提示）
      if (
        nearby.some((t) => HANDOFF_TEXT_HINT.test(t)) &&
        v <= 4.5 &&
        u >= -6.0 &&
        u <= rLen + 6.0
      ) {
        return {
          isHandoff: true,
          stackerId: srm.id,
          reason: `邻近标注含交接站台语义且靠近堆垛机「${srmLabel}」巷道（横距 ${v.toFixed(2)}m），判定为上下架交接站台`,
        };
      }
    }
    return { isHandoff: false, stackerId: null, reason: null };
  };

  const resolveFlowArrowsForUnit = (
    center: CadPointXZMeters,
    lengthMeters: number,
    widthMeters: number,
    defaultYaw: number,
  ): { flowDirection: WarehouseFlowDirection; resolvedYaw: number } => {
    const ux = Math.cos(defaultYaw);
    const uz = -Math.sin(defaultYaw);
    const vx = -uz;
    const vz = ux;
    const parallelCosMin = Math.cos((25 * Math.PI) / 180);

    // 仅采信方向与链条机导轨轴基本平行（夹角 <= 25°）的箭头，杜绝垂直交叉输送线箭头把链条机转偏 90°
    const aligned = flowArrows
      .filter((a) => Math.abs(a.dirX * ux + a.dirZ * uz) >= parallelCosMin)
      .map((a) => {
        const dx = a.center.x - center.x;
        const dz = a.center.z - center.z;
        const du = Math.abs(dx * ux + dz * uz);
        const dv = Math.abs(dx * vx + dz * vz);
        const overU = Math.max(0, du - lengthMeters / 2);
        const overV = Math.max(0, dv - widthMeters / 2);
        return {
          arrow: a,
          inBody: overU <= 0.25 && overV <= 0.25,
          inNear: overU <= 0.75 && overV <= 0.75,
          edgeDist: Math.hypot(overU, overV),
        };
      });

    // 优先采用落在链条机本体内的箭头，彻底防止紧密排布的相邻单向链条机互相吞吃对方箭头误判双向
    const bodyHits = aligned.filter((x) => x.inBody).map((x) => x.arrow);
    let hits = bodyHits;
    if (hits.length === 0) {
      const near = aligned.filter((x) => x.inNear).sort((a, b) => a.edgeDist - b.edgeDist);
      if (near.length > 0) {
        const minDist = near[0].edgeDist;
        hits = near.filter((x) => x.edgeDist <= minDist + 0.15).map((x) => x.arrow);
      }
    }

    if (hits.length === 0) {
      return { flowDirection: 'unknown', resolvedYaw: defaultYaw };
    }
    if (hits.length === 1) {
      return {
        flowDirection: 'unidirectional',
        resolvedYaw: computeBabylonYawFromCadDirection(hits[0].dirX, hits[0].dirZ, 0),
      };
    }
    const base = hits[0];
    const hasOpposite = hits.some((h) => h.dirX * base.dirX + h.dirZ * base.dirZ <= -0.7);
    if (hasOpposite) {
      return { flowDirection: 'bidirectional', resolvedYaw: defaultYaw };
    }
    return {
      flowDirection: 'unidirectional',
      resolvedYaw: computeBabylonYawFromCadDirection(base.dirX, base.dirZ, 0),
    };
  };

  const isPointInsideAnyRackObb = (pt: CadPointXZMeters): boolean =>
    rackRows.some((r) => {
      const rux = Math.cos(r.rotationY);
      const ruz = -Math.sin(r.rotationY);
      const rvx = -ruz;
      const rvz = rux;
      const dx = pt.x - r.center.x;
      const dz = pt.z - r.center.z;
      return (
        Math.abs(dx * rux + dz * ruz) <= r.totalLengthMeters / 2 + 0.08 &&
        Math.abs(dx * rvx + dz * rvz) <= r.totalDepthMeters / 2 + 0.08
      );
    });

  // 5a. 成对平行导轨线段配对为链条机
  for (let i = 0; i < chainRailCandidates.length; i += 1) {
    if (usedRailSegIndices.has(i)) continue;
    const segA = chainRailCandidates[i];
    let bestJ = -1;
    let bestGauge = Number.POSITIVE_INFINITY;

    const uAx = segA.dx / segA.length;
    const uAz = segA.dz / segA.length;
    const vAx = -uAz;
    const vAz = uAx;

    for (let j = i + 1; j < chainRailCandidates.length; j += 1) {
      if (usedRailSegIndices.has(j)) continue;
      const segB = chainRailCandidates[j];
      if (segB.layerName !== segA.layerName) continue;
      if (Math.abs(segA.length - segB.length) > 0.25) continue;
      if (undirectedAngleDiffRad(segA.angleRad, segB.angleRad) > (6 * Math.PI) / 180) continue;

      const dMidX = segB.midX - segA.midX;
      const dMidZ = segB.midZ - segA.midZ;
      const lonOffset = Math.abs(dMidX * uAx + dMidZ * uAz);
      const gauge = Math.abs(dMidX * vAx + dMidZ * vAz);
      if (lonOffset > 0.35) continue;
      if (gauge < 0.55 || gauge > 1.85) continue;

      if (gauge < bestGauge) {
        bestGauge = gauge;
        bestJ = j;
      }
    }

    if (bestJ < 0) continue;
    const segB = chainRailCandidates[bestJ];
    const center: CadPointXZMeters = {
      x: roundM((segA.midX + segB.midX) / 2),
      z: roundM((segA.midZ + segB.midZ) / 2),
    };
    const lengthMeters = roundM((segA.length + segB.length) / 2);
    const widthMeters = roundM(bestGauge);
    const defaultYaw = computeBabylonYawFromCadDirection(uAx, uAz, 0);

    // 使用货架排精确 OBB 判断避免误判货架内部纵梁，又不误杀紧邻货架外侧的链条机
    if (isPointInsideAnyRackObb(center)) continue;

    // 只有位于输送层、或附近有流向箭头、或附近有 4 位数字编号/站台标注、或位于堆垛机交接区才确认为链条机
    const nearby = findNearbyTextsObb(
      center,
      lengthMeters / 2,
      widthMeters / 2,
      defaultYaw,
      drawing.annotations,
      1.6,
    );
    const flow = resolveFlowArrowsForUnit(center, lengthMeters, widthMeters, defaultYaw);
    const code = extractWarehouseDeviceCode(nearby);
    const handoff = classifyHandoffRelation(center, nearby);
    const isConveyorLayer =
      CONVEYOR_HINT.test(segA.layerName) ||
      drawing.layers.find((l) => l.layerName === segA.layerName)?.classification.role ===
        'conveyor_path';

    if (!isConveyorLayer && flow.flowDirection === 'unknown' && !code && !handoff.isHandoff) {
      continue;
    }

    usedRailSegIndices.add(i);
    usedRailSegIndices.add(bestJ);
    consumedPolylineKeys.add(segA.key.split('#')[0]);
    consumedPolylineKeys.add(segB.key.split('#')[0]);

    // 吸收同位置可能存在的第三条中间链条导轨
    for (let k = 0; k < chainRailCandidates.length; k += 1) {
      if (usedRailSegIndices.has(k)) continue;
      const segC = chainRailCandidates[k];
      if (segC.layerName !== segA.layerName) continue;
      if (Math.abs(segC.length - lengthMeters) > 0.3) continue;
      if (undirectedAngleDiffRad(segC.angleRad, segA.angleRad) > (6 * Math.PI) / 180) continue;
      const dx = segC.midX - center.x;
      const dz = segC.midZ - center.z;
      if (Math.abs(dx * uAx + dz * uAz) <= 0.35 && Math.abs(dx * vAx + dz * vAz) <= widthMeters * 0.55) {
        usedRailSegIndices.add(k);
        consumedPolylineKeys.add(segC.key.split('#')[0]);
      }
    }

    chainConveyors.push({
      id: `wh_chain_${chainConveyors.length + 1}`,
      officialModelName: '链条机_链条',
      layerName: segA.layerName,
      blockName: null,
      center,
      groundYMeters: drawing.groundYMeters,
      lengthMeters,
      widthMeters,
      rotationY: flow.resolvedYaw,
      flowDirection: flow.flowDirection,
      isStackerHandoffStation: handoff.isHandoff,
      requiresBaffleDisable: handoff.isHandoff,
      handoffStackerId: handoff.stackerId,
      handoffReason: handoff.reason,
      extractedAssetCode: code,
      nearbyAnnotations: nearby,
      recognitionSource: 'paired_rails_and_arrow',
      consumedPolylineKeys: [segA.key.split('#')[0], segB.key.split('#')[0]],
      consumedBlockKeys: [],
    });
  }

  // 5a2. 块原型内直接包含配对平行双轨的链条机（如链条机以未展开 INSERT 块插入）
  for (const layer of drawing.layers) {
    if (SKIP_EQUIPMENT_LAYER_ROLES.has(layer.classification.role)) continue;
    const isConvLayer =
      layer.classification.role === 'conveyor_path' || CONVEYOR_HINT.test(layer.layerName);
    layer.instances.forEach((inst, instIdx) => {
      const bKey = makeBlockKey(layer.layerName, instIdx);
      if (consumedBlockKeys.has(bKey)) return;
      const pr = inst.warehouseSemantic?.pairedRails;
      if (!pr) return;
      if (isPointInsideAnyRackObb(pr.center)) return;
      if (
        chainConveyors.some(
          (c) => Math.hypot(c.center.x - pr.center.x, c.center.z - pr.center.z) < 0.55,
        )
      ) {
        return;
      }
      const defaultYaw = computeBabylonYawFromCadDirection(pr.axisX, pr.axisZ, 0);
      const nearby = findNearbyTextsObb(
        pr.center,
        pr.lengthMeters / 2,
        pr.widthMeters / 2,
        defaultYaw,
        drawing.annotations,
        1.6,
      );
      const extFlow = resolveFlowArrowsForUnit(
        pr.center,
        pr.lengthMeters,
        pr.widthMeters,
        defaultYaw,
      );
      const flowDirection: WarehouseFlowDirection =
        pr.flowDirection && pr.flowDirection !== 'unknown'
          ? pr.flowDirection
          : extFlow.flowDirection;
      const resolvedYaw =
        pr.flowDirection === 'unidirectional' &&
        pr.flowDirX !== undefined &&
        pr.flowDirZ !== undefined
          ? computeBabylonYawFromCadDirection(pr.flowDirX, pr.flowDirZ, 0)
          : extFlow.resolvedYaw;
      const code = extractWarehouseDeviceCode(nearby);
      const handoff = classifyHandoffRelation(pr.center, nearby);
      if (
        !isConvLayer &&
        !CONVEYOR_HINT.test(inst.blockName ?? '') &&
        flowDirection === 'unknown' &&
        !code &&
        !handoff.isHandoff
      ) {
        return;
      }
      consumedBlockKeys.add(bKey);
      chainConveyors.push({
        id: `wh_chain_${chainConveyors.length + 1}`,
        officialModelName: '链条机_链条',
        layerName: layer.layerName,
        blockName: inst.blockName ?? null,
        center: pr.center,
        groundYMeters: drawing.groundYMeters,
        lengthMeters: pr.lengthMeters,
        widthMeters: pr.widthMeters,
        rotationY: resolvedYaw,
        flowDirection,
        isStackerHandoffStation: handoff.isHandoff,
        requiresBaffleDisable: handoff.isHandoff,
        handoffStackerId: handoff.stackerId,
        handoffReason: handoff.reason,
        extractedAssetCode: code,
        nearbyAnnotations: nearby,
        recognitionSource: 'paired_rails_and_arrow',
        consumedPolylineKeys: [],
        consumedBlockKeys: [bKey],
      });
    });
  }

  // 5b. 对显式链条机/输送机块或未消费的输送层闭合轮廓，也补充流向箭头与堆垛机交接站台判定
  for (const layer of drawing.layers) {
    if (SKIP_EQUIPMENT_LAYER_ROLES.has(layer.classification.role)) continue;
    const isConvLayer =
      layer.classification.role === 'conveyor_path' || CONVEYOR_HINT.test(layer.layerName);

    layer.instances.forEach((inst, instIdx) => {
      const bKey = makeBlockKey(layer.layerName, instIdx);
      if (consumedBlockKeys.has(bKey)) return;
      if (!isConvLayer && !CONVEYOR_HINT.test(inst.blockName ?? '')) return;
      const center: CadPointXZMeters = { x: inst.centerX, z: inst.centerZ };
      if (chainConveyors.some((c) => Math.hypot(c.center.x - center.x, c.center.z - center.z) < 0.6)) {
        return;
      }
      const major = roundM(Math.max(0.5, inst.widthMeters, inst.depthMeters));
      const minor = roundM(Math.max(0.4, Math.min(inst.widthMeters, inst.depthMeters)));
      const swapped = inst.depthMeters > inst.widthMeters;
      const defaultYaw = normalizeAngleRad(swapped ? inst.rotationY - Math.PI / 2 : inst.rotationY);
      const nearby = findNearbyTextsObb(center, major / 2, minor / 2, defaultYaw, drawing.annotations, 1.6);
      const flow = resolveFlowArrowsForUnit(center, major, minor, defaultYaw);
      const handoff = classifyHandoffRelation(center, nearby);
      consumedBlockKeys.add(bKey);
      chainConveyors.push({
        id: `wh_chain_${chainConveyors.length + 1}`,
        officialModelName: '链条机_链条',
        layerName: layer.layerName,
        blockName: inst.blockName ?? null,
        center,
        groundYMeters: drawing.groundYMeters,
        lengthMeters: major,
        widthMeters: minor,
        rotationY: flow.resolvedYaw,
        flowDirection: flow.flowDirection,
        isStackerHandoffStation: handoff.isHandoff,
        requiresBaffleDisable: handoff.isHandoff,
        handoffStackerId: handoff.stackerId,
        handoffReason: handoff.reason,
        extractedAssetCode: extractWarehouseDeviceCode(nearby),
        nearbyAnnotations: nearby,
        recognitionSource: 'conveyor_footprint_or_block',
        consumedPolylineKeys: [],
        consumedBlockKeys: [bKey],
      });
    });

    if (isConvLayer) {
      layer.polylines.forEach((poly, pIdx) => {
        const pKey = makePolylineKey(layer.layerName, pIdx);
        if (consumedPolylineKeys.has(pKey) || !poly.closed || !poly.isRectangleLike) return;
        const obb = extractRectObbGeometry(poly);
        if (!obb || obb.spanU < 0.7 || obb.spanU > 8.0 || obb.spanV < 0.45 || obb.spanV > 3.0) {
          return;
        }
        if (
          chainConveyors.some(
            (c) => Math.hypot(c.center.x - obb.center.x, c.center.z - obb.center.z) < 0.6,
          )
        ) {
          return;
        }
        const defaultYaw = computeBabylonYawFromCadDirection(obb.uX, obb.uZ, 0);
        const nearby = findNearbyTextsObb(
          obb.center,
          obb.spanU / 2,
          obb.spanV / 2,
          defaultYaw,
          drawing.annotations,
          1.6,
        );
        const flow = resolveFlowArrowsForUnit(obb.center, obb.spanU, obb.spanV, defaultYaw);
        const handoff = classifyHandoffRelation(obb.center, nearby);
        consumedPolylineKeys.add(pKey);
        chainConveyors.push({
          id: `wh_chain_${chainConveyors.length + 1}`,
          officialModelName: '链条机_链条',
          layerName: layer.layerName,
          blockName: null,
          center: obb.center,
          groundYMeters: drawing.groundYMeters,
          lengthMeters: obb.spanU,
          widthMeters: obb.spanV,
          rotationY: flow.resolvedYaw,
          flowDirection: flow.flowDirection,
          isStackerHandoffStation: handoff.isHandoff,
          requiresBaffleDisable: handoff.isHandoff,
          handoffStackerId: handoff.stackerId,
          handoffReason: handoff.reason,
          extractedAssetCode: extractWarehouseDeviceCode(nearby),
          nearbyAnnotations: nearby,
          recognitionSource: 'conveyor_footprint_or_block',
          consumedPolylineKeys: [pKey],
          consumedBlockKeys: [],
        });
      });
    }
  }

  // 6. 汇总未匹配证据项（unresolved）：图例、孤立设备编号、未匹配块与未归类轮廓
  const unresolved: CadUnresolvedEvidenceItem[] = [];
  const claimedCodes = new Set<string>();
  for (const r of rackRows) {
    if (r.extractedAssetCode) claimedCodes.add(r.extractedAssetCode.toUpperCase());
  }
  for (const s of stackers) {
    if (s.extractedAssetCode) claimedCodes.add(s.extractedAssetCode.toUpperCase());
  }
  for (const c of chainConveyors) {
    if (c.extractedAssetCode) claimedCodes.add(c.extractedAssetCode.toUpperCase());
  }

  // 6a. 图例/说明文字与孤立设备编号
  const seenOrphanCodes = new Set<string>();
  const seenLegendLabels = new Set<string>();
  for (const ann of drawing.annotations) {
    const clean = ann.text.replace(/\s+/gu, ' ').trim();
    if (!clean) continue;
    if (LEGEND_TEXT_HINT.test(clean)) {
      const key = clean.slice(0, 24);
      if (!seenLegendLabels.has(key) && unresolved.length < 60) {
        seenLegendLabels.add(key);
        unresolved.push({
          kind: 'legend_or_note',
          label: clean.slice(0, 32),
          detail: `位于图层「${ann.layerName}」的图纸图例/设计说明文字，仅作为核对证据不直接生成 3D 设备。`,
          layerName: ann.layerName,
          positionMeters: { x: roundM(ann.x), z: roundM(ann.z) },
        });
      }
      continue;
    }

    const code = extractWarehouseDeviceCode([clean]);
    if (code && !claimedCodes.has(code.toUpperCase()) && !seenOrphanCodes.has(code.toUpperCase())) {
      // 若标注刚好靠近某个未被立库三大件消费的块实例，则可能属于普通设备（如提升机/RGV/工作站），检查是否真正孤立
      const nearOtherBlock = drawing.layers.some(
        (l) =>
          !SKIP_EQUIPMENT_LAYER_ROLES.has(l.classification.role) &&
          l.instances.some(
            (inst, idx) =>
              !consumedBlockKeys.has(makeBlockKey(l.layerName, idx)) &&
              Math.hypot(inst.centerX - ann.x, inst.centerZ - ann.z) <=
                Math.max(inst.widthMeters, inst.depthMeters) / 2 + 1.5,
          ),
      );
      if (!nearOtherBlock && unresolved.length < 60) {
        seenOrphanCodes.add(code.toUpperCase());
        unresolved.push({
          kind: 'orphan_device_code',
          label: `孤立编号 ${code}`,
          detail: `图纸文字「${clean}」（图层 ${ann.layerName}）未关联到已识别设备轮廓，请人工核对是否为缺段、一体机或未展开块。`,
          layerName: ann.layerName,
          positionMeters: { x: roundM(ann.x), z: roundM(ann.z) },
        });
      }
    }
  }

  // 6b. 未匹配到已知设备类别的 INSERT 块
  const unmatchedBlocks = new Map<
    string,
    { blockName: string; layerName: string; count: number; samplePos: CadPointXZMeters }
  >();
  for (const layer of drawing.layers) {
    if (SKIP_EQUIPMENT_LAYER_ROLES.has(layer.classification.role)) continue;
    layer.instances.forEach((inst, instIdx) => {
      if (consumedBlockKeys.has(makeBlockKey(layer.layerName, instIdx))) return;
      const bName = inst.blockName?.trim();
      if (!bName) return;
      const knownPattern =
        /rack|shelf|srm|stacker|conv|chain|roller|lift|rgv|agv|robot|pallet|货架|堆垛|输送|链条|滚筒|提升|穿梭|机械臂|工作站/iu;
      if (knownPattern.test(bName) || knownPattern.test(layer.layerName)) return;
      const key = `${bName.toLowerCase()}::${layer.layerName.toLowerCase()}`;
      const existing = unmatchedBlocks.get(key);
      if (existing) {
        existing.count += 1;
      } else {
        unmatchedBlocks.set(key, {
          blockName: bName,
          layerName: layer.layerName,
          count: 1,
          samplePos: { x: roundM(inst.centerX), z: roundM(inst.centerZ) },
        });
      }
    });
  }
  for (const ub of unmatchedBlocks.values()) {
    if (unresolved.length >= 60) break;
    unresolved.push({
      kind: 'unmatched_block',
      label: `未匹配块 ${ub.blockName}`,
      detail: `图层「${ub.layerName}」含 ${ub.count} 处未匹配块实例「${ub.blockName}」，先保留为待复核项，可在摆放卡片中手动指定模型或检查是否需展开块定义。`,
      layerName: ub.layerName,
      count: ub.count,
      positionMeters: ub.samplePos,
    });
  }

  const handoffStationCount = chainConveyors.filter((c) => c.isStackerHandoffStation).length;
  const doubleDeepRackRowCount = rackRows.filter((r) => r.doubleDeepEnabled).length;

  if (handoffStationCount > 0) {
    warnings.push(
      `【交接站台必查】识别到 ${handoffStationCount} 台堆垛机上下架交接链条机：按立库建模规范已预设关闭两侧挡板（「显示挡板A」showPlateA=false、「显示挡板B」showPlateB=false），生成后仍请逐台复核，普通输送段不受影响。`,
    );
  }
  if (unresolved.length > 0) {
    warnings.push(
      `图纸存在 ${unresolved.length} 处未匹配证据项（含孤立设备编号、未匹配图块或图例说明），已列入待复核清单，未静默丢弃。`,
    );
  }

  return {
    cadEntityId: drawing.cadEntityId,
    drawingName: drawing.drawingName,
    rackRows,
    stackers,
    chainConveyors,
    unresolved,
    consumedPolylineKeys,
    consumedBlockKeys,
    warnings,
    summary: {
      rackRowCount: rackRows.length,
      doubleDeepRackRowCount,
      stackerCount: stackers.length,
      chainConveyorCount: chainConveyors.length,
      handoffStationCount,
      autoClosedBaffleCount: 0,
      unresolvedCount: unresolved.length,
    },
  };
}
