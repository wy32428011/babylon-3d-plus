import type { CadSemanticRole } from '../../../../electron/shared/editorAgent.ts';
import type { CadReferenceParseResult } from '../../cad/cadReferenceCore.ts';
import {
  CAD_REFERENCE_FALLBACK_UNIT_SCALE_TO_METERS,
  createLegacyCadReferenceUnitInfo,
  formatCadReferenceUnitSummary,
  normalizeCadReferenceUnitInfo,
  type CadReferenceUnitInfo,
} from '../../cad/cadUnits.ts';
import type { AgvMapDefinition, AgvMapSceneAxis } from '../../model/agvMap.ts';
import type {
  AgvMapComponent,
  CadReferenceBounds,
  CadReferenceComponent,
  TransformComponent,
} from '../../model/components.ts';
import type { Entity } from '../../model/Entity.ts';
import type { Vector3Data } from '../../model/math.ts';
import type { SceneDocument } from '../../model/SceneDocument.ts';
import {
  createCadLayerRuleRegistry,
  type CadLayerClassificationResult,
  type CadLayerClassifierOptions,
  type CadLayerGeometryMetrics,
} from './cadLayerClassifier.ts';
import { parseRawDxfForCadAgent } from './rawDxfExtractor.ts';

export interface CadPointXZMeters {
  x: number;
  z: number;
}

export interface CadBoundsMeters {
  min: Vector3Data;
  max: Vector3Data;
  size: Vector3Data;
  center: Vector3Data;
}

export interface CadPolylineElementMeters {
  points: CadPointXZMeters[];
  closed: boolean;
  isCircleLike: boolean;
  isRectangleLike: boolean;
  lengthMeters: number;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  widthMeters: number;
  depthMeters: number;
  centerX: number;
  centerZ: number;
}

export interface CadBlockInstanceElementMeters {
  index: number;
  blockName?: string;
  centerX: number;
  centerZ: number;
  widthMeters: number;
  depthMeters: number;
  rotationY: number;
  prototypeClosed: boolean;
  prototypeCircleLike: boolean;
}

export interface CadAnnotationMeters {
  text: string;
  layerName: string;
  x: number;
  z: number;
  heightMeters: number;
  rotationY: number;
}

export interface CadAnalyzedLayer {
  layerName: string;
  classification: CadLayerClassificationResult;
  metrics: CadLayerGeometryMetrics;
  polylines: CadPolylineElementMeters[];
  instances: CadBlockInstanceElementMeters[];
  annotations: CadAnnotationMeters[];
}

export interface CadWallSegmentMeters {
  id: string;
  layerName: string;
  start: CadPointXZMeters;
  end: CadPointXZMeters;
  lengthMeters: number;
  rotationY: number;
}

export interface CadColumnFeatureMeters {
  id: string;
  layerName: string;
  position: CadPointXZMeters;
  widthMeters: number;
  depthMeters: number;
  shape: 'circle' | 'box';
  rotationY: number;
}

export interface CadRackFeatureMeters {
  id: string;
  layerName: string;
  name: string;
  position: CadPointXZMeters;
  lengthMeters: number;
  depthMeters: number;
  rotationY: number;
  inferredColumns: number;
}

export interface CadConveyorPathFeatureMeters {
  id: string;
  layerName: string;
  name: string;
  points: CadPointXZMeters[];
  totalLengthMeters: number;
  source: 'layer' | 'agvMap';
}

export interface CadZoneFeatureMeters {
  id: string;
  layerName: string;
  name: string;
  center: CadPointXZMeters;
  widthMeters: number;
  depthMeters: number;
  rotationY: number;
}

export interface CadBlockArraySummary {
  layerName: string;
  inferredRole: CadSemanticRole;
  instanceCount: number;
  avgWidthMeters: number;
  avgDepthMeters: number;
  gridRegularityScore: number;
}

export interface CadDrawingAnalysis {
  cadEntityId: string;
  drawingName: string;
  sourcePath: string;
  sourceUrl: string;
  hasDetailedGeometry: boolean;
  groundYMeters: number;
  unitInfo: CadReferenceUnitInfo;
  unitSummary: string;
  fullBoundsMeters: CadBoundsMeters;
  effectiveBoundsMeters: CadBoundsMeters;
  hasOutliers: boolean;
  totalEntities: number;
  totalPolylines: number;
  totalPoints: number;
  layers: CadAnalyzedLayer[];
  blockArrays: CadBlockArraySummary[];
  annotations: CadAnnotationMeters[];
  wallSegments: CadWallSegmentMeters[];
  columns: CadColumnFeatureMeters[];
  racks: CadRackFeatureMeters[];
  conveyorPaths: CadConveyorPathFeatureMeters[];
  zones: CadZoneFeatureMeters[];
  warnings: string[];
}

export interface CadSceneAnalysisReport {
  sceneId: string;
  sceneName: string;
  totalCadEntities: number;
  drawings: CadDrawingAnalysis[];
  primaryDrawing: CadDrawingAnalysis | null;
  warnings: string[];
}

export interface AnalyzeImportedCadOptions extends CadLayerClassifierOptions {
  cadEntityId?: string | null;
  parseResult?: CadReferenceParseResult | null;
  parseResultsByEntityId?: Readonly<Record<string, CadReferenceParseResult | undefined>>;
  parseResultsBySourceUrl?: Readonly<Record<string, CadReferenceParseResult | undefined>>;
  rawDxfByEntityId?: Readonly<Record<string, string | undefined>>;
}

export interface LoadCadParseResultsOptions {
  cadEntityId?: string | null;
  signal?: AbortSignal;
  openSource?: (sourceUrl: string) => Promise<Response>;
}

const MIN_WALL_SEGMENT_METERS = 0.25;
const CLOSED_ENDPOINT_TOLERANCE_METERS = 0.05;
const SMALL_DRAWING_SPAN_WARNING_METERS = 1.0;
const HUGE_DRAWING_SPAN_WARNING_METERS = 5000;
const OUTLIER_SPAN_RATIO_WARNING = 1.8;
const ZONE_KEYWORD_PATTERN =
  /区|车间|库|工位|产线|通道|暂存|分拣|收货|发货|装配|包装|充电|月台|zone|area|bay|station|dock|storage/iu;

function roundMeters(value: number): number {
  return Number.isFinite(value) ? Math.round(value * 10000) / 10000 : 0;
}

/** 将 CAD 实体局部米制点按实体自身 Transform（缩放、水平旋转、位移）变换到场景世界米制坐标。 */
export function transformCadLocalToSceneMeters(
  localX: number,
  localY: number,
  localZ: number,
  transform: TransformComponent,
): Vector3Data {
  const sx = Number.isFinite(transform.scale.x) ? transform.scale.x : 1;
  const sy = Number.isFinite(transform.scale.y) ? transform.scale.y : 1;
  const sz = Number.isFinite(transform.scale.z) ? transform.scale.z : 1;
  const yaw = Number.isFinite(transform.rotation.y) ? transform.rotation.y : 0;
  const cos = Math.cos(yaw);
  const sin = Math.sin(yaw);

  const scaledX = localX * sx;
  const scaledY = localY * sy;
  const scaledZ = localZ * sz;

  // Babylon 左手坐标系行向量绕 +Y 轴旋转：outX = x*cos + z*sin, outZ = -x*sin + z*cos
  const rotatedX = scaledX * cos + scaledZ * sin;
  const rotatedZ = -scaledX * sin + scaledZ * cos;

  return {
    x: roundMeters(rotatedX + (Number.isFinite(transform.position.x) ? transform.position.x : 0)),
    y: roundMeters(scaledY + (Number.isFinite(transform.position.y) ? transform.position.y : 0)),
    z: roundMeters(rotatedZ + (Number.isFinite(transform.position.z) ? transform.position.z : 0)),
  };
}

function transformCadBoundsToSceneMeters(
  bounds: CadReferenceBounds,
  transform: TransformComponent,
): CadBoundsMeters {
  const corners = [
    transformCadLocalToSceneMeters(bounds.min.x, bounds.min.y, bounds.min.z, transform),
    transformCadLocalToSceneMeters(bounds.min.x, bounds.min.y, bounds.max.z, transform),
    transformCadLocalToSceneMeters(bounds.max.x, bounds.max.y, bounds.min.z, transform),
    transformCadLocalToSceneMeters(bounds.max.x, bounds.max.y, bounds.max.z, transform),
  ];

  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let minZ = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  let maxZ = Number.NEGATIVE_INFINITY;

  for (const corner of corners) {
    if (corner.x < minX) minX = corner.x;
    if (corner.y < minY) minY = corner.y;
    if (corner.z < minZ) minZ = corner.z;
    if (corner.x > maxX) maxX = corner.x;
    if (corner.y > maxY) maxY = corner.y;
    if (corner.z > maxZ) maxZ = corner.z;
  }

  if (!Number.isFinite(minX)) {
    return {
      min: { x: 0, y: 0, z: 0 },
      max: { x: 0, y: 0, z: 0 },
      size: { x: 0, y: 0, z: 0 },
      center: { x: 0, y: 0, z: 0 },
    };
  }

  return {
    min: { x: roundMeters(minX), y: roundMeters(minY), z: roundMeters(minZ) },
    max: { x: roundMeters(maxX), y: roundMeters(maxY), z: roundMeters(maxZ) },
    size: {
      x: roundMeters(Math.max(0, maxX - minX)),
      y: roundMeters(Math.max(0, maxY - minY)),
      z: roundMeters(Math.max(0, maxZ - minZ)),
    },
    center: {
      x: roundMeters((minX + maxX) / 2),
      y: roundMeters((minY + maxY) / 2),
      z: roundMeters((minZ + maxZ) / 2),
    },
  };
}

function resolveSafeUnitInfo(
  cadRef: CadReferenceComponent,
  parseResult: CadReferenceParseResult | null,
  warnings: string[],
): CadReferenceUnitInfo {
  const sourceCode = parseResult ? parseResult.sourceUnitCode : cadRef.sourceUnitCode;
  const sourceName = parseResult ? parseResult.sourceUnitName : cadRef.sourceUnitName;
  const detection = parseResult ? parseResult.unitDetection : cadRef.unitDetection;
  const scale = parseResult ? parseResult.unitScaleToMeters : cadRef.unitScaleToMeters;

  try {
    return normalizeCadReferenceUnitInfo(sourceCode, sourceName, detection, scale);
  } catch (error) {
    const safeScale =
      typeof scale === 'number' && Number.isFinite(scale) && scale > 0
        ? scale
        : CAD_REFERENCE_FALLBACK_UNIT_SCALE_TO_METERS;
    warnings.push(
      `CAD 单位审计元数据存在不一致（${error instanceof Error ? error.message : String(error)}），已按系数 ×${safeScale} 兼容换算为米。`,
    );
    return createLegacyCadReferenceUnitInfo(safeScale);
  }
}

function evaluateGridRegularity(points: readonly CadPointXZMeters[]): number {
  if (points.length < 4) return 0;
  let minX = points[0].x;
  let maxX = points[0].x;
  let minZ = points[0].z;
  let maxZ = points[0].z;
  for (let i = 1; i < points.length; i += 1) {
    if (points[i].x < minX) minX = points[i].x;
    if (points[i].x > maxX) maxX = points[i].x;
    if (points[i].z < minZ) minZ = points[i].z;
    if (points[i].z > maxZ) maxZ = points[i].z;
  }
  const toleranceX = Math.max(0.15, (maxX - minX) * 0.025);
  const toleranceZ = Math.max(0.15, (maxZ - minZ) * 0.025);

  const countClusters = (values: number[], tolerance: number): number => {
    const sorted = [...values].sort((a, b) => a - b);
    let clusters = 1;
    let anchor = sorted[0];
    for (let i = 1; i < sorted.length; i += 1) {
      if (sorted[i] - anchor > tolerance) {
        clusters += 1;
        anchor = sorted[i];
      }
    }
    return clusters;
  };

  const xClusters = countClusters(
    points.map((p) => p.x),
    toleranceX,
  );
  const zClusters = countClusters(
    points.map((p) => p.z),
    toleranceZ,
  );
  const rawScore = 1 - (xClusters + zClusters) / (2 * points.length);
  return Math.min(1, Math.max(0, roundMeters(rawScore)));
}

function analyzePolylinePoints(points: CadPointXZMeters[]): CadPolylineElementMeters | null {
  if (points.length < 2) return null;
  let minX = points[0].x;
  let maxX = points[0].x;
  let minZ = points[0].z;
  let maxZ = points[0].z;
  let lengthMeters = 0;

  for (let i = 1; i < points.length; i += 1) {
    const prev = points[i - 1];
    const curr = points[i];
    if (curr.x < minX) minX = curr.x;
    if (curr.x > maxX) maxX = curr.x;
    if (curr.z < minZ) minZ = curr.z;
    if (curr.z > maxZ) maxZ = curr.z;
    lengthMeters += Math.hypot(curr.x - prev.x, curr.z - prev.z);
  }

  const first = points[0];
  const last = points[points.length - 1];
  const endDistance = Math.hypot(last.x - first.x, last.z - first.z);
  const closed = points.length >= 4 && endDistance <= CLOSED_ENDPOINT_TOLERANCE_METERS;
  const widthMeters = Math.max(0, maxX - minX);
  const depthMeters = Math.max(0, maxZ - minZ);
  const centerX = (minX + maxX) / 2;
  const centerZ = (minZ + maxZ) / 2;

  let isCircleLike = false;
  if (closed && points.length >= 10 && widthMeters > 0.1 && depthMeters > 0.1) {
    const aspect = Math.max(widthMeters, depthMeters) / Math.min(widthMeters, depthMeters);
    if (aspect <= 1.22) {
      const sampleCount = points.length - 1;
      let radiusSum = 0;
      const radii: number[] = [];
      for (let i = 0; i < sampleCount; i += 1) {
        const r = Math.hypot(points[i].x - centerX, points[i].z - centerZ);
        radii.push(r);
        radiusSum += r;
      }
      const meanRadius = radiusSum / sampleCount;
      if (meanRadius > 0.05) {
        const variance =
          radii.reduce((acc, r) => acc + (r - meanRadius) ** 2, 0) / sampleCount;
        const relStd = Math.sqrt(variance) / meanRadius;
        isCircleLike = relStd <= 0.12;
      }
    }
  }

  const isRectangleLike =
    closed &&
    !isCircleLike &&
    points.length >= 4 &&
    points.length <= 9 &&
    widthMeters >= 0.15 &&
    depthMeters >= 0.15;

  return {
    points,
    closed,
    isCircleLike,
    isRectangleLike,
    lengthMeters: roundMeters(lengthMeters),
    minX: roundMeters(minX),
    maxX: roundMeters(maxX),
    minZ: roundMeters(minZ),
    maxZ: roundMeters(maxZ),
    widthMeters: roundMeters(widthMeters),
    depthMeters: roundMeters(depthMeters),
    centerX: roundMeters(centerX),
    centerZ: roundMeters(centerZ),
  };
}

function mapAgvPointAxis(
  point: { x: number; y: number },
  xAxis: AgvMapSceneAxis,
  yAxis: AgvMapSceneAxis,
  scale: number,
): Vector3Data {
  const result: Vector3Data = { x: 0, y: 0, z: 0 };
  const applyAxis = (axis: AgvMapSceneAxis, rawValue: number) => {
    const sign = axis.startsWith('-') ? -1 : 1;
    const key = axis.replace('-', '') as keyof Vector3Data;
    result[key] += sign * rawValue * scale;
  };
  applyAxis(xAxis, point.x);
  applyAxis(yAxis, point.y);
  return result;
}

function extractAgvConveyorPaths(
  map: AgvMapDefinition,
  agvMapComponent: AgvMapComponent | undefined,
  agvMapOrigin: { x: number; y: number } | undefined,
  entityTransform: TransformComponent,
): CadConveyorPathFeatureMeters[] {
  const nodeById = new Map(map.nodes.map((node) => [node.id, node]));
  const paths: CadConveyorPathFeatureMeters[] = [];

  for (const track of map.tracks) {
    const rawPoints =
      track.points && track.points.length >= 2
        ? track.points
        : (() => {
            const from = nodeById.get(track.fromNodeId);
            const to = nodeById.get(track.toNodeId);
            return from && to ? [from, to] : [];
          })();
    if (rawPoints.length < 2) continue;

    const scenePoints: CadPointXZMeters[] = rawPoints.map((pt) => {
      if (agvMapComponent) {
        const mapped = mapAgvPointAxis(
          pt,
          agvMapComponent.xAxis,
          agvMapComponent.yAxis,
          agvMapComponent.scale,
        );
        const world = transformCadLocalToSceneMeters(mapped.x, mapped.y, mapped.z, entityTransform);
        return { x: world.x, z: world.z };
      }
      const originX = agvMapOrigin?.x ?? 0;
      const originY = agvMapOrigin?.y ?? 0;
      const world = transformCadLocalToSceneMeters(
        pt.x - originX,
        0,
        pt.y - originY,
        entityTransform,
      );
      return { x: world.x, z: world.z };
    });

    let totalLength = 0;
    for (let i = 1; i < scenePoints.length; i += 1) {
      totalLength += Math.hypot(
        scenePoints[i].x - scenePoints[i - 1].x,
        scenePoints[i].z - scenePoints[i - 1].z,
      );
    }
    if (totalLength < 0.1) continue;

    paths.push({
      id: `agv_track_${track.id}`,
      layerName: 'AGV_MAP',
      name: track.name?.trim() || `AGV路径_${track.fromNodeId}_${track.toNodeId}`,
      points: scenePoints,
      totalLengthMeters: roundMeters(totalLength),
      source: 'agvMap',
    });
  }

  return paths;
}

/** 从分类后的图层数据提取 3D 墙段、立柱、货架、输送路径与功能分区（供 L0 分析与 L1 角色重映射共享）。 */
export function extractSemanticFeaturesFromLayers(
  layers: readonly CadAnalyzedLayer[],
  allAnnotations: readonly CadAnnotationMeters[],
  agvPaths: readonly CadConveyorPathFeatureMeters[],
  effectiveBounds: CadBoundsMeters,
  hasDetailedGeometry: boolean,
): {
  wallSegments: CadWallSegmentMeters[];
  columns: CadColumnFeatureMeters[];
  racks: CadRackFeatureMeters[];
  conveyorPaths: CadConveyorPathFeatureMeters[];
  zones: CadZoneFeatureMeters[];
  floorBounds: CadBoundsMeters;
} {
  const wallSegments: CadWallSegmentMeters[] = [];
  const columns: CadColumnFeatureMeters[] = [];
  const racks: CadRackFeatureMeters[] = [];
  const conveyorPaths: CadConveyorPathFeatureMeters[] = [...agvPaths];
  const zones: CadZoneFeatureMeters[] = [];

  let floorMinX = Number.POSITIVE_INFINITY;
  let floorMinZ = Number.POSITIVE_INFINITY;
  let floorMaxX = Number.NEGATIVE_INFINITY;
  let floorMaxZ = Number.NEGATIVE_INFINITY;

  for (const layer of layers) {
    const role = layer.classification.role;

    if (role === 'floor_boundary') {
      for (const poly of layer.polylines) {
        if (poly.minX < floorMinX) floorMinX = poly.minX;
        if (poly.minZ < floorMinZ) floorMinZ = poly.minZ;
        if (poly.maxX > floorMaxX) floorMaxX = poly.maxX;
        if (poly.maxZ > floorMaxZ) floorMaxZ = poly.maxZ;
      }
    }

    if (role === 'wall') {
      for (const poly of layer.polylines) {
        for (let i = 0; i < poly.points.length - 1; i += 1) {
          const start = poly.points[i];
          const end = poly.points[i + 1];
          const dx = end.x - start.x;
          const dz = end.z - start.z;
          const segLen = Math.hypot(dx, dz);
          if (segLen < MIN_WALL_SEGMENT_METERS) continue;

          // 合并紧邻且共线同向的折线段，避免圆弧或细分多段线产生碎片墙块
          const prevSeg = wallSegments.at(-1);
          const angle = Math.atan2(-dz, dx);
          if (
            prevSeg &&
            prevSeg.layerName === layer.layerName &&
            Math.hypot(prevSeg.end.x - start.x, prevSeg.end.z - start.z) <= 0.03 &&
            Math.abs(Math.sin(prevSeg.rotationY - angle)) <= 0.02 &&
            Math.cos(prevSeg.rotationY - angle) > 0.98
          ) {
            const mergedDx = end.x - prevSeg.start.x;
            const mergedDz = end.z - prevSeg.start.z;
            prevSeg.end = end;
            prevSeg.lengthMeters = roundMeters(Math.hypot(mergedDx, mergedDz));
            prevSeg.rotationY = roundMeters(Math.atan2(-mergedDz, mergedDx));
            continue;
          }

          wallSegments.push({
            id: `wall_${wallSegments.length + 1}`,
            layerName: layer.layerName,
            start,
            end,
            lengthMeters: roundMeters(segLen),
            rotationY: roundMeters(angle),
          });
        }
      }

      for (const inst of layer.instances) {
        const major = Math.max(inst.widthMeters, inst.depthMeters);
        if (major < MIN_WALL_SEGMENT_METERS) continue;
        const rot =
          inst.widthMeters >= inst.depthMeters ? inst.rotationY : inst.rotationY - Math.PI / 2;
        const half = major / 2;
        const cos = Math.cos(rot);
        const sin = Math.sin(rot);
        wallSegments.push({
          id: `wall_${wallSegments.length + 1}`,
          layerName: layer.layerName,
          start: {
            x: roundMeters(inst.centerX - half * cos),
            z: roundMeters(inst.centerZ + half * sin),
          },
          end: {
            x: roundMeters(inst.centerX + half * cos),
            z: roundMeters(inst.centerZ - half * sin),
          },
          lengthMeters: roundMeters(major),
          rotationY: roundMeters(rot),
        });
      }
    }

    if (role === 'column') {
      for (const inst of layer.instances) {
        const w = Math.max(0.2, inst.widthMeters || 0.6);
        const d = Math.max(0.2, inst.depthMeters || 0.6);
        columns.push({
          id: `col_${columns.length + 1}`,
          layerName: layer.layerName,
          position: { x: inst.centerX, z: inst.centerZ },
          widthMeters: roundMeters(w),
          depthMeters: roundMeters(d),
          shape: inst.prototypeCircleLike ? 'circle' : 'box',
          rotationY: roundMeters(inst.rotationY),
        });
      }
      for (const poly of layer.polylines) {
        if (!poly.closed && poly.points.length < 3) continue;
        const w = Math.max(0.2, poly.widthMeters || 0.6);
        const d = Math.max(0.2, poly.depthMeters || 0.6);
        if (w > 6 || d > 6) continue;
        columns.push({
          id: `col_${columns.length + 1}`,
          layerName: layer.layerName,
          position: { x: poly.centerX, z: poly.centerZ },
          widthMeters: roundMeters(w),
          depthMeters: roundMeters(d),
          shape: poly.isCircleLike ? 'circle' : 'box',
          rotationY: 0,
        });
      }
    }

    if (role === 'rack_storage') {
      for (const inst of layer.instances) {
        const rawW = Math.max(0.6, inst.widthMeters || 2.4);
        const rawD = Math.max(0.6, inst.depthMeters || 1.1);
        const swapped = rawD > rawW;
        const lengthMeters = roundMeters(swapped ? rawD : rawW);
        const depthMeters = roundMeters(swapped ? rawW : rawD);
        const rotationY = roundMeters(swapped ? inst.rotationY - Math.PI / 2 : inst.rotationY);
        const inferredColumns = Math.max(1, Math.min(100, Math.round(lengthMeters / 1.2)));
        racks.push({
          id: `rack_${racks.length + 1}`,
          layerName: layer.layerName,
          name: `货架库位_${String(racks.length + 1).padStart(2, '0')}`,
          position: { x: inst.centerX, z: inst.centerZ },
          lengthMeters,
          depthMeters,
          rotationY,
          inferredColumns,
        });
      }
      for (const poly of layer.polylines) {
        if (!poly.closed && poly.points.length < 4) continue;
        if (poly.widthMeters < 0.4 || poly.depthMeters < 0.4) continue;
        const swapped = poly.depthMeters > poly.widthMeters;
        const lengthMeters = roundMeters(swapped ? poly.depthMeters : poly.widthMeters);
        const depthMeters = roundMeters(swapped ? poly.widthMeters : poly.depthMeters);
        const rotationY = roundMeters(swapped ? -Math.PI / 2 : 0);
        const inferredColumns = Math.max(1, Math.min(100, Math.round(lengthMeters / 1.2)));
        racks.push({
          id: `rack_${racks.length + 1}`,
          layerName: layer.layerName,
          name: `货架库位_${String(racks.length + 1).padStart(2, '0')}`,
          position: { x: poly.centerX, z: poly.centerZ },
          lengthMeters,
          depthMeters,
          rotationY,
          inferredColumns,
        });
      }
    }

    if (role === 'conveyor_path') {
      for (const poly of layer.polylines) {
        if (poly.lengthMeters < 0.4) continue;
        conveyorPaths.push({
          id: `conv_${conveyorPaths.length + 1}`,
          layerName: layer.layerName,
          name: `输送通道_${String(conveyorPaths.length + 1).padStart(2, '0')}`,
          points: poly.points,
          totalLengthMeters: poly.lengthMeters,
          source: 'layer',
        });
      }
      for (const inst of layer.instances) {
        const major = Math.max(0.8, inst.widthMeters, inst.depthMeters);
        const rot =
          inst.widthMeters >= inst.depthMeters ? inst.rotationY : inst.rotationY - Math.PI / 2;
        const half = major / 2;
        const cos = Math.cos(rot);
        const sin = Math.sin(rot);
        conveyorPaths.push({
          id: `conv_${conveyorPaths.length + 1}`,
          layerName: layer.layerName,
          name: `输送单元_${String(conveyorPaths.length + 1).padStart(2, '0')}`,
          points: [
            { x: roundMeters(inst.centerX - half * cos), z: roundMeters(inst.centerZ + half * sin) },
            { x: roundMeters(inst.centerX + half * cos), z: roundMeters(inst.centerZ - half * sin) },
          ],
          totalLengthMeters: roundMeters(major),
          source: 'layer',
        });
      }
    }

    if (role === 'zone_annotation') {
      for (const poly of layer.polylines) {
        if (!poly.closed || poly.widthMeters < 1.2 || poly.depthMeters < 1.2) continue;
        const matchedLabel = allAnnotations.find(
          (ann) =>
            ann.x >= poly.minX &&
            ann.x <= poly.maxX &&
            ann.z >= poly.minZ &&
            ann.z <= poly.maxZ,
        );
        const cleanText = matchedLabel?.text.replace(/\s+/gu, ' ').trim();
        zones.push({
          id: `zone_${zones.length + 1}`,
          layerName: layer.layerName,
          name: cleanText || `功能分区_${String(zones.length + 1).padStart(2, '0')}`,
          center: { x: poly.centerX, z: poly.centerZ },
          widthMeters: poly.widthMeters,
          depthMeters: poly.depthMeters,
          rotationY: 0,
        });
      }
    }
  }

  // 若无闭合分区框但存在带有明显区域关键词的图纸文字标注，生成对应的分区标识位
  if (zones.length === 0 && allAnnotations.length > 0) {
    const usedNames = new Set<string>();
    for (const ann of allAnnotations) {
      const clean = ann.text.replace(/\s+/gu, ' ').trim();
      if (!clean || clean.length > 32 || !ZONE_KEYWORD_PATTERN.test(clean)) continue;
      if (usedNames.has(clean)) continue;
      usedNames.add(clean);
      const baseSpan = Math.max(4, Math.min(18, Math.max(ann.heightMeters * 8, 6)));
      zones.push({
        id: `zone_${zones.length + 1}`,
        layerName: ann.layerName,
        name: clean,
        center: { x: ann.x, z: ann.z },
        widthMeters: roundMeters(baseSpan * 1.4),
        depthMeters: roundMeters(baseSpan),
        rotationY: ann.rotationY,
      });
    }
  }

  // 纯组件摘要降级：当存在已识别的 wall 图层但未传入折线顶点明细时，按主体外框生成四面围护墙体
  const hasWallLayer = layers.some((layer) => layer.classification.role === 'wall');
  if (!hasDetailedGeometry && hasWallLayer && wallSegments.length === 0) {
    const { min, max, size } = effectiveBounds;
    if (size.x >= 1 && size.z >= 1) {
      const wallLayerName =
        layers.find((layer) => layer.classification.role === 'wall')?.layerName ?? 'WALL';
      const corners: CadPointXZMeters[] = [
        { x: min.x, z: min.z },
        { x: max.x, z: min.z },
        { x: max.x, z: max.z },
        { x: min.x, z: max.z },
      ];
      for (let i = 0; i < 4; i += 1) {
        const start = corners[i];
        const end = corners[(i + 1) % 4];
        const dx = end.x - start.x;
        const dz = end.z - start.z;
        wallSegments.push({
          id: `wall_${i + 1}`,
          layerName: wallLayerName,
          start,
          end,
          lengthMeters: roundMeters(Math.hypot(dx, dz)),
          rotationY: roundMeters(Math.atan2(-dz, dx)),
        });
      }
    }
  }

  const floorBounds: CadBoundsMeters =
    Number.isFinite(floorMinX) && floorMaxX - floorMinX >= 1 && floorMaxZ - floorMinZ >= 1
      ? {
          min: { x: roundMeters(floorMinX), y: effectiveBounds.min.y, z: roundMeters(floorMinZ) },
          max: { x: roundMeters(floorMaxX), y: effectiveBounds.max.y, z: roundMeters(floorMaxZ) },
          size: {
            x: roundMeters(floorMaxX - floorMinX),
            y: effectiveBounds.size.y,
            z: roundMeters(floorMaxZ - floorMinZ),
          },
          center: {
            x: roundMeters((floorMinX + floorMaxX) / 2),
            y: effectiveBounds.center.y,
            z: roundMeters((floorMinZ + floorMaxZ) / 2),
          },
        }
      : effectiveBounds;

  return {
    wallSegments,
    columns,
    racks,
    conveyorPaths,
    zones,
    floorBounds,
  };
}

function analyzeSingleCadEntity(
  entity: Entity,
  cadRef: CadReferenceComponent,
  parseResult: CadReferenceParseResult | null,
  options: AnalyzeImportedCadOptions,
): CadDrawingAnalysis {
  const warnings: string[] = [];
  const unitInfo = resolveSafeUnitInfo(cadRef, parseResult, warnings);
  const unitSummary = formatCadReferenceUnitSummary(unitInfo);
  const entityTransform = entity.components.transform;
  const groundYMeters = roundMeters(
    Number.isFinite(entityTransform.position.y) ? entityTransform.position.y : 0,
  );

  const rawFullBounds = parseResult?.bounds ?? cadRef.bounds;
  const fullBoundsMeters = transformCadBoundsToSceneMeters(rawFullBounds, entityTransform);
  const effectiveBoundsMeters = parseResult?.contentBounds
    ? transformCadBoundsToSceneMeters(parseResult.contentBounds, entityTransform)
    : fullBoundsMeters;

  const fullDiag = Math.hypot(fullBoundsMeters.size.x, fullBoundsMeters.size.z);
  const effectiveDiag = Math.hypot(effectiveBoundsMeters.size.x, effectiveBoundsMeters.size.z);
  const hasOutliers =
    Boolean(parseResult?.contentBounds) &&
    effectiveDiag > 0.01 &&
    fullDiag >= effectiveDiag * OUTLIER_SPAN_RATIO_WARNING;

  if (unitInfo.unitDetection === 'fallback') {
    warnings.push(
      `图纸「${entity.name}」未声明 DXF $INSUNITS / $MEASUREMENT 单位，已按工业默认毫米（×0.001）换算为米；请核对尺寸（当前 ${effectiveBoundsMeters.size.x.toFixed(2)}m × ${effectiveBoundsMeters.size.z.toFixed(2)}m）。`,
    );
  }
  if (hasOutliers) {
    warnings.push(
      `检测到远方离群飞线（全图跨度 ${fullBoundsMeters.size.x.toFixed(1)}m × ${fullBoundsMeters.size.z.toFixed(1)}m，主体跨度 ${effectiveBoundsMeters.size.x.toFixed(1)}m × ${effectiveBoundsMeters.size.z.toFixed(1)}m），已自动锁定主体范围居中计算。`,
    );
  }

  const maxEffectiveSpan = Math.max(effectiveBoundsMeters.size.x, effectiveBoundsMeters.size.z);
  const totalPoints = parseResult?.pointCount ?? cadRef.pointCount;
  if (totalPoints >= 8 && maxEffectiveSpan > 0 && maxEffectiveSpan < SMALL_DRAWING_SPAN_WARNING_METERS) {
    warnings.push(
      `图纸主体最大跨度仅 ${maxEffectiveSpan.toFixed(3)}m（< 1m），若源 CAD 原图以米绘制但未声明 $INSUNITS，建议确认源单位是否应按 1:1 米制导入。`,
    );
  } else if (maxEffectiveSpan > HUGE_DRAWING_SPAN_WARNING_METERS) {
    warnings.push(
      `图纸主体最大跨度达 ${maxEffectiveSpan.toFixed(1)}m（> 5000m），可能存在源单位声明偏大（如毫米图被标为米），请核查比例尺后再生成实体。`,
    );
  }

  const allAnnotations: CadAnnotationMeters[] = [];
  const annotationsByLayer = new Map<string, CadAnnotationMeters[]>();
  for (const ann of parseResult?.annotations ?? []) {
    const layerName = ann.layerName?.trim() || '0';
    const worldPos = transformCadLocalToSceneMeters(ann.x, 0, ann.y, entityTransform);
    const scaleAvg =
      (Math.abs(entityTransform.scale.x || 1) + Math.abs(entityTransform.scale.z || 1)) / 2;
    const item: CadAnnotationMeters = {
      text: ann.text,
      layerName,
      x: worldPos.x,
      z: worldPos.z,
      heightMeters: roundMeters(Math.max(0.05, ann.height * scaleAvg)),
      rotationY: roundMeters(-(ann.rotationRadians || 0) + (entityTransform.rotation.y || 0)),
    };
    allAnnotations.push(item);
    const list = annotationsByLayer.get(layerName) ?? [];
    list.push(item);
    annotationsByLayer.set(layerName, list);
  }

  const agvDefinition = parseResult?.agvMap ?? entity.components.agvMap?.importedMap;
  const agvPaths = agvDefinition
    ? extractAgvConveyorPaths(
        agvDefinition,
        entity.components.agvMap,
        parseResult?.agvMapOrigin ?? cadRef.agvMapOrigin,
        entityTransform,
      )
    : [];

  const registry = createCadLayerRuleRegistry(options);
  const layerBuckets = new Map<
    string,
    {
      entityCount: number;
      polylineCount: number;
      pointCount: number;
      polylines: CadPolylineElementMeters[];
      instances: CadBlockInstanceElementMeters[];
    }
  >();

  const hasDetailedGeometry = Boolean(parseResult && parseResult.layers.length > 0);
  if (parseResult && parseResult.layers.length > 0) {
    for (const geoLayer of parseResult.layers) {
      const layerName = geoLayer.name.trim() || '0';
      const bucket = layerBuckets.get(layerName) ?? {
        entityCount: 0,
        polylineCount: 0,
        pointCount: 0,
        polylines: [],
        instances: [],
      };
      bucket.entityCount += geoLayer.entityCount;
      bucket.polylineCount += geoLayer.polylineCount;
      bucket.pointCount += geoLayer.pointCount;

      if (geoLayer.instanceMatrices && (geoLayer.instanceCount ?? 0) > 0) {
        // 先在原型局部米制空间测量块的尺寸与形状特征
        const protoPolylines: CadPolylineElementMeters[] = [];
        let coordIndex = 0;
        for (let p = 0; p < geoLayer.polylinePointCounts.length; p += 1) {
          const count = geoLayer.polylinePointCounts[p];
          const pts: CadPointXZMeters[] = [];
          for (let k = 0; k < count; k += 1) {
            pts.push({
              x: geoLayer.positions[coordIndex * 3],
              z: geoLayer.positions[coordIndex * 3 + 2],
            });
            coordIndex += 1;
          }
          const analyzed = analyzePolylinePoints(pts);
          if (analyzed) protoPolylines.push(analyzed);
        }

        let protoMinX = Number.POSITIVE_INFINITY;
        let protoMaxX = Number.NEGATIVE_INFINITY;
        let protoMinZ = Number.POSITIVE_INFINITY;
        let protoMaxZ = Number.NEGATIVE_INFINITY;
        for (const poly of protoPolylines) {
          if (poly.minX < protoMinX) protoMinX = poly.minX;
          if (poly.maxX > protoMaxX) protoMaxX = poly.maxX;
          if (poly.minZ < protoMinZ) protoMinZ = poly.minZ;
          if (poly.maxZ > protoMaxZ) protoMaxZ = poly.maxZ;
        }
        const hasProtoBounds = Number.isFinite(protoMinX);
        const protoWidth = hasProtoBounds ? Math.max(0.05, protoMaxX - protoMinX) : 1;
        const protoDepth = hasProtoBounds ? Math.max(0.05, protoMaxZ - protoMinZ) : 1;
        const protoCenterX = hasProtoBounds ? (protoMinX + protoMaxX) / 2 : 0;
        const protoCenterZ = hasProtoBounds ? (protoMinZ + protoMaxZ) / 2 : 0;
        const prototypeClosed = protoPolylines.some((poly) => poly.closed);
        const prototypeCircleLike =
          protoPolylines.length > 0 && protoPolylines.every((poly) => poly.isCircleLike);

        const matrices = geoLayer.instanceMatrices;
        const instCount = Math.min(
          geoLayer.instanceCount ?? 0,
          Math.floor(matrices.length / 16),
        );
        const sxEntity = Math.abs(entityTransform.scale.x || 1);
        const szEntity = Math.abs(entityTransform.scale.z || 1);

        for (let i = 0; i < instCount; i += 1) {
          const offset = i * 16;
          const m0 = matrices[offset];
          const m2 = matrices[offset + 2];
          const m8 = matrices[offset + 8];
          const m10 = matrices[offset + 10];
          const m12 = matrices[offset + 12];
          const m14 = matrices[offset + 14];

          const localCenterX = protoCenterX * m0 + protoCenterZ * m8 + m12;
          const localCenterZ = protoCenterX * m2 + protoCenterZ * m10 + m14;
          const worldCenter = transformCadLocalToSceneMeters(
            localCenterX,
            0,
            localCenterZ,
            entityTransform,
          );
          const scaleAxisA = Math.hypot(m0, m2) * sxEntity;
          const scaleAxisB = Math.hypot(m8, m10) * szEntity;
          // 行主序 [1, 0, 0] -> [m0, 0, m2]，对齐 Babylon RotationY(θ): cos(θ)=m0/s, -sin(θ)=m2/s
          const localRotY = Math.atan2(-m2, m0);

          bucket.instances.push({
            index: bucket.instances.length,
            ...(geoLayer.blockName ? { blockName: geoLayer.blockName } : {}),
            centerX: worldCenter.x,
            centerZ: worldCenter.z,
            widthMeters: roundMeters(protoWidth * scaleAxisA),
            depthMeters: roundMeters(protoDepth * scaleAxisB),
            rotationY: roundMeters(localRotY + (entityTransform.rotation.y || 0)),
            prototypeClosed,
            prototypeCircleLike,
          });
        }
      } else {
        let vertexCursor = 0;
        for (let p = 0; p < geoLayer.polylinePointCounts.length; p += 1) {
          const count = geoLayer.polylinePointCounts[p];
          const pts: CadPointXZMeters[] = [];
          for (let k = 0; k < count; k += 1) {
            const base = (vertexCursor + k) * 3;
            if (base + 2 >= geoLayer.positions.length) break;
            const world = transformCadLocalToSceneMeters(
              geoLayer.positions[base],
              geoLayer.positions[base + 1],
              geoLayer.positions[base + 2],
              entityTransform,
            );
            pts.push({ x: world.x, z: world.z });
          }
          vertexCursor += count;
          const analyzed = analyzePolylinePoints(pts);
          if (analyzed) bucket.polylines.push(analyzed);
        }
      }

      layerBuckets.set(layerName, bucket);
    }
  } else {
    for (const stat of cadRef.layerStats) {
      const layerName = stat.name.trim() || '0';
      const existing = layerBuckets.get(layerName);
      if (existing) {
        existing.entityCount += stat.entityCount;
        existing.polylineCount += stat.polylineCount;
        existing.pointCount += stat.pointCount;
      } else {
        layerBuckets.set(layerName, {
          entityCount: stat.entityCount,
          polylineCount: stat.polylineCount,
          pointCount: stat.pointCount,
          polylines: [],
          instances: [],
        });
      }
    }
    if (cadRef.layerStats.length > 0) {
      warnings.push(
        `当前基于场景已持久化的 CAD 图层统计分析「${entity.name}」；如需提取逐条内墙折线与块实例阵列坐标，可在桌面运行态读取源 DXF 图元明细。`,
      );
    }
  }

  // 确保仅包含文字标注的图层也纳入分类明细
  for (const [annLayer] of annotationsByLayer) {
    if (!layerBuckets.has(annLayer)) {
      layerBuckets.set(annLayer, {
        entityCount: 0,
        polylineCount: 0,
        pointCount: 0,
        polylines: [],
        instances: [],
      });
    }
  }

  const analyzedLayers: CadAnalyzedLayer[] = [];
  const blockArrays: CadBlockArraySummary[] = [];

  for (const [layerName, bucket] of layerBuckets) {
    const layerAnnotations = annotationsByLayer.get(layerName) ?? [];
    let minX = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let minZ = Number.POSITIVE_INFINITY;
    let maxZ = Number.NEGATIVE_INFINITY;
    let closedCount = 0;
    let openCount = 0;
    let circleCount = 0;
    let rectCount = 0;
    let maxLen = 0;
    let sumLen = 0;
    let sumW = 0;
    let sumD = 0;
    let elementCount = 0;
    const sampleCenters: CadPointXZMeters[] = [];

    for (const poly of bucket.polylines) {
      if (poly.minX < minX) minX = poly.minX;
      if (poly.maxX > maxX) maxX = poly.maxX;
      if (poly.minZ < minZ) minZ = poly.minZ;
      if (poly.maxZ > maxZ) maxZ = poly.maxZ;
      if (poly.closed) closedCount += 1;
      else openCount += 1;
      if (poly.isCircleLike) circleCount += 1;
      if (poly.isRectangleLike) rectCount += 1;
      if (poly.lengthMeters > maxLen) maxLen = poly.lengthMeters;
      sumLen += poly.lengthMeters;
      sumW += poly.widthMeters;
      sumD += poly.depthMeters;
      elementCount += 1;
      if (poly.closed) sampleCenters.push({ x: poly.centerX, z: poly.centerZ });
    }

    for (const inst of bucket.instances) {
      const halfW = inst.widthMeters / 2;
      const halfD = inst.depthMeters / 2;
      if (inst.centerX - halfW < minX) minX = inst.centerX - halfW;
      if (inst.centerX + halfW > maxX) maxX = inst.centerX + halfW;
      if (inst.centerZ - halfD < minZ) minZ = inst.centerZ - halfD;
      if (inst.centerZ + halfD > maxZ) maxZ = inst.centerZ + halfD;
      if (inst.prototypeCircleLike) circleCount += 1;
      else if (inst.prototypeClosed) rectCount += 1;
      sumW += inst.widthMeters;
      sumD += inst.depthMeters;
      elementCount += 1;
      sampleCenters.push({ x: inst.centerX, z: inst.centerZ });
    }

    const gridRegularityScore = evaluateGridRegularity(sampleCenters);
    const hasSpan = Number.isFinite(minX);
    const metrics: CadLayerGeometryMetrics = {
      entityCount: bucket.entityCount + layerAnnotations.length,
      polylineCount: bucket.polylineCount,
      pointCount: bucket.pointCount,
      instanceCount: bucket.instances.length,
      closedPolylineCount: closedCount,
      openPolylineCount: openCount,
      circleLikeCount: circleCount,
      rectangleLikeCount: rectCount,
      annotationCount: layerAnnotations.length,
      hasAgvRoutes: /^ndc8_/i.test(layerName),
      layerSpanXMeters: hasSpan ? roundMeters(Math.max(0, maxX - minX)) : 0,
      layerSpanZMeters: hasSpan ? roundMeters(Math.max(0, maxZ - minZ)) : 0,
      drawingSpanXMeters: effectiveBoundsMeters.size.x,
      drawingSpanZMeters: effectiveBoundsMeters.size.z,
      avgElementWidthMeters: elementCount > 0 ? roundMeters(sumW / elementCount) : 0,
      avgElementDepthMeters: elementCount > 0 ? roundMeters(sumD / elementCount) : 0,
      maxPolylineLengthMeters: roundMeters(maxLen),
      avgPolylineLengthMeters:
        bucket.polylines.length > 0 ? roundMeters(sumLen / bucket.polylines.length) : 0,
      gridRegularityScore,
    };

    const classification = registry.classify(
      layerName,
      hasDetailedGeometry || layerAnnotations.length > 0 ? metrics : undefined,
    );

    analyzedLayers.push({
      layerName,
      classification,
      metrics,
      polylines: bucket.polylines,
      instances: bucket.instances,
      annotations: layerAnnotations,
    });

    if (bucket.instances.length >= 2) {
      const instAvgW =
        bucket.instances.reduce((acc, item) => acc + item.widthMeters, 0) /
        bucket.instances.length;
      const instAvgD =
        bucket.instances.reduce((acc, item) => acc + item.depthMeters, 0) /
        bucket.instances.length;
      blockArrays.push({
        layerName,
        inferredRole: classification.role,
        instanceCount: bucket.instances.length,
        avgWidthMeters: roundMeters(instAvgW),
        avgDepthMeters: roundMeters(instAvgD),
        gridRegularityScore,
      });
    }
  }

  const features = extractSemanticFeaturesFromLayers(
    analyzedLayers,
    allAnnotations,
    agvPaths,
    effectiveBoundsMeters,
    hasDetailedGeometry,
  );

  return {
    cadEntityId: entity.id,
    drawingName: entity.name.trim() || 'CAD图纸',
    sourcePath: cadRef.sourcePath,
    sourceUrl: cadRef.sourceUrl,
    hasDetailedGeometry,
    groundYMeters,
    unitInfo,
    unitSummary,
    fullBoundsMeters,
    effectiveBoundsMeters: features.floorBounds,
    hasOutliers,
    totalEntities: analyzedLayers.reduce((sum, item) => sum + item.metrics.entityCount, 0),
    totalPolylines: parseResult?.polylineCount ?? cadRef.polylineCount,
    totalPoints: totalPoints,
    layers: analyzedLayers,
    blockArrays,
    annotations: allAnnotations,
    wallSegments: features.wallSegments,
    columns: features.columns,
    racks: features.racks,
    conveyorPaths: features.conveyorPaths,
    zones: features.zones,
    warnings,
  };
}

/**
 * L0 CAD 图纸结构与米制语义分析器（纯只读，零副作用）。
 * 审查场景中的 `CadReferenceComponent` 及可选 `CadReferenceParseResult`，输出米制尺寸、图层分类、块实例阵列与异常诊断。
 */
export function analyzeImportedCad(
  scene: Pick<SceneDocument, 'id' | 'name' | 'entityIds' | 'entities' | 'selectedEntityId'>,
  options: AnalyzeImportedCadOptions = {},
): CadSceneAnalysisReport {
  const warnings: string[] = [];
  const cadEntities: Array<{ entity: Entity; cadRef: CadReferenceComponent }> = [];

  for (const entityId of scene.entityIds) {
    const entity = scene.entities[entityId];
    const cadRef = entity?.components.cadReference;
    if (!entity || !cadRef) continue;
    if (options.cadEntityId && entity.id !== options.cadEntityId) continue;
    cadEntities.push({ entity, cadRef });
  }

  if (cadEntities.length === 0) {
    const reason = options.cadEntityId
      ? `未在当前场景中找到 ID 为「${options.cadEntityId}」的 CAD 参考图实体。`
      : '当前场景尚未导入 CAD/DXF 参考图，请先导入 .dxf 图纸后再执行 CAD 环境分析与搭建。';
    warnings.push(reason);
    return {
      sceneId: scene.id,
      sceneName: scene.name,
      totalCadEntities: 0,
      drawings: [],
      primaryDrawing: null,
      warnings,
    };
  }

  const drawings = cadEntities.map(({ entity, cadRef }) => {
    const rawDxf = options.rawDxfByEntityId?.[entity.id];
    const parsedFromRaw =
      typeof rawDxf === 'string' && rawDxf.trim()
        ? (() => {
            try {
              return parseRawDxfForCadAgent(rawDxf, {
                unitScaleToMeters: cadRef.unitScaleToMeters,
              });
            } catch {
              return null;
            }
          })()
        : null;
    const parseResult =
      (options.cadEntityId === entity.id ? options.parseResult : undefined) ??
      options.parseResultsByEntityId?.[entity.id] ??
      options.parseResultsBySourceUrl?.[cadRef.sourceUrl] ??
      parsedFromRaw ??
      (cadEntities.length === 1 ? options.parseResult ?? null : null);
    return analyzeSingleCadEntity(entity, cadRef, parseResult, options);
  });

  const selectedMatch = scene.selectedEntityId
    ? drawings.find((item) => item.cadEntityId === scene.selectedEntityId)
    : undefined;
  const primaryDrawing = selectedMatch ?? drawings[0] ?? null;

  for (const drawing of drawings) {
    for (const warning of drawing.warnings) {
      if (!warnings.includes(warning)) warnings.push(warning);
    }
  }

  return {
    sceneId: scene.id,
    sceneName: scene.name,
    totalCadEntities: drawings.length,
    drawings,
    primaryDrawing,
    warnings,
  };
}

/**
 * 渲染进程按需流式读取场景中 CAD 源文件的精确折线、块实例矩阵与文字标注。
 * 使用动态导入避免首屏捆绑流式 DXF 解析器；源不可达时安全跳过并回退组件摘要。
 */
export async function loadCadParseResultsForScene(
  scene: Pick<SceneDocument, 'entityIds' | 'entities'>,
  options: LoadCadParseResultsOptions = {},
): Promise<Record<string, CadReferenceParseResult>> {
  const targets = scene.entityIds
    .map((id) => scene.entities[id])
    .filter((entity): entity is Entity => Boolean(entity?.components.cadReference))
    .filter((entity) => !options.cadEntityId || entity.id === options.cadEntityId);

  if (targets.length === 0) return {};

  let streamParser:
    | ((
        openSource: () => Promise<Response>,
        opts: { unitScaleToMeters?: number; includeAnnotations?: boolean; signal?: AbortSignal },
      ) => Promise<CadReferenceParseResult>)
    | null = null;
  let resolveAssetUrl: (url: string) => string = (url) => url;

  if (!options.openSource) {
    try {
      const [{ parseCadReferenceDxfStream }, { resolveRuntimeAssetUrl }] = await Promise.all([
        import('../../cad/cadReferenceStreamingDxf.ts'),
        import('../../../runtime/assets/editorAssetUrl.ts'),
      ]);
      streamParser = parseCadReferenceDxfStream;
      resolveAssetUrl = resolveRuntimeAssetUrl;
    } catch {
      streamParser = null;
    }
  }

  const openSource =
    options.openSource ??
    ((sourceUrl: string) => fetch(resolveAssetUrl(sourceUrl), { signal: options.signal }));

  const results: Record<string, CadReferenceParseResult> = {};
  for (const entity of targets) {
    const cadRef = entity.components.cadReference;
    if (!cadRef?.sourceUrl) continue;
    try {
      if (streamParser) {
        results[entity.id] = await streamParser(() => openSource(cadRef.sourceUrl), {
          unitScaleToMeters: cadRef.unitScaleToMeters,
          includeAnnotations: true,
          signal: options.signal,
        });
      } else {
        const response = await openSource(cadRef.sourceUrl);
        if (!response.ok) continue;
        const dxfText = await response.text();
        results[entity.id] = parseRawDxfForCadAgent(dxfText, {
          unitScaleToMeters: cadRef.unitScaleToMeters,
        });
      }
    } catch {
      // 离线快照或缺失本地源时保留空条目，后续自动降级使用 CadReferenceComponent 元数据
    }
  }

  return results;
}
