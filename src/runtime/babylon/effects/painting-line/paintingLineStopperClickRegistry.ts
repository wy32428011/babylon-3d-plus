import type { ClickEventBindingTriggerResolution, GeneratedUnitClickHit } from '../../../../editor/model/clickEventBinding';
import type { SceneDocument } from '../../../../editor/model/SceneDocument';

export const stopperClickAdapter = {} as {
  r(metadata: Record<string, unknown>): GeneratedUnitClickHit | null;
  s(scene: SceneDocument, hit: GeneratedUnitClickHit): ClickEventBindingTriggerResolution | null;
};
