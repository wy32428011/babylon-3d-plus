import type { Scene } from '@babylonjs/core/scene.js';
import type { TransformNode } from '@babylonjs/core/Meshes/transformNode.js';
import type { Observer } from '@babylonjs/core/Misc/observable.js';
import type { SceneDocument } from '../../model/SceneDocument';
import { getPaintingLineMapDeclaration, type PaintingLineMapDeclaration } from '../../model/paintingLineMap';
import { PaintingLineDeviceMarkerRuntime, type PaintingLineMapPick } from '../../../runtime/babylon/effects/painting-line/PaintingLineDeviceMarkerRuntime';

type DisplayOptions = {
  selectedEntityId: string | null;
  persistentDeviceEntityIds: readonly string[];
  hiddenDeviceEntityIds: readonly string[];
  pathEntityIds: readonly string[];
};

export class EditorPaintingLineDeviceRuntime {
  private readonly markers: PaintingLineDeviceMarkerRuntime;
  private readonly maps = new Map<string, PaintingLineMapDeclaration>();
  private readonly cachedMapRoots = new Map<string, TransformNode>();
  private observer: Observer<Scene> | null;
  private display: DisplayOptions = {
    selectedEntityId: null,
    persistentDeviceEntityIds: [],
    hiddenDeviceEntityIds: [],
    pathEntityIds: [],
  };

  constructor(private readonly scene: Scene, labels = true) {
    this.markers = new PaintingLineDeviceMarkerRuntime(scene, labels);
    this.observer = scene.onBeforeRenderObservable.add(() => this.tick());
  }

  setDocument(document: SceneDocument): void {
    this.maps.clear();
    for (const id of document.entityIds) {
      const declaration = getPaintingLineMapDeclaration(document.entities[id]?.components.modelAsset);
      if (declaration?.version === 2) this.maps.set(id, declaration);
    }
    for (const id of [...this.cachedMapRoots.keys()]) {
      if (!this.maps.has(id)) this.cachedMapRoots.delete(id);
    }
    this.markers.setDocument(document);
    this.applyDisplay();
  }

  setDisplay(options: DisplayOptions): void {
    this.display = options;
    this.applyDisplay();
  }

  setHidden(hidden: boolean): void {
    this.markers.setHidden(hidden);
  }

  setSelected(selection: PaintingLineMapPick | null): void {
    this.markers.setSelected(selection);
  }

  dispose(): void {
    if (this.observer) this.scene.onBeforeRenderObservable.remove(this.observer);
    this.observer = null;
    this.markers.dispose();
    this.maps.clear();
    this.cachedMapRoots.clear();
  }

  private applyDisplay(): void {
    for (const id of this.maps.keys()) {
      this.markers.setEntityVisibility(id, {
        markers: !this.display.hiddenDeviceEntityIds.includes(id)
          && (this.display.selectedEntityId === id || this.display.persistentDeviceEntityIds.includes(id)),
        paths: this.display.pathEntityIds.includes(id),
      });
    }
  }

  private resolveMapRoot(id: string): TransformNode | null {
    const cached = this.cachedMapRoots.get(id);
    if (cached && !cached.isDisposed()) return cached;
    const root = this.scene.getTransformNodeByName(`${id}_modelRoot`);
    if (root) this.cachedMapRoots.set(id, root);
    else this.cachedMapRoots.delete(id);
    return root;
  }

  private tick(): void {
    if (this.maps.size === 0) return;
    this.markers.tick(candidateId => {
      const declaration = this.maps.get(candidateId);
      if (!declaration) return null;
      const root = this.resolveMapRoot(candidateId);
      return root ? { root, declaration } : null;
    });
  }
}
