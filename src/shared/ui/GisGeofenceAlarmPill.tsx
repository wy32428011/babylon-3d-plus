import { useState, useSyncExternalStore } from 'react';
import {
  gisGeofenceAlarmStore,
  type GeofenceAlarmStatusSnapshot,
} from '../../runtime/babylon/gis/gisGeofenceEvaluator';

export type GisGeofenceAlarmPillProps = {
  readonly onFocusDevice: (deviceKey: string, snapshot: GeofenceAlarmStatusSnapshot) => void;
};

let cachedSnapshots: readonly GeofenceAlarmStatusSnapshot[] = Object.freeze([]);
let cachedVersion = -1;
let storeVersion = 0;

const subscribeStore = (listener: () => void): (() => void) =>
  gisGeofenceAlarmStore.subscribe(() => {
    storeVersion += 1;
    listener();
  });

function getBreachedSnapshots(): readonly GeofenceAlarmStatusSnapshot[] {
  if (cachedVersion === storeVersion) return cachedSnapshots;
  cachedVersion = storeVersion;
  cachedSnapshots = Object.freeze(
    gisGeofenceAlarmStore.getAllSnapshots().filter((item) => item.breached),
  );
  return cachedSnapshots;
}

const EMPTY_SNAPSHOTS: readonly GeofenceAlarmStatusSnapshot[] = Object.freeze([]);

/**
 * 视口顶栏轻量「电子围栏告警胶囊」（编辑器运行预览与发布 Web Viewer 共用，按需 React.lazy 加载）。
 * 仅在存在越界设备时渲染，点击聚焦越界设备；多台越界时支持展开逐台跳转。
 */
export function GisGeofenceAlarmPill({ onFocusDevice }: GisGeofenceAlarmPillProps) {
  const breached = useSyncExternalStore(
    subscribeStore,
    getBreachedSnapshots,
    () => EMPTY_SNAPSHOTS,
  );
  const [expanded, setExpanded] = useState(false);

  if (breached.length === 0) return null;

  const primary = breached[0];

  return (
    <div
      style={{
        position: 'absolute',
        top: 12,
        left: 16,
        zIndex: 8,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'flex-start',
        gap: 6,
        pointerEvents: 'none',
      }}
    >
      <div
        aria-live="assertive"
        data-gis-geofence-alarm-pill="true"
        onPointerDown={(event) => event.stopPropagation()}
        role="alert"
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          padding: '6px 12px',
          borderRadius: 999,
          background: 'rgba(127, 29, 29, 0.92)',
          border: '1px solid rgba(248, 113, 113, 0.85)',
          boxShadow: '0 6px 20px rgba(127, 29, 29, 0.5)',
          backdropFilter: 'blur(6px)',
          color: '#fef2f2',
          fontSize: 12,
          pointerEvents: 'auto',
        }}
      >
        <span
          style={{
            width: 8,
            height: 8,
            borderRadius: '50%',
            background: '#fca5a5',
            boxShadow: '0 0 10px #ef4444',
            flexShrink: 0,
          }}
        />
        <strong style={{ whiteSpace: 'nowrap' }}>
          电子围栏越界 ({breached.length})
        </strong>
        <button
          onClick={() => onFocusDevice(primary.deviceKey, primary)}
          style={{
            border: '1px solid rgba(254, 202, 202, 0.55)',
            background: 'rgba(220, 38, 38, 0.6)',
            color: '#ffffff',
            borderRadius: 999,
            padding: '2px 9px',
            fontSize: 11.5,
            cursor: 'pointer',
            fontWeight: 600,
          }}
          title="点击聚焦到越界设备"
          type="button"
        >
          聚焦 {primary.assetCode}
        </button>
        {breached.length > 1 ? (
          <button
            onClick={() => setExpanded((prev) => !prev)}
            style={{
              border: '1px solid rgba(254, 202, 202, 0.4)',
              background: 'rgba(69, 10, 10, 0.65)',
              color: '#fee2e2',
              borderRadius: 999,
              padding: '2px 8px',
              fontSize: 11,
              cursor: 'pointer',
            }}
            type="button"
          >
            {expanded ? '收起' : '全部'}
          </button>
        ) : null}
      </div>

      {expanded && breached.length > 1 ? (
        <div
          onPointerDown={(event) => event.stopPropagation()}
          style={{
            minWidth: 220,
            maxWidth: 320,
            maxHeight: 200,
            overflowY: 'auto',
            display: 'flex',
            flexDirection: 'column',
            gap: 4,
            padding: 8,
            borderRadius: 10,
            background: 'rgba(24, 10, 14, 0.92)',
            border: '1px solid rgba(248, 113, 113, 0.5)',
            color: '#fee2e2',
            fontSize: 11.5,
            pointerEvents: 'auto',
          }}
        >
          {breached.map((item) => (
            <div
              key={item.deviceKey}
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: 8,
                padding: '3px 6px',
                borderRadius: 6,
                background: 'rgba(127, 29, 29, 0.35)',
              }}
            >
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {item.assetCode}
                {item.lastEvent?.fenceName ? ` · ${item.lastEvent.fenceName}` : ''}
              </span>
              <button
                onClick={() => onFocusDevice(item.deviceKey, item)}
                style={{
                  border: '1px solid rgba(254, 202, 202, 0.45)',
                  background: 'rgba(220, 38, 38, 0.55)',
                  color: '#ffffff',
                  borderRadius: 4,
                  padding: '1px 7px',
                  fontSize: 11,
                  cursor: 'pointer',
                  flexShrink: 0,
                }}
                type="button"
              >
                聚焦
              </button>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

export default GisGeofenceAlarmPill;
