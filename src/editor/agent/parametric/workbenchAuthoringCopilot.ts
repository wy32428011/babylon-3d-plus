import type {
  EditorAgentToolDefinition,
  WorkbenchAuthoringPreviewCardPayload,
  WorkbenchDraftParameterSummary,
  WorkbenchDraftRuleSummary,
} from '../../../../electron/shared/editorAgent.ts';
import { validateProject } from '../../authoring/expression.ts';
import type {
  AuthoringNode,
  AuthoringParameter,
  AuthoringProject,
  Axis,
  GeometryRule,
} from '../../authoring/types';
import {
  getRegisteredParametricWorkbenchSessionHook,
  type ParametricWorkbenchSessionHook,
} from '../workbenchSessionBridge';

export const WORKBENCH_AUTHORING_TOOL_NAMES = {
  inspectStructure: 'inspect_workbench_glb_structure',
  previewPlan: 'preview_workbench_authoring_plan',
  applyPlan: 'apply_workbench_authoring_plan',
} as const;

export type RecognizedWorkbenchPartRole =
  | 'frame'
  | 'roller'
  | 'leg'
  | 'guardrail'
  | 'panel'
  | 'other';

export interface InspectedWorkbenchPartGroup {
  role: RecognizedWorkbenchPartRole;
  roleLabel: string;
  nodeIds: string[];
  nodeNames: string[];
  dominantAxis: Axis;
  avgSizeMeters: [number, number, number];
}

export interface InspectWorkbenchGlbStructureResult {
  hasActiveProject: boolean;
  projectId: string | null;
  projectName: string;
  sourceUnit: string;
  unitScaleToMeters: number;
  meshNodeCount: number;
  overallSpanMeters: [number, number, number];
  dominantLengthAxis: Axis;
  partGroups: InspectedWorkbenchPartGroup[];
  existingParameterCount: number;
  existingRuleCount: number;
}

export interface FrozenWorkbenchAuthoringPlan {
  schema: 'zending.editor-agent.workbench-authoring-plan';
  version: 1;
  previewId: string;
  projectId: string;
  projectName: string;
  parametersToUpsert: AuthoringParameter[];
  rulesToAppend: GeometryRule[];
}

export interface PreviewWorkbenchAuthoringPlanOptions {
  workbench?: ParametricWorkbenchSessionHook | null;
  prompt?: string;
  lengthRangeMeters?: [number, number];
  widthRangeMeters?: [number, number];
  heightRangeMeters?: [number, number];
  rollerPitchMeters?: number;
  includeGuardrailToggle?: boolean;
  includeColorParameter?: boolean;
  explicitParameters?: AuthoringParameter[];
  explicitRules?: GeometryRule[];
}

const ROLE_LABELS: Record<RecognizedWorkbenchPartRole, string> = {
  frame: '机架与主梁结构',
  roller: '滚筒/横撑重复阵列件',
  leg: '支腿与立柱支撑',
  guardrail: '护栏与防护挡边',
  panel: '面板与外壳护板',
  other: '其他几何部件',
};

function roundM(v: number): number {
  return Number.isFinite(v) ? Math.round(v * 10000) / 10000 : 0;
}

function classifyWorkbenchNodes(
  project: AuthoringProject,
): {
  unitScale: number;
  overallMin: [number, number, number];
  overallMax: [number, number, number];
  overallSpan: [number, number, number];
  dominantAxis: Axis;
  groups: InspectedWorkbenchPartGroup[];
} {
  const unitScale =
    typeof project.source?.unitScale === 'number' && project.source.unitScale > 0
      ? project.source.unitScale
      : 1;

  const meshNodes = project.nodes.filter((n) => n.isMesh);
  if (meshNodes.length === 0) {
    return {
      unitScale,
      overallMin: [0, 0, 0],
      overallMax: [0, 0, 0],
      overallSpan: [0, 0, 0],
      dominantAxis: 'x',
      groups: [],
    };
  }

  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let minZ = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  let maxZ = Number.NEGATIVE_INFINITY;

  const fingerprintCounts = new Map<string, number>();
  for (const node of meshNodes) {
    minX = Math.min(minX, node.bounds.min[0] * unitScale);
    minY = Math.min(minY, node.bounds.min[1] * unitScale);
    minZ = Math.min(minZ, node.bounds.min[2] * unitScale);
    maxX = Math.max(maxX, node.bounds.max[0] * unitScale);
    maxY = Math.max(maxY, node.bounds.max[1] * unitScale);
    maxZ = Math.max(maxZ, node.bounds.max[2] * unitScale);
    if (node.geometryFingerprint) {
      fingerprintCounts.set(
        node.geometryFingerprint,
        (fingerprintCounts.get(node.geometryFingerprint) ?? 0) + 1,
      );
    }
  }

  const spanX = roundM(Math.max(0, maxX - minX));
  const spanY = roundM(Math.max(0, maxY - minY));
  const spanZ = roundM(Math.max(0, maxZ - minZ));
  const dominantAxis: Axis = spanX >= spanZ ? 'x' : 'z';
  const mainHorizontalSpan = Math.max(spanX, spanZ, 0.01);

  const buckets = new Map<RecognizedWorkbenchPartRole, AuthoringNode[]>();
  const pushRole = (role: RecognizedWorkbenchPartRole, node: AuthoringNode) => {
    const list = buckets.get(role) ?? [];
    list.push(node);
    buckets.set(role, list);
  };

  for (const node of meshNodes) {
    const nameLower = `${node.name} ${node.selector.path.join('/')}`.toLowerCase();
    const sx = Math.max(0, (node.bounds.max[0] - node.bounds.min[0]) * unitScale);
    const sy = Math.max(0, (node.bounds.max[1] - node.bounds.min[1]) * unitScale);
    const sz = Math.max(0, (node.bounds.max[2] - node.bounds.min[2]) * unitScale);
    const repeatCount = node.geometryFingerprint
      ? (fingerprintCounts.get(node.geometryFingerprint) ?? 1)
      : 1;

    if (/guard|rail|fence|baffle|护栏|挡边|侧挡|防护/.test(nameLower)) {
      pushRole('guardrail', node);
    } else if (/roller|drum|rung|slat|step|滚筒|辊筒|链板|横撑/.test(nameLower) || (repeatCount >= 4 && Math.max(sx, sz) < mainHorizontalSpan * 0.45)) {
      pushRole('roller', node);
    } else if (/leg|foot|feet|post|pillar|upright|支腿|立柱|脚杯|支撑/.test(nameLower) || (sy >= spanY * 0.55 && Math.max(sx, sz) <= mainHorizontalSpan * 0.25)) {
      pushRole('leg', node);
    } else if (/frame|beam|rail|side|chassis|stringer|机架|主梁|侧梁|导轨|纵梁/.test(nameLower) || Math.max(sx, sz) >= mainHorizontalSpan * 0.7) {
      pushRole('frame', node);
    } else if (/panel|plate|cover|shell|board|面板|盖板|底板|护板/.test(nameLower)) {
      pushRole('panel', node);
    } else {
      pushRole('other', node);
    }
  }

  const orderedRoles: RecognizedWorkbenchPartRole[] = [
    'frame',
    'roller',
    'leg',
    'guardrail',
    'panel',
    'other',
  ];
  const groups: InspectedWorkbenchPartGroup[] = [];
  for (const role of orderedRoles) {
    const list = buckets.get(role);
    if (!list || list.length === 0) continue;
    let sumX = 0;
    let sumY = 0;
    let sumZ = 0;
    for (const n of list) {
      sumX += (n.bounds.max[0] - n.bounds.min[0]) * unitScale;
      sumY += (n.bounds.max[1] - n.bounds.min[1]) * unitScale;
      sumZ += (n.bounds.max[2] - n.bounds.min[2]) * unitScale;
    }
    const avg: [number, number, number] = [
      roundM(sumX / list.length),
      roundM(sumY / list.length),
      roundM(sumZ / list.length),
    ];
    const axis: Axis = avg[0] >= avg[2] && avg[0] >= avg[1] ? 'x' : avg[2] >= avg[1] ? 'z' : 'y';
    groups.push({
      role,
      roleLabel: ROLE_LABELS[role],
      nodeIds: list.map((n) => n.id),
      nodeNames: list.map((n) => n.name),
      dominantAxis: axis,
      avgSizeMeters: avg,
    });
  }

  return {
    unitScale,
    overallMin: [roundM(minX), roundM(minY), roundM(minZ)],
    overallMax: [roundM(maxX), roundM(maxY), roundM(maxZ)],
    overallSpan: [spanX, spanY, spanZ],
    dominantAxis,
    groups,
  };
}

/** L0：拆解活跃参数化工作台中导入 GLB 的节点树、米制包围盒与主轴部件结构。 */
export function inspectWorkbenchGlbStructure(
  explicitWorkbench?: ParametricWorkbenchSessionHook | null,
): InspectWorkbenchGlbStructureResult {
  const hook = explicitWorkbench ?? getRegisteredParametricWorkbenchSessionHook();
  const project = hook?.getProject() ?? null;
  if (!project) {
    return {
      hasActiveProject: false,
      projectId: null,
      projectName: '未打开参数化工作台工程',
      sourceUnit: 'meter',
      unitScaleToMeters: 1,
      meshNodeCount: 0,
      overallSpanMeters: [0, 0, 0],
      dominantLengthAxis: 'x',
      partGroups: [],
      existingParameterCount: 0,
      existingRuleCount: 0,
    };
  }

  const analyzed = classifyWorkbenchNodes(project);
  return {
    hasActiveProject: true,
    projectId: project.id,
    projectName: project.name || '未命名参数化模型',
    sourceUnit: project.source?.unit ?? 'meter',
    unitScaleToMeters: analyzed.unitScale,
    meshNodeCount: project.nodes.filter((n) => n.isMesh).length,
    overallSpanMeters: analyzed.overallSpan,
    dominantLengthAxis: analyzed.dominantAxis,
    partGroups: analyzed.groups,
    existingParameterCount: project.parameters.length,
    existingRuleCount: project.rules.length,
  };
}

function parseRangeFromPrompt(
  prompt: string,
  keywords: RegExp,
  fallback: [number, number],
): [number, number] {
  const match = new RegExp(
    `${keywords.source}[^\\d]{0,10}(\\d+(?:\\.\\d+)?)\\s*(?:~|-|至|到)\\s*(\\d+(?:\\.\\d+)?)\\s*(mm|毫米|cm|厘米|m|米)?`,
    'i',
  ).exec(prompt);
  if (!match) return fallback;
  const rawMin = Number(match[1]);
  const rawMax = Number(match[2]);
  if (!Number.isFinite(rawMin) || !Number.isFinite(rawMax) || rawMax <= rawMin) return fallback;
  const unit = (match[3] ?? 'm').toLowerCase();
  const scale = unit === 'mm' || unit === '毫米' ? 0.001 : unit === 'cm' || unit === '厘米' ? 0.01 : 1;
  return [roundM(rawMin * scale), roundM(rawMax * scale)];
}

function parsePitchFromPrompt(prompt: string, fallback: number): number {
  const match = /(?:间距|节距|步距|pitch|step)[^\d]{0,8}(\d+(?:\.\d+)?)\s*(mm|毫米|cm|厘米|m|米)?/i.exec(
    prompt,
  );
  if (!match) return fallback;
  const raw = Number(match[1]);
  if (!Number.isFinite(raw) || raw <= 0) return fallback;
  const unit = (match[2] ?? 'm').toLowerCase();
  const scale = unit === 'mm' || unit === '毫米' ? 0.001 : unit === 'cm' || unit === '厘米' ? 0.01 : 1;
  return roundM(Math.max(0.02, raw * scale));
}

/**
 * L1：根据 GLB 部件结构与自然语言描述自动起草参数化工作台的参数与几何规则，
 * 并强制通过编辑器原生 `validateProject` 零错误校验。
 */
export function previewWorkbenchAuthoringPlan(
  options: PreviewWorkbenchAuthoringPlanOptions = {},
): {
  card: WorkbenchAuthoringPreviewCardPayload;
  frozenPlan: FrozenWorkbenchAuthoringPlan | null;
} {
  const hook = options.workbench ?? getRegisteredParametricWorkbenchSessionHook();
  const project = hook?.getProject() ?? null;
  const previewId = `wb_plan_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;

  if (!project || project.nodes.filter((n) => n.isMesh).length === 0) {
    const emptyCard: WorkbenchAuthoringPreviewCardPayload = {
      cardType: 'workbench_authoring_preview',
      previewId,
      title: '参数化工作台规则起草预览',
      summary: '当前尚未在参数化建模工作台中打开或导入包含网格节点的 GLB 模型，请先进入参数化工作台导入模型。',
      projectName: project?.name ?? '未打开工程',
      valid: false,
      recognizedParts: [],
      draftParameters: [],
      draftRules: [],
      validationIssues: ['未检测到活跃的参数化工作台 GLB 网格节点。'],
    };
    return { card: emptyCard, frozenPlan: null };
  }

  const analyzed = classifyWorkbenchNodes(project);
  const prompt = options.prompt ?? '';
  const mainAxis = analyzed.dominantAxis;
  const widthAxis: Axis = mainAxis === 'x' ? 'z' : 'x';
  const baseLength = Math.max(0.5, analyzed.overallSpan[mainAxis === 'x' ? 0 : 2] || 3);
  const baseWidth = Math.max(0.3, analyzed.overallSpan[widthAxis === 'x' ? 0 : 2] || 0.9);
  const baseHeight = Math.max(0.3, analyzed.overallSpan[1] || 0.85);

  const parametersToUpsert: AuthoringParameter[] = options.explicitParameters
    ? structuredClone(options.explicitParameters)
    : [];
  const rulesToAppend: GeometryRule[] = options.explicitRules
    ? structuredClone(options.explicitRules)
    : [];

  if (parametersToUpsert.length === 0 && rulesToAppend.length === 0) {
    const lenRange =
      options.lengthRangeMeters ??
      parseRangeFromPrompt(
        prompt,
        /(?:总长|长度|length)/,
        [roundM(Math.max(0.4, baseLength * 0.4)), roundM(Math.max(baseLength * 3, 12))],
      );
    const widRange =
      options.widthRangeMeters ??
      parseRangeFromPrompt(
        prompt,
        /(?:总宽|宽度|width)/,
        [roundM(Math.max(0.2, baseWidth * 0.5)), roundM(Math.max(baseWidth * 2.5, 2.4))],
      );
    const rollerPitch =
      options.rollerPitchMeters ?? parsePitchFromPrompt(prompt, 0.15);

    const clampedDefaultLen = roundM(Math.min(lenRange[1], Math.max(lenRange[0], baseLength)));
    const clampedDefaultWid = roundM(Math.min(widRange[1], Math.max(widRange[0], baseWidth)));

    parametersToUpsert.push(
      {
        key: 'totalLength',
        label: '设备总长',
        type: 'number',
        unit: 'm',
        min: lenRange[0],
        max: lenRange[1],
        step: 0.05,
        defaultValue: clampedDefaultLen,
        value: clampedDefaultLen,
      },
      {
        key: 'totalWidth',
        label: '设备总宽',
        type: 'number',
        unit: 'm',
        min: widRange[0],
        max: widRange[1],
        step: 0.02,
        defaultValue: clampedDefaultWid,
        value: clampedDefaultWid,
      },
    );

    if (options.heightRangeMeters || /(?:总高|高度|height)/i.test(prompt)) {
      const hRange =
        options.heightRangeMeters ??
        parseRangeFromPrompt(
          prompt,
          /(?:总高|高度|height)/,
          [roundM(Math.max(0.2, baseHeight * 0.5)), roundM(Math.max(baseHeight * 2.5, 6))],
        );
      const defH = roundM(Math.min(hRange[1], Math.max(hRange[0], baseHeight)));
      parametersToUpsert.push({
        key: 'totalHeight',
        label: '设备总高',
        type: 'number',
        unit: 'm',
        min: hRange[0],
        max: hRange[1],
        step: 0.05,
        defaultValue: defH,
        value: defH,
      });
    }

    const frameGroup = analyzed.groups.find((g) => g.role === 'frame');
    const rollerGroup = analyzed.groups.find((g) => g.role === 'roller');
    const guardrailGroup = analyzed.groups.find((g) => g.role === 'guardrail');
    const fallbackAllMeshes = project.nodes.filter((n) => n.isMesh).map((n) => n.id);

    // 1. 机架分段伸缩规则 (stretch) 或整体主轴缩放
    const stretchTargets = frameGroup?.nodeIds ?? fallbackAllMeshes.slice(0, 4);
    if (stretchTargets.length > 0) {
      const fixedEndMargin = roundM(Math.min(0.15, clampedDefaultLen * 0.12));
      rulesToAppend.push({
        id: `rule_agent_stretch_${mainAxis}`,
        label: `主梁沿 ${mainAxis.toUpperCase()} 轴分段拉伸`,
        enabled: true,
        type: 'stretch',
        targets: stretchTargets,
        axis: mainAxis,
        expression: 'totalLength',
        anchor: 'center',
        fixedStart: fixedEndMargin,
        fixedEnd: fixedEndMargin,
      });
      rulesToAppend.push({
        id: `rule_agent_resize_${widthAxis}`,
        label: `横向宽度沿 ${widthAxis.toUpperCase()} 轴适配`,
        enabled: true,
        type: 'resize',
        targets: stretchTargets,
        axis: widthAxis,
        expression: 'totalWidth',
        anchor: 'center',
      });
    }

    // 2. 滚筒/横撑自动填充阵列规则 (array)
    if (rollerGroup && rollerGroup.nodeIds.length > 0) {
      parametersToUpsert.push({
        key: 'rollerPitch',
        label: '滚筒阵列节距',
        type: 'number',
        unit: 'm',
        min: 0.05,
        max: 1.5,
        step: 0.01,
        defaultValue: rollerPitch,
        value: rollerPitch,
      });
      const stepTuple: [string, string, string] =
        mainAxis === 'x' ? ['rollerPitch', '0', '0'] : ['0', '0', 'rollerPitch'];
      const countTuple: [string, string, string] =
        mainAxis === 'x'
          ? ['max(1, floor(totalLength / rollerPitch))', '1', '1']
          : ['1', '1', 'max(1, floor(totalLength / rollerPitch))'];
      rulesToAppend.push({
        id: 'rule_agent_roller_array',
        label: '滚筒按总长与节距自动阵列',
        enabled: true,
        type: 'array',
        targets: [rollerGroup.nodeIds[0]],
        axis: mainAxis,
        expression: 'totalLength',
        anchor: 'min',
        arrayMode: 'count',
        counts: countTuple,
        steps: stepTuple,
      });
    }

    // 3. 护栏显隐开关规则 (visibility)
    if (
      (guardrailGroup && guardrailGroup.nodeIds.length > 0) ||
      options.includeGuardrailToggle ||
      /(?:护栏|挡边|开关|显隐|guardrail)/i.test(prompt)
    ) {
      const guardTargets = guardrailGroup?.nodeIds ?? stretchTargets.slice(0, 1);
      parametersToUpsert.push({
        key: 'showGuardrail',
        label: '显示两侧护栏',
        type: 'boolean',
        defaultValue: true,
        value: true,
      });
      rulesToAppend.push({
        id: 'rule_agent_guardrail_vis',
        label: '两侧护栏显隐控制',
        enabled: true,
        type: 'visibility',
        targets: guardTargets,
        axis: 'y',
        expression: 'showGuardrail',
        anchor: 'center',
      });
    }

    // 4. 可选主体外观颜色参数
    if (options.includeColorParameter || /(?:颜色|涂装|配色|color)/i.test(prompt)) {
      parametersToUpsert.push({
        key: 'bodyColor',
        label: '设备主体涂装色',
        type: 'color',
        defaultValue: '#247bab',
        value: '#247bab',
      });
      rulesToAppend.push({
        id: 'rule_agent_body_color',
        label: '主体材质颜色绑定',
        enabled: true,
        type: 'color',
        targets: stretchTargets,
        axis: 'y',
        expression: 'bodyColor',
        anchor: 'center',
      });
    }
  }

  // 在隔离副本上运行编辑器原生 validateProject 进行表达式语法、依赖拓扑与节点合法性验证
  const sandboxProject = structuredClone(project);
  const paramIdxByKey = new Map(sandboxProject.parameters.map((p, i) => [p.key, i]));
  for (const param of parametersToUpsert) {
    const idx = paramIdxByKey.get(param.key);
    if (idx !== undefined) {
      sandboxProject.parameters[idx] = structuredClone(param);
    } else {
      sandboxProject.parameters.push(structuredClone(param));
    }
  }
  const existingRuleIds = new Set(sandboxProject.rules.map((r) => r.id));
  for (const rule of rulesToAppend) {
    if (existingRuleIds.has(rule.id)) {
      const rIdx = sandboxProject.rules.findIndex((r) => r.id === rule.id);
      if (rIdx >= 0) sandboxProject.rules[rIdx] = structuredClone(rule);
    } else {
      sandboxProject.rules.push(structuredClone(rule));
    }
  }

  const issues = validateProject(sandboxProject);
  const errorIssues = issues.filter((item) => item.severity === 'error');
  const valid = errorIssues.length === 0 && (parametersToUpsert.length > 0 || rulesToAppend.length > 0);

  const nodeNameById = new Map(project.nodes.map((n) => [n.id, n.name]));
  const draftParameters: WorkbenchDraftParameterSummary[] = parametersToUpsert.map((p) => ({
    key: p.key,
    label: p.label,
    type: p.type,
    defaultValue: p.defaultValue,
    ...(p.unit ? { unit: p.unit } : {}),
    ...(p.min !== undefined ? { min: p.min } : {}),
    ...(p.max !== undefined ? { max: p.max } : {}),
  }));
  const draftRules: WorkbenchDraftRuleSummary[] = rulesToAppend.map((r) => ({
    id: r.id,
    label: r.label,
    ruleType: r.type,
    axis: r.axis,
    targetNodeNames: r.targets.slice(0, 4).map((id) => nodeNameById.get(id) ?? id),
    expressionSummary:
      r.type === 'array' && r.counts
        ? `counts=[${r.counts.join(', ')}], steps=[${(r.steps ?? []).join(', ')}]`
        : r.expression,
  }));

  const frozenPlan: FrozenWorkbenchAuthoringPlan | null = valid
    ? {
        schema: 'zending.editor-agent.workbench-authoring-plan',
        version: 1,
        previewId,
        projectId: project.id,
        projectName: project.name,
        parametersToUpsert,
        rulesToAppend,
      }
    : null;

  const card: WorkbenchAuthoringPreviewCardPayload = {
    cardType: 'workbench_authoring_preview',
    previewId,
    title: `参数化工作台规则草案 · ${project.name}`,
    summary: valid
      ? `已识别 ${analyzed.groups.length} 类几何部件（主跨度 ${analyzed.overallSpan[0]}m × ${analyzed.overallSpan[1]}m × ${analyzed.overallSpan[2]}m），自动起草 ${draftParameters.length} 项米制参数与 ${draftRules.length} 条几何规则，并通过 validateProject 零错误校验。`
      : `起草了 ${draftParameters.length} 项参数与 ${draftRules.length} 条规则，但存在 ${errorIssues.length} 项表达式或依赖校验问题。`,
    projectName: project.name,
    valid,
    recognizedParts: analyzed.groups.map((g) => ({
      role: g.roleLabel,
      nodeCount: g.nodeIds.length,
      sampleNames: g.nodeNames.slice(0, 4),
    })),
    draftParameters,
    draftRules,
    validationIssues: issues.map((i) => `[${i.severity}] ${i.message}`),
    ...(frozenPlan ? { frozenPlan: frozenPlan as unknown as Record<string, unknown> } : {}),
  };

  return { card, frozenPlan };
}

/** L2：将确认通过的参数与几何规则单步可撤销写入活跃参数化工作台。 */
export function applyWorkbenchAuthoringPlan(input: {
  frozenPlan: unknown;
  workbench?: ParametricWorkbenchSessionHook | null;
}): {
  ok: boolean;
  title: string;
  summary: string;
  appliedParameterCount: number;
  appliedRuleCount: number;
} {
  const hook = input.workbench ?? getRegisteredParametricWorkbenchSessionHook();
  const project = hook?.getProject() ?? null;
  if (!hook || !project) {
    return {
      ok: false,
      title: '参数化工作台未激活',
      summary: '未检测到活跃的参数化工作台会话，请先进入参数化建模工作台后再执行确认。',
      appliedParameterCount: 0,
      appliedRuleCount: 0,
    };
  }

  const candidate =
    input.frozenPlan &&
    typeof input.frozenPlan === 'object' &&
    'frozenPlan' in (input.frozenPlan as Record<string, unknown>)
      ? (input.frozenPlan as Record<string, unknown>).frozenPlan
      : input.frozenPlan;

  const plan = candidate as Partial<FrozenWorkbenchAuthoringPlan> | null;
  if (
    !plan ||
    plan.schema !== 'zending.editor-agent.workbench-authoring-plan' ||
    !Array.isArray(plan.parametersToUpsert) ||
    !Array.isArray(plan.rulesToAppend)
  ) {
    return {
      ok: false,
      title: '工作台规则草案格式无效',
      summary: '冻结的参数化工作台规则载荷无效，请重新生成预览。',
      appliedParameterCount: 0,
      appliedRuleCount: 0,
    };
  }

  if (plan.projectId && plan.projectId !== project.id) {
    return {
      ok: false,
      title: '工作台工程已切换',
      summary: '当前工作台打开的模型工程已发生变化，为防止跨模型误写已拦截本次操作。',
      appliedParameterCount: 0,
      appliedRuleCount: 0,
    };
  }

  const checkCopy = structuredClone(project);
  for (const p of plan.parametersToUpsert) {
    const idx = checkCopy.parameters.findIndex((item) => item.key === p.key);
    if (idx >= 0) checkCopy.parameters[idx] = structuredClone(p);
    else checkCopy.parameters.push(structuredClone(p));
  }
  for (const r of plan.rulesToAppend) {
    const idx = checkCopy.rules.findIndex((item) => item.id === r.id);
    if (idx >= 0) checkCopy.rules[idx] = structuredClone(r);
    else checkCopy.rules.push(structuredClone(r));
  }
  const errors = validateProject(checkCopy).filter((i) => i.severity === 'error');
  if (errors.length > 0) {
    return {
      ok: false,
      title: '工作台规则校验未通过',
      summary: `写入前校验发现错误：${errors.map((e) => e.message).join('；')}`,
      appliedParameterCount: 0,
      appliedRuleCount: 0,
    };
  }

  hook.applyProjectMutation((draft) => {
    for (const p of plan.parametersToUpsert!) {
      const idx = draft.parameters.findIndex((item) => item.key === p.key);
      if (idx >= 0) draft.parameters[idx] = structuredClone(p);
      else draft.parameters.push(structuredClone(p));
    }
    for (const r of plan.rulesToAppend!) {
      const idx = draft.rules.findIndex((item) => item.id === r.id);
      if (idx >= 0) draft.rules[idx] = structuredClone(r);
      else draft.rules.push(structuredClone(r));
    }
  }, '智能体自动起草参数与几何规则');

  return {
    ok: true,
    title: `已写入参数化工作台规则 · ${project.name}`,
    summary: `已单步写入 ${plan.parametersToUpsert.length} 项参数定义与 ${plan.rulesToAppend.length} 条几何规则（在工作台中按 Ctrl+Z 可一步撤销）。`,
    appliedParameterCount: plan.parametersToUpsert.length,
    appliedRuleCount: plan.rulesToAppend.length,
  };
}

export const WORKBENCH_AUTHORING_TOOL_DEFINITIONS: readonly EditorAgentToolDefinition[] = [
  {
    name: WORKBENCH_AUTHORING_TOOL_NAMES.inspectStructure,
    title: '拆解参数化工作台 GLB 部件结构',
    description:
      '只读分析参数化工作台（ParametricWorkbench）中当前导入 GLB 的节点树、米制包围盒尺寸与机架/滚筒/支腿/护栏部件分类。',
    riskTier: 'L0',
    requiredFeatures: ['agent.parametric'],
    executesIn: 'renderer',
    domain: 'parametric',
    parametersSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: WORKBENCH_AUTHORING_TOOL_NAMES.previewPlan,
    title: '预览参数化工作台参数与几何规则自动起草方案',
    description:
      '根据工作台 GLB 结构与自然语言需求自动起草 AuthoringParameter 与 stretch/array/resize/visibility/color 几何规则，执行原生 validateProject 校验并输出 workbench_authoring_preview 卡片。',
    riskTier: 'L1',
    requiredFeatures: ['agent.parametric'],
    executesIn: 'renderer',
    domain: 'parametric',
    parametersSchema: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: '自然语言规则需求描述，如“总长 1~12m、总宽 0.6~1.5m、滚筒按 0.15m 间距阵列并带护栏开关”。' },
        rollerPitchMeters: { type: 'number', description: '可选滚筒/横撑阵列节距（米）。' },
        includeGuardrailToggle: { type: 'boolean', description: '是否生成护栏显隐布尔参数。' },
        includeColorParameter: { type: 'boolean', description: '是否生成主体涂装颜色参数。' },
      },
      additionalProperties: true,
    },
  },
  {
    name: WORKBENCH_AUTHORING_TOOL_NAMES.applyPlan,
    title: '写入参数化工作台规则方案（需人工二次确认）',
    description:
      '核销 confirmToken 后将验证通过的参数与几何规则单步可撤销写入活跃参数化工作台。',
    riskTier: 'L2',
    requiredFeatures: ['agent.tools.write', 'agent.parametric'],
    executesIn: 'renderer',
    domain: 'parametric',
    parametersSchema: {
      type: 'object',
      properties: {
        frozenPlan: { type: 'object' },
      },
      required: ['frozenPlan'],
    },
  },
];
