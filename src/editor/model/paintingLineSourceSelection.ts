import { AbstractMesh } from '@babylonjs/core/Meshes/abstractMesh.js';
import type { TransformNode } from '@babylonjs/core/Meshes/transformNode.js';
import type { PaintingLineMapDeclaration } from './paintingLineMap';

type SourceFaceRange = {
  startFace: number;
  endFace: number;
  segmentId: string;
};

type SourceNodeLike = {
  name: string;
  parent: SourceNodeLike | null;
  metadata?: {
    paintingLineSegmentFaceRanges?: readonly SourceFaceRange[];
  } | null;
};

function findSegmentIdByFaceId(
  ranges: readonly SourceFaceRange[],
  faceId: number,
): string | null {
  let low = 0;
  let high = ranges.length - 1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    const range = ranges[mid];
    if (faceId < range.startFace) high = mid - 1;
    else if (faceId > range.endFace) low = mid + 1;
    else return range.segmentId;
  }
  return null;
}

export function resolvePaintingLineSourceSegmentId(
  mesh: SourceNodeLike,
  declaration: PaintingLineMapDeclaration,
  faceId?: number,
): string | null {
  if (declaration.version !== 2) return null;
  if (typeof faceId === 'number' && faceId >= 0) {
    const ranges = mesh.metadata?.paintingLineSegmentFaceRanges;
    if (Array.isArray(ranges) && ranges.length > 0) {
      const matched = findSegmentIdByFaceId(ranges, faceId);
      if (matched) return matched;
    }
  }
  let current: SourceNodeLike | null = mesh;
  while (current) {
    const sourceNode = current.name;
    const parent: SourceNodeLike | null = current.parent;
    if (parent?.name === declaration.sourceNode) {
      return declaration.segments.find(segment => segment.sourceNode === sourceNode)?.id ?? null;
    }
    current = parent;
  }
  return null;
}

export function collectPaintingLineSourceMeshes(
  mapRoot: TransformNode,
  declaration: PaintingLineMapDeclaration,
  segmentId: string,
): AbstractMesh[] {
  if (declaration.version !== 2) return [];
  const segment = declaration.segments.find(candidate => candidate.id === segmentId);
  const carryTrack = mapRoot.getDescendants(false).find(node => node.name === declaration.sourceNode);
  const source = segment && carryTrack?.getChildren().find(node => node.name === segment.sourceNode);
  if (!source) return [];
  return source instanceof AbstractMesh ? [source] : source.getChildMeshes(false);
}
