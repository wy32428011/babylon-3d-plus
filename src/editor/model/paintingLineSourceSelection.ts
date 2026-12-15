import { AbstractMesh } from '@babylonjs/core/Meshes/abstractMesh.js';
import type { TransformNode } from '@babylonjs/core/Meshes/transformNode.js';
import type { PaintingLineMapDeclaration } from './paintingLineMap';

type SourceNodeLike = {
  name: string;
  parent: SourceNodeLike | null;
};

export function resolvePaintingLineSourceSegmentId(
  mesh: SourceNodeLike,
  declaration: PaintingLineMapDeclaration,
): string | null {
  if (declaration.version !== 2) return null;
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
