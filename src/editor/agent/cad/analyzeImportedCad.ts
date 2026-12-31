import type { CadSemanticRole } from '../../../../electron/shared/editorAgent.ts';
import type {
  CadReferenceBlockEnvelope,
  CadReferenceParseResult,
} from '../../cad/cadReferenceCore.ts';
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

export interface CadBlockWarehouseSemanticInfo {
  /** 该块实例是否为立柱帽微小矩形（0.035m ~ 0.16m）。 */
  isPostCap?: boolean;
  postCapSizeMeters?: number;
  /** 该块实例内包含叉号货格方块（矩形 + 交叉对角线），已映射至场景世界 XZ 坐标。 */
  crossedBay?: {
    center: CadPointXZMeters;
    uX: number;
    uZ: number;
    vX: number;
    vZ: number;
    spanU: number;
    spanV: number;
    corners: [CadPointXZMeters, CadPointXZMeters, CadPointXZMeters, CadPointXZMeters];
  };
  /** 该块实例为 7/3 顶点流向箭头，已映射世界方向向量。 */
  flowArrow?: {
    center: CadPointXZMeters;
    dirX: number;
    dirZ: number;
    sizeMeters: number;
  };
  /** 该块实例内包含配对平行双轨链条机，已映射世界中心、长宽、主轴方向与可选内部流向箭头。 */
  pairedRails?: {
    center: CadPointXZMeters;
    lengthMeters: number;
    widthMeters: number;
    axisX: number;
    axisZ: number;
    flowDirection?: 'unidirectional' | 'bidirectional' | 'unknown';
    flowDirX?: number;
    flowDirZ?: number;
  };
}

export interface CadBlockInstanceElementMeters {
  index: number;
  blockName?: string;
  /** 穿透匿名块/嵌套子块收集到的非 0 内部子图层名。 */
  innerLayerNames?: string[];
  /** 嵌套展开时的顶层根 INSERT 块名。 */
  topLevelBlockName?: string;
  /** 块插入嵌套深度（0 为顶层 INSERT）。 */
  insertDepth?: number;
  centerX: number;
  centerZ: number;
  widthMeters: number;
  depthMeters: number;
  rotationY: number;
  prototypeClosed: boolean;
  prototypeCircleLike: boolean;
  /** 可选立库专项块原型语义（在块原型局部空间 O(原型) 预检并映射至世界坐标）。 */
  warehouseSemantic?: CadBlockWarehouseSemanticInfo;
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

export interface CadWorldCalibrationInfo {
  /** 是否满足水平面约束（pitch/roll 倾斜角 <= 0.5°）。 */
  isHorizontal: boolean;
  /** 是否存在非均匀缩放或负缩放镜像/切变风险。 */
  hasShearOrMirror: boolean;
  /** 是否已沿非文件夹父级祖先链合成有效世界变换。 */
  ancestorChainCount: number;
  /** 合成后的有效世界变换（位置、旋转、缩放）。 */
  effectiveTransform: TransformComponent;
  /** 可用 CAD 居中原点在原始图纸米制坐标中的位置（来自 agvMapOrigin 或传入 cadCenterOverride）。 */
  cadOriginMeters: { x: number; y: number } | null;
  /** 合成校验告警明细（如倾斜、非均匀切变、文件夹携带意外 Transform 等）。 */
  diagnostics: string[];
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
  /** CAD 世界坐标位姿校准、祖先链变换与水平面/切变检查信息。 */
  calibration?: CadWorldCalibrationInfo;
  fullBoundsMeters: CadBoundsMeters;
  effectiveBoundsMeters: CadBoundsMeters;
  hasOutliers: boolean;
  totalEntities: number;
  totalPolylines: number;
  totalPoints: number;
  layers: CadAnalyzedLayer[];
  /** 可选设备级装配体整块包络（已投影至场景世界 XZ 米制坐标）。 */
  blockEnvelopes?: CadReferenceBlockEnvelope[];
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
  /** 当原生文件缺 agvMapOrigin 时，允许按已校准的原始 CAD 制图坐标传入中心点覆盖值。 */
  cadCenterOverride?: { x: number; y: number } | null;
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

/**
 * Babylon 左手系绕 +Y 偏航角解算公式：`R_y(x, z) = (x cosψ + z sinψ, -x sinψ + z cosψ)`。
 * 已知模型局部纵轴角（弧度）与 CAD 世界平面方向向量 `(dirX, dirZ)`，返回实体应写入的绕 Y 偏航角 `ψ`（弧度）。
 */
export function computeBabylonYawFromCadDirection(
  cadWorldDirX: number,
  cadWorldDirZ: number,
  modelLocalAxisAngleRad = 0,
): number {
  if (!Number.isFinite(cadWorldDirX) || !Number.isFinite(cadWorldDirZ)) return 0;
  const len = Math.hypot(cadWorldDirX, cadWorldDirZ);
  if (len < 1e-8) return 0;
  const cadWorldAngleRad = Math.atan2(cadWorldDirZ, cadWorldDirX);
  let yaw = modelLocalAxisAngleRad - cadWorldAngleRad;
  while (yaw > Math.PI) yaw -= Math.PI * 2;
  while (yaw <= -Math.PI) yaw += Math.PI * 2;
  return roundMeters(yaw);
}

/**
 * 将原始 CAD 制图坐标 `(rawX, rawY)` 按 `unitScaleToMeters`、水平居中参考点 `centerRaw` 与世界变换投影至场景世界米制坐标。
 */
export function projectRawCadPointToWorldMeters(params: {
  rawX: number;
  rawY: number;
  centerRawX: number;
  centerRawY: number;
  unitScaleToMeters: number;
  worldTransform: TransformComponent;
}): Vector3Data {
  const localX = (params.rawX - params.centerRawX) * params.unitScaleToMeters;
  const localZ = (params.rawY - params.centerRawY) * params.unitScaleToMeters;
  return transformCadLocalToSceneMeters(localX, 0, localZ, params.worldTransform);
}

function isNonIdentityTransform(t: TransformComponent): boolean {
  return (
    Math.abs(t.position.x) > 1e-4 ||
    Math.abs(t.position.y) > 1e-4 ||
    Math.abs(t.position.z) > 1e-4 ||
    Math.abs(t.rotation.x) > 1e-4 ||
    Math.abs(t.rotation.y) > 1e-4 ||
    Math.abs(t.rotation.z) > 1e-4 ||
    Math.abs(t.scale.x - 1) > 1e-4 ||
    Math.abs(t.scale.y - 1) > 1e-4 ||
    Math.abs(t.scale.z - 1) > 1e-4
  );
}

function readFiniteScaleComponent(value: number | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 1;
}

function composePlanarTransform(
  child: TransformComponent,
  parent: TransformComponent,
): TransformComponent {
  const worldPos = transformCadLocalToSceneMeters(
    child.position.x,
    child.position.y,
    child.position.z,
    parent,
  );
  const csx = readFiniteScaleComponent(child.scale.x);
  const csy = readFiniteScaleComponent(child.scale.y);
  const csz = readFiniteScaleComponent(child.scale.z);
  const psx = readFiniteScaleComponent(parent.scale.x);
  const psy = readFiniteScaleComponent(parent.scale.y);
  const psz = readFiniteScaleComponent(parent.scale.z);
  return {
    position: worldPos,
    rotation: {
      x: roundMeters((child.rotation.x || 0) + (parent.rotation.x || 0)),
      y: roundMeters((child.rotation.y || 0) + (parent.rotation.y || 0)),
      z: roundMeters((child.rotation.z || 0) + (parent.rotation.z || 0)),
    },
    scale: {
      x: roundMeters(csx * psx),
      y: roundMeters(csy * psy),
      z: roundMeters(csz * psz),
    },
  };
}

/**
 * 解析 CAD 实体的祖先链世界变换并检查水平面（pitch/roll）与非均匀缩放/镜像切变风险。
 * 遵循 ZENDING 运行时规则：非文件夹父实体按层级顺序合成世界变换；文件夹节点仅承载层级不参与运行时 Transform，但若含非单位 Transform 则产出明确诊断警告。
 */
export function resolveCadWorldCalibration(
  entity: Entity,
  entities: Readonly<Record<string, Entity>> | undefined,
  cadRef: CadReferenceComponent,
  parseResult: CadReferenceParseResult | null,
  unitScaleToMeters: number,
  cadCenterOverride?: { x: number; y: number } | null,
): CadWorldCalibrationInfo {
  const diagnostics: string[] = [];
  let effective: TransformComponent = {
    position: { ...entity.components.transform.position },
    rotation: { ...entity.components.transform.rotation },
    scale: { ...entity.components.transform.scale },
  };
  let ancestorChainCount = 0;
  let ancestorNonUniformWithRotation = false;

  if (entities) {
    const visited = new Set<string>([entity.id]);
    let parentId = entity.parentId;
    while (parentId && !visited.has(parentId)) {
      visited.add(parentId);
      const ancestor = entities[parentId];
      if (!ancestor) break;
      if (ancestor.isFolder) {
        if (isNonIdentityTransform(ancestor.components.transform)) {
          diagnostics.push(
            `CAD 参考图的祖先文件夹「${ancestor.name}」包含非单位 Transform，ZENDING 运行时文件夹不传递变换；建议保持文件夹复位以免外部脚本与编辑器坐标不一致。`,
          );
        }
      } else {
        const psx = readFiniteScaleComponent(ancestor.components.transform.scale.x);
        const psz = readFiniteScaleComponent(ancestor.components.transform.scale.z);
        const parentNonUniform =
          Math.abs(Math.abs(psx) - Math.abs(psz)) /
            Math.max(1e-6, Math.max(Math.abs(psx), Math.abs(psz))) >
          0.01;
        if (parentNonUniform && Math.abs(effective.rotation.y || 0) > 1e-3) {
          ancestorNonUniformWithRotation = true;
        }
        effective = composePlanarTransform(effective, ancestor.components.transform);
        ancestorChainCount += 1;
      }
      parentId = ancestor.parentId;
    }
  }

  const tiltThresholdRad = (0.5 * Math.PI) / 180;
  const isHorizontal =
    Math.abs(effective.rotation.x || 0) <= tiltThresholdRad &&
    Math.abs(effective.rotation.z || 0) <= tiltThresholdRad;
  if (!isHorizontal) {
    diagnostics.push(
      `CAD 参考图存在非水平倾斜（rotation.x=${((effective.rotation.x * 180) / Math.PI).toFixed(1)}°, rotation.z=${((effective.rotation.z * 180) / Math.PI).toFixed(1)}°），平面落位与锚点标高可能失准，建议归零水平放置。`,
    );
  }

  const sx = readFiniteScaleComponent(effective.scale.x);
  const sz = readFiniteScaleComponent(effective.scale.z);
  const zeroDegenerate = Math.abs(sx) < 1e-6 || Math.abs(sz) < 1e-6;
  const mirrored = sx < 0 || sz < 0;
  const scaleRatioDiff = zeroDegenerate
    ? 1
    : Math.abs(Math.abs(sx) - Math.abs(sz)) /
      Math.max(1e-6, Math.max(Math.abs(sx), Math.abs(sz)));
  const hasShearOrMirror =
    zeroDegenerate || mirrored || scaleRatioDiff > 0.01 || ancestorNonUniformWithRotation;
  if (zeroDegenerate) {
    diagnostics.push(
      `CAD 参考图存在零缩放退化（scale.x=${sx}, scale.z=${sz}），平面几何将坍缩且无法可靠落位，请先恢复正常比例。`,
    );
  } else if (mirrored) {
    diagnostics.push(
      `CAD 参考图存在负缩放镜像（scale.x=${sx}, scale.z=${sz}），将翻转平面左右手朝向与交接方向，请先校正缩放符号。`,
    );
  } else if (scaleRatioDiff > 0.01 || ancestorNonUniformWithRotation) {
    diagnostics.push(
      `CAD 参考图水平 X/Z 缩放非等比（scale.x=${sx}, scale.z=${sz}），会引入几何切变并导致旋转后长度/角度失真。`,
    );
  }

  const rawOrigin =
    cadCenterOverride && Number.isFinite(cadCenterOverride.x) && Number.isFinite(cadCenterOverride.y)
      ? {
          x: roundMeters(cadCenterOverride.x * unitScaleToMeters),
          y: roundMeters(cadCenterOverride.y * unitScaleToMeters),
        }
      : parseResult?.agvMapOrigin ?? cadRef.agvMapOrigin ?? null;

  return {
    isHorizontal,
    hasShearOrMirror,
    ancestorChainCount,
    effectiveTransform: effective,
    cadOriginMeters: rawOrigin ? { x: roundMeters(rawOrigin.x), y: roundMeters(rawOrigin.y) } : null,
    diagnostics,
  };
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
      const NON_BUILDING_COLUMN_SUBLAYER_REGEX =
        /立柱片|frame立柱|beam横梁|水平交叉|背交叉|大板打孔|尺寸线|剖面线|中心线/iu;
      for (const inst of layer.instances) {
        if (Math.max(inst.widthMeters, inst.depthMeters) < 0.35) continue;
        if (inst.widthMeters > 6 || inst.depthMeters > 6) continue;
        if (inst.innerLayerNames?.some((sub) => NON_BUILDING_COLUMN_SUBLAYER_REGEX.test(sub))) {
          continue;
        }
        const w = Math.max(0.35, inst.widthMeters || 0.6);
        const d = Math.max(0.35, inst.depthMeters || 0.6);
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
        if (Math.max(poly.widthMeters, poly.depthMeters) < 0.35) continue;
        const w = Math.max(0.35, poly.widthMeters || 0.6);
        const d = Math.max(0.35, poly.depthMeters || 0.6);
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

interface LocalProtoWarehouseAnalysis {
  isPostCap?: boolean;
  postCapSizeMeters?: number;
  crossedBay?: {
    center: CadPointXZMeters;
    uX: number;
    uZ: number;
    vX: number;
    vZ: number;
    spanU: number;
    spanV: number;
  };
  flowArrow?: {
    center: CadPointXZMeters;
    dirX: number;
    dirZ: number;
    sizeMeters: number;
  };
  pairedRails?: {
    center: CadPointXZMeters;
    axisX: number;
    axisZ: number;
    perpX: number;
    perpZ: number;
    lengthMeters: number;
    widthMeters: number;
    flowDirection?: 'unidirectional' | 'bidirectional' | 'unknown';
    flowDirX?: number;
    flowDirZ?: number;
  };
}

function detectProtoArrowLocal(poly: CadPolylineElementMeters): {
  center: CadPointXZMeters;
  dirX: number;
  dirZ: number;
  sizeMeters: number;
} | null {
  if (!poly.closed) return null;
  const maxDim = Math.max(poly.widthMeters, poly.depthMeters);
  const minDim = Math.min(poly.widthMeters, poly.depthMeters);
  if (maxDim < 0.08 || maxDim > 2.0 || minDim < 0.04 || minDim > 1.6) return null;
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
  if (verts.length !== 7 && verts.length !== 3) return null;

  let cx = 0;
  let cz = 0;
  for (const v of verts) {
    cx += v.x;
    cz += v.z;
  }
  cx /= verts.length;
  cz /= verts.length;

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
    if (cosAngle < -0.5 || cosAngle > 0.99) continue;
    const outX = cur.x - cx;
    const outZ = cur.z - cz;
    const outLen = Math.hypot(outX, outZ);
    if (outLen < maxDim * 0.22) continue;
    const bx = -(e1x / l1 + e2x / l2);
    const bz = -(e1z / l1 + e2z / l2);
    const bLen = Math.hypot(bx, bz);
    if (bLen < 1e-4) continue;
    const alignDot = (outX * bx + outZ * bz) / (outLen * bLen);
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
  const dx = tip.x - (prev.x + next.x) / 2;
  const dz = tip.z - (prev.z + next.z) / 2;
  const len = Math.hypot(dx, dz);
  if (len < 1e-4) return null;
  return { center: { x: cx, z: cz }, dirX: dx / len, dirZ: dz / len, sizeMeters: maxDim };
}

function analyzeBlockPrototypeWarehouseLocal(
  protoPolylines: readonly CadPolylineElementMeters[],
): LocalProtoWarehouseAnalysis | null {
  if (protoPolylines.length === 0 || protoPolylines.length > 24) return null;

  if (
    protoPolylines.length === 1 &&
    protoPolylines[0].closed &&
    protoPolylines[0].isRectangleLike &&
    protoPolylines[0].widthMeters >= 0.035 &&
    protoPolylines[0].widthMeters <= 0.16 &&
    protoPolylines[0].depthMeters >= 0.035 &&
    protoPolylines[0].depthMeters <= 0.16
  ) {
    return {
      isPostCap: true,
      postCapSizeMeters: (protoPolylines[0].widthMeters + protoPolylines[0].depthMeters) / 2,
    };
  }

  const openSegs: Array<{
    a: CadPointXZMeters;
    b: CadPointXZMeters;
    midX: number;
    midZ: number;
    dx: number;
    dz: number;
    len: number;
  }> = [];
  const arrows: Array<{ center: CadPointXZMeters; dirX: number; dirZ: number; sizeMeters: number }> = [];
  for (const poly of protoPolylines) {
    if (poly.closed) {
      const arr = detectProtoArrowLocal(poly);
      if (arr) arrows.push(arr);
    } else {
      for (let i = 0; i < poly.points.length - 1; i += 1) {
        const a = poly.points[i];
        const b = poly.points[i + 1];
        const dx = b.x - a.x;
        const dz = b.z - a.z;
        const len = Math.hypot(dx, dz);
        if (len >= 0.2) {
          openSegs.push({
            a,
            b,
            midX: (a.x + b.x) / 2,
            midZ: (a.z + b.z) / 2,
            dx,
            dz,
            len,
          });
        }
      }
    }
  }

  if (arrows.length === 1 && protoPolylines.length <= 2 && openSegs.length <= 1) {
    return { flowArrow: arrows[0] };
  }

  // 检测块内叉号货格方块（矩形 + 两条交叉对角线）
  for (const poly of protoPolylines) {
    if (!poly.closed || !poly.isRectangleLike || poly.points.length < 4) continue;
    let bestEdge = 0;
    let edx = 1;
    let edz = 0;
    for (let i = 0; i < poly.points.length - 1; i += 1) {
      const dx = poly.points[i + 1].x - poly.points[i].x;
      const dz = poly.points[i + 1].z - poly.points[i].z;
      const l = Math.hypot(dx, dz);
      if (l > bestEdge) {
        bestEdge = l;
        edx = dx;
        edz = dz;
      }
    }
    if (bestEdge < 0.05) continue;
    let uX = edx / bestEdge;
    let uZ = edz / bestEdge;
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
    if (spanV > spanU) {
      const tx = uX;
      const tz = uZ;
      uX = vX;
      uZ = vZ;
      vX = -tx;
      vZ = -tz;
      const ts = spanU;
      spanU = spanV;
      spanV = ts;
    }
    if (spanU < 0.55 || spanU > 3.6 || spanV < 0.55 || spanV > 3.2) continue;
    const midU = (minU + maxU) / 2;
    const midV = (minV + maxV) / 2;
    const cx = midU * uX + midV * vX;
    const cz = midU * uZ + midV * vZ;
    const hu = spanU / 2;
    const hv = spanV / 2;
    const corner = (su: number, sv: number): CadPointXZMeters => ({
      x: cx + su * hu * uX + sv * hv * vX,
      z: cz + su * hu * uZ + sv * hv * vZ,
    });
    const c0 = corner(-1, -1);
    const c1 = corner(1, -1);
    const c2 = corner(1, 1);
    const c3 = corner(-1, 1);
    const diagLen = Math.hypot(c2.x - c0.x, c2.z - c0.z);
    const tol = Math.max(0.14, diagLen * 0.14);
    const hasDiag = (p1: CadPointXZMeters, p2: CadPointXZMeters) =>
      openSegs.some((seg) => {
        if (Math.abs(seg.len - diagLen) > tol * 2.2) return false;
        return (
          (Math.hypot(seg.a.x - p1.x, seg.a.z - p1.z) <= tol &&
            Math.hypot(seg.b.x - p2.x, seg.b.z - p2.z) <= tol) ||
          (Math.hypot(seg.a.x - p2.x, seg.a.z - p2.z) <= tol &&
            Math.hypot(seg.b.x - p1.x, seg.b.z - p1.z) <= tol)
        );
      });
    if (hasDiag(c0, c2) && hasDiag(c1, c3)) {
      return {
        crossedBay: {
          center: { x: cx, z: cz },
          uX,
          uZ,
          vX,
          vZ,
          spanU,
          spanV,
        },
      };
    }
  }

  // 检测块内配对平行双轨链条机（可选附带内部流向箭头）
  for (let i = 0; i < openSegs.length; i += 1) {
    const sA = openSegs[i];
    if (sA.len < 0.8 || sA.len > 6.2) continue;
    const uX = sA.dx / sA.len;
    const uZ = sA.dz / sA.len;
    const vX = -uZ;
    const vZ = uX;
    for (let j = i + 1; j < openSegs.length; j += 1) {
      const sB = openSegs[j];
      if (Math.abs(sA.len - sB.len) > 0.25) continue;
      const dot = Math.abs((sA.dx * sB.dx + sA.dz * sB.dz) / (sA.len * sB.len));
      if (dot < 0.994) continue;
      const dmx = sB.midX - sA.midX;
      const dmz = sB.midZ - sA.midZ;
      const lonOff = Math.abs(dmx * uX + dmz * uZ);
      const gauge = Math.abs(dmx * vX + dmz * vZ);
      if (lonOff > 0.35 || gauge < 0.55 || gauge > 1.85) continue;
      const center: CadPointXZMeters = {
        x: (sA.midX + sB.midX) / 2,
        z: (sA.midZ + sB.midZ) / 2,
      };
      const alignedArrows = arrows.filter(
        (ar) => Math.abs(ar.dirX * uX + ar.dirZ * uZ) >= 0.9,
      );
      let flowDirection: 'unidirectional' | 'bidirectional' | 'unknown' = 'unknown';
      let flowDirX: number | undefined;
      let flowDirZ: number | undefined;
      if (alignedArrows.length === 1) {
        flowDirection = 'unidirectional';
        flowDirX = alignedArrows[0].dirX;
        flowDirZ = alignedArrows[0].dirZ;
      } else if (alignedArrows.length >= 2) {
        const base = alignedArrows[0];
        const hasOpp = alignedArrows.some(
          (ar) => ar.dirX * base.dirX + ar.dirZ * base.dirZ <= -0.7,
        );
        if (hasOpp) {
          flowDirection = 'bidirectional';
        } else {
          flowDirection = 'unidirectional';
          flowDirX = base.dirX;
          flowDirZ = base.dirZ;
        }
      }
      return {
        pairedRails: {
          center,
          axisX: uX,
          axisZ: uZ,
          perpX: vX,
          perpZ: vZ,
          lengthMeters: (sA.len + sB.len) / 2,
          widthMeters: gauge,
          flowDirection,
          ...(flowDirX !== undefined ? { flowDirX, flowDirZ } : {}),
        },
      };
    }
  }

  return null;
}

function projectProtoWarehouseToWorld(
  proto: LocalProtoWarehouseAnalysis,
  m0: number,
  m2: number,
  m8: number,
  m10: number,
  m12: number,
  m14: number,
  entityTransform: TransformComponent,
): CadBlockWarehouseSemanticInfo | undefined {
  const esx = readFiniteScaleComponent(entityTransform.scale.x);
  const esz = readFiniteScaleComponent(entityTransform.scale.z);
  const eyaw = Number.isFinite(entityTransform.rotation.y) ? entityTransform.rotation.y : 0;
  const ecos = Math.cos(eyaw);
  const esin = Math.sin(eyaw);

  const mapPoint = (lx: number, lz: number): CadPointXZMeters => {
    const cx = lx * m0 + lz * m8 + m12;
    const cz = lx * m2 + lz * m10 + m14;
    const world = transformCadLocalToSceneMeters(cx, 0, cz, entityTransform);
    return { x: world.x, z: world.z };
  };

  const mapVector = (vx: number, vz: number): { x: number; z: number; len: number } => {
    const cx = (vx * m0 + vz * m8) * esx;
    const cz = (vx * m2 + vz * m10) * esz;
    const rx = cx * ecos + cz * esin;
    const rz = -cx * esin + cz * ecos;
    return { x: rx, z: rz, len: Math.hypot(rx, rz) };
  };

  if (proto.isPostCap) {
    const s = Math.hypot(m0, m2) * Math.abs(esx);
    return {
      isPostCap: true,
      postCapSizeMeters: roundMeters((proto.postCapSizeMeters ?? 0.052) * s),
    };
  }

  if (proto.flowArrow) {
    const mappedDir = mapVector(proto.flowArrow.dirX, proto.flowArrow.dirZ);
    if (mappedDir.len < 1e-6) return undefined;
    const worldCenter = mapPoint(proto.flowArrow.center.x, proto.flowArrow.center.z);
    return {
      flowArrow: {
        center: worldCenter,
        dirX: mappedDir.x / mappedDir.len,
        dirZ: mappedDir.z / mappedDir.len,
        sizeMeters: roundMeters(proto.flowArrow.sizeMeters * mappedDir.len),
      },
    };
  }

  if (proto.crossedBay) {
    const b = proto.crossedBay;
    const worldCenter = mapPoint(b.center.x, b.center.z);
    const wu = mapVector(b.uX * b.spanU, b.uZ * b.spanU);
    const wv = mapVector(b.vX * b.spanV, b.vZ * b.spanV);
    if (wu.len < 0.3 || wv.len < 0.3) return undefined;
    let uX = wu.x / wu.len;
    let uZ = wu.z / wu.len;
    let vX = -uZ;
    let vZ = uX;
    let spanU = wu.len;
    let spanV = wv.len;
    if (spanV > spanU) {
      const tx = uX;
      const tz = uZ;
      uX = vX;
      uZ = vZ;
      vX = -tx;
      vZ = -tz;
      const ts = spanU;
      spanU = spanV;
      spanV = ts;
    }
    if (uX < -1e-6 || (Math.abs(uX) <= 1e-6 && uZ < 0)) {
      uX = -uX;
      uZ = -uZ;
      vX = -vX;
      vZ = -vZ;
    }
    const hu = spanU / 2;
    const hv = spanV / 2;
    const corner = (su: number, sv: number): CadPointXZMeters => ({
      x: roundMeters(worldCenter.x + su * hu * uX + sv * hv * vX),
      z: roundMeters(worldCenter.z + su * hu * uZ + sv * hv * vZ),
    });
    return {
      crossedBay: {
        center: worldCenter,
        uX,
        uZ,
        vX,
        vZ,
        spanU: roundMeters(spanU),
        spanV: roundMeters(spanV),
        corners: [corner(-1, -1), corner(1, -1), corner(1, 1), corner(-1, 1)],
      },
    };
  }

  if (proto.pairedRails) {
    const pr = proto.pairedRails;
    const worldCenter = mapPoint(pr.center.x, pr.center.z);
    const wAxis = mapVector(pr.axisX * pr.lengthMeters, pr.axisZ * pr.lengthMeters);
    const wPerp = mapVector(pr.perpX * pr.widthMeters, pr.perpZ * pr.widthMeters);
    if (wAxis.len < 0.5 || wPerp.len < 0.35) return undefined;
    let flowDirX: number | undefined;
    let flowDirZ: number | undefined;
    if (pr.flowDirX !== undefined && pr.flowDirZ !== undefined) {
      const wf = mapVector(pr.flowDirX, pr.flowDirZ);
      if (wf.len > 1e-6) {
        flowDirX = wf.x / wf.len;
        flowDirZ = wf.z / wf.len;
      }
    }
    return {
      pairedRails: {
        center: worldCenter,
        lengthMeters: roundMeters(wAxis.len),
        widthMeters: roundMeters(wPerp.len),
        axisX: wAxis.x / wAxis.len,
        axisZ: wAxis.z / wAxis.len,
        flowDirection: pr.flowDirection,
        ...(flowDirX !== undefined ? { flowDirX, flowDirZ } : {}),
      },
    };
  }

  return undefined;
}

function analyzeSingleCadEntity(
  entity: Entity,
  cadRef: CadReferenceComponent,
  parseResult: CadReferenceParseResult | null,
  options: AnalyzeImportedCadOptions,
  sceneEntities?: Readonly<Record<string, Entity>>,
): CadDrawingAnalysis {
  const warnings: string[] = [];
  const unitInfo = resolveSafeUnitInfo(cadRef, parseResult, warnings);
  const unitSummary = formatCadReferenceUnitSummary(unitInfo);
  const calibration = resolveCadWorldCalibration(
    entity,
    sceneEntities,
    cadRef,
    parseResult,
    unitInfo.unitScaleToMeters,
    options.cadCenterOverride,
  );
  for (const diag of calibration.diagnostics) {
    warnings.push(diag);
  }
  const entityTransform = calibration.effectiveTransform;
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
        const protoWarehouseLocal = analyzeBlockPrototypeWarehouseLocal(protoPolylines);

        const matrices = geoLayer.instanceMatrices;
        const instCount = Math.min(
          geoLayer.instanceCount ?? 0,
          Math.floor(matrices.length / 16),
        );
        const sxEntity = Math.abs(readFiniteScaleComponent(entityTransform.scale.x));
        const szEntity = Math.abs(readFiniteScaleComponent(entityTransform.scale.z));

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
          const warehouseSemantic = protoWarehouseLocal
            ? projectProtoWarehouseToWorld(
                protoWarehouseLocal,
                m0,
                m2,
                m8,
                m10,
                m12,
                m14,
                entityTransform,
              )
            : undefined;

          bucket.instances.push({
            index: bucket.instances.length,
            ...(geoLayer.blockName ? { blockName: geoLayer.blockName } : {}),
            ...(geoLayer.innerLayerNames?.length
              ? { innerLayerNames: [...geoLayer.innerLayerNames] }
              : {}),
            ...(geoLayer.topLevelBlockName
              ? { topLevelBlockName: geoLayer.topLevelBlockName }
              : {}),
            ...(typeof geoLayer.insertDepth === 'number'
              ? { insertDepth: geoLayer.insertDepth }
              : {}),
            centerX: worldCenter.x,
            centerZ: worldCenter.z,
            widthMeters: roundMeters(protoWidth * scaleAxisA),
            depthMeters: roundMeters(protoDepth * scaleAxisB),
            rotationY: roundMeters(localRotY + (entityTransform.rotation.y || 0)),
            prototypeClosed,
            prototypeCircleLike,
            ...(warehouseSemantic ? { warehouseSemantic } : {}),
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
    const fallbackLayerStats = Array.isArray(cadRef.layerStats) ? cadRef.layerStats : [];
    for (const stat of fallbackLayerStats) {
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
    if (fallbackLayerStats.length > 0) {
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
    let smallFragmentCount = 0;
    const widthSamples: number[] = [];
    const depthSamples: number[] = [];
    const subLayerFreq = new Map<string, number>();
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
      if (poly.closed) {
        if (Math.max(poly.widthMeters, poly.depthMeters) < 0.35) smallFragmentCount += 1;
        widthSamples.push(poly.widthMeters);
        depthSamples.push(poly.depthMeters);
        sampleCenters.push({ x: poly.centerX, z: poly.centerZ });
      }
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
      if (Math.max(inst.widthMeters, inst.depthMeters) < 0.35) smallFragmentCount += 1;
      widthSamples.push(inst.widthMeters);
      depthSamples.push(inst.depthMeters);
      if (inst.innerLayerNames) {
        for (const sub of inst.innerLayerNames) {
          subLayerFreq.set(sub, (subLayerFreq.get(sub) ?? 0) + 1);
        }
      }
      sampleCenters.push({ x: inst.centerX, z: inst.centerZ });
    }

    const computeMedian = (arr: number[]): number => {
      if (arr.length === 0) return 0;
      arr.sort((a, b) => a - b);
      return roundMeters(arr[Math.floor(arr.length / 2)]);
    };
    const sampledTotal = widthSamples.length;
    const dominantSubLayerNames = [...subLayerFreq.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 8)
      .map(([name]) => name);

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
      smallFragmentRatio: sampledTotal > 0 ? roundMeters(smallFragmentCount / sampledTotal) : 0,
      medianElementWidthMeters: computeMedian(widthSamples),
      medianElementDepthMeters: computeMedian(depthSamples),
      ...(dominantSubLayerNames.length > 0 ? { dominantSubLayerNames } : {}),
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

  const sxEntityAbs = Math.abs(readFiniteScaleComponent(entityTransform.scale.x));
  const szEntityAbs = Math.abs(readFiniteScaleComponent(entityTransform.scale.z));
  const worldBlockEnvelopes: CadReferenceBlockEnvelope[] = (
    parseResult?.blockEnvelopes ?? []
  ).map((env) => {
    const worldCenter = transformCadLocalToSceneMeters(env.centerX, 0, env.centerZ, entityTransform);
    return {
      ...env,
      centerX: worldCenter.x,
      centerZ: worldCenter.z,
      widthMeters: roundMeters(env.widthMeters * sxEntityAbs),
      depthMeters: roundMeters(env.depthMeters * szEntityAbs),
      rotationY: roundMeters(env.rotationY + (entityTransform.rotation.y || 0)),
    };
  });

  return {
    cadEntityId: entity.id,
    drawingName: entity.name.trim() || 'CAD图纸',
    sourcePath: cadRef.sourcePath,
    sourceUrl: cadRef.sourceUrl,
    hasDetailedGeometry,
    groundYMeters,
    unitInfo,
    unitSummary,
    calibration,
    fullBoundsMeters,
    effectiveBoundsMeters: features.floorBounds,
    hasOutliers,
    totalEntities: analyzedLayers.reduce((sum, item) => sum + item.metrics.entityCount, 0),
    totalPolylines: parseResult?.polylineCount ?? cadRef.polylineCount,
    totalPoints: totalPoints,
    layers: analyzedLayers,
    ...(worldBlockEnvelopes.length > 0 ? { blockEnvelopes: worldBlockEnvelopes } : {}),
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
    return analyzeSingleCadEntity(entity, cadRef, parseResult, options, scene.entities);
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
