import type { SceneDocument } from '../../../../editor/model/SceneDocument';
import {
  createClickEventTriggerResolution,
  type ClickEventBindingTriggerResolution,
  type GeneratedUnitClickHit,
} from '../../../../editor/model/clickEventBinding';
import { stopperClickAdapter } from './paintingLineStopperClickRegistry';

function read(metadata: Record<string, unknown>): GeneratedUnitClickHit | null {
  const bindingEntityId = typeof metadata.generatorEntityId === 'string' ? metadata.generatorEntityId : '';
  const stopperId = typeof metadata.paintingLineStopperId === 'string' ? metadata.paintingLineStopperId.trim() : '';
  const mapEntityId = typeof metadata.paintingLineMapEntityId === 'string' ? metadata.paintingLineMapEntityId.trim() : '';
  if (!bindingEntityId || !stopperId || !mapEntityId) return null;
  return {
    bindingEntityId,
    assetCode: stopperId,
    highlightEntityId: typeof metadata.generatedUnitEntityId === 'string' ? metadata.generatedUnitEntityId : '',
    unitKind: 'painting-line-stopper',
    mapEntityId,
    stopperId,
  };
}

function resolve(scene: SceneDocument, hit: GeneratedUnitClickHit): ClickEventBindingTriggerResolution | null {
  const component = scene.entities[hit.bindingEntityId]?.components.clickEventBinding;
  const event = component?.events.find(candidate => candidate.eventType === 'click'
    && candidate.target === 'painting-line-stopper');
  if (!event) return null;
  return {
    ...createClickEventTriggerResolution(event, hit.highlightEntityId, hit.assetCode.trim() || undefined),
    generatedUnit: {
      kind: 'painting-line-stopper',
      assetCode: hit.assetCode.trim(),
      spawnerEntityId: hit.bindingEntityId,
      ...(hit.mapEntityId ? { mapEntityId: hit.mapEntityId } : {}),
      ...(hit.stopperId ? { stopperId: hit.stopperId } : {}),
    },
  };
}

Object.assign(stopperClickAdapter, { r: read, s: resolve });
