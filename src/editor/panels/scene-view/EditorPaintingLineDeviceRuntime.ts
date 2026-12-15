import type { Scene } from '@babylonjs/core/scene.js';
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

  private tick(): void {
    for (const [id, declaration] of this.maps) {
      const root = this.scene.getTransformNodeByName(`${id}_modelRoot`);
      if (root) this.markers.tick(candidateId => candidateId === id ? { root, declaration } : null);
    }
  }
}
