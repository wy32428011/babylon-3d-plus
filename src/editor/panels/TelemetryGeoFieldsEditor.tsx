import type {
  TelemetryCoordinateMode,
  TelemetryGeoFieldMapping,
} from '../model/telemetryBinding';

export type TelemetryGeoFieldsEditorProps = {
  coordinateMode: TelemetryCoordinateMode | undefined;
  geoFields: TelemetryGeoFieldMapping | undefined;
  geoTrackEnabled: boolean | undefined;
  geoGeofenceAlarmEnabled: boolean | undefined;
  sceneGisEnabled: boolean;
  disabled: boolean;
  onChange: (patch: {
    coordinateMode?: TelemetryCoordinateMode;
    geoFields?: TelemetryGeoFieldMapping;
    geoTrackEnabled?: boolean;
    geoGeofenceAlarmEnabled?: boolean;
  }) => void;
};

/** 室外 GPS / 北斗坐标模式、字段映射与电子围栏告警配置表单（供设备产生器与遥测绑定共用）。 */
export function TelemetryGeoFieldsEditor({
  coordinateMode,
  geoFields,
  geoTrackEnabled,
  geoGeofenceAlarmEnabled,
  sceneGisEnabled,
  disabled,
  onChange,
}: TelemetryGeoFieldsEditorProps) {
  const effectiveMode: TelemetryCoordinateMode = coordinateMode ?? 'local-meters';
  const isGeo = effectiveMode !== 'local-meters';

  function updateGeoField(key: keyof TelemetryGeoFieldMapping, raw: string): void {
    const trimmed = raw.trim();
    const next: TelemetryGeoFieldMapping = { ...(geoFields ?? {}) };
    if (trimmed) next[key] = trimmed;
    else delete next[key];
    onChange({ geoFields: Object.keys(next).length > 0 ? next : undefined });
  }

  return (
    <div className="telemetry-geo-fields-editor">
      <label className="inspector-row">
        <span>定位坐标系</span>
        <select
          aria-label="定位坐标系"
          disabled={disabled}
          value={effectiveMode}
          onChange={(event) => {
            const nextMode = event.target.value as TelemetryCoordinateMode;
            onChange({
              coordinateMode: nextMode === 'local-meters' ? undefined : nextMode,
              ...(nextMode === 'local-meters'
                ? { geoTrackEnabled: undefined, geoGeofenceAlarmEnabled: undefined }
                : {}),
            });
          }}
        >
          <option value="local-meters">本地米制坐标（默认）</option>
          <option value="geo-wgs84">室外 GPS / 北斗（WGS-84）</option>
          <option value="geo-gcj02">室外高德 / 火星坐标（GCJ-02）</option>
        </select>
      </label>

      {isGeo ? (
        <>
          {!sceneGisEnabled ? (
            <p className="telemetry-runtime-error">
              当前场景尚未启用「地理与 GIS（实景融合）」锚点，请先在场景设置中启用 GIS 并设置地理锚点。
            </p>
          ) : null}

          <label className="inspector-row">
            <span>经度字段</span>
            <input
              type="text"
              disabled={disabled}
              placeholder="默认 lng / lon / longitude"
              value={geoFields?.longitude ?? ''}
              onChange={(event) => updateGeoField('longitude', event.target.value)}
            />
          </label>
          <label className="inspector-row">
            <span>纬度字段</span>
            <input
              type="text"
              disabled={disabled}
              placeholder="默认 lat / latitude"
              value={geoFields?.latitude ?? ''}
              onChange={(event) => updateGeoField('latitude', event.target.value)}
            />
          </label>
          <label className="inspector-row">
            <span>海拔字段</span>
            <input
              type="text"
              disabled={disabled}
              placeholder="默认 alt / altitude（留空保高度）"
              value={geoFields?.altitude ?? ''}
              onChange={(event) => updateGeoField('altitude', event.target.value)}
            />
          </label>
          <label className="inspector-row">
            <span>航向字段</span>
            <input
              type="text"
              disabled={disabled}
              placeholder="默认 heading / course / yaw（留空自动推算）"
              value={geoFields?.heading ?? ''}
              onChange={(event) => updateGeoField('heading', event.target.value)}
            />
          </label>
          <label className="inspector-row">
            <span>速度字段</span>
            <input
              type="text"
              disabled={disabled}
              placeholder="默认 speed / velocity"
              value={geoFields?.speed ?? ''}
              onChange={(event) => updateGeoField('speed', event.target.value)}
            />
          </label>

          <label className="mqtt-config-dialog-checkbox">
            <input
              type="checkbox"
              disabled={disabled}
              checked={geoTrackEnabled === true}
              onChange={(event) => onChange({ geoTrackEnabled: event.target.checked ? true : undefined })}
            />
            显示运行时轨迹尾迹
          </label>
          <label className="mqtt-config-dialog-checkbox">
            <input
              type="checkbox"
              disabled={disabled}
              checked={geoGeofenceAlarmEnabled === true}
              onChange={(event) => onChange({ geoGeofenceAlarmEnabled: event.target.checked ? true : undefined })}
            />
            启用电子围栏越界告警（GeoJSON 面 / 光墙围栏）
          </label>
          <p className="muted">
            运行时实时通过场景 GIS 锚点将经纬度换算为本地米制坐标；缺少航向角时按相邻位移自动推算平滑车头朝向（带防抖位移阈值）。
          </p>
        </>
      ) : null}
    </div>
  );
}
