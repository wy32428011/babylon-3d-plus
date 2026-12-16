import type { SceneDocument } from './SceneDocument';
import type { PaintingLineDriveMode } from './paintingLineGenerator';
import {
  deviceTelemetryStore,
  type DeviceTelemetrySnapshot,
  type DeviceTelemetryStore,
} from '../../runtime/mqtt/deviceTelemetry';

export type PaintingLineMapGenerator = {
  id: string;
  name: string;
  mode: PaintingLineDriveMode;
};

export function findPaintingLineMapGenerators(
  scene: SceneDocument,
  mapEntityId: string,
): PaintingLineMapGenerator[] {
  return scene.entityIds.flatMap(entityId => {
    const entity = scene.entities[entityId];
    const component = entity?.components.paintingLineGenerator;
    return component?.route.kind === 'model' && component.route.mapEntityId === mapEntityId
      ? [{ id: entityId, name: entity.name || entityId, mode: component.drive.mode }]
      : [];
  });
}

export function getLatestPaintingLineStopperSnapshot(
  assetCode: string,
  store: DeviceTelemetryStore = deviceTelemetryStore,
): DeviceTelemetrySnapshot | null {
  let latest: DeviceTelemetrySnapshot | null = null;
  for (const snapshot of store.getSnapshotsByDeviceType('stopper_tz')) {
    if (snapshot.assetCode !== assetCode) continue;
    if (!latest || snapshot.receivedAt >= latest.receivedAt) latest = snapshot;
  }
  return latest;
}
