import type { DeviceTelemetrySnapshot } from '../../../mqtt/deviceTelemetry';
import type { ModelRuntimeEntry } from '../../SceneRuntime';

const writtenTelemetryMetadata = new WeakMap<ModelRuntimeEntry, {
  snapshot: DeviceTelemetrySnapshot;
  receivedAt: number;
  payload: unknown;
}>();

/** 写入通用设备 telemetry metadata，供脚本、调试面板和现场排查读取。 */
export function writeDeviceTelemetryMetadata(model: ModelRuntimeEntry, snapshot: DeviceTelemetrySnapshot): void {
  const cached = writtenTelemetryMetadata.get(model);
  if (
    cached
    && cached.snapshot === snapshot
    && cached.receivedAt === snapshot.receivedAt
    && model.root.metadata?.telemetry === cached.payload
    && model.contentRoot.metadata?.telemetry === cached.payload
  ) {
    return;
  }
  const telemetryMetadata = {
    deviceType: snapshot.deviceType,
    assetCode: snapshot.assetCode,
    payloadDeviceCode: snapshot.payloadDeviceCode,
    sourceTimestamp: snapshot.sourceTimestamp,
    receivedAt: snapshot.receivedAt,
    faulted: snapshot.faulted,
    message: snapshot.message,
    fields: { ...snapshot.fields },
  };

  model.root.metadata = {
    ...(model.root.metadata ?? {}),
    telemetry: telemetryMetadata,
  };
  model.contentRoot.metadata = {
    ...(model.contentRoot.metadata ?? {}),
    telemetry: telemetryMetadata,
  };
  writtenTelemetryMetadata.set(model, {
    snapshot,
    receivedAt: snapshot.receivedAt,
    payload: telemetryMetadata,
  });
}
