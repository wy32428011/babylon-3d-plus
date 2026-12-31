import { useId } from 'react';
import type {
  TelemetryCoordinateMode,
  TelemetryGeoFieldMapping,
} from '../model/telemetryBinding';
import { HelpTip } from '../ui/HelpTip';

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
  const idPrefix = useId();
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
      <div className="inspector-row">
        <span className="help-tip-label">
          <label htmlFor={`${idPrefix}-coord-mode`}>定位坐标系</label>
          <HelpTip label="室外定位坐标系说明" title="定位坐标系">
            <ul>
              <li>
                <strong>本地米制坐标</strong>：传统室内 MQTT <code>x/y/z</code>（米）驱动。
              </li>
              <li>
                <strong>WGS-84 / GCJ-02</strong>：按实时经纬度驱动室外车辆、无人机或人员，经场景 GIS 锚点自动换算为本地米制坐标；无需真实 Broker 也可在 GIS 面板点击「一键试跑 GPS 轨迹」验证。
              </li>
            </ul>
          </HelpTip>
        </span>
        <select
          id={`${idPrefix}-coord-mode`}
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
      </div>

      {isGeo ? (
        <>
          {!sceneGisEnabled ? (
            <p className="telemetry-runtime-error">
              当前场景尚未启用「地理与 GIS（实景融合）」锚点，请先在场景设置中启用 GIS 并设置地理锚点。
            </p>
          ) : null}

          <div className="inspector-row">
            <span className="help-tip-label">
              <label htmlFor={`${idPrefix}-lng-field`}>经度字段</label>
              <HelpTip label="GPS 经纬度与航向字段映射说明" title="自定义 MQTT 字段映射">
                <p>
                  留空即可自动兼容常见报文字段名（<code>lng/lon/longitude</code>、<code>lat/latitude</code>、
                  <code>alt/altitude</code>、<code>heading/course/yaw</code>、<code>speed/velocity</code>）；若设备 JSON 键名不同，在此填入实际字段名即可。
                </p>
              </HelpTip>
            </span>
            <input
              id={`${idPrefix}-lng-field`}
              type="text"
              disabled={disabled}
              placeholder="默认 lng / lon / longitude"
              value={geoFields?.longitude ?? ''}
              onChange={(event) => updateGeoField('longitude', event.target.value)}
            />
          </div>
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
          <div className="inspector-row">
            <span className="help-tip-label">
              <label htmlFor={`${idPrefix}-heading-field`}>航向字段</label>
              <HelpTip label="航向字段说明" title="航向角与自动车头推算">
                <p>
                  设备报文包含航向角（度）时按报文旋转车头；留空或报文缺该字段时，将根据相邻采样点位移自动推算平滑朝向（带防抖位移阈值）。车头偏 90°/180° 可调整上方「模型车头朝向轴」。
                </p>
              </HelpTip>
            </span>
            <input
              id={`${idPrefix}-heading-field`}
              type="text"
              disabled={disabled}
              placeholder="默认 heading / course / yaw（留空自动推算）"
              value={geoFields?.heading ?? ''}
              onChange={(event) => updateGeoField('heading', event.target.value)}
            />
          </div>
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

          <div className="help-tip-checkbox-row">
            <label className="mqtt-config-dialog-checkbox">
              <input
                type="checkbox"
                disabled={disabled}
                checked={geoTrackEnabled === true}
                onChange={(event) => onChange({ geoTrackEnabled: event.target.checked ? true : undefined })}
              />
              显示运行时轨迹尾迹
            </label>
            <HelpTip label="运行时轨迹尾迹说明" title="运行时轨迹尾迹">
              <p>实时绘制该室外设备经过路径的轻量 3D 轨迹线（不可拾取、有限点数自动淘汰），关闭后立即清理线条。</p>
            </HelpTip>
          </div>
          <div className="help-tip-checkbox-row">
            <label className="mqtt-config-dialog-checkbox">
              <input
                type="checkbox"
                disabled={disabled}
                checked={geoGeofenceAlarmEnabled === true}
                onChange={(event) => onChange({ geoGeofenceAlarmEnabled: event.target.checked ? true : undefined })}
              />
              启用电子围栏越界告警（GeoJSON 面 / 光墙围栏）
            </label>
            <HelpTip label="电子围栏越界告警说明" title="电子围栏越界告警">
              <p>
                自动汇总当前场景可见的 GeoJSON 闭合面图层与 <code>LightWallFence</code>{' '}
                光墙围栏作为安全边界；设备越出围栏（含首次上线即在围栏外）时，会在顶栏弹出告警胶囊并点亮设备红色呼吸高亮，同时向嵌入大屏上报越界事件。
              </p>
            </HelpTip>
          </div>
          <p className="muted">
            运行时实时通过场景 GIS 锚点将经纬度换算为本地米制坐标；缺少航向角时按相邻位移自动推算平滑车头朝向（带防抖位移阈值）。
          </p>
        </>
      ) : null}
    </div>
  );
}
