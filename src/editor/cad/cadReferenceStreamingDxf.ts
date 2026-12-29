import type { CadReferenceLayerStat } from '../model/components';
import {
  CadSpatialClusterAccumulator,
  createCenteredCadReferenceBounds,
  createGlobalCadClusterAccumulator,
  resolveCadReferenceLayoutBounds,
} from './cadReferenceBounds';
import {
  CAD_REFERENCE_GRID_Y_OFFSET_METERS,
  CAD_REFERENCE_MAX_ABSOLUTE_COORDINATE,
  CAD_REFERENCE_MAX_INSERT_ARRAY_INSTANCES,
  CAD_REFERENCE_MAX_INSERT_DEPTH,
  convertDxfEntityToPolylines,
  readDxfEntityLayerName,
  type CadReferenceBlockEnvelope,
  type CadReferenceGeometryLayer,
  type CadReferenceParseResult,
  type CadReferencePoint2D,
  type DxfEntityRecord,
  type DxfInsertEntityRecord,
} from './cadReferenceCore';
import {
  CAD_REFERENCE_MAX_BATCH_POINTS,
  CAD_REFERENCE_MAX_BATCH_POLYLINES,
  CAD_REFERENCE_MAX_GEOMETRY_BYTES,
} from './cadReferenceGeometryPolicy';
import { createNdc8AgvMapExtractor } from './ndc8AgvMap';
import { readCadLayerColor, readNdc8PointFill, type CadReferenceFillCircle } from './cadReferenceDrawingStyle';
import { readCadReferenceAnnotation, type CadReferenceAnnotation } from './cadReferenceAnnotations';
import { parseScannedDxfEntity, type DxfGroupPair } from './cadReferenceLargeDxf';
import type { CadReferenceAgvMapImport } from './cadReferenceWorkerMessages';
import { createCadDxfStreamDecoder } from './cadTextEncoding';
import { createLegacyCadReferenceUnitInfo, resolveDxfUnitInfo } from './cadUnits';

type Affine2D = readonly [number, number, number, number, number, number];
type Bounds2D = { minX: number; minY: number; maxX: number; maxY: number };
type BlockHeader = { name: string; x: number; y: number; index: number };
type BatchPlan = {
  physicalPoints: number;
  physicalPolylines: number;
  entityCount: number;
  polylineCount: number;
  pointCount: number;
};
type GeometryDescriptor = {
  key: string;
  name: string;
  blockName?: string;
  innerLayerCounts?: Map<string, number>;
  deepInnerLayerNames?: string[];
  topLevelBlocks?: Set<string>;
  minInsertDepth?: number;
  bounds: Bounds2D | null;
  clusters: CadSpatialClusterAccumulator;
  batches: BatchPlan[];
  uses: Map<string, Affine2D[]>;
  chunks: Array<{ positions: Float32Array; counts: Uint32Array }>;
  writeBatch: number;
  writePoints: number;
  writePolylines: number;
};
type BlockDescriptor = BlockHeader & {
  geometry: GeometryDescriptor;
  inserts: DxfInsertEntityRecord[];
  innerAnnotations?: CadReferenceAnnotation[];
};
type ScanCallbacks = {
  block(header: BlockHeader): void;
  entity(entity: DxfEntityRecord, owner: BlockHeader | null): void;
  rawEntity?(
    type: string,
    groups: readonly DxfGroupPair[],
    entity: DxfEntityRecord | null,
    owner: BlockHeader | null,
  ): void;
};
type Fingerprint = { bytes: number; hashes: number[]; headers: string[] };
export type CadReferenceDxfStreamOptions = {
  unitScaleToMeters?: number;
  signal?: AbortSignal;
  maxGeometryBytes?: number;
  includeAnnotations?: boolean;
  agvMap?: CadReferenceAgvMapImport;
  onProgress?: (progress: { percent: number; detail: string }) => void;
};

const IDENTITY: Affine2D = [1, 0, 0, 1, 0, 0];
// 当前实体是唯一会短暂使用普通对象的部分；明确拒绝异常超长记录，防止中间对象无界增长。
const MAX_LINE_CHARACTERS = 1024 * 1024;
const MAX_ENTITY_GROUPS = 262_144;
const MAX_ENTITY_CHARACTERS = 16 * 1024 * 1024;
const MAX_ENTITY_POINTS = 1_000_000;
const HASH_WINDOW_BYTES = 1024 * 1024;
const MAX_INPUT_CHUNK_BYTES = 1024 * 1024;
const MESH_OVERHEAD_BYTES = 4096;
const MAX_BLOCK_INNER_LAYER_NAMES = 24;
const MAX_BLOCK_INNER_ANNOTATIONS = 2000;
const MAX_STREAM_BLOCK_ENVELOPES = 1500;
const PURE_DIMENSION_TEXT_REGEX = /^[\s+\-±⌀ØRΦ()[\]<>.,:;0-9×xX*/°′″%mMcCdDkK]+$/u;

type RawStreamBlockEnvelope = {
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
};

function recordInnerLayerName(descriptor: GeometryDescriptor, rawLayerName: string): void {
  const layerName = rawLayerName.trim();
  if (!layerName || layerName === '0') return;
  if (!descriptor.innerLayerCounts) {
    descriptor.innerLayerCounts = new Map();
  }
  const existing = descriptor.innerLayerCounts.get(layerName);
  if (existing !== undefined) {
    descriptor.innerLayerCounts.set(layerName, existing + 1);
    return;
  }
  if (descriptor.innerLayerCounts.size < MAX_BLOCK_INNER_LAYER_NAMES) {
    descriptor.innerLayerCounts.set(layerName, 1);
  }
}

function getSortedInnerLayerNames(descriptor: GeometryDescriptor): string[] {
  if (!descriptor.innerLayerCounts || descriptor.innerLayerCounts.size === 0) return [];
  return [...descriptor.innerLayerCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, MAX_BLOCK_INNER_LAYER_NAMES)
    .map(([layerName]) => layerName);
}

function isMeaningfulBlockAnnotationText(text: string): boolean {
  const clean = text.trim();
  if (!clean || clean.length > 96) return false;
  if (PURE_DIMENSION_TEXT_REGEX.test(clean)) return false;
  return /[\u4e00-\u9fa5A-Za-z]/u.test(clean);
}

const SUPPORTED_TYPES = new Set(['LINE', 'ARC', 'CIRCLE', 'ELLIPSE', 'SPLINE', 'LWPOLYLINE', 'POLYLINE',
  'HATCH', 'SOLID', 'TRACE', '3DFACE', 'LEADER', 'INSERT']);

/** 两遍有界扫描：首遍只保留统计/引用，次遍直接填充可达原型的紧凑批次。 */
export async function parseCadReferenceDxfStream(
  openSource: () => Promise<Response>,
  options: CadReferenceDxfStreamOptions = {},
): Promise<CadReferenceParseResult> {
  const maxBytes = options.maxGeometryBytes ?? CAD_REFERENCE_MAX_GEOMETRY_BYTES;
  if (!Number.isFinite(maxBytes) || maxBytes <= 0) throw new Error('CAD 几何内存预算必须是正的有限字节数。');
  const header: Record<string, number> = {};
  const blocks = new Map<string, BlockDescriptor>();
  const root = new Map<string, GeometryDescriptor>();
  const rootInserts: DxfInsertEntityRecord[] = [];
  let metadataBytes = 0;
  const reserveMetadata = (bytes: number) => {
    metadataBytes += bytes;
    enforceBudget(metadataBytes, maxBytes);
  };
  const agvExtractor = options.agvMap ? createNdc8AgvMapExtractor(reserveMetadata) : null;
  const annotations: CadReferenceAnnotation[] | undefined = options.includeAnnotations || agvExtractor ? [] : undefined;
  const fillCircles: CadReferenceFillCircle[] = [];
  const layerColors = new Map<string, string>();
  const first = await scanSource(openSource, options, 0, header, {
    rawEntity: annotations ? (type, groups, entity, owner) => {
      if (type === 'LAYER') {
        const layerColor = readCadLayerColor(groups);
        if (layerColor) {
          reserveMetadata(128 + layerColor[0].length * 2);
          layerColors.set(...layerColor);
        }
        return;
      }
      if (!owner) {
        agvExtractor?.addEntity(type, groups, entity);
        if (type === 'HATCH') {
          const circle = readNdc8PointFill(groups);
          if (circle) { reserveMetadata(128); fillCircles.push(circle); }
          return;
        }
      }
      if (type !== 'TEXT' && type !== 'MTEXT') return;
      const annotation = readCadReferenceAnnotation(type, groups);
      if (!annotation) return;
      if (owner) {
        if (!isMeaningfulBlockAnnotationText(annotation.text)) return;
        const block = blocks.get(owner.name);
        if (!block) return;
        if (!block.innerAnnotations) block.innerAnnotations = [];
        if (block.innerAnnotations.length >= 64) return;
        reserveMetadata(256 + 2 * annotation.text.length);
        block.innerAnnotations.push({
          ...annotation,
          x: annotation.x - owner.x,
          y: annotation.y - owner.y,
        });
        return;
      }
      reserveMetadata(512 + 2 * annotation.text.length);
      annotations.push(annotation);
    } : undefined,
    block(info) {
      reserveMetadata(1024 + info.name.length * 2);
      blocks.set(info.name, { ...info, geometry: createDescriptor(`block:${info.index}`, '__BLOCK__', info.name), inserts: [] });
    },
    entity(entity, owner) {
      if (entity.type === 'INSERT') {
        reserveMetadata(512 + (String(entity.layer ?? '').length + String((entity as DxfInsertEntityRecord).block ?? '').length) * 2);
        (owner ? blocks.get(owner.name)!.inserts : rootInserts).push(entity as DxfInsertEntityRecord);
        return;
      }
      const name = readDxfEntityLayerName(entity);
      const descriptor = owner ? blocks.get(owner.name)!.geometry : root.get(name) ?? createDescriptor(`root:${name}`, name);
      if (owner) {
        recordInnerLayerName(descriptor, name);
      }
      if (!owner && !root.has(name)) {
        reserveMetadata(512 + name.length * 2);
        root.set(name, descriptor);
      }
      consumeEntity(entity, owner ?? { x: 0, y: 0 }, (points, firstPolyline) => {
        for (const point of points) descriptor.bounds = expandBounds(descriptor.bounds, point.x, point.y);
        descriptor.clusters.addPolyline(points);
        planPolyline(descriptor, points.length, firstPolyline, reserveMetadata);
      });
    },
  });

  const detected = resolveDxfUnitInfo(header);
  const unit = options.unitScaleToMeters === undefined || options.unitScaleToMeters === detected.unitScaleToMeters
    ? detected : createLegacyCadReferenceUnitInfo(options.unitScaleToMeters);
  const agvMap = options.agvMap && agvExtractor?.finish({ ...options.agvMap, unitScaleToMeters: unit.unitScaleToMeters });
  const rawBlockEnvelopes: RawStreamBlockEnvelope[] = [];
  collectUses(blocks, rootInserts, options.signal, reserveMetadata, unit.unitScaleToMeters, annotations, rawBlockEnvelopes);
  const descriptors = [...root.values(), ...[...blocks.values()].filter((block) => block.geometry.uses.size > 0).map((block) => block.geometry)]
    .filter((descriptor) => descriptor.batches.length > 0);
  const drawingBounds = calculateBounds(root, descriptors);
  const { center, contentBounds: originalContentBounds } = resolveStreamingLayoutBounds(
    drawingBounds,
    root,
    descriptors,
  );
  const estimatedMemoryBytes = estimateMemory(descriptors, metadataBytes);
  enforceBudget(estimatedMemoryBytes, maxBytes);
  options.onProgress?.({ percent: 45, detail: `扫描完成，预计几何内存 ${(estimatedMemoryBytes / 1024 ** 2).toFixed(1)} MiB；生成线稿` });
  throwIfAborted(options.signal);

  await scanSource(openSource, options, 1, {}, {
    block() {},
    entity(entity, owner) {
      if (entity.type === 'INSERT') return;
      const descriptor = owner ? blocks.get(owner.name)?.geometry : root.get(readDxfEntityLayerName(entity));
      if (!descriptor || (owner && (blocks.get(owner.name)?.index !== owner.index || descriptor.uses.size === 0))) return;
      consumeEntity(entity, owner ?? { x: 0, y: 0 }, (points) => {
        writePolyline(descriptor, points, owner ? { x: 0, y: 0 } : center, unit.unitScaleToMeters, !owner);
      });
    },
  }, first);
  const layers = packLayers(descriptors, center, unit.unitScaleToMeters, root, options.signal);
  const summary = summarizeLayers(layers);
  options.onProgress?.({ percent: 90, detail: `线稿生成完成：${summary.polylineCount.toLocaleString()} 条折线` });
  const scale = unit.unitScaleToMeters;
  const bounds = createCenteredCadReferenceBounds(
    drawingBounds,
    center,
    scale,
    CAD_REFERENCE_GRID_Y_OFFSET_METERS,
  );
  const contentBounds = originalContentBounds
    ? createCenteredCadReferenceBounds(
        originalContentBounds,
        center,
        scale,
        CAD_REFERENCE_GRID_Y_OFFSET_METERS,
      )
    : undefined;
  const blockEnvelopes: CadReferenceBlockEnvelope[] = rawBlockEnvelopes.map((env) => ({
    blockName: env.blockName,
    layerName: env.layerName,
    centerX: (env.centerX - center.x) * scale,
    centerZ: (env.centerY - center.y) * scale,
    widthMeters: Math.max(0.05, env.widthRaw * scale),
    depthMeters: Math.max(0.05, env.depthRaw * scale),
    rotationY: env.rotationY,
    innerLayerNames: env.innerLayerNames,
    childInsertCount: env.childInsertCount,
    entityCount: env.entityCount,
  }));
  const result: CadReferenceParseResult = {
    ...unit,
    ...summary,
    bounds,
    ...(contentBounds ? { contentBounds } : {}),
    layers,
    ...(blockEnvelopes.length > 0 ? { blockEnvelopes } : {}),
    budgetLimited: false,
    estimatedMemoryBytes,
  };
  if (annotations) {
    result.agvMapOrigin = { x: center.x * scale, y: center.y * scale };
    result.annotations = annotations.map(annotation => ({
      ...annotation,
      x: (annotation.x - center.x) * scale,
      y: (annotation.y - center.y) * scale,
      height: annotation.height * scale,
    }));
    result.fillCircles = fillCircles.map(({ x, y, radius }) => ({ x: (x - center.x) * scale, y: (y - center.y) * scale, radius: radius * scale }));
    result.layerColors = layerColors;
  }
  if (agvMap) result.agvMap = agvMap;
  return result;
}

function createDescriptor(key: string, name: string, blockName?: string): GeometryDescriptor {
  return {
    key,
    name,
    ...(blockName ? { blockName } : {}),
    bounds: null,
    clusters: new CadSpatialClusterAccumulator(),
    batches: [],
    uses: new Map(),
    chunks: [],
    writeBatch: 0,
    writePoints: 0,
    writePolylines: 0,
  };
}

/** 完整保留长线，在续段开头重复一个衔接点；逻辑统计只计原始点和折线。 */
function visitPolylineSegments(
  pointCount: number,
  current: () => { points: number; polylines: number },
  nextBatch: () => void,
  append: (start: number, count: number) => void,
): void {
  let start = 0;
  while (start < pointCount - 1) {
    const used = current();
    if (CAD_REFERENCE_MAX_BATCH_POINTS - used.points < 2 || used.polylines >= CAD_REFERENCE_MAX_BATCH_POLYLINES) {
      nextBatch();
      continue;
    }
    const count = Math.min(pointCount - start, CAD_REFERENCE_MAX_BATCH_POINTS - used.points);
    append(start, count);
    if (start + count === pointCount) return;
    start += count - 1;
  }
}

function planPolyline(descriptor: GeometryDescriptor, count: number, firstPolyline: boolean, reserve: (bytes: number) => void): void {
  const newBatch = () => {
    reserve(256);
    descriptor.batches.push({ physicalPoints: 0, physicalPolylines: 0, entityCount: 0, polylineCount: 0, pointCount: 0 });
  };
  if (descriptor.batches.length === 0) newBatch();
  visitPolylineSegments(count, () => {
    const batch = descriptor.batches[descriptor.batches.length - 1];
    return { points: batch.physicalPoints, polylines: batch.physicalPolylines };
  }, newBatch, (start, points) => {
    const batch = descriptor.batches[descriptor.batches.length - 1];
    batch.physicalPoints += points;
    batch.physicalPolylines += 1;
    batch.pointCount += points - (start === 0 ? 0 : 1);
    if (start === 0) {
      batch.polylineCount += 1;
      if (firstPolyline) batch.entityCount += 1;
    }
  });
}

function writePolyline(descriptor: GeometryDescriptor, points: CadReferencePoint2D[], center: CadReferencePoint2D, scale: number, root: boolean): void {
  visitPolylineSegments(points.length,
    () => ({ points: descriptor.writePoints, polylines: descriptor.writePolylines }),
    () => { descriptor.writeBatch += 1; descriptor.writePoints = 0; descriptor.writePolylines = 0; },
    (start, count) => {
      const batch = descriptor.batches[descriptor.writeBatch];
      if (!batch || descriptor.writePoints + count > batch.physicalPoints || descriptor.writePolylines >= batch.physicalPolylines) {
        throw new Error('CAD 两遍扫描的几何统计不一致，文件可能已变化。');
      }
      const chunk = descriptor.chunks[descriptor.writeBatch] ?? {
        positions: new Float32Array(batch.physicalPoints * 3), counts: new Uint32Array(batch.physicalPolylines),
      };
      descriptor.chunks[descriptor.writeBatch] = chunk;
      chunk.counts[descriptor.writePolylines++] = count;
      for (let index = start; index < start + count; index += 1) {
        const offset = descriptor.writePoints++ * 3;
        chunk.positions[offset] = (points[index].x - center.x) * scale;
        chunk.positions[offset + 1] = root ? CAD_REFERENCE_GRID_Y_OFFSET_METERS : 0;
        chunk.positions[offset + 2] = (points[index].y - center.y) * scale;
      }
    });
}

function consumeEntity(entity: DxfEntityRecord, base: CadReferencePoint2D,
  callback: (points: CadReferencePoint2D[], firstPolyline: boolean) => void): void {
  enforceEntityExpansion(entity);
  let contributed = false;
  for (const raw of convertDxfEntityToPolylines(entity, base)) {
    if (raw.length > MAX_ENTITY_POINTS) throw new Error('CAD 单实体离散点数超过安全上限。');
    const points = raw.filter((point) => Number.isFinite(point.x) && Number.isFinite(point.y)
      && Math.abs(point.x) <= CAD_REFERENCE_MAX_ABSOLUTE_COORDINATE && Math.abs(point.y) <= CAD_REFERENCE_MAX_ABSOLUTE_COORDINATE);
    if (points.length < 2) continue;
    callback(points, !contributed);
    contributed = true;
  }
}

function enforceEntityExpansion(entity: DxfEntityRecord): void {
  const record = entity as unknown as Record<string, unknown>;
  if (entity.type === 'ARC' || entity.type === 'ELLIPSE') {
    // 原转换器通过逐圈增加 endAngle 正规化；异常角度会使它停滞或分配过多点，必须提前拒绝。
    const start = readNumber(record.startAngle, 0);
    const end = readNumber(record.endAngle, Math.PI * 2);
    const angleLimit = (MAX_ENTITY_POINTS - 1) * Math.PI / 36;
    if (Math.abs(start) > angleLimit || Math.abs(end) > angleLimit || end - start > angleLimit) {
      throw new Error('CAD 单实体角度或离散点数超过安全上限。');
    }
  }
  if (entity.type === 'SPLINE') {
    const controls = Array.isArray(record.controlPoints) ? record.controlPoints.length : 0;
    const knots = Array.isArray(record.knots) ? record.knots.length : 0;
    const degree = Math.max(1, Math.floor(readNumber(record.degree, 1)));
    const segments = Math.min(96, Math.max(8, (controls - 1) * 3));
    if (degree < controls && knots >= controls + degree + 1 && (segments + 1) * (degree * degree + controls) > 16_000_000) {
      throw new Error('CAD 单实体样条计算量超过安全上限。');
    }
  }
  let points = 0;
  const countVertices = (vertices: unknown) => {
    if (!Array.isArray(vertices)) return;
    for (const vertex of vertices) {
      const bulge = typeof vertex === 'object' && vertex !== null ? (vertex as { bulge?: number }).bulge : 0;
      points += bulge ? 73 : 1;
    }
  };
  countVertices(record.vertices);
  if (entity.type === 'HATCH') {
    const loops = (record.boundary as { loops?: Array<{ entities?: Array<{ points?: unknown }> }> } | undefined)?.loops;
    for (const loop of loops ?? []) for (const boundary of loop.entities ?? []) countVertices(boundary.points);
  }
  if (points > MAX_ENTITY_POINTS) throw new Error('CAD 单实体离散点数超过安全上限。');
}

/** CPU 位置/计数、GPU 顶点/索引及索引生成缓冲区逐批核算；矩阵 CPU 共享、GPU 每网格独立。 */
function estimateMemory(descriptors: GeometryDescriptor[], metadataBytes: number): number {
  let bytes = metadataBytes;
  for (const descriptor of descriptors) {
    const groupCount = descriptor.uses.size || 1;
    const instances = [...descriptor.uses.values()].reduce((sum, transforms) => sum + transforms.length, 0);
    bytes += instances * 64;
    // 多显示组渲染时合并矩阵，额外 CPU 缓冲区跨原型批次共享。
    if (groupCount > 1) bytes += instances * 64;
    for (const batch of descriptor.batches) {
      bytes += batch.physicalPoints * 24 + batch.physicalPolylines * 4;
      bytes += (batch.physicalPoints - batch.physicalPolylines) * 8;
      bytes += groupCount * MESH_OVERHEAD_BYTES + instances * 64;
    }
  }
  return bytes;
}

function enforceBudget(bytes: number, maxBytes: number): void {
  if (bytes > maxBytes || !Number.isSafeInteger(bytes)) {
    throw new Error(`CAD 几何内存预算不足：预计 ${(bytes / 1024 ** 2).toFixed(1)} MiB，安全预算 ${(maxBytes / 1024 ** 2).toFixed(1)} MiB；未截断图纸。`);
  }
}

function collectUses(
  blocks: Map<string, BlockDescriptor>,
  inserts: DxfInsertEntityRecord[],
  signal: AbortSignal | undefined,
  reserve: (bytes: number) => void,
  unitScaleToMeters: number,
  expandedAnnotations?: CadReferenceAnnotation[],
  rawBlockEnvelopes?: RawStreamBlockEnvelope[],
): void {
  type BlockDeepSummary = {
    bounds: Bounds2D | null;
    innerLayerCounts: Map<string, number>;
    totalEntityCount: number;
    childInsertCount: number;
  };
  const deepCache = new Map<string, BlockDeepSummary>();
  const getBlockDeepSummary = (
    blockName: string,
    visiting: Set<string>,
    depth: number,
  ): BlockDeepSummary => {
    const cached = deepCache.get(blockName);
    if (cached) return cached;
    if (depth > CAD_REFERENCE_MAX_INSERT_DEPTH || visiting.has(blockName)) {
      return { bounds: null, innerLayerCounts: new Map(), totalEntityCount: 0, childInsertCount: 0 };
    }
    const block = blocks.get(blockName);
    if (!block) {
      return { bounds: null, innerLayerCounts: new Map(), totalEntityCount: 0, childInsertCount: 0 };
    }
    visiting.add(blockName);
    const innerLayerCounts = new Map<string, number>(block.geometry.innerLayerCounts ?? []);
    let bounds: Bounds2D | null = block.geometry.bounds ? { ...block.geometry.bounds } : null;
    let totalEntityCount = block.geometry.batches.reduce((sum, b) => sum + b.entityCount, 0);
    let childInsertCount = block.inserts.length;

    for (const childIns of block.inserts) {
      const childName = typeof childIns.block === 'string' ? childIns.block : '';
      const childLayer = readDxfEntityLayerName(childIns);
      if (childLayer && childLayer !== '0') {
        innerLayerCounts.set(childLayer, (innerLayerCounts.get(childLayer) ?? 0) + 1);
      }
      const childSum = getBlockDeepSummary(childName, visiting, depth + 1);
      const childTransforms = insertTransforms(childIns, block);
      totalEntityCount += childSum.totalEntityCount * childTransforms.length;
      childInsertCount += childSum.childInsertCount;
      for (const [k, cnt] of childSum.innerLayerCounts) {
        if (innerLayerCounts.has(k) || innerLayerCounts.size < MAX_BLOCK_INNER_LAYER_NAMES * 2) {
          innerLayerCounts.set(k, (innerLayerCounts.get(k) ?? 0) + cnt);
        }
      }
      if (childSum.bounds) {
        for (const t of childTransforms) {
          for (const x of [childSum.bounds.minX, childSum.bounds.maxX]) {
            for (const y of [childSum.bounds.minY, childSum.bounds.maxY]) {
              bounds = expandBounds(bounds, t[0] * x + t[2] * y + t[4], t[1] * x + t[3] * y + t[5]);
            }
          }
        }
      }
    }
    visiting.delete(blockName);
    const result: BlockDeepSummary = { bounds, innerLayerCounts, totalEntityCount, childInsertCount };
    deepCache.set(blockName, result);
    return result;
  };
  const sortLayerCounts = (counts: Map<string, number>): string[] =>
    [...counts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, MAX_BLOCK_INNER_LAYER_NAMES)
      .map(([k]) => k);

  type State = {
    inserts: DxfInsertEntityRecord[];
    base: CadReferencePoint2D;
    transform: Affine2D;
    layer: string | null;
    topLevelBlockName: string | null;
    path: string[];
    depth: number;
  };
  const stack: State[] = [
    { inserts, base: { x: 0, y: 0 }, transform: IDENTITY, layer: null, topLevelBlockName: null, path: [], depth: 0 },
  ];
  let appendedBlockAnnotations = 0;
  while (stack.length > 0) {
    throwIfAborted(signal);
    const state = stack.pop()!;
    for (const insert of state.inserts) {
      const name = typeof insert.block === 'string' ? insert.block : '';
      const block = blocks.get(name);
      if (!block || state.depth >= CAD_REFERENCE_MAX_INSERT_DEPTH || state.path.includes(name)) continue;
      const insertLayer = readDxfEntityLayerName(insert);
      const layer = state.layer ?? insertLayer;
      const topLevelBlockName = state.topLevelBlockName ?? name;
      if (insertLayer && insertLayer !== '0') {
        recordInnerLayerName(block.geometry, insertLayer);
      }
      const deepSum = getBlockDeepSummary(name, new Set(), 0);
      const deepInnerLayers = sortLayerCounts(deepSum.innerLayerCounts);
      if (deepInnerLayers.length > 0 && !block.geometry.deepInnerLayerNames) {
        block.geometry.deepInnerLayerNames = deepInnerLayers;
      }
      if (block.geometry.minInsertDepth === undefined || state.depth < block.geometry.minInsertDepth) {
        block.geometry.minInsertDepth = state.depth;
      }
      if (!block.geometry.topLevelBlocks) {
        block.geometry.topLevelBlocks = new Set();
      }
      if (block.geometry.topLevelBlocks.size < 4) {
        block.geometry.topLevelBlocks.add(topLevelBlockName);
      }

      for (const local of insertTransforms(insert, state.base)) {
        const transform = multiplyAffine(state.transform, local);
        if (
          rawBlockEnvelopes &&
          state.depth <= 1 &&
          block.inserts.length > 0 &&
          deepSum.bounds &&
          rawBlockEnvelopes.length < MAX_STREAM_BLOCK_ENVELOPES
        ) {
          const localW = deepSum.bounds.maxX - deepSum.bounds.minX;
          const localH = deepSum.bounds.maxY - deepSum.bounds.minY;
          const localCx = (deepSum.bounds.minX + deepSum.bounds.maxX) / 2;
          const localCy = (deepSum.bounds.minY + deepSum.bounds.maxY) / 2;
          const sa = Math.hypot(transform[0], transform[1]);
          const sb = Math.hypot(transform[2], transform[3]);
          const worldW = localW * sa * unitScaleToMeters;
          const worldH = localH * sb * unitScaleToMeters;
          const maxDim = Math.max(worldW, worldH);
          const minDim = Math.min(worldW, worldH);
          if (maxDim >= 0.35 && maxDim <= 45 && minDim >= 0.15) {
            reserve(256);
            rawBlockEnvelopes.push({
              blockName: name,
              layerName: layer,
              centerX: transform[0] * localCx + transform[2] * localCy + transform[4],
              centerY: transform[1] * localCx + transform[3] * localCy + transform[5],
              widthRaw: localW * sa,
              depthRaw: localH * sb,
              rotationY: Math.atan2(-transform[1], transform[0]),
              innerLayerNames: deepInnerLayers,
              childInsertCount: deepSum.childInsertCount,
              entityCount: deepSum.totalEntityCount,
            });
          }
        }
        if (block.geometry.batches.length > 0) {
          reserve(128);
          const uses = block.geometry.uses.get(layer) ?? [];
          uses.push(transform);
          block.geometry.uses.set(layer, uses);
        }
        if (
          expandedAnnotations &&
          block.innerAnnotations?.length &&
          appendedBlockAnnotations < MAX_BLOCK_INNER_ANNOTATIONS
        ) {
          const sx = Math.hypot(transform[0], transform[1]) || 1;
          const rotAdd = Math.atan2(transform[1], transform[0]);
          for (const ann of block.innerAnnotations) {
            if (appendedBlockAnnotations >= MAX_BLOCK_INNER_ANNOTATIONS) break;
            const wx = transform[0] * ann.x + transform[2] * ann.y + transform[4];
            const wy = transform[1] * ann.x + transform[3] * ann.y + transform[5];
            if (!Number.isFinite(wx) || !Number.isFinite(wy)) continue;
            reserve(256);
            expandedAnnotations.push({
              ...ann,
              layerName: ann.layerName && ann.layerName !== '0' ? ann.layerName : layer,
              x: wx,
              y: wy,
              height: Math.max(0.01, ann.height * sx),
              rotationRadians: ann.rotationRadians + rotAdd,
            });
            appendedBlockAnnotations += 1;
          }
        }
        if (block.inserts.length > 0) {
          // 引用展开也纳入同一预算，防止层层阵列在几何分配前耗尽内存。
          reserve(128 + (state.path.length + 1) * 8);
          stack.push({
            inserts: block.inserts,
            base: block,
            transform,
            layer,
            topLevelBlockName,
            path: [...state.path, name],
            depth: state.depth + 1,
          });
        }
      }
    }
  }
}

function insertTransforms(insert: DxfInsertEntityRecord, base: CadReferencePoint2D): Affine2D[] {
  const rows = Math.max(1, Math.floor(readNumber(insert.rowCount, 1)));
  const columns = Math.max(1, Math.floor(readNumber(insert.columnCount, 1)));
  const total = rows * columns;
  if (total > CAD_REFERENCE_MAX_INSERT_ARRAY_INSTANCES) throw new Error(`INSERT 阵列包含 ${total} 个实例，超过单阵列安全上限 ${CAD_REFERENCE_MAX_INSERT_ARRAY_INSTANCES}。`);
  const rotation = readNumber(insert.rotation, 0) / 180 * Math.PI;
  const cos = Math.cos(rotation);
  const sin = Math.sin(rotation);
  const result: Affine2D[] = [];
  for (let row = 0; row < rows; row += 1) for (let column = 0; column < columns; column += 1) {
    const rowSpacing = readNumber(insert.rowSpacing, 0) * row;
    const columnSpacing = readNumber(insert.columnSpacing, 0) * column;
    let transform: Affine2D = [cos * readNumber(insert.scaleX, 1), sin * readNumber(insert.scaleX, 1),
      -sin * readNumber(insert.scaleY, 1), cos * readNumber(insert.scaleY, 1),
      readNumber(insert.x, 0) - base.x - sin * rowSpacing + cos * columnSpacing,
      readNumber(insert.y, 0) - base.y + cos * rowSpacing + sin * columnSpacing];
    if (readNumber(insert.extrusionZ, 1) === -1) transform = [-transform[0], transform[1], -transform[2], transform[3], -transform[4], transform[5]];
    result.push(transform);
  }
  return result;
}

function multiplyAffine(parent: Affine2D, child: Affine2D): Affine2D {
  return [parent[0] * child[0] + parent[2] * child[1], parent[1] * child[0] + parent[3] * child[1],
    parent[0] * child[2] + parent[2] * child[3], parent[1] * child[2] + parent[3] * child[3],
    parent[0] * child[4] + parent[2] * child[5] + parent[4], parent[1] * child[4] + parent[3] * child[5] + parent[5]];
}

function calculateBounds(root: Map<string, GeometryDescriptor>, descriptors: GeometryDescriptor[]): Bounds2D {
  let bounds: Bounds2D | null = null;
  for (const descriptor of root.values()) bounds = mergeBounds(bounds, descriptor.bounds);
  for (const descriptor of descriptors) {
    if (!descriptor.bounds) continue;
    const local = descriptor.bounds;
    for (const uses of descriptor.uses.values()) for (const transform of uses) {
      for (const x of [local.minX, local.maxX]) for (const y of [local.minY, local.maxY]) {
        bounds = expandBounds(bounds, transform[0] * x + transform[2] * y + transform[4], transform[1] * x + transform[3] * y + transform[5]);
      }
    }
  }
  if (!bounds) throw new Error('DXF 中没有可显示的线稿图元。');
  return bounds;
}

function packLayers(descriptors: GeometryDescriptor[], center: CadReferencePoint2D, scale: number,
  root: Map<string, GeometryDescriptor>, signal: AbortSignal | undefined): CadReferenceGeometryLayer[] {
  const layers: CadReferenceGeometryLayer[] = [];
  for (const descriptor of descriptors) {
    throwIfAborted(signal);
    if (descriptor.chunks.length !== descriptor.batches.length) throw new Error('CAD 两遍扫描的几何统计不一致，文件可能已变化。');
    const matricesByLayer = new Map<string, Float32Array>();
    for (const [name, transforms] of descriptor.uses) {
      const matrices = new Float32Array(transforms.length * 16);
      transforms.forEach((transform, index) => {
        matrices.set([transform[0], 0, transform[1], 0, 0, 1, 0, 0, transform[2], 0, transform[3], 0,
          (transform[4] - center.x) * scale, CAD_REFERENCE_GRID_Y_OFFSET_METERS, (transform[5] - center.y) * scale, 1], index * 16);
      });
      matricesByLayer.set(name, matrices);
    }
    const groups = root.get(descriptor.name) === descriptor ? [[descriptor.name, undefined] as const] : [...matricesByLayer.entries()];
    const ownInnerLayers = getSortedInnerLayerNames(descriptor);
    const innerLayerNames =
      ownInnerLayers.length > 0 ? ownInnerLayers : (descriptor.deepInnerLayerNames ?? []);
    const singleTopLevelBlockName =
      descriptor.topLevelBlocks && descriptor.topLevelBlocks.size === 1
        ? [...descriptor.topLevelBlocks][0]
        : undefined;
    descriptor.chunks.forEach((chunk, index) => {
      const batch = descriptor.batches[index];
      for (const [name, matrices] of groups) {
        const instances = matrices ? matrices.length / 16 : 1;
        layers.push({
          name,
          ...(descriptor.blockName ? { blockName: descriptor.blockName } : {}),
          ...(innerLayerNames.length > 0 ? { innerLayerNames } : {}),
          ...(singleTopLevelBlockName ? { topLevelBlockName: singleTopLevelBlockName } : {}),
          ...(descriptor.minInsertDepth !== undefined ? { insertDepth: descriptor.minInsertDepth } : {}),
          positions: chunk.positions,
          polylinePointCounts: chunk.counts,
          geometryKey: `${descriptor.key}:${index}`,
          isChunk: true,
          ...(matrices ? { instanceMatrices: matrices, instanceCount: instances } : {}),
          entityCount: batch.entityCount * instances,
          polylineCount: batch.polylineCount * instances,
          pointCount: batch.pointCount * instances,
        });
      }
    });
  }
  return layers;
}

function summarizeLayers(layers: CadReferenceGeometryLayer[]): { layerStats: CadReferenceLayerStat[]; polylineCount: number; pointCount: number } {
  const stats = new Map<string, CadReferenceLayerStat>();
  let polylineCount = 0;
  let pointCount = 0;
  for (const layer of layers) {
    const stat = stats.get(layer.name) ?? { name: layer.name, entityCount: 0, polylineCount: 0, pointCount: 0 };
    stat.entityCount += layer.entityCount;
    stat.polylineCount += layer.polylineCount;
    stat.pointCount += layer.pointCount;
    stats.set(layer.name, stat);
    polylineCount += layer.polylineCount;
    pointCount += layer.pointCount;
  }
  return { layerStats: [...stats.values()], polylineCount, pointCount };
}

function resolveStreamingLayoutBounds(
  drawingBounds: Bounds2D,
  root: Map<string, GeometryDescriptor>,
  descriptors: GeometryDescriptor[],
): ReturnType<typeof resolveCadReferenceLayoutBounds> {
  const globalClusters = createGlobalCadClusterAccumulator();
  for (const descriptor of root.values()) {
    for (const cluster of descriptor.clusters.getClusters()) {
      globalClusters.addBox(cluster.minX, cluster.minY, cluster.maxX, cluster.maxY, cluster.weight);
    }
  }
  for (const descriptor of descriptors) {
    if (descriptor.uses.size === 0) continue;
    const localClusters = descriptor.clusters.getClusters();
    for (const uses of descriptor.uses.values()) {
      for (const transform of uses) {
        for (const cluster of localClusters) {
          globalClusters.addTransformedCluster(cluster, transform);
        }
      }
    }
  }
  return resolveCadReferenceLayoutBounds(drawingBounds, globalClusters.getClusters());
}

function expandBounds(bounds: Bounds2D | null, x: number, y: number): Bounds2D {
  if (!bounds) return { minX: x, minY: y, maxX: x, maxY: y };
  bounds.minX = Math.min(bounds.minX, x); bounds.maxX = Math.max(bounds.maxX, x);
  bounds.minY = Math.min(bounds.minY, y); bounds.maxY = Math.max(bounds.maxY, y);
  return bounds;
}

function mergeBounds(left: Bounds2D | null, right: Bounds2D | null): Bounds2D | null {
  if (!right) return left;
  if (!left) return { ...right };
  expandBounds(left, right.minX, right.minY); expandBounds(left, right.maxX, right.maxY);
  return left;
}

function readNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new DOMException('CAD 导入已取消。', 'AbortError');
}

/** 同步 tokenizer 每块处理所有 group；每次异步读取不产生逐 group Promise。 */
class StreamingScanner {
  private tail = '';
  private code: number | null = null;
  private section = '';
  private sectionPending = false;
  private variable = '';
  private blockHeader: BlockHeader | null = null;
  private blockStarted = false;
  private blockIndex = 0;
  private type = '';
  private groups: DxfGroupPair[] = [];
  private entityCharacters = 0;

  constructor(private readonly header: Record<string, number>, private readonly callbacks: ScanCallbacks) {}

  push(text: string, final = false): void {
    let start = 0;
    while (start < text.length) {
      const newline = text.indexOf('\n', start);
      if (newline < 0) break;
      const end = newline > start && text.charCodeAt(newline - 1) === 13 ? newline - 1 : newline;
      const part = text.slice(start, end);
      if (this.tail.length + part.length > MAX_LINE_CHARACTERS) throw new Error('CAD 文本行长度超过安全上限。');
      const line = this.tail ? this.tail + part : part;
      this.tail = '';
      this.line(line);
      start = newline + 1;
    }
    this.tail += text.slice(start);
    if (this.tail.length > MAX_LINE_CHARACTERS) throw new Error('CAD 文本行长度超过安全上限。');
    if (final) {
      if (this.tail.length > 0) this.line(this.tail.replace(/\r$/, ''));
      this.tail = '';
      if (this.code !== null) throw new Error('CAD/DXF 组码记录不完整。');
      this.flushEntity();
    }
  }

  private line(line: string): void {
    if (this.code === null) {
      if (!line.trim()) return;
      this.code = Number.parseInt(line, 10);
      if (!Number.isFinite(this.code)) throw new Error('CAD/DXF 包含无效组码。');
    } else {
      const code = this.code;
      this.code = null;
      const isLabelText = (code === 1 && this.type === 'TEXT') ||
        ((code === 1 || code === 3) && this.type === 'MTEXT');
      this.group(code, isLabelText ? line.replace(/\r$/u, '') : line.trim());
    }
  }

  private group(code: number, value: string): void {
    if (code === 0) {
      if (this.type === 'POLYLINE' && (value === 'VERTEX' || value === 'SEQEND')) {
        this.append(code, value);
        if (value === 'SEQEND') this.flushEntity();
        return;
      }
      this.flushEntity();
      if (this.blockHeader && !this.blockStarted) {
        this.callbacks.block(this.blockHeader);
        this.blockStarted = true;
      }
      if (value === 'SECTION') { this.sectionPending = true; this.section = ''; return; }
      if (value === 'ENDSEC') { this.section = ''; this.blockHeader = null; return; }
      if (this.section === 'BLOCKS' && value === 'BLOCK') {
        this.blockHeader = { name: '', x: 0, y: 0, index: this.blockIndex++ };
        this.blockStarted = false;
        return;
      }
      if (value === 'ENDBLK') { this.blockHeader = null; return; }
      const readText =
        (this.section === 'ENTITIES' || (this.section === 'BLOCKS' && Boolean(this.blockHeader))) &&
        this.callbacks.rawEntity &&
        (value === 'TEXT' || value === 'MTEXT');
      const readLayer = this.section === 'TABLES' && this.callbacks.rawEntity && value === 'LAYER';
      if (readLayer || readText || ((this.section === 'ENTITIES' || (this.section === 'BLOCKS' && this.blockHeader)) && SUPPORTED_TYPES.has(value))) this.type = value;
      return;
    }
    if (this.sectionPending && code === 2) { this.section = value; this.sectionPending = false; return; }
    if (this.section === 'HEADER') {
      if (code === 9) this.variable = value.replace(/^\$/, '').toUpperCase();
      else if ((this.variable === 'INSUNITS' || this.variable === 'MEASUREMENT') && Number.isFinite(Number(value))) {
        this.header[this.variable] = Number(value); this.variable = '';
      }
      return;
    }
    if (this.blockHeader && !this.blockStarted) {
      if (code === 2 || code === 3) this.blockHeader.name = value || this.blockHeader.name;
      if (code === 10) this.blockHeader.x = Number(value) || 0;
      if (code === 20) this.blockHeader.y = Number(value) || 0;
      return;
    }
    if (this.type) this.append(code, value);
  }

  private append(code: number, value: string): void {
    if (this.groups.length >= MAX_ENTITY_GROUPS) throw new Error('CAD 单实体组码数量超过安全上限。');
    this.entityCharacters += value.length;
    if (this.entityCharacters > MAX_ENTITY_CHARACTERS) throw new Error('CAD 单实体文本长度超过安全上限。');
    this.groups.push({ code, value });
  }

  private flushEntity(): void {
    if (!this.type) return;
    const entity = SUPPORTED_TYPES.has(this.type) ? parseScannedDxfEntity(this.type, this.groups) : null;
    if (
      this.section === 'ENTITIES' ||
      this.type === 'LAYER' ||
      (this.section === 'BLOCKS' && (this.type === 'TEXT' || this.type === 'MTEXT'))
    ) {
      this.callbacks.rawEntity?.(this.type, this.groups, entity, this.blockHeader);
    }
    if (entity) this.callbacks.entity(entity, this.blockHeader);
    this.type = '';
    this.groups = [];
    this.entityCharacters = 0;
  }
}

/** 固定字节窗口校验不依赖 HTTP chunk 边界；未知 Content-Length 同样流式读取。 */
async function scanSource(openSource: () => Promise<Response>, options: CadReferenceDxfStreamOptions, pass: 0 | 1,
  header: Record<string, number>, callbacks: ScanCallbacks, expected?: Fingerprint): Promise<Fingerprint> {
  throwIfAborted(options.signal);
  const response = await openSource();
  const headers = ['content-length', 'etag', 'last-modified'].map((name) => response.headers.get(name) ?? '');
  const reader = response.body?.getReader();
  if (!reader) throw new Error('CAD 文件没有可读取的字节流。');
  const abort = () => { void reader.cancel().catch(() => {}); };
  options.signal?.addEventListener('abort', abort, { once: true });
  try {
    throwIfAborted(options.signal);
    if (!response.ok) throw new Error(`CAD 文件读取失败（HTTP ${response.status}）。`);
    if (expected && headers.some((value, index) => value !== expected.headers[index])) throw new Error('CAD 两遍读取的文件头发生变化，无法保证图纸一致。');
    const scanner = new StreamingScanner(header, callbacks);
    const decoder = createCadDxfStreamDecoder();
    const hashes: number[] = [];
    let bytes = 0;
    let hash = 2166136261;
    let inWindow = 0;
    let lastProgress = 0;
    const total = Number(headers[0]) || 0;
    const finishWindow = () => {
      const value = hash >>> 0;
      if (expected && expected.hashes[hashes.length] !== value) throw new Error('CAD 两遍读取的文件内容发生变化，无法保证图纸一致。');
      hashes.push(value); hash = 2166136261; inWindow = 0;
    };
    options.onProgress?.({ percent: pass === 0 ? 0 : 45, detail: pass === 0 ? '扫描 DXF 图元、块引用与包围盒' : '生成 DXF 分块线稿' });
    throwIfAborted(options.signal);
    for (;;) {
      const item = await reader.read();
      throwIfAborted(options.signal);
      if (item.done) break;
      const chunk = item.value;
      for (let offset = 0; offset < chunk.byteLength; offset += MAX_INPUT_CHUNK_BYTES) {
        const part = chunk.subarray(offset, Math.min(offset + MAX_INPUT_CHUNK_BYTES, chunk.byteLength));
        for (let index = 0; index < part.byteLength; index += 1) {
          hash = Math.imul(hash ^ part[index], 16777619);
          inWindow += 1;
          if (inWindow === HASH_WINDOW_BYTES) finishWindow();
        }
        bytes += part.byteLength;
        scanner.push(decoder.decode(part));
        if (Date.now() - lastProgress >= 250) {
          const fraction = total > 0 ? Math.min(1, bytes / total) : 0;
          options.onProgress?.({ percent: (pass === 0 ? 0 : 45) + fraction * 45,
            detail: `${pass === 0 ? '扫描 DXF' : '生成线稿'}：已读取 ${(bytes / 1024 ** 2).toFixed(1)} MiB${total ? ` / ${(total / 1024 ** 2).toFixed(1)} MiB` : ''}` });
          lastProgress = Date.now();
          throwIfAborted(options.signal);
        }
      }
    }
    if (inWindow > 0) finishWindow();
    if (expected && (bytes !== expected.bytes || hashes.length !== expected.hashes.length)) throw new Error('CAD 两遍读取的文件长度发生变化，无法保证图纸一致。');
    if (total > 0 && total !== bytes) throw new Error('CAD 文件字节流不完整，实际长度与 Content-Length 不一致。');
    scanner.push(decoder.decode(undefined, true), true);
    return { bytes, hashes, headers };
  } catch (error) {
    await reader.cancel().catch(() => {});
    throwIfAborted(options.signal);
    throw error;
  } finally {
    options.signal?.removeEventListener('abort', abort);
    reader.releaseLock();
  }
}
