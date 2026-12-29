import type {
  CadAlignmentAnchor,
  CadAlignmentMode,
  CadAlignmentPreviewCardPayload,
  CadAlignmentPreviewItem,
  EditorAgentConfirmationPreviewItem,
  ExecutionResultCardPayload,
} from '../../../../electron/shared/editorAgent.ts';
import type { Command } from '../../commands/Command.ts';
import {
  executeCommand,
  type CommandHistory,
  type CommandResult,
} from '../../commands/CommandHistory.ts';
import { createSceneUndoRecorder } from '../../commands/scenePatch.ts';
import {
  getBuiltInSlotBindingConfig,
  getLayerChangePlatformBindingConfig,
} from '../../model/builtInSlotBinding.ts';
import type { Entity } from '../../model/Entity.ts';
import { vector3, type Vector3Data } from '../../model/math.ts';
import type { ModelParameterValues } from '../../model/modelParameters.ts';
import type { SceneDocument } from '../../model/SceneDocument.ts';
import {
  applyBuiltInSlotSideEffects,
  applyLayerChangePlatformSideEffects,
} from '../../store/slices/sceneHierarchyOperations.ts';
import type { ModelRuntimeTelemetrySnapshot } from '../diagnostics/modelOptimizationAdvisor.ts';
import type { CadDrawingAnalysis } from './analyzeImportedCad.ts';
import {
  extractCadEquipmentFeatures,
  type CadEquipmentFeatureMeters,
} from './cadEquipmentExtractor.ts';
import { fitModelParametersToCadFeature } from './cadParametricFittingEngine.ts';
import {
  findReferenceTemplateForAsset,
  type CadReferenceSceneProfile,
} from './cadReferenceSceneCalibrator.ts';

export interface FrozenCadAlignmentItem {
  entityId: string;
  entityName: string;
  targetKind: 'model_to_cad' | 'cad_to_model';
  matchedFeatureLabel: string;
  nextPosition: Vector3Data;
  nextRotation: Vector3Data;
  nextScale: Vector3Data;
  nextParameterValues?: ModelParameterValues;
}

export interface FrozenCadAlignmentPlan {
  schema: 'zending.editor-agent.cad-alignment-plan';
  version: 1;
  previewId: string;
  cadEntityId: string;
  drawingName: string;
  mode: CadAlignmentMode;
  items: FrozenCadAlignmentItem[];
}

export interface PreviewAlignModelsToCadOptions {
  scene: SceneDocument;
  drawing: CadDrawingAnalysis;
  mode?: CadAlignmentMode;
  anchor?: CadAlignmentAnchor;
  targetEntityIds?: readonly string[];
  selectedEntityIds?: readonly string[];
  alignGround?: boolean;
  autoMatchOrientation?: boolean;
  rotationOffsetDeg?: number;
  elevationOffsetMeters?: number;
  /** 用户拍板 A2：默认优先通过调整参数化模型参数匹配 CAD 尺寸。 */
  fitParametricOnAlign?: boolean;
  /** 用户拍板 A2：非参数化模型默认不动 scale，仅在用户显式勾选时才执行缩放贴齐。 */
  applyScaleToMatchCad?: boolean;
  maxSnapDistanceMeters?: number;
  targetZoneName?: string | null;
  runtimeTelemetry?: ModelRuntimeTelemetrySnapshot | null;
  referenceProfile?: CadReferenceSceneProfile | null;
  previewId?: string;
}

export interface PreviewAlignModelsToCadResult {
  card: CadAlignmentPreviewCardPayload;
  frozenPlan: FrozenCadAlignmentPlan | null;
}

export interface CadSceneAlignmentAuditIssue {
  entityId: string;
  entityName: string;
  matchedFeatureLabel: string;
  centerDeviationMeters: number;
  yawDeviationDeg: number;
  groundDeviationMeters: number;
  sizeDeviationRatio: number;
  detail: string;
}

export interface CadSceneAlignmentAuditResult {
  cadEntityId: string;
  drawingName: string;
  auditedModels: number;
  matchedModels: number;
  misalignedModels: number;
  unplacedCadFeatures: number;
  issues: CadSceneAlignmentAuditIssue[];
  summary: string;
}

export interface ApplyCadAlignmentExecutionResult extends CommandResult {
  command: Command;
  affectedEntityIds: string[];
  executionCard: ExecutionResultCardPayload;
}

function roundMeters(value: number): number {
  return Number.isFinite(value) ? Math.round(value * 10000) / 10000 : 0;
}

function radToDeg(rad: number): number {
  return roundMeters((rad * 180) / Math.PI);
}

function degToRad(deg: number): number {
  return (deg * Math.PI) / 180;
}

function normalizeAngleRad(angle: number): number {
  let a = Number.isFinite(angle) ? angle : 0;
  while (a > Math.PI) a -= Math.PI * 2;
  while (a <= -Math.PI) a += Math.PI * 2;
  return roundMeters(a);
}

function shortestAngleDiffRad(fromRad: number, toRad: number): number {
  return normalizeAngleRad(toRad - fromRad);
}

/** 按 Babylon 左手坐标系将 XZ 向量绕 +Y 轴旋转 deltaYaw 弧度。 */
function rotateXZByYaw(dx: number, dz: number, deltaYaw: number): { x: number; z: number } {
  const cos = Math.cos(deltaYaw);
  const sin = Math.sin(deltaYaw);
  return {
    x: dx * cos + dz * sin,
    z: -dx * sin + dz * cos,
  };
}

interface EntityBoundsProbe {
  source: 'babylon_world_bounds' | 'estimated_transform';
  center: Vector3Data;
  min: Vector3Data;
  max: Vector3Data;
  size: Vector3Data;
}

function isStandardStartEndStackerEntity(
  entity: Entity,
  referenceProfile?: CadReferenceSceneProfile | null,
): boolean {
  const ma = entity.components.modelAsset;
  if (!ma) return false;
  if (
    /EQ_双立柱单工堆垛机|EQ_双立柱堆垛机/iu.test(`${ma.sourcePath ?? ''} ${ma.sourceUrl ?? ''}`) ||
    Boolean(ma.dataDrivenConfig?.specializedMotion?.travel)
  ) {
    return true;
  }
  const refTpl = findReferenceTemplateForAsset(referenceProfile, {
    path: ma.sourcePath,
    sourceUrl: ma.sourceUrl,
    name: entity.name,
    parameterScriptMetadata: ma.parameterScriptMetadata,
  });
  return refTpl?.railOriginMode === 'start_end';
}

function resolveEntityBoundsProbe(
  entity: Entity,
  runtimeTelemetry?: ModelRuntimeTelemetrySnapshot | null,
  referenceProfile?: CadReferenceSceneProfile | null,
): EntityBoundsProbe {
  const wb = runtimeTelemetry?.entities?.[entity.id]?.worldBounds;
  if (
    wb &&
    Number.isFinite(wb.size.x) &&
    Number.isFinite(wb.size.z) &&
    (wb.size.x > 0.001 || wb.size.z > 0.001)
  ) {
    return {
      source: 'babylon_world_bounds',
      center: { ...wb.center },
      min: { ...wb.min },
      max: { ...wb.max },
      size: { ...wb.size },
    };
  }

  const pos = entity.components.transform.position;
  const scale = entity.components.transform.scale;
  const cadRef = entity.components.cadReference;
  if (cadRef) {
    const sx = Math.abs(scale.x || 1);
    const sz = Math.abs(scale.z || 1);
    const w = Math.max(0.1, cadRef.bounds.size.x * sx);
    const d = Math.max(0.1, cadRef.bounds.size.z * sz);
    const cx = pos.x + cadRef.bounds.center.x * sx;
    const cz = pos.z + cadRef.bounds.center.z * sz;
    return {
      source: 'estimated_transform',
      center: { x: cx, y: pos.y, z: cz },
      min: { x: cx - w / 2, y: pos.y, z: cz - d / 2 },
      max: { x: cx + w / 2, y: pos.y, z: cz + d / 2 },
      size: { x: w, y: 0.02, z: d },
    };
  }

  // 端头基准双立柱堆垛机无 Babylon 实时包围盒时，按局部 +Z 端头延伸 [0, +bodyLength] 估算世界几何中心与尺寸
  const ma = entity.components.modelAsset;
  if (ma && isStandardStartEndStackerEntity(entity, referenceProfile)) {
    const bodyLenParam = ma.parameterConfig?.parameters.find((p) => p.key === 'bodyLength');
    const unit = (bodyLenParam?.unit ?? '').trim().toLowerCase();
    const uScale = unit === 'mm' || unit === '毫米' ? 0.001 : unit === 'cm' || unit === '厘米' ? 0.01 : 1;
    const rawLen = ma.parameterValues?.bodyLength;
    const defLen = bodyLenParam?.defaultValue;
    const railLen =
      typeof rawLen === 'number' && Number.isFinite(rawLen) && rawLen > 0
        ? rawLen * uScale * Math.abs(scale.z || 1)
        : typeof defLen === 'number' && Number.isFinite(defLen) && defLen > 0
          ? defLen * uScale * Math.abs(scale.z || 1)
          : 18;
    const widthEst = 1.6 * Math.abs(scale.x || 1);
    const heightEst = 10 * Math.abs(scale.y || 1);
    const yaw = Number.isFinite(entity.components.transform.rotation.y)
      ? entity.components.transform.rotation.y
      : 0;
    const fwdX = Math.sin(yaw);
    const fwdZ = Math.cos(yaw);
    const cx = roundMeters(pos.x + fwdX * (railLen / 2));
    const cz = roundMeters(pos.z + fwdZ * (railLen / 2));
    const sizeX = roundMeters(Math.abs(fwdX) * railLen + Math.abs(fwdZ) * widthEst);
    const sizeZ = roundMeters(Math.abs(fwdZ) * railLen + Math.abs(fwdX) * widthEst);
    return {
      source: 'estimated_transform',
      center: { x: cx, y: pos.y + heightEst / 2, z: cz },
      min: { x: cx - sizeX / 2, y: pos.y, z: cz - sizeZ / 2 },
      max: { x: cx + sizeX / 2, y: pos.y + heightEst, z: cz + sizeZ / 2 },
      size: { x: sizeX, y: heightEst, z: sizeZ },
    };
  }

  const mesh = entity.components.meshRenderer;
  const estW = mesh ? Math.max(0.1, Math.abs(scale.x || 1)) : Math.max(0.5, Math.abs(scale.x || 1));
  const estH = mesh ? Math.max(0.05, Math.abs(scale.y || 1)) : Math.max(0.5, Math.abs(scale.y || 1));
  const estD = mesh ? Math.max(0.1, Math.abs(scale.z || 1)) : Math.max(0.5, Math.abs(scale.z || 1));
  const minY = mesh ? pos.y - estH / 2 : pos.y;
  return {
    source: 'estimated_transform',
    center: { x: pos.x, y: minY + estH / 2, z: pos.z },
    min: { x: pos.x - estW / 2, y: minY, z: pos.z - estD / 2 },
    max: { x: pos.x + estW / 2, y: minY + estH, z: pos.z + estD / 2 },
    size: { x: estW, y: estH, z: estD },
  };
}

function resolveForwardAxisOffsetRad(
  entity: Entity,
  referenceProfile?: CadReferenceSceneProfile | null,
): number {
  const ma = entity.components.modelAsset;
  const axis: string | undefined = ma?.dataDrivenConfig?.device.modelForwardAxis;
  // Babylon 左手系 R_y(ψ): local +Z -> (sin ψ, cos ψ)，对齐 (cos θ, -sin θ) 需 +π/2
  if (axis === '-x') return Math.PI;
  if (axis === 'z' || axis === '+z') return Math.PI / 2;
  if (axis === '-z') return -Math.PI / 2;
  if (axis === 'x' || axis === '+x') return 0;
  if (
    /EQ_双立柱单工堆垛机|EQ_双立柱堆垛机/iu.test(`${ma?.sourcePath ?? ''} ${ma?.sourceUrl ?? ''}`) ||
    Boolean(ma?.dataDrivenConfig?.specializedMotion?.travel)
  ) {
    return Math.PI / 2;
  }
  const refTpl = findReferenceTemplateForAsset(referenceProfile, {
    path: ma?.sourcePath,
    sourceUrl: ma?.sourceUrl,
    name: entity.name,
    parameterScriptMetadata: ma?.parameterScriptMetadata,
  });
  if (refTpl?.inferredForwardAxis === '-x') return Math.PI;
  if (refTpl?.inferredForwardAxis === '+z') return Math.PI / 2;
  if (refTpl?.inferredForwardAxis === '-z') return -Math.PI / 2;
  return 0;
}

/**
 * 计算将实体世界中心对齐到 `targetCenter`、可选对齐到 `targetYaw` 且底面贴齐 `targetGroundY` 后的精准新 Transform。
 * 自动补偿模型偏心原点（Pivot != 几何中心）在旋转后的位移偏移！
 */
function computeCompensatedTransform(params: {
  entity: Entity;
  bounds: EntityBoundsProbe;
  targetCenterXZ: { x: number; z: number };
  targetGroundY: number;
  alignGround: boolean;
  targetYaw: number;
  scaleFactorXZ?: number;
  scaleFactorY?: number;
}): { position: Vector3Data; rotation: Vector3Data; scale: Vector3Data } {
  const curPos = params.entity.components.transform.position;
  const curRot = params.entity.components.transform.rotation;
  const curScale = params.entity.components.transform.scale;

  const sXZ = params.scaleFactorXZ ?? 1;
  const sY = params.scaleFactorY ?? sXZ;
  const deltaYaw = shortestAngleDiffRad(curRot.y || 0, params.targetYaw);

  // 当前原点到真实几何中心的偏移向量（考虑缩放与旋转后的同步映射）
  const offsetX = (params.bounds.center.x - curPos.x) * sXZ;
  const offsetZ = (params.bounds.center.z - curPos.z) * sXZ;
  const rotatedOffset = rotateXZByYaw(offsetX, offsetZ, deltaYaw);

  const nextX = roundMeters(params.targetCenterXZ.x - rotatedOffset.x);
  const nextZ = roundMeters(params.targetCenterXZ.z - rotatedOffset.z);

  const pivotToMinY = (params.bounds.min.y - curPos.y) * sY;
  const nextY = params.alignGround
    ? roundMeters(params.targetGroundY - pivotToMinY)
    : roundMeters(curPos.y);

  return {
    position: vector3(nextX, nextY, nextZ),
    rotation: vector3(curRot.x, normalizeAngleRad(params.targetYaw), curRot.z),
    scale: vector3(
      roundMeters((curScale.x || 1) * sXZ),
      roundMeters((curScale.y || 1) * sY),
      roundMeters((curScale.z || 1) * sXZ),
    ),
  };
}

function computeAnchoredTargetCenterXZ(params: {
  anchor: CadAlignmentAnchor;
  cadMin: { x: number; z: number };
  cadMax: { x: number; z: number };
  cadCenter: { x: number; z: number };
  modelSizeXAfterRot: number;
  modelSizeZAfterRot: number;
}): { x: number; z: number } {
  const { anchor, cadMin, cadMax, cadCenter, modelSizeXAfterRot, modelSizeZAfterRot } = params;
  let x = cadCenter.x;
  let z = cadCenter.z;

  if (anchor === 'west' || anchor === 'nw' || anchor === 'sw') {
    x = cadMin.x + modelSizeXAfterRot / 2;
  } else if (anchor === 'east' || anchor === 'ne' || anchor === 'se') {
    x = cadMax.x - modelSizeXAfterRot / 2;
  }

  if (anchor === 'south' || anchor === 'sw' || anchor === 'se') {
    z = cadMin.z + modelSizeZAfterRot / 2;
  } else if (anchor === 'north' || anchor === 'nw' || anchor === 'ne') {
    z = cadMax.z - modelSizeZAfterRot / 2;
  }

  return { x: roundMeters(x), z: roundMeters(z) };
}

function detectSizeMismatchNote(
  modelLen: number,
  modelDepth: number,
  targetLen: number,
  targetDepth: number,
  isParametric: boolean,
): { warning: string | null; suggestedUniformScale: number | null } {
  if (!(modelLen > 0.01 && targetLen > 0.01)) {
    return { warning: null, suggestedUniformScale: null };
  }
  const ratio = targetLen / modelLen;
  const depthRatio = modelDepth > 0.01 && targetDepth > 0.01 ? targetDepth / modelDepth : ratio;

  const isUnit1000 = (ratio >= 800 && ratio <= 1250) || (ratio >= 0.0008 && ratio <= 0.00125);
  const isUnit100 = (ratio >= 80 && ratio <= 125) || (ratio >= 0.008 && ratio <= 0.0125);

  if (isUnit1000) {
    return {
      warning: `检测到疑似毫米/米 1000 倍尺度差异（模型 ${modelLen.toFixed(2)}m vs CAD ${targetLen.toFixed(2)}m）；默认未修改 scale，请核对模型源单位或显式勾选缩放贴齐。`,
      suggestedUniformScale: ratio > 1 ? 1000 : 0.001,
    };
  }
  if (isUnit100) {
    return {
      warning: `检测到疑似厘米/米 100 倍尺度差异（模型 ${modelLen.toFixed(2)}m vs CAD ${targetLen.toFixed(2)}m）；默认未修改 scale，请核对源单位。`,
      suggestedUniformScale: ratio > 1 ? 100 : 0.01,
    };
  }

  const maxRelDiff = Math.max(Math.abs(ratio - 1), Math.abs(depthRatio - 1));
  if (maxRelDiff >= 0.15) {
    return {
      warning: isParametric
        ? `模型实测尺寸（${modelLen.toFixed(2)}×${modelDepth.toFixed(2)}m）与 CAD 轮廓（${targetLen.toFixed(2)}×${targetDepth.toFixed(2)}m）存在偏差，已优先通过参数化配置拟合。`
        : `非参数化模型尺寸（${modelLen.toFixed(2)}×${modelDepth.toFixed(2)}m）与 CAD 轮廓（${targetLen.toFixed(2)}×${targetDepth.toFixed(2)}m）偏差约 ${Math.round(maxRelDiff * 100)}%；默认保持原比例仅做位置/朝向/贴地对齐，勾选「允许等比缩放」可自动缩放。`,
      suggestedUniformScale: roundMeters((ratio + depthRatio) / 2),
    };
  }

  return { warning: null, suggestedUniformScale: null };
}

function selectAlignmentTargetEntities(
  scene: SceneDocument,
  cadEntityId: string,
  options: PreviewAlignModelsToCadOptions,
): Entity[] {
  const explicitIds = options.targetEntityIds?.length
    ? options.targetEntityIds
    : options.selectedEntityIds?.length
      ? options.selectedEntityIds
      : scene.selectedEntityId
        ? [scene.selectedEntityId]
        : [];

  const filteredExplicit = explicitIds
    .map((id) => scene.entities[id])
    .filter(
      (e): e is Entity =>
        Boolean(e && !e.isFolder && !e.locked && e.id !== cadEntityId && !e.components.cadReference),
    );
  if (filteredExplicit.length > 0) return filteredExplicit;

  // 若未选中实体，则自动挑选场景中的全部未锁定模型实体
  return scene.entityIds
    .map((id) => scene.entities[id])
    .filter(
      (e): e is Entity =>
        Boolean(e && !e.isFolder && !e.locked && e.id !== cadEntityId && e.components.modelAsset),
    );
}

/**
 * L1 零副作用模型 ↔ CAD 双向高精度对齐预览引擎：
 * - 支持厂房建筑外框对齐、单台/多台设备一对一吸附到 CAD 图块轮廓、按分区对齐、以及 CAD 反向对齐主模型；
 * - 严格兑现用户拍板：优先调参数化参数匹配尺寸，非参数化模型默认不动 `scale` 仅高亮提示尺寸差（显式勾选才缩放）。
 */
export function previewAlignModelsToCad(
  options: PreviewAlignModelsToCadOptions,
): PreviewAlignModelsToCadResult {
  const { scene, drawing } = options;
  const anchor: CadAlignmentAnchor = options.anchor ?? 'center';
  const alignGround = options.alignGround !== false;
  const autoMatchOrientation = options.autoMatchOrientation !== false;
  const rotationOffsetDeg = Number.isFinite(options.rotationOffsetDeg)
    ? options.rotationOffsetDeg!
    : 0;
  const elevationOffsetMeters = roundMeters(
    Number.isFinite(options.elevationOffsetMeters) ? options.elevationOffsetMeters! : 0,
  );
  const fitParametricOnAlign = options.fitParametricOnAlign !== false;
  const applyScaleToMatchCad = Boolean(options.applyScaleToMatchCad);
  const maxSnapDistanceMeters = Math.max(
    1,
    Math.min(200, options.maxSnapDistanceMeters ?? 12),
  );
  const referenceProfile = options.referenceProfile ?? null;
  const useReferenceGroundY =
    Boolean(referenceProfile) &&
    Math.abs(drawing.groundYMeters) < 1e-3 &&
    Math.abs(referenceProfile!.dominantGroundYMeters) >= 0.01;
  const targetGroundY = roundMeters(
    (useReferenceGroundY ? referenceProfile!.dominantGroundYMeters : drawing.groundYMeters) +
      elevationOffsetMeters,
  );

  const candidates = selectAlignmentTargetEntities(scene, drawing.cadEntityId, options);
  const warnings = [...drawing.warnings];
  const previewItems: CadAlignmentPreviewItem[] = [];
  const frozenItems: FrozenCadAlignmentItem[] = [];
  let skippedCount = 0;

  // 自动推断对齐模式：未显式指定时，若仅选中 1 个跨度较大的模型或图纸无设备图块则走建筑外框对齐，否则走设备吸附
  const extractedEquipment = extractCadEquipmentFeatures(drawing, {
    includeConveyorSegments: true,
    referenceProfile,
  });
  let mode: CadAlignmentMode = options.mode ?? 'snap_models_to_cad_features';
  if (!options.mode) {
    if (options.targetZoneName?.trim()) {
      mode = 'align_to_cad_zone';
    } else if (candidates.length === 1 && extractedEquipment.features.length === 0) {
      mode = 'align_building_to_cad';
    } else if (candidates.length === 1) {
      const b = resolveEntityBoundsProbe(candidates[0], options.runtimeTelemetry);
      const maxModelSpan = Math.max(b.size.x, b.size.z);
      const maxCadSpan = Math.max(
        drawing.effectiveBoundsMeters.size.x,
        drawing.effectiveBoundsMeters.size.z,
      );
      if (maxCadSpan > 0 && maxModelSpan >= maxCadSpan * 0.45) {
        mode = 'align_building_to_cad';
      }
    }
  }

  if (mode === 'align_cad_to_model') {
    const cadEntity = scene.entities[drawing.cadEntityId];
    const refModel = candidates[0];
    if (!cadEntity || !refModel) {
      warnings.push('反向对齐需要场景中同时存在 CAD 参考图与至少一个目标参考模型。');
    } else {
      const cadBounds = resolveEntityBoundsProbe(cadEntity, options.runtimeTelemetry);
      const modelBounds = resolveEntityBoundsProbe(refModel, options.runtimeTelemetry);
      const curYaw = cadEntity.components.transform.rotation.y || 0;
      let targetYaw = curYaw + degToRad(rotationOffsetDeg);
      if (autoMatchOrientation) {
        const cadLongX = drawing.effectiveBoundsMeters.size.x >= drawing.effectiveBoundsMeters.size.z;
        const modelLongX = modelBounds.size.x >= modelBounds.size.z;
        if (cadLongX !== modelLongX && Math.abs(modelBounds.size.x - modelBounds.size.z) > 0.5) {
          targetYaw += Math.PI / 2;
        }
      }
      const nextTransform = computeCompensatedTransform({
        entity: cadEntity,
        bounds: cadBounds,
        targetCenterXZ: { x: modelBounds.center.x, z: modelBounds.center.z },
        targetGroundY: roundMeters(modelBounds.min.y + 0.01 + elevationOffsetMeters),
        alignGround,
        targetYaw,
      });
      const beforePos = cadEntity.components.transform.position;
      const dx = roundMeters(nextTransform.position.x - beforePos.x);
      const dy = roundMeters(nextTransform.position.y - beforePos.y);
      const dz = roundMeters(nextTransform.position.z - beforePos.z);

      frozenItems.push({
        entityId: cadEntity.id,
        entityName: cadEntity.name,
        targetKind: 'cad_to_model',
        matchedFeatureLabel: `参考主模型「${refModel.name}」`,
        nextPosition: nextTransform.position,
        nextRotation: nextTransform.rotation,
        nextScale: nextTransform.scale,
      });
      previewItems.push({
        entityId: cadEntity.id,
        entityName: cadEntity.name,
        targetKind: 'cad_to_model',
        matchedFeatureLabel: `参考主模型「${refModel.name}」`,
        boundsSource: modelBounds.source,
        beforePosition: [beforePos.x, beforePos.y, beforePos.z],
        afterPosition: [
          nextTransform.position.x,
          nextTransform.position.y,
          nextTransform.position.z,
        ],
        deltaPositionMeters: [dx, dy, dz],
        distanceMovedMeters: roundMeters(Math.hypot(dx, dy, dz)),
        beforeRotationYDeg: radToDeg(curYaw),
        afterRotationYDeg: radToDeg(nextTransform.rotation.y),
        deltaRotationYDeg: radToDeg(shortestAngleDiffRad(curYaw, nextTransform.rotation.y)),
        groundAligned: alignGround,
        scaleChanged: false,
        parametricChangesCount: 0,
      });
    }
  } else if (mode === 'align_building_to_cad' || mode === 'align_to_cad_zone') {
    const zoneNeedle = options.targetZoneName?.trim().toLowerCase() || '';
    const matchedZone =
      mode === 'align_to_cad_zone' && zoneNeedle
        ? drawing.zones.find((z) => z.name.toLowerCase().includes(zoneNeedle)) ?? null
        : null;

    if (mode === 'align_to_cad_zone' && !matchedZone) {
      warnings.push(
        `未在图纸「${drawing.drawingName}」中找到名称包含「${options.targetZoneName ?? ''}」的 CAD 分区，已回退至图纸主体边界。`,
      );
    }

    const targetBoxMin = matchedZone
      ? {
          x: matchedZone.center.x - matchedZone.widthMeters / 2,
          z: matchedZone.center.z - matchedZone.depthMeters / 2,
        }
      : { x: drawing.effectiveBoundsMeters.min.x, z: drawing.effectiveBoundsMeters.min.z };
    const targetBoxMax = matchedZone
      ? {
          x: matchedZone.center.x + matchedZone.widthMeters / 2,
          z: matchedZone.center.z + matchedZone.depthMeters / 2,
        }
      : { x: drawing.effectiveBoundsMeters.max.x, z: drawing.effectiveBoundsMeters.max.z };
    const targetBoxCenter = matchedZone
      ? matchedZone.center
      : { x: drawing.effectiveBoundsMeters.center.x, z: drawing.effectiveBoundsMeters.center.z };
    const targetSpanX = Math.max(0.1, targetBoxMax.x - targetBoxMin.x);
    const targetSpanZ = Math.max(0.1, targetBoxMax.z - targetBoxMin.z);
    const targetLabel = matchedZone
      ? `CAD 分区「${matchedZone.name}」(${targetSpanX.toFixed(1)}×${targetSpanZ.toFixed(1)}m)`
      : `CAD 主体边界 (${targetSpanX.toFixed(1)}×${targetSpanZ.toFixed(1)}m)`;

    for (const ent of candidates) {
      const bounds = resolveEntityBoundsProbe(ent, options.runtimeTelemetry, referenceProfile);
      const curYaw = ent.components.transform.rotation.y || 0;
      let rotDelta = degToRad(rotationOffsetDeg);
      let rotated90 = false;
      if (autoMatchOrientation) {
        const cadLongX = targetSpanX >= targetSpanZ;
        const modelLongX = bounds.size.x >= bounds.size.z;
        const modelNotSquare =
          Math.max(bounds.size.x, bounds.size.z) / Math.max(0.01, Math.min(bounds.size.x, bounds.size.z)) >= 1.18;
        const cadNotSquare =
          Math.max(targetSpanX, targetSpanZ) / Math.max(0.01, Math.min(targetSpanX, targetSpanZ)) >= 1.18;
        if (cadLongX !== modelLongX && modelNotSquare && cadNotSquare) {
          rotDelta += Math.PI / 2;
          rotated90 = true;
        }
      }

      const targetYaw = normalizeAngleRad(curYaw + rotDelta);
      const effModelSizeX = rotated90 ? bounds.size.z : bounds.size.x;
      const effModelSizeZ = rotated90 ? bounds.size.x : bounds.size.z;

      const isParametric = Boolean(ent.components.modelAsset?.parameterConfig?.parameters.length);
      const sizeCheck = detectSizeMismatchNote(
        Math.max(effModelSizeX, effModelSizeZ),
        Math.min(effModelSizeX, effModelSizeZ),
        Math.max(targetSpanX, targetSpanZ),
        Math.min(targetSpanX, targetSpanZ),
        isParametric,
      );

      let nextParameterValues: ModelParameterValues | undefined;
      let paramChangesCount = 0;
      let paramSummary: string | null = null;
      if (isParametric && fitParametricOnAlign) {
        const fitted = fitModelParametersToCadFeature(
          ent.components.modelAsset!.parameterConfig,
          ent.components.modelAsset!.parameterValues,
          {
            lengthMeters: Math.max(targetSpanX, targetSpanZ),
            depthMeters: Math.min(targetSpanX, targetSpanZ),
            sourceLabel: targetLabel,
          },
        );
        if (fitted.changes.length > 0) {
          nextParameterValues = fitted.nextValues;
          paramChangesCount = fitted.changes.length;
          paramSummary = fitted.changes
            .slice(0, 3)
            .map((c) => `${c.parameterLabel}: ${c.oldValue}→${c.newValue}${c.unit ?? ''}`)
            .join('；');
        }
      }

      const shouldScale =
        !isParametric &&
        applyScaleToMatchCad &&
        sizeCheck.suggestedUniformScale !== null &&
        Number.isFinite(sizeCheck.suggestedUniformScale) &&
        sizeCheck.suggestedUniformScale > 0.0001 &&
        sizeCheck.suggestedUniformScale < 10000;
      const scaleFactor = shouldScale ? sizeCheck.suggestedUniformScale! : 1;

      const targetCenter = computeAnchoredTargetCenterXZ({
        anchor,
        cadMin: targetBoxMin,
        cadMax: targetBoxMax,
        cadCenter: targetBoxCenter,
        modelSizeXAfterRot: effModelSizeX * scaleFactor,
        modelSizeZAfterRot: effModelSizeZ * scaleFactor,
      });

      const nextTransform = computeCompensatedTransform({
        entity: ent,
        bounds,
        targetCenterXZ: targetCenter,
        targetGroundY,
        alignGround,
        targetYaw,
        scaleFactorXZ: scaleFactor,
        scaleFactorY: scaleFactor,
      });

      const beforePos = ent.components.transform.position;
      const dx = roundMeters(nextTransform.position.x - beforePos.x);
      const dy = roundMeters(nextTransform.position.y - beforePos.y);
      const dz = roundMeters(nextTransform.position.z - beforePos.z);

      frozenItems.push({
        entityId: ent.id,
        entityName: ent.name,
        targetKind: 'model_to_cad',
        matchedFeatureLabel: targetLabel,
        nextPosition: nextTransform.position,
        nextRotation: nextTransform.rotation,
        nextScale: nextTransform.scale,
        ...(nextParameterValues ? { nextParameterValues } : {}),
      });
      previewItems.push({
        entityId: ent.id,
        entityName: ent.name,
        targetKind: 'model_to_cad',
        matchedFeatureLabel: targetLabel,
        boundsSource: bounds.source,
        beforePosition: [beforePos.x, beforePos.y, beforePos.z],
        afterPosition: [
          nextTransform.position.x,
          nextTransform.position.y,
          nextTransform.position.z,
        ],
        deltaPositionMeters: [dx, dy, dz],
        distanceMovedMeters: roundMeters(Math.hypot(dx, dy, dz)),
        beforeRotationYDeg: radToDeg(curYaw),
        afterRotationYDeg: radToDeg(nextTransform.rotation.y),
        deltaRotationYDeg: radToDeg(shortestAngleDiffRad(curYaw, nextTransform.rotation.y)),
        groundAligned: alignGround,
        scaleChanged: shouldScale,
        ...(shouldScale
          ? {
              afterScale: [
                nextTransform.scale.x,
                nextTransform.scale.y,
                nextTransform.scale.z,
              ],
            }
          : {}),
        ...(sizeCheck.warning ? { sizeMismatchWarning: sizeCheck.warning } : {}),
        parametricChangesCount: paramChangesCount,
        ...(paramSummary ? { parametricSummary: paramSummary } : {}),
      });
    }
  } else {
    // 模式 B：单台 / 多台设备模型一对一最近邻吸附对齐到 CAD 设备图块/轮廓
    const usedFeatureIds = new Set<string>();
    const pairs: Array<{
      entity: Entity;
      bounds: EntityBoundsProbe;
      feature: CadEquipmentFeatureMeters;
      dist: number;
    }> = [];

    // 先为每台候选模型找最近邻（同类加权优先）并按距离由近及远贪心分配一对一锁死，避免多台设备吸到同一个轮廓
    const allCandidatePairs: Array<{
      entity: Entity;
      bounds: EntityBoundsProbe;
      feature: CadEquipmentFeatureMeters;
      dist: number;
      score: number;
    }> = [];

    for (const ent of candidates) {
      const bounds = resolveEntityBoundsProbe(ent, options.runtimeTelemetry, referenceProfile);
      const entText =
        `${ent.name} ${ent.components.modelAsset?.deviceType ?? ''} ${ent.components.modelAsset?.assetCode ?? ''}`.toLowerCase();
      for (const feat of extractedEquipment.features) {
        const dist = Math.hypot(feat.center.x - bounds.center.x, feat.center.z - bounds.center.z);
        if (dist > maxSnapDistanceMeters) continue;
        const codeExact = Boolean(
          feat.extractedAssetCode &&
            ent.components.modelAsset?.assetCode?.toUpperCase() === feat.extractedAssetCode,
        );
        const catBonus = codeExact
          ? 0.05
          : (feat.category === 'rack' && /rack|货架|立库/u.test(entText)) ||
              (feat.category === 'conveyor' && /conv|输送|滚筒|链条/u.test(entText)) ||
              (feat.category === 'stacker' && /srm|stacker|堆垛机/u.test(entText)) ||
              (feat.category === 'lift' && /lift|提升机|换层/u.test(entText))
            ? 0.55
            : 1.0;
        allCandidatePairs.push({
          entity: ent,
          bounds,
          feature: feat,
          dist,
          score: dist * catBonus,
        });
      }
    }

    allCandidatePairs.sort((a, b) => a.score - b.score);
    const assignedEntityIds = new Set<string>();
    for (const cand of allCandidatePairs) {
      if (assignedEntityIds.has(cand.entity.id) || usedFeatureIds.has(cand.feature.featureId)) {
        continue;
      }
      assignedEntityIds.add(cand.entity.id);
      usedFeatureIds.add(cand.feature.featureId);
      pairs.push(cand);
    }
    skippedCount = Math.max(0, candidates.length - pairs.length);

    for (const { entity: ent, bounds, feature: feat } of pairs) {
      const curYaw = ent.components.transform.rotation.y || 0;
      const forwardCorrection = resolveForwardAxisOffsetRad(ent, referenceProfile);
      const targetYaw = autoMatchOrientation
        ? normalizeAngleRad(feat.rotationY + forwardCorrection + degToRad(rotationOffsetDeg))
        : normalizeAngleRad(curYaw + degToRad(rotationOffsetDeg));

      const isParametric = Boolean(ent.components.modelAsset?.parameterConfig?.parameters.length);
      const sizeCheck = detectSizeMismatchNote(
        Math.max(bounds.size.x, bounds.size.z),
        Math.min(bounds.size.x, bounds.size.z),
        feat.lengthMeters,
        feat.depthMeters,
        isParametric,
      );

      const refTpl = findReferenceTemplateForAsset(referenceProfile, {
        path: ent.components.modelAsset?.sourcePath,
        sourceUrl: ent.components.modelAsset?.sourceUrl,
        name: ent.name,
        parameterScriptMetadata: ent.components.modelAsset?.parameterScriptMetadata,
      });
      const entTargetGroundY =
        useReferenceGroundY && refTpl
          ? roundMeters(refTpl.typicalGroundYMeters + elevationOffsetMeters)
          : targetGroundY;

      let nextParameterValues: ModelParameterValues | undefined;
      let paramChangesCount = 0;
      let paramSummary: string | null = null;
      if (isParametric && fitParametricOnAlign) {
        const fitted = fitModelParametersToCadFeature(
          ent.components.modelAsset!.parameterConfig,
          ent.components.modelAsset!.parameterValues,
          {
            lengthMeters: feat.lengthMeters,
            depthMeters: feat.depthMeters,
            annotationDimensions: feat.extractedDimensions,
            referenceParameterDefaults: refTpl?.parameterDefaults ?? null,
            sourceLabel: feat.displayLabel,
          },
        );
        if (fitted.changes.length > 0) {
          nextParameterValues = fitted.nextValues;
          paramChangesCount = fitted.changes.length;
          paramSummary = fitted.changes
            .slice(0, 3)
            .map((c) => `${c.parameterLabel}: ${c.oldValue}→${c.newValue}${c.unit ?? ''}`)
            .join('；');
        }
      }

      const shouldScale =
        !isParametric &&
        applyScaleToMatchCad &&
        sizeCheck.suggestedUniformScale !== null &&
        Number.isFinite(sizeCheck.suggestedUniformScale) &&
        sizeCheck.suggestedUniformScale > 0.0001 &&
        sizeCheck.suggestedUniformScale < 10000;
      const scaleFactor = shouldScale ? sizeCheck.suggestedUniformScale! : 1;

      const nextTransform = computeCompensatedTransform({
        entity: ent,
        bounds,
        targetCenterXZ: feat.center,
        targetGroundY: entTargetGroundY,
        alignGround,
        targetYaw,
        scaleFactorXZ: scaleFactor,
        scaleFactorY: scaleFactor,
      });

      const beforePos = ent.components.transform.position;
      const dx = roundMeters(nextTransform.position.x - beforePos.x);
      const dy = roundMeters(nextTransform.position.y - beforePos.y);
      const dz = roundMeters(nextTransform.position.z - beforePos.z);

      frozenItems.push({
        entityId: ent.id,
        entityName: ent.name,
        targetKind: 'model_to_cad',
        matchedFeatureLabel: `${feat.displayLabel} (${feat.lengthMeters.toFixed(1)}×${feat.depthMeters.toFixed(1)}m)`,
        nextPosition: nextTransform.position,
        nextRotation: nextTransform.rotation,
        nextScale: nextTransform.scale,
        ...(nextParameterValues ? { nextParameterValues } : {}),
      });
      previewItems.push({
        entityId: ent.id,
        entityName: ent.name,
        targetKind: 'model_to_cad',
        matchedFeatureLabel: `${feat.displayLabel} (${feat.lengthMeters.toFixed(1)}×${feat.depthMeters.toFixed(1)}m)`,
        boundsSource: bounds.source,
        beforePosition: [beforePos.x, beforePos.y, beforePos.z],
        afterPosition: [
          nextTransform.position.x,
          nextTransform.position.y,
          nextTransform.position.z,
        ],
        deltaPositionMeters: [dx, dy, dz],
        distanceMovedMeters: roundMeters(Math.hypot(dx, dy, dz)),
        beforeRotationYDeg: radToDeg(curYaw),
        afterRotationYDeg: radToDeg(nextTransform.rotation.y),
        deltaRotationYDeg: radToDeg(shortestAngleDiffRad(curYaw, nextTransform.rotation.y)),
        groundAligned: alignGround,
        scaleChanged: shouldScale,
        ...(shouldScale
          ? {
              afterScale: [
                nextTransform.scale.x,
                nextTransform.scale.y,
                nextTransform.scale.z,
              ],
            }
          : {}),
        ...(sizeCheck.warning ? { sizeMismatchWarning: sizeCheck.warning } : {}),
        parametricChangesCount: paramChangesCount,
        ...(paramSummary ? { parametricSummary: paramSummary } : {}),
      });
    }

    if (skippedCount > 0) {
      warnings.push(
        `有 ${skippedCount} 个候选模型在 ${maxSnapDistanceMeters}m 搜索半径内未找到空余匹配的 CAD 设备轮廓（可调大吸附半径或改用「整体外框对齐」模式）。`,
      );
    }
  }

  const previewId = options.previewId?.trim() || `cad_align_${Date.now().toString(36)}`;
  const avgShift =
    previewItems.length > 0
      ? roundMeters(
          previewItems.reduce((s, it) => s + it.distanceMovedMeters, 0) / previewItems.length,
        )
      : 0;
  const parametricAdjustedCount = previewItems.filter((it) => it.parametricChangesCount > 0).length;
  const scaleMismatchCount = previewItems.filter((it) => Boolean(it.sizeMismatchWarning)).length;

  const frozenPlan: FrozenCadAlignmentPlan | null =
    frozenItems.length > 0
      ? {
          schema: 'zending.editor-agent.cad-alignment-plan',
          version: 1,
          previewId,
          cadEntityId: drawing.cadEntityId,
          drawingName: drawing.drawingName,
          mode,
          items: frozenItems,
        }
      : null;

  const modeLabels: Record<CadAlignmentMode, string> = {
    align_building_to_cad: '主体外框对齐 CAD',
    snap_models_to_cad_features: '设备一对一吸附 CAD 轮廓',
    align_to_cad_zone: '按 CAD 分区定位对齐',
    align_cad_to_model: 'CAD 反向对齐主模型',
  };

  const card: CadAlignmentPreviewCardPayload = {
    cardType: 'cad_alignment_preview',
    previewId,
    title: `模型 ↔ CAD 对齐方案（${modeLabels[mode]}）`,
    summary:
      previewItems.length > 0
        ? `已基于${previewItems.some((i) => i.boundsSource === 'babylon_world_bounds') ? 'Babylon 实时世界包围盒（自动抵消偏心原点）' : '场景变换估算'}规划 ${previewItems.length} 个实体的对齐变换，平均位移 ${avgShift.toFixed(2)}m${parametricAdjustedCount > 0 ? `，同步联动拟合 ${parametricAdjustedCount} 台参数化设备尺寸` : ''}${scaleMismatchCount > 0 && !applyScaleToMatchCad ? `（发现 ${scaleMismatchCount} 台非参数化模型存在尺寸差，默认保留原比例）` : ''}。`
        : `未找到可对齐的目标模型或对应 CAD 图元（已跳过 ${skippedCount} 项），请在场景中选中需要对齐的模型后重试。`,
    cadEntityId: drawing.cadEntityId,
    drawingName: drawing.drawingName,
    mode,
    anchor,
    options: {
      alignGround,
      autoMatchOrientation,
      rotationOffsetDeg,
      elevationOffsetMeters,
      fitParametricOnAlign,
      applyScaleToMatchCad,
      maxSnapDistanceMeters,
      ...(options.targetZoneName ? { targetZoneName: options.targetZoneName } : {}),
    },
    metrics: {
      alignedCount: previewItems.length,
      skippedCount,
      avgShiftMeters: avgShift,
      parametricAdjustedCount,
      scaleMismatchCount,
    },
    items: previewItems,
    warnings,
    ...(frozenPlan ? { frozenPlan } : {}),
  };

  return { card, frozenPlan };
}

/** L0 贴合度复核：核验当前场景模型相对 CAD 图纸的中心偏差、朝向误差、离地偏差与未摆放空缺。 */
export function auditCadSceneAlignment(options: {
  scene: SceneDocument;
  drawing: CadDrawingAnalysis;
  runtimeTelemetry?: ModelRuntimeTelemetrySnapshot | null;
  referenceProfile?: CadReferenceSceneProfile | null;
  maxMatchDistanceMeters?: number;
}): CadSceneAlignmentAuditResult {
  const { scene, drawing } = options;
  const referenceProfile = options.referenceProfile ?? null;
  const extracted = extractCadEquipmentFeatures(drawing, {
    includeConveyorSegments: true,
    referenceProfile,
  });
  const models = scene.entityIds
    .map((id) => scene.entities[id])
    .filter((e): e is Entity => Boolean(e && !e.isFolder && e.components.modelAsset));

  const issues: CadSceneAlignmentAuditIssue[] = [];
  const coveredFeatureIds = new Set<string>();
  let matchedModels = 0;

  for (const ent of models) {
    const bounds = resolveEntityBoundsProbe(ent, options.runtimeTelemetry, referenceProfile);
    const modelMajor = Math.max(bounds.size.x, bounds.size.z);
    const searchRadius = Math.max(
      options.maxMatchDistanceMeters ?? 6.0,
      modelMajor * 0.75,
    );
    const entText =
      `${ent.name} ${ent.components.modelAsset?.deviceType ?? ''} ${ent.components.modelAsset?.assetCode ?? ''}`.toLowerCase();
    let best: { feat: CadEquipmentFeatureMeters; dist: number; score: number } | null = null;
    for (const feat of extracted.features) {
      const dist = Math.hypot(feat.center.x - bounds.center.x, feat.center.z - bounds.center.z);
      if (dist > searchRadius) continue;
      const sameCategory =
        (feat.category === 'rack' && /rack|货架|立库/u.test(entText)) ||
        (feat.category === 'stacker' && /srm|stacker|堆垛机/u.test(entText)) ||
        (feat.category === 'conveyor' && /conv|输送|滚筒|链条/u.test(entText)) ||
        (feat.category === 'lift' && /lift|提升机|换层/u.test(entText));
      const score = sameCategory ? dist * 0.6 : dist;
      if (!best || score < best.score) {
        best = { feat, dist, score };
      }
    }
    if (!best) continue;
    matchedModels += 1;
    coveredFeatureIds.add(best.feat.featureId);

    const forwardCorrection = resolveForwardAxisOffsetRad(ent, referenceProfile);
    const expectedYaw = normalizeAngleRad(best.feat.rotationY + forwardCorrection);
    const yawDiff = Math.abs(shortestAngleDiffRad(ent.components.transform.rotation.y || 0, expectedYaw));
    // 对称矩形允许 180° 同轴视为一致
    const effectiveYawDiffDeg = radToDeg(Math.min(yawDiff, Math.abs(Math.PI - yawDiff)));
    const groundDiff = Math.abs(bounds.min.y - drawing.groundYMeters);
    const sizeRatioDiff =
      best.feat.lengthMeters > 0.1
        ? Math.abs(modelMajor - best.feat.lengthMeters) / best.feat.lengthMeters
        : 0;

    if (best.dist > 0.05 || effectiveYawDiffDeg > 5 || groundDiff > 0.02 || sizeRatioDiff > 0.12) {
      const parts: string[] = [];
      if (best.dist > 0.05) parts.push(`中心偏差 ${(best.dist * 100).toFixed(1)}cm`);
      if (effectiveYawDiffDeg > 5) parts.push(`朝向偏差 ${effectiveYawDiffDeg.toFixed(1)}°`);
      if (groundDiff > 0.02) parts.push(`底面离地差 ${(groundDiff * 100).toFixed(1)}cm`);
      if (sizeRatioDiff > 0.12) parts.push(`长度偏差 ${Math.round(sizeRatioDiff * 100)}%`);
      issues.push({
        entityId: ent.id,
        entityName: ent.name,
        matchedFeatureLabel: best.feat.displayLabel,
        centerDeviationMeters: roundMeters(best.dist),
        yawDeviationDeg: effectiveYawDiffDeg,
        groundDeviationMeters: roundMeters(groundDiff),
        sizeDeviationRatio: roundMeters(sizeRatioDiff),
        detail: parts.join('、'),
      });
    }
  }

  const unplacedCadFeatures = Math.max(0, extracted.features.length - coveredFeatureIds.size);
  return {
    cadEntityId: drawing.cadEntityId,
    drawingName: drawing.drawingName,
    auditedModels: models.length,
    matchedModels,
    misalignedModels: issues.length,
    unplacedCadFeatures,
    issues,
    summary:
      `已核验 ${models.length} 台模型与图纸「${drawing.drawingName}」（共 ${extracted.features.length} 处设备图元）：` +
      `匹配 ${matchedModels} 台，存在对齐或尺寸偏差 ${issues.length} 台，图纸尚有 ${unplacedCadFeatures} 处设备位未摆放模型。`,
  };
}

export function parseFrozenCadAlignmentPlan(raw: unknown): FrozenCadAlignmentPlan {
  const candidate =
    typeof raw === 'object' && raw !== null && 'frozenPlan' in raw
      ? (raw as { frozenPlan: unknown }).frozenPlan
      : typeof raw === 'object' && raw !== null && 'plan' in raw
        ? (raw as { plan: unknown }).plan
        : raw;

  if (
    typeof candidate !== 'object' ||
    candidate === null ||
    (candidate as FrozenCadAlignmentPlan).schema !== 'zending.editor-agent.cad-alignment-plan' ||
    !Array.isArray((candidate as FrozenCadAlignmentPlan).items)
  ) {
    throw new Error('无效或已损坏的冻结模型↔CAD 对齐方案载荷。');
  }
  return candidate as FrozenCadAlignmentPlan;
}

export function buildCadAlignmentConfirmationPreviewItems(
  plan: FrozenCadAlignmentPlan,
): EditorAgentConfirmationPreviewItem[] {
  const paramCount = plan.items.filter((i) => Boolean(i.nextParameterValues)).length;
  return [
    { label: '目标图纸', value: plan.drawingName },
    { label: '对齐实体数', value: `${plan.items.length} 个` },
    ...(paramCount > 0 ? [{ label: '联动参数拟合', value: `${paramCount} 台设备` }] : []),
  ];
}

/** 创建可单步 `Ctrl+Z` 撤销 / `Ctrl+Y` 重做的模型 ↔ CAD 对齐命令（同步维护货格/换层平台参数副作用）。 */
export function createApplyCadModelAlignmentCommand(planInput: FrozenCadAlignmentPlan): Command {
  const plan = parseFrozenCadAlignmentPlan(planInput);
  const recorder = createSceneUndoRecorder();

  return {
    label: `模型对齐 CAD：${plan.drawingName} (${plan.items.length}项)`,
    execute: (scene: SceneDocument): SceneDocument => {
      let workingScene: SceneDocument = {
        ...scene,
        entities: { ...scene.entities },
      };

      for (const item of plan.items) {
        const existing = workingScene.entities[item.entityId];
        if (!existing || existing.locked) continue;

        const nextModelAsset =
          existing.components.modelAsset && item.nextParameterValues
            ? {
                ...existing.components.modelAsset,
                parameterValues: JSON.parse(
                  JSON.stringify(item.nextParameterValues),
                ) as ModelParameterValues,
              }
            : existing.components.modelAsset;

        const updatedEntity: Entity = {
          ...existing,
          components: {
            ...existing.components,
            transform: {
              position: { ...item.nextPosition },
              rotation: { ...item.nextRotation },
              scale: { ...item.nextScale },
            },
            ...(nextModelAsset ? { modelAsset: nextModelAsset } : {}),
          },
        };

        workingScene = {
          ...workingScene,
          entities: {
            ...workingScene.entities,
            [item.entityId]: updatedEntity,
          },
        };

        // 若联动修改了参数化模型的参数，同步触发内置货格与换层平台派生副作用
        if (item.nextParameterValues) {
          const builtInSlotConfig = getBuiltInSlotBindingConfig(updatedEntity);
          if (builtInSlotConfig) {
            workingScene = applyBuiltInSlotSideEffects(workingScene, item.entityId);
          }
          const layerPlatformConfig = getLayerChangePlatformBindingConfig(updatedEntity);
          if (layerPlatformConfig) {
            workingScene = applyLayerChangePlatformSideEffects(workingScene, item.entityId);
          }
        }
      }

      recorder.capture(scene, workingScene);
      return workingScene;
    },
    undo: (scene: SceneDocument): SceneDocument => recorder.undo(scene),
  };
}

export function applyCadModelAlignmentPlan(
  scene: SceneDocument,
  history: CommandHistory,
  planInput: FrozenCadAlignmentPlan,
  metadata: {
    confirmationId?: string | null;
    toolName?: string;
    executedAt?: string;
  } = {},
): ApplyCadAlignmentExecutionResult {
  const plan = parseFrozenCadAlignmentPlan(planInput);
  const command = createApplyCadModelAlignmentCommand(plan);
  const result = executeCommand(scene, history, command);
  const affectedEntityIds = plan.items
    .map((item) => item.entityId)
    .filter((id) => Boolean(result.scene.entities[id]));
  const paramFitted = plan.items.filter((item) => Boolean(item.nextParameterValues)).length;

  const executionCard: ExecutionResultCardPayload = {
    cardType: 'execution_result',
    executionId: `exec_${plan.previewId}`,
    confirmationId: metadata.confirmationId ?? null,
    toolName: metadata.toolName ?? 'apply_align_models_to_cad',
    title: `已完成模型 ↔ CAD 对齐：${plan.drawingName}`,
    ok: affectedEntityIds.length > 0,
    summary:
      affectedEntityIds.length > 0
        ? `已精准对齐 ${affectedEntityIds.length} 个场景实体至 CAD 图纸基准${paramFitted > 0 ? `，并同步调准 ${paramFitted} 台参数化模型尺寸` : ''}。`
        : '目标实体未发生变更（可能已被删除或锁定）。',
    affectedEntityIds,
    metrics: [
      { label: '已对齐实体', value: `${affectedEntityIds.length} 个` },
      ...(paramFitted > 0 ? [{ label: '同步拟合参数', value: `${paramFitted} 台` }] : []),
    ],
    undoAvailable: affectedEntityIds.length > 0,
    undoHint: '可随时按 Ctrl+Z 一步完整恢复对齐前坐标、朝向与参数。',
    executedAt: metadata.executedAt ?? new Date().toISOString(),
  };

  return {
    ...result,
    command,
    affectedEntityIds,
    executionCard,
  };
}
