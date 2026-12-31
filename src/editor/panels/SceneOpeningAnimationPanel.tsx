import { useEffect, useId, useRef, useState } from 'react';
import {
  GIS_FLY_IN_MAX_ALTITUDE_METERS,
  GIS_FLY_IN_MAX_DURATION_SECONDS,
  GIS_FLY_IN_MIN_ALTITUDE_METERS,
  GIS_FLY_IN_MIN_DURATION_SECONDS,
  SCENE_OPENING_MAX_DESTINATIONS,
  createDefaultSceneOpeningGisFlyIn,
  normalizeSceneOpeningGisFlyIn,
  resolveGisFlyInTarget,
  type SceneOpeningGisFlyInFlight,
  type SceneOpeningGisFlyInSettings,
} from '../model/sceneOpeningAnimation';
import { OpeningPackagePanel } from '../opening/OpeningPackagePanel';
import { useEditorStore } from '../store/editorStore';
import { CollapsibleFieldset } from '../ui/CollapsibleFieldset';
import { HelpTip } from '../ui/HelpTip';

function GisFlyInOpeningEditor({ disabled }: { disabled: boolean }) {
  const idPrefix = useId();
  const stored = useEditorStore((state) => state.scene.sceneSettings.openingAnimation);
  const gisConfig = useEditorStore((state) => state.scene.sceneSettings.gis);
  const update = useEditorStore((state) => state.updateSceneOpeningAnimation);

  const isActiveTemplate = stored?.template === 'gis-fly-in';
  const gisFlyIn = normalizeSceneOpeningGisFlyIn(
    isActiveTemplate ? (stored.gisFlyIn ?? stored) : createDefaultSceneOpeningGisFlyIn(gisConfig?.anchor),
  );
  const resolvedTarget = resolveGisFlyInTarget(gisFlyIn, gisConfig?.anchor ?? null);
  const [newFlightName, setNewFlightName] = useState('');
  const [newFlightLng, setNewFlightLng] = useState('116.4074');
  const [newFlightLat, setNewFlightLat] = useState('39.9042');

  function commitGisFlyIn(
    patch: Partial<SceneOpeningGisFlyInSettings>,
    enabledOverride?: boolean,
  ): void {
    if (disabled) return;
    const nextFlyIn = normalizeSceneOpeningGisFlyIn({ ...gisFlyIn, ...patch });
    update({
      template: 'gis-fly-in',
      enabled: enabledOverride !== undefined ? enabledOverride : (isActiveTemplate && stored?.enabled === true),
      allowSkip: nextFlyIn.allowSkip,
      motionPreference: nextFlyIn.motionPreference,
      gisFlyIn: nextFlyIn,
    });
  }

  function handleAddFlight(): void {
    if (disabled || gisFlyIn.flights.length >= SCENE_OPENING_MAX_DESTINATIONS) return;
    const name = newFlightName.trim();
    const lng = Number(newFlightLng);
    const lat = Number(newFlightLat);
    if (!name || !Number.isFinite(lng) || !Number.isFinite(lat)) return;
    if (lng < -180 || lng > 180 || lat < -85.05112878 || lat > 85.05112878) return;
    const nextFlight: SceneOpeningGisFlyInFlight = { name, longitude: lng, latitude: lat };
    commitGisFlyIn({ flights: [...gisFlyIn.flights, nextFlight] });
    setNewFlightName('');
  }

  function handleRemoveFlight(index: number): void {
    commitGisFlyIn({ flights: gisFlyIn.flights.filter((_, idx) => idx !== index) });
  }

  return (
    <div className="gis-fly-in-opening-editor">
      <p className="muted">
        基于真实经纬度与 Web Mercator 投影执行“高空全景 + 发光飞线 → 平滑俯冲下钻项目锚点 → 柔和淡出衔接 3D 视角”；离线无瓦片时自动回退科技经纬网与国界/省界轮廓。
      </p>

      <div className="inspector-row">
        <span className="help-tip-label">
          <label htmlFor={`${idPrefix}-flyin-enabled`}>启用地理飞行开场</label>
          <HelpTip label="动态地理飞行开场说明" title="动态地理飞行下钻（gis-fly-in）">
            <p>
              进入发布后的数字孪生场景时，先从高空展示全球/区域飞线，再平滑俯冲到工厂锚点并柔和淡出衔接 3D
              主视角；无需外部开场包，纯离线无瓦片时会自动回退内置经纬网与国界/省界轮廓，绝不白屏。
            </p>
          </HelpTip>
        </span>
        <input
          id={`${idPrefix}-flyin-enabled`}
          aria-label="启用地理飞行开场"
          type="checkbox"
          disabled={disabled}
          checked={isActiveTemplate && stored?.enabled === true}
          onChange={(event) => commitGisFlyIn({}, event.target.checked)}
        />
      </div>

      <label className="inspector-row">
        <span>主标题</span>
        <input
          type="text"
          disabled={disabled}
          maxLength={120}
          value={gisFlyIn.title}
          onChange={(event) => commitGisFlyIn({ title: event.target.value })}
        />
      </label>

      <label className="inspector-row">
        <span>副标题</span>
        <input
          type="text"
          disabled={disabled}
          maxLength={200}
          value={gisFlyIn.subtitle}
          onChange={(event) => commitGisFlyIn({ subtitle: event.target.value })}
        />
      </label>

      <label className="number-row">
        <span>开场时长 (秒)</span>
        <input
          type="number"
          disabled={disabled}
          min={GIS_FLY_IN_MIN_DURATION_SECONDS}
          max={GIS_FLY_IN_MAX_DURATION_SECONDS}
          step={0.5}
          value={gisFlyIn.durationSeconds}
          onChange={(event) => commitGisFlyIn({ durationSeconds: Number(event.target.value) })}
        />
      </label>

      <label className="number-row">
        <span>起始高度 (米)</span>
        <input
          type="number"
          disabled={disabled}
          min={GIS_FLY_IN_MIN_ALTITUDE_METERS}
          max={GIS_FLY_IN_MAX_ALTITUDE_METERS}
          step={10000}
          value={gisFlyIn.startAltitudeMeters}
          onChange={(event) => commitGisFlyIn({ startAltitudeMeters: Number(event.target.value) })}
        />
      </label>

      <label className="inspector-row">
        <span>坐标系</span>
        <select
          aria-label="地理飞行开场坐标系"
          disabled={disabled}
          value={gisFlyIn.crs}
          onChange={(event) => commitGisFlyIn({ crs: event.target.value as 'WGS84' | 'GCJ02' })}
        >
          <option value="WGS84">WGS-84</option>
          <option value="GCJ02">GCJ-02</option>
        </select>
      </label>

      <div className="number-row">
        <span className="help-tip-label">
          <label htmlFor={`${idPrefix}-flyin-lng`}>目标经度 (留空复用锚点)</label>
          <HelpTip label="飞行落点复用说明" title="自动复用场景 GIS 锚点">
            <p>
              目标经度、纬度留空时，会自动沿用下方「地理与 GIS（实景融合）」中配置的地理锚点；如希望飞向独立指定位置，直接填写目标经纬度即可覆盖。
            </p>
          </HelpTip>
        </span>
        <input
          id={`${idPrefix}-flyin-lng`}
          type="number"
          disabled={disabled}
          min={-180}
          max={180}
          step={0.0001}
          placeholder={`当前复用 ${resolvedTarget.longitude.toFixed(4)}`}
          value={gisFlyIn.targetLongitude ?? ''}
          onChange={(event) => {
            const raw = event.target.value.trim();
            commitGisFlyIn({ targetLongitude: raw === '' ? undefined : Number(raw) });
          }}
        />
      </div>

      <label className="number-row">
        <span>目标纬度 (留空复用锚点)</span>
        <input
          type="number"
          disabled={disabled}
          min={-85.05}
          max={85.05}
          step={0.0001}
          placeholder={`当前复用 ${resolvedTarget.latitude.toFixed(4)}`}
          value={gisFlyIn.targetLatitude ?? ''}
          onChange={(event) => {
            const raw = event.target.value.trim();
            commitGisFlyIn({ targetLatitude: raw === '' ? undefined : Number(raw) });
          }}
        />
      </label>

      <p className="muted">
        当前生效落点：{resolvedTarget.longitude.toFixed(4)}°, {resolvedTarget.latitude.toFixed(4)}°（{resolvedTarget.crs}
        {resolvedTarget.fromSceneAnchor ? '，自动复用场景 GIS 锚点' : ''}）
      </p>

      <label className="inspector-row">
        <span>允许跳过开场</span>
        <input
          type="checkbox"
          disabled={disabled}
          checked={gisFlyIn.allowSkip}
          onChange={(event) => commitGisFlyIn({ allowSkip: event.target.checked })}
        />
      </label>

      <label className="inspector-row">
        <span>动效偏好</span>
        <select
          aria-label="地理飞行开场动效偏好"
          disabled={disabled}
          value={gisFlyIn.motionPreference}
          onChange={(event) => commitGisFlyIn({ motionPreference: event.target.value as 'normal' | 'reduced' | 'system' })}
        >
          <option value="normal">完整飞行下钻</option>
          <option value="reduced">减少动态（快速淡入）</option>
          <option value="system">跟随系统偏好</option>
        </select>
      </label>

      <label className="inspector-row">
        <span>显示发光弧形飞线</span>
        <input
          type="checkbox"
          disabled={disabled}
          checked={gisFlyIn.showFlights}
          onChange={(event) => commitGisFlyIn({ showFlights: event.target.checked })}
        />
      </label>

      {gisFlyIn.showFlights ? (
        <details>
          <summary>飞线起点列表（{gisFlyIn.flights.length}）</summary>
          {gisFlyIn.flights.map((flight, index) => (
            <div key={`${flight.name}-${index}`} className="inspector-row" style={{ gap: 6 }}>
              <span>{flight.name} ({flight.longitude.toFixed(2)}, {flight.latitude.toFixed(2)})</span>
              <button type="button" disabled={disabled} onClick={() => handleRemoveFlight(index)}>删除</button>
            </div>
          ))}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginTop: 6 }}>
            <input
              type="text"
              disabled={disabled}
              placeholder="起点名称（如：杭州）"
              value={newFlightName}
              onChange={(event) => setNewFlightName(event.target.value)}
            />
            <div style={{ display: 'flex', gap: 4 }}>
              <input
                type="number"
                disabled={disabled}
                step={0.01}
                placeholder="经度"
                value={newFlightLng}
                onChange={(event) => setNewFlightLng(event.target.value)}
              />
              <input
                type="number"
                disabled={disabled}
                step={0.01}
                placeholder="纬度"
                value={newFlightLat}
                onChange={(event) => setNewFlightLat(event.target.value)}
              />
              <button type="button" disabled={disabled} onClick={handleAddFlight}>添加</button>
            </div>
          </div>
        </details>
      ) : null}

      <div className="scene-settings-button-row" style={{ marginTop: 8 }}>
        <button
          type="button"
          disabled={disabled}
          onClick={() => {
            if (!isActiveTemplate) commitGisFlyIn({}, true);
            useEditorStore.getState().requestOpeningAnimationPreview('play');
          }}
        >
          预览地理飞行开场
        </button>
        <button
          type="button"
          onClick={() => useEditorStore.getState().requestOpeningAnimationPreview('stop')}
        >
          停止开场预览
        </button>
        {isActiveTemplate ? (
          <button
            type="button"
            disabled={disabled}
            onClick={() => update(null)}
          >
            清除开场配置
          </button>
        ) : null}
      </div>
    </div>
  );
}

/** 支持开场包资源（package）与内建动态地理飞行下钻（gis-fly-in）双模式切换；未配置时不物化默认参数。 */
export function SceneOpeningAnimationPanel({ readOnly = false }: { readOnly?: boolean }) {
  const sceneSessionId = useEditorStore((state) => state.sceneSessionId);
  const runtimeMode = useEditorStore((state) => state.runtimeMode);
  const storedTemplate = useEditorStore((state) => state.scene.sceneSettings.openingAnimation?.template);
  const [selectedMode, setSelectedMode] = useState<'package' | 'gis-fly-in'>(
    () => (storedTemplate === 'gis-fly-in' ? 'gis-fly-in' : 'package'),
  );
  const lastSyncedRef = useRef<{ sessionId: string; template: typeof storedTemplate }>({
    sessionId: sceneSessionId,
    template: storedTemplate,
  });

  useEffect(() => {
    if (
      lastSyncedRef.current.sessionId !== sceneSessionId
      || lastSyncedRef.current.template !== storedTemplate
    ) {
      lastSyncedRef.current = { sessionId: sceneSessionId, template: storedTemplate };
      setSelectedMode(storedTemplate === 'gis-fly-in' ? 'gis-fly-in' : 'package');
    }
  }, [sceneSessionId, storedTemplate]);

  const activeMode = selectedMode;
  const disabled = readOnly || runtimeMode === 'preview';

  return (
    <CollapsibleFieldset title="开场动画" className="scene-opening-animation-panel">
      <label className="inspector-row">
        <span>开场模式</span>
        <select
          aria-label="开场动画模式"
          disabled={disabled}
          value={activeMode}
          onChange={(event) => {
            const next = event.target.value as 'package' | 'gis-fly-in';
            setSelectedMode(next);
          }}
        >
          <option value="package">工程开场包（package）</option>
          <option value="gis-fly-in">动态地理飞行下钻（gis-fly-in）</option>
        </select>
      </label>

      {activeMode === 'gis-fly-in' ? (
        <GisFlyInOpeningEditor disabled={disabled} />
      ) : (
        <OpeningPackagePanel disabled={disabled} sceneSessionId={sceneSessionId} />
      )}
    </CollapsibleFieldset>
  );
}
