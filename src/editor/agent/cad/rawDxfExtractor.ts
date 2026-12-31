import type { CadReferenceAnnotation } from '../../cad/cadReferenceAnnotations.ts';
import type {
  CadReferenceBlockEnvelope,
  CadReferenceGeometryLayer,
  CadReferenceParseResult,
} from '../../cad/cadReferenceCore.ts';
import {
  createLegacyCadReferenceUnitInfo,
  resolveDxfUnitInfo,
} from '../../cad/cadUnits.ts';
import type { CadReferenceBounds, CadReferenceLayerStat } from '../../model/components.ts';

interface DxfPair {
  code: number;
  value: string;
}

interface RawPoint2D {
  x: number;
  y: number;
}

type Affine2D = readonly [number, number, number, number, number, number];

interface RawNestedInsertSpec {
  blockName: string;
  layerName: string;
  transforms: Affine2D[];
}

interface RawBlockAnnotation {
  text: string;
  layerName: string;
  x: number;
  y: number;
  height: number;
  rotationRadians: number;
}

interface RawBlockDef {
  name: string;
  baseX: number;
  baseY: number;
  polylines: RawPoint2D[][];
  innerLayerCounts: Map<string, number>;
  nestedInserts: RawNestedInsertSpec[];
  annotations: RawBlockAnnotation[];
}

interface RawInsertUse {
  layerName: string;
  blockName: string;
  topLevelBlockName: string;
  insertDepth: number;
  innerLayerNames: string[];
  transforms: Affine2D[];
}

const CIRCLE_SEGMENTS = 24;
const GRID_Y_OFFSET_METERS = 0.01;
const MAX_NESTED_INSERT_DEPTH = 32;
const MAX_EXPANDED_INSERT_INSTANCES = 4096;
const MAX_EXPANDED_BLOCK_ANNOTATIONS = 2500;
const PURE_DIMENSION_TEXT_REGEX = /^[\s+\-±⌀ØRΦ()[\]<>.,:;0-9×xX*/°′″%mMcCdDkK]+$/u;

function isMeaningfulBlockAnnotationText(text: string): boolean {
  const clean = text.trim();
  if (!clean || clean.length > 96) return false;
  if (PURE_DIMENSION_TEXT_REGEX.test(clean)) return false;
  return /[\u4e00-\u9fa5A-Za-z]/u.test(clean);
}

const RAW_TEXT_ESCAPES = /\\U\+[\da-f]{4}|%%[%dpcou]/giu;
const RAW_MTEXT_ESCAPES =
  /\\(?:U\+[\dA-Fa-f]{4}|[\\{}~PNKkLlOo]|[ACcFfHQSTWp][^;\\]*;)|[{}]|%%[%dDpPcCoOuU]/gu;
const RAW_PERCENT_ESCAPES: Record<string, string> = {
  '%%%': '%',
  '%%c': '⌀',
  '%%d': '°',
  '%%o': '',
  '%%p': '±',
  '%%u': '',
};

function decodeRawTextEscape(token: string): string {
  if (token[0] === '\\') return String.fromCharCode(Number.parseInt(token.slice(3), 16));
  return RAW_PERCENT_ESCAPES[token.toLowerCase()] ?? token;
}

function decodeRawDxfAnnotationText(rawText: string, isMText: boolean): string {
  if (!isMText) {
    return rawText.replace(RAW_TEXT_ESCAPES, decodeRawTextEscape).trim();
  }
  return rawText
    .replace(RAW_MTEXT_ESCAPES, (token) => {
      if (token[0] === '%' || token.startsWith('\\U+')) return decodeRawTextEscape(token);
      switch (token) {
        case '\\P':
        case '\\N':
          return '\n';
        case '\\~':
          return ' ';
        case '\\\\':
        case '\\{':
        case '\\}':
          return token[1];
        default:
          return token.startsWith('\\S') ? token.slice(2, -1).replace(/[#^]/gu, '/') : '';
      }
    })
    .trim();
}

function composeAffine2D(parent: Affine2D, child: Affine2D): Affine2D {
  return [
    parent[0] * child[0] + parent[2] * child[1],
    parent[1] * child[0] + parent[3] * child[1],
    parent[0] * child[2] + parent[2] * child[3],
    parent[1] * child[2] + parent[3] * child[3],
    parent[0] * child[4] + parent[2] * child[5] + parent[4],
    parent[1] * child[4] + parent[3] * child[5] + parent[5],
  ];
}

function buildInsertTransforms(
  entPairs: readonly DxfPair[],
  baseX = 0,
  baseY = 0,
): Affine2D[] {
  const ix = readNum(entPairs, 10, 0) - baseX;
  const iy = readNum(entPairs, 20, 0) - baseY;
  const sx = readNum(entPairs, 41, 1);
  const sy = readNum(entPairs, 42, 1);
  const rotDeg = readNum(entPairs, 50, 0);
  const colCount = Math.max(1, Math.min(2048, Math.trunc(readNum(entPairs, 70, 1))));
  const rowCount = Math.max(1, Math.min(2048, Math.trunc(readNum(entPairs, 71, 1))));
  const colSpacing = readNum(entPairs, 44, 0);
  const rowSpacing = readNum(entPairs, 45, 0);

  const rad = (rotDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const transforms: Affine2D[] = [];
  for (let r = 0; r < rowCount; r += 1) {
    for (let c = 0; c < colCount; c += 1) {
      if (transforms.length >= MAX_EXPANDED_INSERT_INSTANCES) return transforms;
      const dx = cos * colSpacing * c - sin * rowSpacing * r;
      const dy = sin * colSpacing * c + cos * rowSpacing * r;
      transforms.push([cos * sx, sin * sx, -sin * sy, cos * sy, ix + dx, iy + dy]);
    }
  }
  return transforms;
}

function tokenizeDxfPairs(content: string): DxfPair[] {
  const lines = content.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  const pairs: DxfPair[] = [];
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const code = Number.parseInt(lines[i].trim(), 10);
    if (!Number.isFinite(code)) continue;
    pairs.push({ code, value: lines[i + 1] });
  }
  return pairs;
}

function readNum(pairs: readonly DxfPair[], code: number, fallback = Number.NaN): number {
  const found = pairs.find((p) => p.code === code);
  if (!found) return fallback;
  const num = Number(found.value.trim());
  return Number.isFinite(num) ? num : fallback;
}

function readLayer(pairs: readonly DxfPair[]): string {
  const raw = pairs.find((p) => p.code === 8)?.value.trim();
  return raw || '0';
}

function sampleArcPoints(
  cx: number,
  cy: number,
  radius: number,
  startDeg: number,
  endDeg: number,
): RawPoint2D[] {
  if (!(radius > 0)) return [];
  const startRad = (startDeg * Math.PI) / 180;
  let endRad = (endDeg * Math.PI) / 180;
  while (endRad <= startRad) endRad += Math.PI * 2;
  const span = endRad - startRad;
  const steps = Math.max(6, Math.ceil((span / (Math.PI * 2)) * CIRCLE_SEGMENTS));
  const pts: RawPoint2D[] = [];
  for (let i = 0; i <= steps; i += 1) {
    const angle = startRad + (span * i) / steps;
    pts.push({
      x: cx + Math.cos(angle) * radius,
      y: cy + Math.sin(angle) * radius,
    });
  }
  return pts;
}

function extractEntityPolyline(
  entityType: string,
  pairs: readonly DxfPair[],
  baseX = 0,
  baseY = 0,
): RawPoint2D[] | null {
  if (entityType === 'LINE') {
    const x1 = readNum(pairs, 10);
    const y1 = readNum(pairs, 20);
    const x2 = readNum(pairs, 11);
    const y2 = readNum(pairs, 21);
    if (!Number.isFinite(x1) || !Number.isFinite(y1) || !Number.isFinite(x2) || !Number.isFinite(y2)) {
      return null;
    }
    return [
      { x: x1 - baseX, y: y1 - baseY },
      { x: x2 - baseX, y: y2 - baseY },
    ];
  }

  if (entityType === 'CIRCLE') {
    const cx = readNum(pairs, 10);
    const cy = readNum(pairs, 20);
    const r = readNum(pairs, 40);
    if (!Number.isFinite(cx) || !Number.isFinite(cy) || !(r > 0)) return null;
    return sampleArcPoints(cx - baseX, cy - baseY, r, 0, 360);
  }

  if (entityType === 'ARC') {
    const cx = readNum(pairs, 10);
    const cy = readNum(pairs, 20);
    const r = readNum(pairs, 40);
    const startDeg = readNum(pairs, 50, 0);
    const endDeg = readNum(pairs, 51, 360);
    if (!Number.isFinite(cx) || !Number.isFinite(cy) || !(r > 0)) return null;
    return sampleArcPoints(cx - baseX, cy - baseY, r, startDeg, endDeg);
  }

  if (entityType === 'LWPOLYLINE') {
    const flags = Math.trunc(readNum(pairs, 70, 0));
    const closed = (flags & 1) !== 0;
    const pts: RawPoint2D[] = [];
    let pendingX: number | null = null;
    for (const pair of pairs) {
      if (pair.code === 10) {
        pendingX = Number(pair.value.trim());
      } else if (pair.code === 20 && pendingX !== null) {
        const y = Number(pair.value.trim());
        if (Number.isFinite(pendingX) && Number.isFinite(y)) {
          pts.push({ x: pendingX - baseX, y: y - baseY });
        }
        pendingX = null;
      }
    }
    if (pts.length < 2) return null;
    if (closed) pts.push({ ...pts[0] });
    return pts;
  }

  if (entityType === 'SOLID' || entityType === 'TRACE' || entityType === '3DFACE') {
    const p0x = readNum(pairs, 10);
    const p0y = readNum(pairs, 20);
    const p1x = readNum(pairs, 11);
    const p1y = readNum(pairs, 21);
    const p2x = readNum(pairs, 12);
    const p2y = readNum(pairs, 22);
    const p3x = readNum(pairs, 13);
    const p3y = readNum(pairs, 23);
    if (
      !Number.isFinite(p0x) ||
      !Number.isFinite(p0y) ||
      !Number.isFinite(p1x) ||
      !Number.isFinite(p1y) ||
      !Number.isFinite(p2x) ||
      !Number.isFinite(p2y)
    ) {
      return null;
    }
    const pts: RawPoint2D[] = [
      { x: p0x - baseX, y: p0y - baseY },
      { x: p1x - baseX, y: p1y - baseY },
    ];
    const hasDistinctP3 =
      Number.isFinite(p3x) &&
      Number.isFinite(p3y) &&
      Math.hypot(p3x - p2x, p3y - p2y) > 1e-6;
    if (hasDistinctP3) {
      // DXF SOLID/TRACE 顶点采用领结顺序 (p0, p1, p2, p3)，外轮廓应按 p0 -> p1 -> p3 -> p2 -> p0 闭合
      if (entityType === 'SOLID' || entityType === 'TRACE') {
        pts.push({ x: p3x - baseX, y: p3y - baseY }, { x: p2x - baseX, y: p2y - baseY });
      } else {
        pts.push({ x: p2x - baseX, y: p2y - baseY }, { x: p3x - baseX, y: p3y - baseY });
      }
    } else {
      pts.push({ x: p2x - baseX, y: p2y - baseY });
    }
    pts.push({ ...pts[0] });
    return pts;
  }

  return null;
}

/**
 * 纯标准 TypeScript 轻量 DXF 解析器（零第三方依赖、零 Node API、支持 `--experimental-strip-types`）。
 * 支持直接从原始 DXF 文本解析 `$INSUNITS`/`$MEASUREMENT` 米制单位、根图层几何、块 `INSERT` 矩形阵列与 `TEXT`/`MTEXT` 标注。
 */
export function parseRawDxfForCadAgent(
  dxfContent: string,
  options: { unitScaleToMeters?: number } = {},
): CadReferenceParseResult {
  const pairs = tokenizeDxfPairs(dxfContent);
  const headerVars: Record<string, number> = {};
  const blocks = new Map<string, RawBlockDef>();
  const rootLayers = new Map<string, RawPoint2D[][]>();
  const insertUses: RawInsertUse[] = [];
  const rawAnnotations: Array<{
    text: string;
    layerName: string;
    x: number;
    y: number;
    height: number;
    rotationRadians: number;
  }> = [];

  let cursor = 0;
  let currentSection = '';

  while (cursor < pairs.length) {
    const pair = pairs[cursor];
    if (pair.code === 0 && pair.value.trim() === 'SECTION') {
      const next = pairs[cursor + 1];
      currentSection = next?.code === 2 ? next.value.trim().toUpperCase() : '';
      cursor += 2;
      continue;
    }
    if (pair.code === 0 && pair.value.trim() === 'ENDSEC') {
      currentSection = '';
      cursor += 1;
      continue;
    }

    if (currentSection === 'HEADER') {
      if (pair.code === 9) {
        const varName = pair.value.trim();
        const valPair = pairs[cursor + 1];
        if (valPair && valPair.code !== 9 && valPair.code !== 0) {
          const parsed = Number(valPair.value.trim());
          if (Number.isFinite(parsed)) {
            headerVars[varName] = parsed;
          }
          cursor += 2;
          continue;
        }
      }
      cursor += 1;
      continue;
    }

    if (currentSection === 'BLOCKS' && pair.code === 0 && pair.value.trim() === 'BLOCK') {
      cursor += 1;
      const blockHeaderPairs: DxfPair[] = [];
      while (cursor < pairs.length && pairs[cursor].code !== 0) {
        blockHeaderPairs.push(pairs[cursor]);
        cursor += 1;
      }
      const blockName =
        blockHeaderPairs.find((p) => p.code === 2)?.value.trim() ||
        blockHeaderPairs.find((p) => p.code === 3)?.value.trim() ||
        '';
      const baseX = readNum(blockHeaderPairs, 10, 0);
      const baseY = readNum(blockHeaderPairs, 20, 0);
      const blockPolys: RawPoint2D[][] = [];
      const innerLayerCounts = new Map<string, number>();
      const nestedInserts: RawNestedInsertSpec[] = [];
      const blockAnnotations: RawBlockAnnotation[] = [];
      const recordBlockInnerLayer = (rawLayer: string) => {
        const clean = rawLayer.trim();
        if (!clean || clean === '0') return;
        innerLayerCounts.set(clean, (innerLayerCounts.get(clean) ?? 0) + 1);
      };

      while (cursor < pairs.length) {
        const entHead = pairs[cursor];
        if (entHead.code === 0 && entHead.value.trim() === 'ENDBLK') {
          cursor += 1;
          while (cursor < pairs.length && pairs[cursor].code !== 0) cursor += 1;
          break;
        }
        if (entHead.code === 0) {
          const entType = entHead.value.trim().toUpperCase();
          cursor += 1;
          const entPairs: DxfPair[] = [];
          while (cursor < pairs.length && pairs[cursor].code !== 0) {
            entPairs.push(pairs[cursor]);
            cursor += 1;
          }
          const entLayer = readLayer(entPairs);
          if (entType === 'POLYLINE') {
            const flags = Math.trunc(readNum(entPairs, 70, 0));
            const closed = (flags & 1) !== 0;
            const pts: RawPoint2D[] = [];
            while (cursor < pairs.length) {
              const sub = pairs[cursor];
              if (sub.code === 0 && sub.value.trim().toUpperCase() === 'SEQEND') {
                cursor += 1;
                while (cursor < pairs.length && pairs[cursor].code !== 0) cursor += 1;
                break;
              }
              if (sub.code === 0 && sub.value.trim().toUpperCase() === 'VERTEX') {
                cursor += 1;
                const vPairs: DxfPair[] = [];
                while (cursor < pairs.length && pairs[cursor].code !== 0) {
                  vPairs.push(pairs[cursor]);
                  cursor += 1;
                }
                const vx = readNum(vPairs, 10);
                const vy = readNum(vPairs, 20);
                if (Number.isFinite(vx) && Number.isFinite(vy)) {
                  pts.push({ x: vx - baseX, y: vy - baseY });
                }
              } else {
                break;
              }
            }
            if (pts.length >= 2) {
              if (closed) pts.push({ ...pts[0] });
              blockPolys.push(pts);
              recordBlockInnerLayer(entLayer);
            }
          } else if (entType === 'INSERT') {
            const nestedName = entPairs.find((p) => p.code === 2)?.value.trim() || '';
            if (nestedName) {
              recordBlockInnerLayer(entLayer);
              nestedInserts.push({
                blockName: nestedName,
                layerName: entLayer,
                transforms: buildInsertTransforms(entPairs, baseX, baseY),
              });
            }
          } else if (entType === 'TEXT' || entType === 'MTEXT') {
            const tx = readNum(entPairs, 10);
            const ty = readNum(entPairs, 20);
            const height = readNum(entPairs, 40, 250);
            const rotDeg = readNum(entPairs, 50, 0);
            const textParts = entPairs
              .filter((p) => p.code === 1 || (entType === 'MTEXT' && p.code === 3))
              .map((p) => p.value);
            const cleanText = decodeRawDxfAnnotationText(textParts.join(''), entType === 'MTEXT');
            if (
              cleanText &&
              isMeaningfulBlockAnnotationText(cleanText) &&
              Number.isFinite(tx) &&
              Number.isFinite(ty)
            ) {
              recordBlockInnerLayer(entLayer);
              blockAnnotations.push({
                text: cleanText,
                layerName: entLayer,
                x: tx - baseX,
                y: ty - baseY,
                height: height > 0 ? height : 250,
                rotationRadians: entType === 'MTEXT' ? rotDeg : (rotDeg * Math.PI) / 180,
              });
            }
          } else {
            const poly = extractEntityPolyline(entType, entPairs, baseX, baseY);
            if (poly) {
              blockPolys.push(poly);
              recordBlockInnerLayer(entLayer);
            }
          }
        } else {
          cursor += 1;
        }
      }

      if (
        blockName &&
        (blockPolys.length > 0 || nestedInserts.length > 0 || blockAnnotations.length > 0)
      ) {
        blocks.set(blockName, {
          name: blockName,
          baseX,
          baseY,
          polylines: blockPolys,
          innerLayerCounts,
          nestedInserts,
          annotations: blockAnnotations,
        });
      }
      continue;
    }

    if (currentSection === 'ENTITIES' && pair.code === 0) {
      const entType = pair.value.trim().toUpperCase();
      cursor += 1;
      const entPairs: DxfPair[] = [];
      while (cursor < pairs.length && pairs[cursor].code !== 0) {
        entPairs.push(pairs[cursor]);
        cursor += 1;
      }
      const layerName = readLayer(entPairs);

      if (entType === 'POLYLINE') {
        const flags = Math.trunc(readNum(entPairs, 70, 0));
        const closed = (flags & 1) !== 0;
        const pts: RawPoint2D[] = [];
        while (cursor < pairs.length) {
          const sub = pairs[cursor];
          if (sub.code === 0 && sub.value.trim().toUpperCase() === 'SEQEND') {
            cursor += 1;
            while (cursor < pairs.length && pairs[cursor].code !== 0) cursor += 1;
            break;
          }
          if (sub.code === 0 && sub.value.trim().toUpperCase() === 'VERTEX') {
            cursor += 1;
            const vPairs: DxfPair[] = [];
            while (cursor < pairs.length && pairs[cursor].code !== 0) {
              vPairs.push(pairs[cursor]);
              cursor += 1;
            }
            const vx = readNum(vPairs, 10);
            const vy = readNum(vPairs, 20);
            if (Number.isFinite(vx) && Number.isFinite(vy)) pts.push({ x: vx, y: vy });
          } else {
            break;
          }
        }
        if (pts.length >= 2) {
          if (closed) pts.push({ ...pts[0] });
          const list = rootLayers.get(layerName) ?? [];
          list.push(pts);
          rootLayers.set(layerName, list);
        }
        continue;
      }

      if (entType === 'INSERT') {
        const blockName = entPairs.find((p) => p.code === 2)?.value.trim() || '';
        const transforms = buildInsertTransforms(entPairs);
        insertUses.push({
          layerName,
          blockName,
          topLevelBlockName: blockName,
          insertDepth: 0,
          innerLayerNames: [],
          transforms,
        });
        continue;
      }

      if (entType === 'TEXT' || entType === 'MTEXT') {
        const tx = readNum(entPairs, 10);
        const ty = readNum(entPairs, 20);
        const height = readNum(entPairs, 40, 250);
        const rotDeg = readNum(entPairs, 50, 0);
        const textParts = entPairs
          .filter((p) => p.code === 1 || (entType === 'MTEXT' && p.code === 3))
          .map((p) => p.value);
        const cleanText = decodeRawDxfAnnotationText(textParts.join(''), entType === 'MTEXT');
        if (cleanText && Number.isFinite(tx) && Number.isFinite(ty)) {
          rawAnnotations.push({
            text: cleanText,
            layerName,
            x: tx,
            y: ty,
            height: height > 0 ? height : 250,
            rotationRadians: entType === 'MTEXT' ? rotDeg : (rotDeg * Math.PI) / 180,
          });
        }
        continue;
      }

      const poly = extractEntityPolyline(entType, entPairs);
      if (poly) {
        const list = rootLayers.get(layerName) ?? [];
        list.push(poly);
        rootLayers.set(layerName, list);
      }
      continue;
    }

    cursor += 1;
  }

  const detectedUnit = resolveDxfUnitInfo(headerVars);
  const unitInfo =
    options.unitScaleToMeters === undefined ||
    options.unitScaleToMeters === detectedUnit.unitScaleToMeters
      ? detectedUnit
      : createLegacyCadReferenceUnitInfo(options.unitScaleToMeters);
  const scale = unitInfo.unitScaleToMeters;

  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  const includePt = (x: number, y: number) => {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  };

  // 预计算每个块定义穿透所有嵌套子块后的局部包围盒与非 0 子图层统计（O(块定义数) 记忆化）
  interface BlockDeepSummary {
    minX: number;
    minY: number;
    maxX: number;
    maxY: number;
    hasBounds: boolean;
    innerLayerCounts: Map<string, number>;
    totalEntityCount: number;
    childInsertCount: number;
  }
  const blockDeepCache = new Map<string, BlockDeepSummary>();
  const getBlockDeepSummary = (
    blockName: string,
    visiting: Set<string>,
    depth: number,
  ): BlockDeepSummary => {
    const cached = blockDeepCache.get(blockName);
    if (cached) return cached;
    const empty: BlockDeepSummary = {
      minX: Number.POSITIVE_INFINITY,
      minY: Number.POSITIVE_INFINITY,
      maxX: Number.NEGATIVE_INFINITY,
      maxY: Number.NEGATIVE_INFINITY,
      hasBounds: false,
      innerLayerCounts: new Map(),
      totalEntityCount: 0,
      childInsertCount: 0,
    };
    if (depth > MAX_NESTED_INSERT_DEPTH || visiting.has(blockName)) return empty;
    const blk = blocks.get(blockName);
    if (!blk) return empty;
    visiting.add(blockName);
    const acc: BlockDeepSummary = {
      minX: Number.POSITIVE_INFINITY,
      minY: Number.POSITIVE_INFINITY,
      maxX: Number.NEGATIVE_INFINITY,
      maxY: Number.NEGATIVE_INFINITY,
      hasBounds: false,
      innerLayerCounts: new Map(blk.innerLayerCounts),
      totalEntityCount: blk.polylines.length,
      childInsertCount: blk.nestedInserts.length,
    };
    for (const poly of blk.polylines) {
      for (const pt of poly) {
        if (pt.x < acc.minX) acc.minX = pt.x;
        if (pt.y < acc.minY) acc.minY = pt.y;
        if (pt.x > acc.maxX) acc.maxX = pt.x;
        if (pt.y > acc.maxY) acc.maxY = pt.y;
        acc.hasBounds = true;
      }
    }
    for (const child of blk.nestedInserts) {
      const childSum = getBlockDeepSummary(child.blockName, visiting, depth + 1);
      acc.totalEntityCount += childSum.totalEntityCount * child.transforms.length;
      acc.childInsertCount += childSum.childInsertCount;
      for (const [k, cnt] of childSum.innerLayerCounts) {
        acc.innerLayerCounts.set(k, (acc.innerLayerCounts.get(k) ?? 0) + cnt);
      }
      if (childSum.hasBounds) {
        for (const t of child.transforms) {
          for (const cx of [childSum.minX, childSum.maxX]) {
            for (const cy of [childSum.minY, childSum.maxY]) {
              const tx = t[0] * cx + t[2] * cy + t[4];
              const ty = t[1] * cx + t[3] * cy + t[5];
              if (tx < acc.minX) acc.minX = tx;
              if (ty < acc.minY) acc.minY = ty;
              if (tx > acc.maxX) acc.maxX = tx;
              if (ty > acc.maxY) acc.maxY = ty;
              acc.hasBounds = true;
            }
          }
        }
      }
    }
    visiting.delete(blockName);
    blockDeepCache.set(blockName, acc);
    return acc;
  };

  const getSortedSubLayers = (counts: Map<string, number>): string[] =>
    [...counts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 16)
      .map(([k]) => k);

  // 递归展开嵌套 INSERT 块定义（透传块内子图层、顶层装配体名、嵌套深度及块内有意义文字标注）
  const expandedInsertUses: RawInsertUse[] = [];
  const rawBlockEnvelopes: Array<{
    blockName: string;
    layerName: string;
    centerX: number;
    centerY: number;
    widthRaw: number;
    depthRaw: number;
    rotationY: number;
    innerLayerNames: string[];
    childInsertCount: number;
    entityCount: number;
  }> = [];
  let expandedBlockAnnCount = 0;

  const collectExpandedUses = (
    blockName: string,
    effectiveLayer: string,
    topLevelBlockName: string,
    parentTransforms: readonly Affine2D[],
    visitedPath: readonly string[],
    depth: number,
  ) => {
    if (depth > MAX_NESTED_INSERT_DEPTH || visitedPath.includes(blockName)) return;
    const blk = blocks.get(blockName);
    if (!blk) return;
    const deepSum = getBlockDeepSummary(blockName, new Set(), 0);
    const sortedInnerLayers = getSortedSubLayers(deepSum.innerLayerCounts);

    // 对包含嵌套子块的顶层/一级装配体块记录完整设备级包络（屏蔽纯碎件与全图超级底图）
    if (
      depth <= 1 &&
      blk.nestedInserts.length > 0 &&
      deepSum.hasBounds &&
      parentTransforms.length > 0 &&
      rawBlockEnvelopes.length < 1500
    ) {
      const localW = deepSum.maxX - deepSum.minX;
      const localH = deepSum.maxY - deepSum.minY;
      const localCx = (deepSum.minX + deepSum.maxX) / 2;
      const localCy = (deepSum.minY + deepSum.maxY) / 2;
      for (const t of parentTransforms) {
        if (rawBlockEnvelopes.length >= 1500) break;
        const sa = Math.hypot(t[0], t[1]);
        const sb = Math.hypot(t[2], t[3]);
        const worldW = localW * sa * scale;
        const worldH = localH * sb * scale;
        const maxDim = Math.max(worldW, worldH);
        const minDim = Math.min(worldW, worldH);
        if (maxDim >= 0.35 && maxDim <= 45 && minDim >= 0.15) {
          rawBlockEnvelopes.push({
            blockName,
            layerName: effectiveLayer,
            centerX: t[0] * localCx + t[2] * localCy + t[4],
            centerY: t[1] * localCx + t[3] * localCy + t[5],
            widthRaw: localW * sa,
            depthRaw: localH * sb,
            rotationY: Math.atan2(-t[1], t[0]),
            innerLayerNames: sortedInnerLayers,
            childInsertCount: deepSum.childInsertCount,
            entityCount: deepSum.totalEntityCount,
          });
        }
      }
    }

    if (blk.annotations.length > 0 && expandedBlockAnnCount < MAX_EXPANDED_BLOCK_ANNOTATIONS) {
      for (const t of parentTransforms) {
        if (expandedBlockAnnCount >= MAX_EXPANDED_BLOCK_ANNOTATIONS) break;
        const sx = Math.hypot(t[0], t[1]) || 1;
        const rotAdd = Math.atan2(t[1], t[0]);
        for (const ann of blk.annotations) {
          if (expandedBlockAnnCount >= MAX_EXPANDED_BLOCK_ANNOTATIONS) break;
          const wx = t[0] * ann.x + t[2] * ann.y + t[4];
          const wy = t[1] * ann.x + t[3] * ann.y + t[5];
          if (!Number.isFinite(wx) || !Number.isFinite(wy)) continue;
          rawAnnotations.push({
            text: ann.text,
            layerName: ann.layerName !== '0' ? ann.layerName : effectiveLayer,
            x: wx,
            y: wy,
            height: Math.max(1, ann.height * sx),
            rotationRadians: ann.rotationRadians + rotAdd,
          });
          expandedBlockAnnCount += 1;
        }
      }
    }

    if (blk.polylines.length > 0 && parentTransforms.length > 0) {
      const ownInnerLayers = getSortedSubLayers(blk.innerLayerCounts);
      expandedInsertUses.push({
        layerName: effectiveLayer,
        blockName,
        topLevelBlockName,
        insertDepth: depth,
        innerLayerNames: ownInnerLayers.length > 0 ? ownInnerLayers : sortedInnerLayers,
        transforms: [...parentTransforms],
      });
    }
    if (blk.nestedInserts.length === 0) return;
    const nextPath = [...visitedPath, blockName];
    for (const child of blk.nestedInserts) {
      const childLayer = child.layerName === '0' ? effectiveLayer : child.layerName;
      const composed: Affine2D[] = [];
      for (const pt of parentTransforms) {
        for (const ct of child.transforms) {
          if (composed.length >= MAX_EXPANDED_INSERT_INSTANCES) break;
          composed.push(composeAffine2D(pt, ct));
        }
        if (composed.length >= MAX_EXPANDED_INSERT_INSTANCES) break;
      }
      if (composed.length > 0) {
        collectExpandedUses(
          child.blockName,
          childLayer,
          topLevelBlockName,
          composed,
          nextPath,
          depth + 1,
        );
      }
    }
  };
  for (const use of insertUses) {
    collectExpandedUses(use.blockName, use.layerName, use.blockName, use.transforms, [], 0);
  }

  for (const polys of rootLayers.values()) {
    for (const poly of polys) {
      for (const pt of poly) includePt(pt.x, pt.y);
    }
  }
  for (const use of expandedInsertUses) {
    const blk = blocks.get(use.blockName);
    if (!blk) continue;
    for (const t of use.transforms) {
      for (const poly of blk.polylines) {
        for (const pt of poly) {
          includePt(t[0] * pt.x + t[2] * pt.y + t[4], t[1] * pt.x + t[3] * pt.y + t[5]);
        }
      }
    }
  }
  for (const ann of rawAnnotations) {
    includePt(ann.x, ann.y);
  }

  if (!Number.isFinite(minX)) {
    throw new Error('DXF 文件中未检测到可识别的二维几何图元或标注。');
  }

  const centerX = (minX + maxX) / 2;
  const centerY = (minY + maxY) / 2;
  const halfSizeX = ((maxX - minX) * scale) / 2;
  const halfSizeZ = ((maxY - minY) * scale) / 2;

  const bounds: CadReferenceBounds = {
    min: { x: -halfSizeX, y: GRID_Y_OFFSET_METERS, z: -halfSizeZ },
    max: { x: halfSizeX, y: GRID_Y_OFFSET_METERS, z: halfSizeZ },
    size: { x: halfSizeX * 2, y: 0, z: halfSizeZ * 2 },
    center: { x: 0, y: GRID_Y_OFFSET_METERS, z: 0 },
  };

  const layers: CadReferenceGeometryLayer[] = [];
  for (const [layerName, polys] of rootLayers) {
    const totalPts = polys.reduce((sum, p) => sum + p.length, 0);
    const positions = new Float32Array(totalPts * 3);
    const counts = new Uint32Array(polys.length);
    let offset = 0;
    polys.forEach((poly, idx) => {
      counts[idx] = poly.length;
      for (const pt of poly) {
        positions[offset * 3] = (pt.x - centerX) * scale;
        positions[offset * 3 + 1] = GRID_Y_OFFSET_METERS;
        positions[offset * 3 + 2] = (pt.y - centerY) * scale;
        offset += 1;
      }
    });
    layers.push({
      name: layerName,
      positions,
      polylinePointCounts: counts,
      entityCount: polys.length,
      polylineCount: polys.length,
      pointCount: totalPts,
    });
  }

  for (const use of expandedInsertUses) {
    const blk = blocks.get(use.blockName);
    if (!blk || blk.polylines.length === 0) continue;
    const protoPts = blk.polylines.reduce((sum, p) => sum + p.length, 0);
    const positions = new Float32Array(protoPts * 3);
    const counts = new Uint32Array(blk.polylines.length);
    let offset = 0;
    blk.polylines.forEach((poly, idx) => {
      counts[idx] = poly.length;
      for (const pt of poly) {
        positions[offset * 3] = pt.x * scale;
        positions[offset * 3 + 1] = 0;
        positions[offset * 3 + 2] = pt.y * scale;
        offset += 1;
      }
    });
    const instanceCount = use.transforms.length;
    const instanceMatrices = new Float32Array(instanceCount * 16);
    use.transforms.forEach((t, idx) => {
      instanceMatrices.set(
        [
          t[0],
          0,
          t[1],
          0,
          0,
          1,
          0,
          0,
          t[2],
          0,
          t[3],
          0,
          (t[4] - centerX) * scale,
          GRID_Y_OFFSET_METERS,
          (t[5] - centerY) * scale,
          1,
        ],
        idx * 16,
      );
    });
    layers.push({
      name: use.layerName,
      blockName: use.blockName,
      ...(use.innerLayerNames.length > 0 ? { innerLayerNames: use.innerLayerNames } : {}),
      ...(use.topLevelBlockName ? { topLevelBlockName: use.topLevelBlockName } : {}),
      insertDepth: use.insertDepth,
      positions,
      polylinePointCounts: counts,
      instanceMatrices,
      instanceCount,
      entityCount: blk.polylines.length * instanceCount,
      polylineCount: blk.polylines.length * instanceCount,
      pointCount: protoPts * instanceCount,
    });
  }

  const statsMap = new Map<string, CadReferenceLayerStat>();
  let totalPolylines = 0;
  let totalPoints = 0;
  for (const layer of layers) {
    totalPolylines += layer.polylineCount;
    totalPoints += layer.pointCount;
    const stat = statsMap.get(layer.name) ?? {
      name: layer.name,
      entityCount: 0,
      polylineCount: 0,
      pointCount: 0,
    };
    stat.entityCount += layer.entityCount;
    stat.polylineCount += layer.polylineCount;
    stat.pointCount += layer.pointCount;
    statsMap.set(layer.name, stat);
  }

  const annotations: CadReferenceAnnotation[] = rawAnnotations.map((ann) => ({
    text: ann.text,
    layerName: ann.layerName,
    x: (ann.x - centerX) * scale,
    y: (ann.y - centerY) * scale,
    height: ann.height * scale,
    rotationRadians: ann.rotationRadians,
    horizontalAlignment: 'left',
    verticalAlignment: 'baseline',
  }));

  const blockEnvelopes: CadReferenceBlockEnvelope[] = rawBlockEnvelopes.map((env) => ({
    blockName: env.blockName,
    layerName: env.layerName,
    centerX: (env.centerX - centerX) * scale,
    centerZ: (env.centerY - centerY) * scale,
    widthMeters: Math.max(0.05, env.widthRaw * scale),
    depthMeters: Math.max(0.05, env.depthRaw * scale),
    rotationY: env.rotationY,
    innerLayerNames: env.innerLayerNames,
    childInsertCount: env.childInsertCount,
    entityCount: env.entityCount,
  }));

  return {
    sourceUnitCode: unitInfo.sourceUnitCode,
    sourceUnitName: unitInfo.sourceUnitName,
    unitDetection: unitInfo.unitDetection,
    unitScaleToMeters: scale,
    layerStats: [...statsMap.values()],
    bounds,
    polylineCount: totalPolylines,
    pointCount: totalPoints,
    layers,
    ...(blockEnvelopes.length > 0 ? { blockEnvelopes } : {}),
    budgetLimited: false,
    agvMapOrigin: {
      x: centerX * scale,
      y: centerY * scale,
    },
    ...(annotations.length > 0 ? { annotations } : {}),
  };
}
