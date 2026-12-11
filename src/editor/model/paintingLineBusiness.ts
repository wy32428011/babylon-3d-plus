import {
  type PaintingLineMapDeclaration,
  type PaintingLineMapPoint,
} from '../../../electron/shared/paintingLineMapContract';
import {
  resolvePaintingLineBusinessGeometry,
  type PaintingLineControlGeometry,
} from '../../../electron/shared/paintingLineBusinessGeometry';

export type PaintingLineDeviceKind = 'stopper' | 'switch';
export type PaintingLineBusinessIssue = {
  code: 'stopper-multiple-outgoing' | 'duplicate-segment-name' | 'switch-missing-branch';
  nodeId: string;
  segmentIds: string[];
  message: string;
  modelChange: string;
};
export type PaintingLineDevice = {
  id: string;
  kind: PaintingLineDeviceKind;
  position: PaintingLineMapPoint;
  incomingSegmentIds: string[];
  outgoingSegmentIds: string[];
  junctionSegmentId: string | null;
  branches: { FB: string | null; FS: string | null };
  controlPlacement: 'junction-exit' | 'segment-endpoint';
  geometryMatchStatus: PaintingLineControlGeometry['matchStatus'];
  geometryGapMeters: number;
  directionStatus: 'business-endpoint-match';
  issueCodes: PaintingLineBusinessIssue['code'][];
};
export type PaintingLineBusinessAnalysis = {
  devices: PaintingLineDevice[];
  issues: PaintingLineBusinessIssue[];
};

const cache = new WeakMap<object, PaintingLineBusinessAnalysis>();

function createIssue(
  code: PaintingLineBusinessIssue['code'],
  nodeId: string,
  segmentIds: string[],
  message: string,
  modelChange: string,
): PaintingLineBusinessIssue {
  return { code, nodeId, segmentIds, message, modelChange };
}

export function analyzePaintingLineBusiness(
  declaration: PaintingLineMapDeclaration,
): PaintingLineBusinessAnalysis {
  const cached = cache.get(declaration);
  if (cached) return cached;
  const geometry = resolvePaintingLineBusinessGeometry(declaration.segments);
  const segments = geometry.segments;
  const nodeIds = [...new Set(segments.flatMap(segment => [segment.from, segment.to]))]
    .filter(nodeId => /^ST\d+$/.test(nodeId) || /^DC\d+$/.test(nodeId))
    .sort((left, right) => left.localeCompare(right, undefined, { numeric: true }));
  const issues: PaintingLineBusinessIssue[] = [];
  const duplicateGroups = new Map<string, string[]>();
  for (const segment of segments) {
    if (!/ \d+$/.test(segment.id)) continue;
    const baseId = segment.id.replace(/ \d+$/, '');
    duplicateGroups.set(baseId, [segments.find(candidate => candidate.id === baseId)?.id ?? baseId, segment.id]);
  }
  for (const [baseId, segmentIds] of duplicateGroups) {
    issues.push(createIssue(
      'duplicate-segment-name', segments.find(segment => segment.id === baseId)?.to ?? baseId, segmentIds,
      `${segmentIds.join('、')} 名称重复，空间关系更接近连续几何段，暂不当作并行支路。`,
      '在模型中为两段补充明确的内部连接点，或拆成不重复的业务段名。',
    ));
  }
  const devices: PaintingLineDevice[] = nodeIds.map(nodeId => {
    const incoming = segments.filter(segment => segment.kind !== 'junction' && segment.to === nodeId);
    const outgoing = segments.filter(segment => segment.kind !== 'junction' && segment.from === nodeId);
    const junction = segments.find(segment => segment.kind === 'junction' && segment.from === nodeId);
    const kind: PaintingLineDeviceKind = nodeId.startsWith('ST') ? 'stopper' : 'switch';
    const issueCodes: PaintingLineBusinessIssue['code'][] = [];
    if (kind === 'stopper' && outgoing.length > 1) {
      issueCodes.push('stopper-multiple-outgoing');
      issues.push(createIssue(
        'stopper-multiple-outgoing', nodeId, outgoing.map(segment => segment.id),
        `${nodeId} 是停止器，但按当前命名有 ${outgoing.length} 个出口，与“停止器不分岔”冲突。`,
        nodeId === 'ST46'
          ? '优先复核 ST46_ST58：空间连续性支持改为 ST58_ST46，后续统一修改模型。'
          : '复核相关线段名称和方向，停止器节点只保留单一出口。',
      ));
    }
    if (kind === 'switch') {
      const fb = outgoing.find(segment => segment.branch === 'FB')?.id ?? null;
      const fs = outgoing.find(segment => segment.branch === 'FS')?.id ?? null;
      if (!fb || !fs) {
        issueCodes.push('switch-missing-branch');
        issues.push(createIssue(
          'switch-missing-branch', nodeId,
          outgoing.map(segment => segment.id),
          `${nodeId} 当前只有 ${fb ? 'FB' : 'FS'} 出口，按已确认规则保留另一出口为后续接口。`,
          '后续接入其它线体或提升机时补齐预留分支，不阻断当前线体。',
        ));
      }
    }
    for (const issue of issues) {
      if (issue.code === 'duplicate-segment-name' && issue.segmentIds.some(id => (
        incoming.some(segment => segment.id === id) || outgoing.some(segment => segment.id === id)
      ))) issueCodes.push(issue.code);
    }
    const control = geometry.controls.get(nodeId);
    if (!control) throw new Error(`控制点 ${nodeId} 缺少关联线段端点。`);
    return {
      id: nodeId,
      kind,
      position: control.position,
      incomingSegmentIds: incoming.map(segment => segment.id),
      outgoingSegmentIds: outgoing.map(segment => segment.id),
      junctionSegmentId: junction?.id ?? null,
      branches: {
        FB: outgoing.find(segment => segment.branch === 'FB')?.id ?? null,
        FS: outgoing.find(segment => segment.branch === 'FS')?.id ?? null,
      },
      controlPlacement: junction ? 'junction-exit' : 'segment-endpoint',
      geometryMatchStatus: control.matchStatus,
      geometryGapMeters: control.gapMeters,
      directionStatus: 'business-endpoint-match',
      issueCodes: [...new Set(issueCodes)],
    };
  });
  const result = { devices, issues };
  cache.set(declaration, result);
  return result;
}
