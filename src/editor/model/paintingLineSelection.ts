import type { Scene } from '@babylonjs/core/scene.js';
import type { PaintingLineMapPick } from '../../runtime/babylon/effects/painting-line/PaintingLineDeviceMarkerRuntime';
import type { SceneFocusPerformanceMetrics } from '../../runtime/babylon/ScenePerformanceMonitor';

export type PaintingLinePicker = (
  scene: Scene | undefined,
  clientX: number,
  clientY: number,
  canvas: HTMLCanvasElement,
) => PaintingLineMapPick | null;

type FocusResolver = (scene: Scene, entityId: string | null, selection: string | null) => SceneFocusPerformanceMetrics | null;

export let paintingLinePick: PaintingLinePicker | null = null;
export let paintingLineFocus: FocusResolver | null = null;

export function registerPaintingLine(next: PaintingLinePicker, focus: FocusResolver): void {
  paintingLinePick = next;
  paintingLineFocus = focus;
}
export type PaintingLineFocus = FocusResolver;
