import type { GisVectorPickedFeature } from '../../runtime/babylon/gis/GisVectorLayerRuntime';

export type GisVectorFeatureCardProps = {
  readonly feature: GisVectorPickedFeature | null;
  readonly onClose: () => void;
};

const FEATURE_KIND_LABEL: Record<GisVectorPickedFeature['featureKind'], string> = {
  point: '点要素',
  line: '线要素',
  polygon: '面要素',
};

function formatPropertyValue(value: unknown): string {
  if (value === null || value === undefined) return '—';
  if (typeof value === 'string') return value.length > 160 ? `${value.slice(0, 159)}…` : value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  try {
    const json = JSON.stringify(value);
    return json.length > 160 ? `${json.slice(0, 159)}…` : json;
  } catch {
    return String(value);
  }
}

/** 可拾取 GeoJSON 矢量图层只读 properties 属性浮卡（编辑器与 Viewer 共用，按需加载）。 */
export function GisVectorFeatureCard({ feature, onClose }: GisVectorFeatureCardProps) {
  if (!feature) return null;
  const entries = Object.entries(feature.properties).slice(0, 32);

  return (
    <aside
      aria-label="GIS 矢量要素属性"
      data-gis-vector-feature-card={feature.layerId}
      onPointerDown={(event) => event.stopPropagation()}
      style={{
        position: 'absolute',
        right: 16,
        bottom: 16,
        zIndex: 9,
        width: 280,
        maxWidth: 'calc(100% - 32px)',
        maxHeight: 280,
        overflowY: 'auto',
        padding: '10px 12px',
        borderRadius: 10,
        background: 'rgba(10, 19, 34, 0.94)',
        border: '1px solid rgba(56, 189, 248, 0.6)',
        boxShadow: '0 10px 28px rgba(0, 0, 0, 0.45)',
        backdropFilter: 'blur(8px)',
        color: '#e2e8f0',
        fontSize: 12,
        pointerEvents: 'auto',
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 6 }}>
        <strong style={{ color: '#38bdf8' }}>
          {feature.layerName} · {FEATURE_KIND_LABEL[feature.featureKind]}
        </strong>
        <button
          onClick={onClose}
          style={{
            border: '1px solid rgba(148, 163, 184, 0.35)',
            background: 'rgba(30, 41, 59, 0.85)',
            color: '#e2e8f0',
            borderRadius: 5,
            padding: '1px 7px',
            fontSize: 11,
            cursor: 'pointer',
          }}
          type="button"
        >
          关闭
        </button>
      </div>
      {entries.length === 0 ? (
        <p style={{ margin: 0, color: '#94a3b8' }}>该要素未包含可展示的 properties 属性。</p>
      ) : (
        <dl style={{ margin: 0, display: 'grid', gridTemplateColumns: 'auto 1fr', gap: '4px 10px' }}>
          {entries.map(([key, value]) => (
            <div key={key} style={{ display: 'contents' }}>
              <dt style={{ color: '#94a3b8', wordBreak: 'break-word' }}>{key}</dt>
              <dd style={{ margin: 0, color: '#f1f5f9', wordBreak: 'break-word' }}>{formatPropertyValue(value)}</dd>
            </div>
          ))}
        </dl>
      )}
    </aside>
  );
}

export default GisVectorFeatureCard;
