import type {
  EditorAgentToolDefinition,
  LayoutArrayPreviewCardPayload,
} from '../../../../electron/shared/editorAgent.ts';
import { createId } from '../../../shared/ids';
import type { Command } from '../../commands/Command';
import {
  executeCommand,
  type CommandHistory,
  type CommandResult,
} from '../../commands/CommandHistory';
import { createSceneUndoRecorder } from '../../commands/scenePatch';
import {
  createArrayAssetNumber,
  getArrayAssetNumberRuleError,
} from '../../model/arrayAssetNumbering';
import type { Entity } from '../../model/Entity';
import { isEntityEffectivelyLocked } from '../../model/entityHierarchy';
import { vector3, type Vector3Data } from '../../model/math';
import type { SceneDocument } from '../../model/SceneDocument';
import {
  estimateEntityWorldBox,
  resolveEntityWorldPosition,
} from '../diagnostics/spatialAnomalyAdvisor';
import type { ModelRuntimeTelemetrySnapshot } from '../diagnostics/modelOptimizationAdvisor';

export const SMART_LAYOUT_TOOL_NAMES = {
  inspectCandidates: 'inspect_spatial_layout_candidates',
  previewPlan: 'preview_smart_layout_and_array',
  applyPlan: 'apply_smart_layout_and_array',
} as const;

export type SmartLayoutOperationMode =
  | 'grid_array'
  | 'conveyor_snap'
  | 'orthogonal_align'
  | 'group_organize';

export interface SmartLayoutPlanRequest {
  operationMode?: SmartLayoutOperationMode;
  sourceEntityIds?: readonly string[];
  selectedEntityIds?: readonly string[];
  /** 1D/2D 矩阵阵列参数（米制净间距） */
  columns?: number;
  rows?: number;
  axisPrimary?: 'x' | '-x' | 'z' | '-z';
  axisSecondary?: 'z' | '-z' | 'x' | '-x';
  gapPrimaryMeters?: number;
  aisleGapSecondaryMeters?: number;
  /** 资产编号规则，如 "RACK-A01-${01}"；为空则自动按源末尾数字递增 */
  assetNumberRule?: string;
  /** 产线归组或重命名参数 */
  folderName?: string;
  renamePrefix?: string;
  /** 可选自然语言提示词，用于离线自动提取行列与间距 */
  promptHint?: string;
}

export interface FrozenSmartLayoutPlan {
  schema: 'zending.editor-agent.smart-layout-plan';
  version: 1;
  previewId: string;
  operationMode: SmartLayoutOperationMode;
  folderToCreate: { id: string; name: string; parentId: string | null } | null;
  entitiesToCreate: Entity[];
  entityUpdates: Array<{
    entityId: string;
    name?: string;
    parentId?: string | null;
    position?: Vector3Data;
    rotation?: Vector3Data;
  }>;
}

function roundM(v: number): number {
  return Number.isFinite(v) ? Math.round(v * 10000) / 10000 : 0;
}

function collectAllOccupiedAssetCodes(scene: SceneDocument): Set<string> {
  const occupied = new Set<string>();
  for (const entity of Object.values(scene.entities)) {
    const mc = entity.components.modelAsset?.assetCode?.trim();
    if (mc) occupied.add(mc);
    const lc = entity.components.locator?.assetId?.trim();
    if (lc) occupied.add(lc);
    for (const item of entity.components.modelArray?.items ?? []) {
      if (item.assetCode?.trim()) occupied.add(item.assetCode.trim());
    }
  }
  return occupied;
}

function resolveTargetEntities(
  scene: SceneDocument,
  explicitIds?: readonly string[],
  selectedIds?: readonly string[],
): Entity[] {
  const candidateIds =
    explicitIds && explicitIds.length > 0
      ? explicitIds
      : selectedIds && selectedIds.length > 0
        ? selectedIds
        : scene.selectedEntityId
          ? [scene.selectedEntityId]
          : [];

  const list: Entity[] = [];
  const seen = new Set<string>();
  for (const id of candidateIds) {
    const ent = scene.entities[id];
    if (!ent || ent.isFolder || seen.has(id)) continue;
    seen.add(id);
    list.push(ent);
  }
  if (list.length > 0) return list;

  // 若未选中实体，回退选取首个未锁定的模型或库位实体
  for (const id of scene.entityIds) {
    const ent = scene.entities[id];
    if (
      ent &&
      !ent.isFolder &&
      (ent.components.modelAsset || ent.components.locator || ent.components.meshRenderer) &&
      !isEntityEffectivelyLocked(scene.entities, ent)
    ) {
      return [ent];
    }
  }
  return [];
}

function parsePromptHintIntoRequest(req: SmartLayoutPlanRequest): SmartLayoutPlanRequest {
  const hint = req.promptHint?.trim();
  if (!hint) return req;
  const out = { ...req };
  if (!out.operationMode) {
    if (/(拼接|首尾|吸附)/.test(hint)) out.operationMode = 'conveyor_snap';
    else if (/(正交|角度|纠偏|摆正)/.test(hint)) out.operationMode = 'orthogonal_align';
    else if (/(归组|文件夹|重命名)/.test(hint)) out.operationMode = 'group_organize';
    else out.operationMode = 'grid_array';
  }
  if (out.columns === undefined) {
    const colM = /(\d+)\s*列/.exec(hint);
    if (colM) out.columns = Math.max(1, Math.min(100, Number(colM[1])));
  }
  if (out.rows === undefined) {
    const rowM = /(\d+)\s*(?:排|行)/.exec(hint);
    if (rowM) out.rows = Math.max(1, Math.min(100, Number(rowM[1])));
  }
  if (out.gapPrimaryMeters === undefined) {
    const gapM = /间距\s*(\d+(?:\.\d+)?)\s*(mm|毫米|cm|厘米|m|米)?/.exec(hint);
    if (gapM) {
      const u = (gapM[2] ?? 'm').toLowerCase();
      const s = u === 'mm' || u === '毫米' ? 0.001 : u === 'cm' || u === '厘米' ? 0.01 : 1;
      out.gapPrimaryMeters = roundM(Number(gapM[1]) * s);
    }
  }
  if (out.aisleGapSecondaryMeters === undefined) {
    const aisleM = /(?:巷道宽?|排距)\s*(\d+(?:\.\d+)?)\s*(mm|毫米|cm|厘米|m|米)?/.exec(hint);
    if (aisleM) {
      const u = (aisleM[2] ?? 'm').toLowerCase();
      const s = u === 'mm' || u === '毫米' ? 0.001 : u === 'cm' || u === '厘米' ? 0.01 : 1;
      out.aisleGapSecondaryMeters = roundM(Number(aisleM[1]) * s);
    }
  }
  return out;
}

/** L0：分析目标对象的空间米制包围盒、歪斜偏角与现有资产编号前缀规则。 */
export function inspectSpatialLayoutCandidates(options: {
  scene: SceneDocument;
  sourceEntityIds?: readonly string[];
  selectedEntityIds?: readonly string[];
  modelTelemetry?: ModelRuntimeTelemetrySnapshot | null;
}) {
  const targets = resolveTargetEntities(
    options.scene,
    options.sourceEntityIds,
    options.selectedEntityIds,
  );
  const items = targets.map((ent) => {
    const box = estimateEntityWorldBox(options.scene, ent, options.modelTelemetry);
    const yawDeg = roundM((ent.components.transform.rotation.y * 180) / Math.PI);
    const nearestOrthoDeg = Math.round(yawDeg / 90) * 90;
    const skewDeg = roundM(Math.abs(yawDeg - nearestOrthoDeg));
    return {
      entityId: ent.id,
      name: ent.name,
      assetCode:
        ent.components.modelAsset?.assetCode ?? ent.components.locator?.assetId ?? null,
      positionMeters: resolveEntityWorldPosition(options.scene, ent),
      sizeMeters: box?.size ?? { x: 1, y: 1, z: 1 },
      yawDegrees: yawDeg,
      orthogonalSkewDegrees: skewDeg,
      locked: isEntityEffectivelyLocked(options.scene.entities, ent),
    };
  });

  return {
    candidateCount: items.length,
    candidates: items,
  };
}

/** L1：生成 1D/2D 矩阵阵列、产线首尾吸附拼接、正交纠偏或目录归组预览方案。 */
export function previewSmartLayoutAndArray(options: {
  scene: SceneDocument;
  request: SmartLayoutPlanRequest;
  modelTelemetry?: ModelRuntimeTelemetrySnapshot | null;
}): {
  card: LayoutArrayPreviewCardPayload;
  frozenPlan: FrozenSmartLayoutPlan | null;
} {
  const { scene, modelTelemetry } = options;
  const req = parsePromptHintIntoRequest(options.request);
  const mode: SmartLayoutOperationMode = req.operationMode ?? 'grid_array';
  const previewId = `layout_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  const warnings: string[] = [];

  if (mode === 'orthogonal_align') {
    const explicit = resolveTargetEntities(scene, req.sourceEntityIds, req.selectedEntityIds);
    const pool =
      req.sourceEntityIds?.length || req.selectedEntityIds?.length
        ? explicit
        : Object.values(scene.entities).filter((e) => !e.isFolder);

    const updates: FrozenSmartLayoutPlan['entityUpdates'] = [];
    const summaries: Array<{ label: string; detail: string }> = [];

    for (const ent of pool) {
      if (isEntityEffectivelyLocked(scene.entities, ent)) continue;
      if (!ent.components.modelAsset && !ent.components.locator && !ent.components.meshRenderer) {
        continue;
      }
      const rot = ent.components.transform.rotation;
      const yawDeg = (rot.y * 180) / Math.PI;
      const snappedDeg = Math.round(yawDeg / 90) * 90;
      const diffDeg = Math.abs(yawDeg - snappedDeg);
      if (diffDeg >= 0.05 && diffDeg <= 12) {
        const snappedRad = roundM((snappedDeg * Math.PI) / 180);
        updates.push({
          entityId: ent.id,
          rotation: { x: 0, y: snappedRad, z: 0 },
        });
        summaries.push({
          label: ent.name,
          detail: `水平朝向 ${yawDeg.toFixed(2)}° → ${snappedDeg}°（消除 ${diffDeg.toFixed(2)}° 手拖歪斜）`,
        });
      }
    }

    const valid = updates.length > 0;
    const frozenPlan: FrozenSmartLayoutPlan | null = valid
      ? {
          schema: 'zending.editor-agent.smart-layout-plan',
          version: 1,
          previewId,
          operationMode: 'orthogonal_align',
          folderToCreate: null,
          entitiesToCreate: [],
          entityUpdates: updates,
        }
      : null;

    return {
      card: {
        cardType: 'layout_array_preview',
        previewId,
        title: '空间正交角度纠偏方案预览',
        summary: valid
          ? `检测到 ${updates.length} 个存在轻微手拖角度偏差（0.05°~12°）的实体，将一键归整至标准 90° 正交方向。`
          : '当前检测范围内所有设备均已处于标准正交角度，无需纠偏。',
        operationMode: 'orthogonal_align',
        valid,
        metrics: {
          sourceCount: pool.length,
          createdCount: 0,
          updatedCount: updates.length,
        },
        sampleAssetCodes: [],
        itemSummaries: summaries.slice(0, 8),
        warnings,
        ...(frozenPlan ? { frozenPlan: frozenPlan as unknown as Record<string, unknown> } : {}),
      },
      frozenPlan,
    };
  }

  const targets = resolveTargetEntities(scene, req.sourceEntityIds, req.selectedEntityIds).filter(
    (e) => !isEntityEffectivelyLocked(scene.entities, e),
  );

  if (targets.length === 0) {
    return {
      card: {
        cardType: 'layout_array_preview',
        previewId,
        title: '智能空间布局与矩阵阵列预览',
        summary: '请先在场景中选择至少 1 个未锁定的模型、货架库位或网格实体。',
        operationMode: mode,
        valid: false,
        metrics: { sourceCount: 0, createdCount: 0, updatedCount: 0 },
        sampleAssetCodes: [],
        itemSummaries: [],
        warnings: ['未找到可操作的源实体。'],
      },
      frozenPlan: null,
    };
  }

  if (mode === 'conveyor_snap') {
    if (targets.length < 2) {
      return {
        card: {
          cardType: 'layout_array_preview',
          previewId,
          title: '产线多段首尾无缝吸附拼接预览',
          summary: '首尾吸附拼接至少需要同时选中 2 段输送线或产线单元。',
          operationMode: 'conveyor_snap',
          valid: false,
          metrics: { sourceCount: targets.length, createdCount: 0, updatedCount: 0 },
          sampleAssetCodes: [],
          itemSummaries: [],
          warnings: ['当前仅选中了 1 个实体，请多选需要首尾拼接的多段线体。'],
        },
        frozenPlan: null,
      };
    }

    const boxes = targets.map((e) => ({
      entity: e,
      pos: resolveEntityWorldPosition(scene, e),
      box: estimateEntityWorldBox(scene, e, modelTelemetry),
    }));
    const spanX =
      Math.max(...boxes.map((b) => b.pos.x)) - Math.min(...boxes.map((b) => b.pos.x));
    const spanZ =
      Math.max(...boxes.map((b) => b.pos.z)) - Math.min(...boxes.map((b) => b.pos.z));
    const alongX = spanX >= spanZ;
    boxes.sort((a, b) => (alongX ? a.pos.x - b.pos.x : a.pos.z - b.pos.z));

    const anchor = boxes[0];
    const anchorSpan = alongX
      ? (anchor.box?.size.x ?? 2)
      : (anchor.box?.size.z ?? 2);
    let cursorEdge = (alongX ? anchor.pos.x : anchor.pos.z) + anchorSpan / 2;
    const gap = roundM(req.gapPrimaryMeters ?? 0);

    const updates: FrozenSmartLayoutPlan['entityUpdates'] = [];
    const summaries: Array<{ label: string; detail: string }> = [];

    for (let i = 1; i < boxes.length; i += 1) {
      const item = boxes[i];
      const segSpan = alongX ? (item.box?.size.x ?? 2) : (item.box?.size.z ?? 2);
      const nextCoord = roundM(cursorEdge + gap + segSpan / 2);
      const parentPos = item.entity.parentId && scene.entities[item.entity.parentId]
        ? resolveEntityWorldPosition(scene, scene.entities[item.entity.parentId])
        : { x: 0, y: 0, z: 0 };

      const nextWorldPos: Vector3Data = alongX
        ? { x: nextCoord, y: anchor.pos.y, z: anchor.pos.z }
        : { x: anchor.pos.x, y: anchor.pos.y, z: nextCoord };

      updates.push({
        entityId: item.entity.id,
        position: {
          x: roundM(nextWorldPos.x - parentPos.x),
          y: roundM(nextWorldPos.y - parentPos.y),
          z: roundM(nextWorldPos.z - parentPos.z),
        },
        rotation: { ...anchor.entity.components.transform.rotation },
      });
      summaries.push({
        label: item.entity.name,
        detail: `沿 ${alongX ? '+X' : '+Z'} 首尾紧贴至 (${nextWorldPos.x.toFixed(2)}, ${nextWorldPos.y.toFixed(2)}, ${nextWorldPos.z.toFixed(2)}) m`,
      });
      cursorEdge = nextCoord + segSpan / 2;
    }

    const frozenPlan: FrozenSmartLayoutPlan = {
      schema: 'zending.editor-agent.smart-layout-plan',
      version: 1,
      previewId,
      operationMode: 'conveyor_snap',
      folderToCreate: null,
      entitiesToCreate: [],
      entityUpdates: updates,
    };

    return {
      card: {
        cardType: 'layout_array_preview',
        previewId,
        title: '产线多段首尾无缝吸附拼接方案',
        summary: `以「${anchor.entity.name}」为基准端，沿 ${alongX ? '+X' : '+Z'} 轴按真实米制包围盒首尾拼接 ${updates.length} 段后续单元（接缝间距 ${gap}m）。`,
        operationMode: 'conveyor_snap',
        valid: true,
        metrics: {
          sourceCount: targets.length,
          createdCount: 0,
          updatedCount: updates.length,
        },
        sampleAssetCodes: [],
        itemSummaries: summaries,
        warnings,
        frozenPlan: frozenPlan as unknown as Record<string, unknown>,
      },
      frozenPlan,
    };
  }

  if (mode === 'group_organize') {
    const folderId = createId('folder_layout');
    const folderName = req.folderName?.trim() || '智能归组产线区';
    const prefix = req.renamePrefix?.trim() || folderName;
    const updates: FrozenSmartLayoutPlan['entityUpdates'] = targets.map((ent, idx) => ({
      entityId: ent.id,
      parentId: folderId,
      name: `${prefix}_${String(idx + 1).padStart(2, '0')}`,
    }));

    const frozenPlan: FrozenSmartLayoutPlan = {
      schema: 'zending.editor-agent.smart-layout-plan',
      version: 1,
      previewId,
      operationMode: 'group_organize',
      folderToCreate: { id: folderId, name: folderName, parentId: null },
      entitiesToCreate: [],
      entityUpdates: updates,
    };

    return {
      card: {
        cardType: 'layout_array_preview',
        previewId,
        title: `层级归组与批量规范命名 · ${folderName}`,
        summary: `将新建分组「${folderName}」，并将 ${targets.length} 个实体统一移入该分组且按「${prefix}_01..」规范重命名。`,
        operationMode: 'group_organize',
        valid: true,
        metrics: {
          sourceCount: targets.length,
          createdCount: 1,
          updatedCount: targets.length,
        },
        sampleAssetCodes: [],
        itemSummaries: updates.slice(0, 6).map((u) => ({
          label: scene.entities[u.entityId]?.name ?? u.entityId,
          detail: `→ ${folderName} / ${u.name}`,
        })),
        warnings,
        frozenPlan: frozenPlan as unknown as Record<string, unknown>,
      },
      frozenPlan,
    };
  }

  // 默认核心模式：grid_array（1D / 2D 矩阵阵列 + 资产编码自动递增校验 + ThinInstance 渲染源关联）
  const source = targets[0];
  if (
    source.components.modelGenerator ||
    source.components.skybox ||
    source.components.manualRoamSpawn
  ) {
    return {
      card: {
        cardType: 'layout_array_preview',
        previewId,
        title: '矩阵阵列校验未通过',
        summary: '模型生成器、天空盒与手动漫游出生点属于全场单例控制节点，不支持矩阵阵列。',
        operationMode: 'grid_array',
        valid: false,
        metrics: { sourceCount: 1, createdCount: 0, updatedCount: 0 },
        sampleAssetCodes: [],
        itemSummaries: [],
        warnings: ['所选实体类型不支持矩阵阵列。'],
      },
      frozenPlan: null,
    };
  }

  const columns = Math.max(1, Math.min(80, Math.round(req.columns ?? 4)));
  const rows = Math.max(1, Math.min(80, Math.round(req.rows ?? 2)));
  if (columns === 1 && rows === 1) {
    return {
      card: {
        cardType: 'layout_array_preview',
        previewId,
        title: '矩阵阵列参数提示',
        summary: '当前行列数均为 1（1×1 不新增副本），请指定列数或排数大于 1（例如 6 列 × 4 排）。',
        operationMode: 'grid_array',
        valid: false,
        metrics: { sourceCount: 1, createdCount: 0, updatedCount: 0, columns, rows },
        sampleAssetCodes: [],
        itemSummaries: [],
        warnings: ['列数与排数不能同时为 1。'],
      },
      frozenPlan: null,
    };
  }

  const ruleText = (req.assetNumberRule ?? '').trim();
  if (ruleText) {
    const ruleErr = getArrayAssetNumberRuleError(ruleText);
    if (ruleErr) {
      return {
        card: {
          cardType: 'layout_array_preview',
          previewId,
          title: '资产编号规则校验未通过',
          summary: ruleErr,
          operationMode: 'grid_array',
          valid: false,
          metrics: { sourceCount: 1, createdCount: 0, updatedCount: 0, columns, rows },
          sampleAssetCodes: [],
          itemSummaries: [],
          warnings: [ruleErr],
        },
        frozenPlan: null,
      };
    }
  }

  const box = estimateEntityWorldBox(scene, source, modelTelemetry);
  const sizeX = Math.max(0.2, box?.size.x ?? 1.6);
  const sizeZ = Math.max(0.2, box?.size.z ?? 1.1);
  const axisPrimary = req.axisPrimary ?? 'x';
  const axisSecondary = req.axisSecondary ?? (axisPrimary.includes('x') ? 'z' : 'x');
  const signPrimary = axisPrimary.startsWith('-') ? -1 : 1;
  const signSecondary = axisSecondary.startsWith('-') ? -1 : 1;
  const primaryIsX = axisPrimary.includes('x');

  const gapPrimary = roundM(Math.max(-0.5, req.gapPrimaryMeters ?? 0.1));
  const gapSecondary = roundM(Math.max(0, req.aisleGapSecondaryMeters ?? 1.8));
  const stepPrimary = roundM((primaryIsX ? sizeX : sizeZ) + gapPrimary);
  const stepSecondary = roundM((primaryIsX ? sizeZ : sizeX) + gapSecondary);

  const occupiedCodes = collectAllOccupiedAssetCodes(scene);
  const existingNames = new Set(Object.values(scene.entities).map((e) => e.name));

  const sourceCode =
    source.components.modelAsset?.assetCode ??
    source.components.locator?.assetId ??
    source.name;
  const rootRenderSourceId =
    source.components.modelArrayInstance?.sourceEntityId &&
    scene.entities[source.components.modelArrayInstance.sourceEntityId]?.components.modelAsset
      ? source.components.modelArrayInstance.sourceEntityId
      : source.id;

  const entitiesToCreate: Entity[] = [];
  const sampleAssetCodes: string[] = [];
  let copyIdx = 0;

  for (let r = 0; r < rows; r += 1) {
    for (let c = 0; c < columns; c += 1) {
      if (r === 0 && c === 0) continue; // (0,0) 为原实体位置
      copyIdx += 1;

      const deltaPrimary = signPrimary * c * stepPrimary;
      const deltaSecondary = signSecondary * r * stepSecondary;
      const dx = primaryIsX ? deltaPrimary : deltaSecondary;
      const dz = primaryIsX ? deltaSecondary : deltaPrimary;

      let candidateName = `${source.name}_${String(copyIdx).padStart(2, '0')}`;
      let nameBump = 2;
      while (existingNames.has(candidateName)) {
        candidateName = `${source.name}_${String(copyIdx).padStart(2, '0')}_${nameBump}`;
        nameBump += 1;
      }
      existingNames.add(candidateName);

      let nextAssetCode = '';
      if (source.components.modelAsset || source.components.locator) {
        const numRes = createArrayAssetNumber(sourceCode, copyIdx, ruleText);
        if (!numRes.ok) {
          return {
            card: {
              cardType: 'layout_array_preview',
              previewId,
              title: '资产编号生成失败',
              summary: numRes.error,
              operationMode: 'grid_array',
              valid: false,
              metrics: { sourceCount: 1, createdCount: 0, updatedCount: 0, columns, rows },
              sampleAssetCodes: [],
              itemSummaries: [],
              warnings: [numRes.error],
            },
            frozenPlan: null,
          };
        }
        nextAssetCode = numRes.value;
        if (occupiedCodes.has(nextAssetCode)) {
          const conflictMsg = `生成的资产编号「${nextAssetCode}」与场景中已有编号冲突，请调整编号规则前缀或起始种子。`;
          return {
            card: {
              cardType: 'layout_array_preview',
              previewId,
              title: '矩阵阵列资产编号冲突拦截',
              summary: conflictMsg,
              operationMode: 'grid_array',
              valid: false,
              metrics: { sourceCount: 1, createdCount: 0, updatedCount: 0, columns, rows },
              sampleAssetCodes,
              itemSummaries: [],
              warnings: [conflictMsg],
            },
            frozenPlan: null,
          };
        }
        occupiedCodes.add(nextAssetCode);
        if (sampleAssetCodes.length < 6) {
          sampleAssetCodes.push(nextAssetCode);
        }
      }

      const cloned = structuredClone(source);
      cloned.id = createId('entity_arr');
      cloned.name = candidateName;
      cloned.childrenIds = [];
      cloned.components.transform = {
        position: {
          x: roundM(source.components.transform.position.x + dx),
          y: source.components.transform.position.y,
          z: roundM(source.components.transform.position.z + dz),
        },
        rotation: { ...source.components.transform.rotation },
        scale: { ...source.components.transform.scale },
      };
      delete cloned.components.modelArray;
      if (cloned.components.modelAsset) {
        cloned.components.modelAsset.assetCode = nextAssetCode;
        cloned.components.modelArrayInstance = { sourceEntityId: rootRenderSourceId };
      }
      if (cloned.components.locator && source.components.locator) {
        cloned.components.locator.assetId = nextAssetCode;
        cloned.components.locator.rowNumber = (source.components.locator.rowNumber || 1) + r;
      }

      entitiesToCreate.push(cloned);
    }
  }

  const frozenPlan: FrozenSmartLayoutPlan = {
    schema: 'zending.editor-agent.smart-layout-plan',
    version: 1,
    previewId,
    operationMode: 'grid_array',
    folderToCreate: null,
    entitiesToCreate,
    entityUpdates: [],
  };

  return {
    card: {
      cardType: 'layout_array_preview',
      previewId,
      title: `智能矩阵阵列预览 · ${source.name} (${columns}列 × ${rows}排)`,
      summary: `将以「${source.name}」为原点生成 ${columns}×${rows} 矩阵（新增 ${entitiesToCreate.length} 个独立实体，步距 ${stepPrimary.toFixed(2)}m × ${stepSecondary.toFixed(2)}m），全部资产编码已通过全场唯一性校验并自动绑定 ThinInstance 渲染源。`,
      operationMode: 'grid_array',
      valid: true,
      metrics: {
        sourceCount: 1,
        createdCount: entitiesToCreate.length,
        updatedCount: 0,
        columns,
        rows,
        stepXMeters: primaryIsX ? stepPrimary : stepSecondary,
        stepZMeters: primaryIsX ? stepSecondary : stepPrimary,
      },
      sampleAssetCodes,
      itemSummaries: [
        {
          label: '阵列方向与米制步距',
          detail: `主轴 ${axisPrimary.toUpperCase()} 步距 ${stepPrimary.toFixed(2)}m（净距 ${gapPrimary}m），副轴 ${axisSecondary.toUpperCase()} 步距 ${stepSecondary.toFixed(2)}m（巷道净距 ${gapSecondary}m）`,
        },
        ...(sampleAssetCodes.length > 0
          ? [
              {
                label: '自动递增资产编码示例',
                detail: `${sampleAssetCodes.slice(0, 4).join('、')}${entitiesToCreate.length > 4 ? ` … 等 ${entitiesToCreate.length} 个` : ''}`,
              },
            ]
          : []),
      ],
      warnings,
      frozenPlan: frozenPlan as unknown as Record<string, unknown>,
    },
    frozenPlan,
  };
}

/** L2：单步可撤销应用智能矩阵阵列与空间布局治理方案。 */
export function applySmartLayoutAndArray(
  scene: SceneDocument,
  history: CommandHistory,
  rawFrozenPlan: unknown,
): CommandResult & {
  ok: boolean;
  title: string;
  summary: string;
  affectedEntityIds: string[];
} {
  const candidate =
    rawFrozenPlan &&
    typeof rawFrozenPlan === 'object' &&
    'frozenPlan' in (rawFrozenPlan as Record<string, unknown>)
      ? (rawFrozenPlan as Record<string, unknown>).frozenPlan
      : rawFrozenPlan;
  const plan = candidate as Partial<FrozenSmartLayoutPlan> | null;

  if (
    !plan ||
    plan.schema !== 'zending.editor-agent.smart-layout-plan' ||
    !Array.isArray(plan.entitiesToCreate) ||
    !Array.isArray(plan.entityUpdates)
  ) {
    return {
      scene,
      history,
      ok: false,
      title: '空间布局方案无效',
      summary: '冻结的矩阵阵列/空间布局方案载荷格式无效，请重新生成预览。',
      affectedEntityIds: [],
    };
  }

  // 二次核查新建实体的资产编码未在预览后被占用
  const occupied = collectAllOccupiedAssetCodes(scene);
  for (const ent of plan.entitiesToCreate) {
    const code = ent.components.modelAsset?.assetCode || ent.components.locator?.assetId;
    if (code && occupied.has(code)) {
      return {
        scene,
        history,
        ok: false,
        title: '资产编码已被占用',
        summary: `场景中已存在相同资产编码「${code}」，请重新发起矩阵阵列预览。`,
        affectedEntityIds: [],
      };
    }
  }

  const recorder = createSceneUndoRecorder();
  const affectedIds: string[] = [];

  const command: Command = {
    label: `智能体空间布局与阵列（${plan.operationMode}）`,
    execute: (current: SceneDocument): SceneDocument => {
      const nextEntities: Record<string, Entity> = { ...current.entities };
      const nextEntityIds = [...current.entityIds];

      if (plan.folderToCreate && !nextEntities[plan.folderToCreate.id]) {
        nextEntities[plan.folderToCreate.id] = {
          id: plan.folderToCreate.id,
          name: plan.folderToCreate.name,
          isFolder: true,
          visible: true,
          locked: false,
          parentId: plan.folderToCreate.parentId,
          childrenIds: [],
          components: {
            transform: {
              position: vector3(0, 0, 0),
              rotation: vector3(0, 0, 0),
              scale: vector3(1, 1, 1),
            },
          },
        };
        nextEntityIds.push(plan.folderToCreate.id);
        affectedIds.push(plan.folderToCreate.id);
      }

      for (const created of plan.entitiesToCreate!) {
        const cloned = structuredClone(created);
        nextEntities[cloned.id] = cloned;
        nextEntityIds.push(cloned.id);
        if (cloned.parentId && nextEntities[cloned.parentId]) {
          const parent = nextEntities[cloned.parentId];
          if (!parent.childrenIds.includes(cloned.id)) {
            nextEntities[cloned.parentId] = {
              ...parent,
              childrenIds: [...parent.childrenIds, cloned.id],
            };
          }
        }
        affectedIds.push(cloned.id);
      }

      for (const upd of plan.entityUpdates!) {
        const existing = nextEntities[upd.entityId];
        if (!existing) continue;
        let nextParentId = existing.parentId;
        if (upd.parentId !== undefined && upd.parentId !== existing.parentId) {
          if (existing.parentId && nextEntities[existing.parentId]) {
            const oldP = nextEntities[existing.parentId];
            nextEntities[existing.parentId] = {
              ...oldP,
              childrenIds: oldP.childrenIds.filter((cid) => cid !== existing.id),
            };
          }
          nextParentId = upd.parentId;
          if (nextParentId && nextEntities[nextParentId]) {
            const newP = nextEntities[nextParentId];
            if (!newP.childrenIds.includes(existing.id)) {
              nextEntities[nextParentId] = {
                ...newP,
                childrenIds: [...newP.childrenIds, existing.id],
              };
            }
          }
        }

        nextEntities[upd.entityId] = {
          ...existing,
          ...(upd.name ? { name: upd.name } : {}),
          parentId: nextParentId,
          components: {
            ...existing.components,
            transform: {
              position: upd.position
                ? { ...upd.position }
                : existing.components.transform.position,
              rotation: upd.rotation
                ? { ...upd.rotation }
                : existing.components.transform.rotation,
              scale: existing.components.transform.scale,
            },
          },
        };
        affectedIds.push(upd.entityId);
      }

      const nextScene: SceneDocument = {
        ...current,
        entityIds: nextEntityIds,
        entities: nextEntities,
        selectedEntityId: affectedIds[0] ?? current.selectedEntityId,
      };
      recorder.capture(current, nextScene);
      return nextScene;
    },
    undo: (current: SceneDocument): SceneDocument => recorder.undo(current),
  };

  const res = executeCommand(scene, history, command);
  const uniqueAffected = [...new Set(affectedIds)];
  return {
    ...res,
    ok: true,
    title: '已完成智能空间布局与矩阵阵列',
    summary: `已成功新增 ${plan.entitiesToCreate.length} 个阵列实体、更新 ${plan.entityUpdates.length} 个实体位姿/层级（按 Ctrl+Z 可单步完整撤销）。`,
    affectedEntityIds: uniqueAffected,
  };
}

export const SMART_LAYOUT_TOOL_DEFINITIONS: readonly EditorAgentToolDefinition[] = [
  {
    name: SMART_LAYOUT_TOOL_NAMES.inspectCandidates,
    title: '分析选中实体的米制包围盒、正交偏角与编号特征',
    description:
      '只读分析当前选中或指定场景实体的米制空间尺寸、手拖正交偏角与资产编码前缀，为矩阵阵列或首尾拼接提供输入依据。',
    riskTier: 'L0',
    requiredFeatures: ['agent.layout.array'],
    executesIn: 'renderer',
    domain: 'layout',
    parametersSchema: {
      type: 'object',
      properties: {
        sourceEntityIds: { type: 'array', items: { type: 'string' } },
      },
    },
  },
  {
    name: SMART_LAYOUT_TOOL_NAMES.previewPlan,
    title: '预览 1D/2D 矩阵阵列、产线首尾拼接与正交对齐方案',
    description:
      '生成 1D/2D 矩阵阵列（自动计算米制步距、递增资产编码并校验全场唯一性、关联 ThinInstance 渲染源）、多段输送线首尾无缝吸附拼接、正交角度纠偏或批量重命名归组预览方案，输出 layout_array_preview 卡片。',
    riskTier: 'L1',
    requiredFeatures: ['agent.layout.array'],
    executesIn: 'renderer',
    domain: 'layout',
    parametersSchema: {
      type: 'object',
      properties: {
        operationMode: {
          type: 'string',
          enum: ['grid_array', 'conveyor_snap', 'orthogonal_align', 'group_organize'],
          description: '操作模式：grid_array(矩阵阵列)、conveyor_snap(首尾拼接)、orthogonal_align(正交角度纠偏)、group_organize(批量重命名归组)',
        },
        sourceEntityIds: { type: 'array', items: { type: 'string' } },
        columns: { type: 'number', description: '主轴总列数（含源实体，默认 4）' },
        rows: { type: 'number', description: '副轴总排数（含源实体，默认 2）' },
        axisPrimary: { type: 'string', enum: ['x', '-x', 'z', '-z'] },
        axisSecondary: { type: 'string', enum: ['z', '-z', 'x', '-x'] },
        gapPrimaryMeters: { type: 'number', description: '同排相邻净间距（米，默认 0.1）' },
        aisleGapSecondaryMeters: { type: 'number', description: '排间巷道净宽（米，默认 1.8）' },
        assetNumberRule: { type: 'string', description: '可选资产编码递增模板，须含一个 ${数字} 占位符，如 RACK-A01-${01}' },
        folderName: { type: 'string', description: '归组模式下的目标文件夹名称' },
        renamePrefix: { type: 'string', description: '归组模式下的批量重命名前缀' },
        promptHint: { type: 'string' },
      },
    },
  },
  {
    name: SMART_LAYOUT_TOOL_NAMES.applyPlan,
    title: '执行智能空间布局与矩阵阵列方案（需人工二次确认）',
    description: '核销 confirmToken 后经 CommandHistory 单步可撤销写入矩阵阵列或空间对齐方案。',
    riskTier: 'L2',
    requiredFeatures: ['agent.tools.write', 'agent.layout.array'],
    executesIn: 'renderer',
    domain: 'layout',
    parametersSchema: {
      type: 'object',
      properties: {
        frozenPlan: { type: 'object' },
      },
      required: ['frozenPlan'],
    },
  },
];
