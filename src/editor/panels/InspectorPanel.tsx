import { transformPreviewStore } from '../store/transformPreviewStore';
import { Suspense, lazy, useEffect, useMemo, useState, useSyncExternalStore, type KeyboardEvent } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { CompositionInspector } from '../composition/CompositionControls';
import { AlarmManagerInspector } from './AlarmManagerInspector';
import { ChartMarkerInspector } from './ChartMarkerInspector';
const DeviceFloatingBoardInspector = lazy(async () => {
  const mod = await import('./DeviceFloatingBoardInspector');
  return { default: mod.DeviceFloatingBoardInspector };
});
import { getBuiltInMeshMeterDescription } from '../model/builtInMeshGeometry';
import type { DataPlatformScreenRenderMode, LightKind, MeshKind } from '../model/components';
import type { Vector3Data } from '../model/math';
import { getLightEditorCapabilities, getLightTransformFieldLabel } from '../model/lightEditor';
import { DEFAULT_SPOT_ANGLE, DEFAULT_SPOT_EXPONENT, DEFAULT_AREA_LIGHT_SIZE, LIGHT_KINDS, LIGHT_LABELS, LIGHT_DESCRIPTIONS, WARM_WORK_LIGHT_SETTINGS } from '../model/lightSettings';
import { formatCadReferenceUnitSummary } from '../cad/cadUnits';
import { SCENE_LENGTH_UNIT_SYMBOL, formatModelLengthUnit } from '../model/sceneUnits';
import {
  SCENE_SKYBOX_RESOLUTIONS,
  type SceneSkyboxResolution,
} from '../model/SceneDocument';
import { isSpecializedTelemetryDeviceType, resolveModelTelemetryDataDrivenConfig } from '../model/telemetryBinding';
import { useEditorStore } from '../store/editorStore';
import { createInspectorPanelSelector } from './inspectorPanelSelectors';
import { ModelGeneratorInspector } from './ModelGeneratorInspector';
import { DeviceSpawnerInspector } from './DeviceSpawnerInspector';
import { AgvSpawnerInspector } from './AgvSpawnerInspector';
import { ClickEventBindingInspector } from './ClickEventBindingInspector';
import { createGeneratorClickEventBindingComponent } from '../model/clickEventBinding';
import { LocatorInspector } from './LocatorInspector';
import { PoiEffectInspector } from './PoiEffectInspector';
const PaintingLineGeneratorInspector = lazy(() => import('./PaintingLineGeneratorInspector')
  .then(module => ({ default: module.PaintingLineGeneratorInspector })));
import { ModelParametersInspector } from './ModelParametersInspector';
import { InspectionBindingInspector } from './InspectionBindingInspector';
import {
  TelemetryBindingInspector,
  CargoGeneratorInspector,
  GenericGeoTelemetryInspector,
} from './TelemetryBindingInspector';
import { SceneSettingsPanel } from './SceneSettingsPanel';
import { LightingBakeInspector } from './LightingBakeInspector';
import { AutoPatrolInspector } from './AutoPatrolInspector';
import { ManualRoamAvatarInspector } from './ManualRoamAvatarInspector';
import { SpawnedDeviceInspector } from './SpawnedDeviceInspector';
import { spawnedDeviceInspectorStore } from '../../runtime/mqtt/spawnedDeviceInspectorStore';

const PaintingLineMapInspector = lazy(() => import('./PaintingLineMapInspector')
  .then(module => ({ default: module.PaintingLineMapInspector })));

type TransformField = 'position' | 'rotation' | 'scale';
const axes: Array<keyof Vector3Data> = ['x', 'y', 'z'];
const fields: TransformField[] = ['position', 'rotation', 'scale'];
const RADIANS_TO_DEGREES = 180 / Math.PI;
const DEGREES_TO_RADIANS = Math.PI / 180;

/** 根据实体类型生成单位明确且符合灯光实际语义的 Inspector 标题。 */
function getTransformLegend(field: TransformField, meshKind?: MeshKind, lightKind?: LightKind): string {
  const label = lightKind ? getLightTransformFieldLabel(lightKind, field) : field;
  if (label === 'direction') return label;
  if (field === 'position') return `${label} (${SCENE_LENGTH_UNIT_SYMBOL})`;
  if (field === 'rotation') return `${label} (deg)`;
  if (field === 'scale' && meshKind === 'cube') return `size (${SCENE_LENGTH_UNIT_SYMBOL})`;

  return label;
}

/** 将 Babylon 内部弧度转换为 Inspector 面向用户的角度。 */
function radiansToDegrees(value: number): number {
  return value * RADIANS_TO_DEGREES;
}

/** 将 Inspector 输入的角度转换回 Babylon Transform 使用的弧度。 */
function degreesToRadians(value: number): number {
  return value * DEGREES_TO_RADIANS;
}

/** 限制角度显示的小数噪声，避免 Gizmo 回写后 Inspector 出现很长的小数。 */
function formatRotationDegrees(value: number): number {
  if (!Number.isFinite(value)) return 0;

  return Number(value.toFixed(3));
}

const MODEL_MEASUREMENT_FORMATTER = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 6 });

/** 格式化 Inspector 中的模型实际米制尺寸，保留最多 6 位小数。 */
function formatModelMeasurementMeters(value: number): string {
  return MODEL_MEASUREMENT_FORMATTER.format(Number.isFinite(value) ? Math.max(0, value) : 0);
}

type GroupSpatialAxisInputProps = {
  ariaLabel: string;
  disabled: boolean;
  step: string;
  value: number;
  onCommit?: (value: number) => void;
};

/** 群组 Transform 输入在 blur/Enter 时提交，避免受控值在运行时事务完成前回弹。 */
function GroupSpatialAxisInput(props: GroupSpatialAxisInputProps) {
  const [draft, setDraft] = useState(String(props.value));

  useEffect(() => {
    setDraft(String(props.value));
  }, [props.value]);

  function commit(): void {
    if (draft.trim() === '') {
      setDraft(String(props.value));
      return;
    }
    const value = Number(draft);
    if (!Number.isFinite(value)) {
      setDraft(String(props.value));
      return;
    }
    props.onCommit?.(value);
  }

  return (
    <input
      aria-label={props.ariaLabel}
      disabled={props.disabled}
      step={props.step}
      type="number"
      value={draft}
      onBlur={commit}
      onChange={(event) => setDraft(event.target.value)}
      onKeyDown={(event) => {
        if (event.key === 'Enter') event.currentTarget.blur();
        if (event.key === 'Escape') {
          event.preventDefault();
          setDraft(String(props.value));
        }
      }}
    />
  );
}

/** 根据 Transform 字段返回 Inspector 输入框显示值，rotation 单独从弧度转为角度。 */
function getTransformInputValue(field: TransformField, value: number): number {
  return field === 'rotation' ? formatRotationDegrees(radiansToDegrees(value)) : value;
}

/** 根据 Transform 字段返回合适步长，rotation 使用角度步长。 */
function getTransformInputStep(field: TransformField): string {
  return field === 'rotation' ? '1' : '0.1';
}

type InspectorPanelProps = {
  readOnly?: boolean;
  modelParametersFloatingOpen?: boolean;
  onOpenModelParametersFloating?: () => void;
  onFocusModelParametersFloating?: () => void;
  onCloseModelParametersFloating?: () => void;
};

function selectInspectorActions(state: ReturnType<typeof useEditorStore.getState>) {
  return {
    requestSelectedGroupTransform: state.requestSelectedGroupTransform,
    renameSelectedEntity: state.renameSelectedEntity,
    updateSelectedTransform: state.updateSelectedTransform,
    updateSelectedMaterialColor: state.updateSelectedMaterialColor,
    updateSelectedDataPlatformScreen: state.updateSelectedDataPlatformScreen,
    updateSelectedSkybox: state.updateSelectedSkybox,
    openLightingManager: state.openLightingManager,
    updateSelectedCadReference: state.updateSelectedCadReference,
    updateSelectedLight: state.updateSelectedLight,
    updateSelectedModelAssetCode: state.updateSelectedModelAssetCode,
    updateSelectedTelemetryBinding: state.updateSelectedTelemetryBinding,
    restoreSelectedTelemetryBindingDefault: state.restoreSelectedTelemetryBindingDefault,
    requestRevealHierarchyEntity: state.requestRevealHierarchyEntity,
    selectedPaintingLineDeviceId: state.selectedPaintingLineDeviceId,
    selectPaintingLineDevice: state.selectPaintingLineDevice,
  };
}

export function InspectorPanel(props: InspectorPanelProps) {
  const inspectorSelector = useMemo(() => createInspectorPanelSelector(), []);
  const {
    sceneSessionId,
    selectedSpawnedDeviceId,
    selectedEntity,
    isSelectedEntityLocked,
    groupSelection,
    groupContainsManualRoamSpawn,
    groupSpatialInfo,
    modelMeasurement,
    skyboxEnvironmentIntensity,
    devicePartHostName,
    devicePartDeclaration,
    builtInSlotEntities,
    layerChangePlatformEntity,
  } = useEditorStore(inspectorSelector);
  const selectedEntityId = selectedEntity?.id ?? null;
  const previewTransform = useSyncExternalStore(
    transformPreviewStore.subscribe,
    () => {
      const preview = transformPreviewStore.getSnapshot();
      return preview && preview.sceneSessionId === sceneSessionId && preview.entityId === selectedEntityId
        ? preview.transform
        : null;
    },
    () => null,
  );
  const selectedSpawnedDevice = useSyncExternalStore(
    spawnedDeviceInspectorStore.subscribe,
    () => spawnedDeviceInspectorStore.getSnapshot(selectedSpawnedDeviceId),
    () => null,
  );
  const {
    requestSelectedGroupTransform,
    renameSelectedEntity,
    updateSelectedTransform,
    updateSelectedMaterialColor,
    updateSelectedDataPlatformScreen,
    updateSelectedSkybox,
    openLightingManager,
    updateSelectedCadReference,
    updateSelectedLight,
    updateSelectedModelAssetCode,
    updateSelectedTelemetryBinding,
    restoreSelectedTelemetryBindingDefault,
    requestRevealHierarchyEntity,
    selectedPaintingLineDeviceId,
    selectPaintingLineDevice,
  } = useEditorStore(useShallow(selectInspectorActions));
  const [nameDraft, setNameDraft] = useState('');

  useEffect(() => {
    setNameDraft(selectedEntity?.name ?? '');
  }, [selectedEntity?.id, selectedEntity?.name]);

  function handleNameBlur() {
    renameSelectedEntity(nameDraft);
  }

  function handleNameKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key !== 'Enter') return;

    event.currentTarget.blur();
  }

  function handleGroupTransformCommit(
    field: 'position' | 'rotation',
    axis: keyof Vector3Data,
    value: number,
  ): void {
    requestSelectedGroupTransform(field, axis, field === 'rotation' ? degreesToRadians(value) : value);
  }

  function handleTransformChange(field: TransformField, axis: keyof Vector3Data, rawValue: string) {
    if (rawValue === '') return;

    const nextValue = Number(rawValue);
    if (!Number.isFinite(nextValue)) return;

    updateSelectedTransform(field, axis, field === 'rotation' ? degreesToRadians(nextValue) : nextValue);
  }

  function handleLightIntensityChange(rawValue: string) {
    if (rawValue === '') return;

    const intensity = Number(rawValue);
    if (!Number.isFinite(intensity)) return;

    updateSelectedLight({ intensity });
  }

  function handleSkyboxResolutionChange(rawValue: string) {
    const resolution = Number(rawValue) as SceneSkyboxResolution;
    if (!SCENE_SKYBOX_RESOLUTIONS.includes(resolution)) return;
    updateSelectedSkybox({ resolution });
  }

  function handleCadReferenceOpacityChange(rawValue: string) {
    if (rawValue === '') return;

    const opacity = Number(rawValue);
    if (!Number.isFinite(opacity)) return;

    updateSelectedCadReference({ opacity });
  }

  function formatCadReferenceMeters(value: number): string {
    if (!Number.isFinite(value)) return `0 ${SCENE_LENGTH_UNIT_SYMBOL}`;
    return `${value.toFixed(3)} ${SCENE_LENGTH_UNIT_SYMBOL}`;
  }

  if (selectedSpawnedDevice) return <SpawnedDeviceInspector instance={selectedSpawnedDevice} />;
  if (!selectedEntity) {
    return <SceneSettingsPanel readOnly={props.readOnly} />;
  }

  const isFolder = selectedEntity.isFolder === true;
  const isLocked = isSelectedEntityLocked || props.readOnly === true;

  if (groupSelection.groupId) {
    const isSingleFolder = groupSelection.selectionIds.length === 1 && isFolder;
    return (
      <section className="panel inspector-panel">
        <h2>Inspector</h2>
        <CompositionInspector entityId={selectedEntity.id} readOnly={isLocked} />
        {isSingleFolder ? (
          <label className="inspector-row">
            <span>名称</span>
            <input
              type="text"
              disabled={isLocked}
              value={nameDraft}
              onBlur={handleNameBlur}
              onChange={(event) => setNameDraft(event.target.value)}
              onKeyDown={handleNameKeyDown}
            />
          </label>
        ) : null}
        <fieldset className="transform-fieldset">
          <legend>{isSingleFolder ? '群组文件夹' : '群组选择'}</legend>
          <p className="muted">选中项目：{groupSelection.selectionIds.length}</p>
          <p className="muted">参与空间计算：{groupSelection.entityIds.length}</p>
          {isSingleFolder ? <p className="muted">直属项目：{selectedEntity.childrenIds.length}</p> : null}
          {groupSelection.status === 'blocked' ? (
            <p className="muted">群组包含锁定对象，空间信息仍可查看，但不能整体变换。</p>
          ) : null}
        </fieldset>
        <LightingBakeInspector entityIds={groupSelection.entityIds} disabled={props.readOnly === true} />
        {groupSpatialInfo?.status === 'ready' ? (
          <fieldset className="transform-fieldset group-spatial-transform-fieldset">
            <legend>空间信息</legend>
            <div className="group-spatial-transform-row">
              <span>位置</span>
              {axes.map((axis) => (
                <label className="group-spatial-axis" data-axis={axis} key={`group-position-${axis}`}>
                  <span>{axis.toUpperCase()}</span>
                  <GroupSpatialAxisInput
                    ariaLabel={`群组位置 ${axis.toUpperCase()}`}
                    disabled={props.readOnly === true || groupSelection.status !== 'ready'}
                    step="0.1"
                    value={Number(groupSpatialInfo.center[axis].toFixed(6))}
                    onCommit={(value) => handleGroupTransformCommit('position', axis, value)}
                  />
                </label>
              ))}
            </div>
            <div className="group-spatial-transform-row">
              <span>旋转</span>
              {axes.map((axis) => (
                <label className="group-spatial-axis" data-axis={axis} key={`group-rotation-${axis}`}>
                  <span>{axis.toUpperCase()}</span>
                  <GroupSpatialAxisInput
                    ariaLabel={`群组旋转 ${axis.toUpperCase()}`}
                    disabled={
                      props.readOnly === true
                      || groupSelection.status !== 'ready'
                      || (groupContainsManualRoamSpawn && axis !== 'y')
                    }
                    step="1"
                    value={formatRotationDegrees(radiansToDegrees(groupSpatialInfo.rotation[axis]))}
                    onCommit={(value) => handleGroupTransformCommit('rotation', axis, value)}
                  />
                </label>
              ))}
            </div>
            <div className="group-spatial-transform-row">
              <span>缩放</span>
              {axes.map((axis) => (
                <label className="group-spatial-axis" data-axis={axis} key={`group-scale-${axis}`}>
                  <span>{axis.toUpperCase()}</span>
                  <GroupSpatialAxisInput
                    ariaLabel={`群组缩放 ${axis.toUpperCase()}`}
                    disabled
                    step="0.1"
                    value={1}
                  />
                </label>
              ))}
            </div>
            <p className="muted">位置为世界包围盒中心；旋转以首个参与对象为参考并绕群组中心执行。群组缩放暂不支持。</p>
          </fieldset>
        ) : groupSelection.status === 'empty' || groupSpatialInfo?.status === 'unavailable' ? (
          <fieldset className="transform-fieldset">
            <legend>空间信息</legend>
            <p className="muted">群组中暂无可计算空间范围的对象。</p>
          </fieldset>
        ) : (
          <fieldset className="transform-fieldset">
            <legend>空间信息</legend>
            <p className="muted">正在计算群组世界包围盒…</p>
          </fieldset>
        )}
      </section>
    );
  }

  if (isFolder) {
    return (
      <section className="panel">
        <h2>Inspector</h2>
        <p className="muted">当前文件夹选区尚未完成空间信息解析。</p>
      </section>
    );
  }

  const transform = previewTransform ?? selectedEntity.components.transform;
  const meshRenderer = selectedEntity.components.meshRenderer;
  const dataPlatformScreen = selectedEntity.components.dataPlatformScreen;
  const skybox = selectedEntity.components.skybox;
  const locator = selectedEntity.components.locator;
  const cadReference = selectedEntity.components.cadReference;
  const light = selectedEntity.components.light;
  const modelAsset = selectedEntity.components.modelAsset;
  const modelDataDrivenConfig = modelAsset ? resolveModelTelemetryDataDrivenConfig(modelAsset) : null;
  const modelGenerator = selectedEntity.components.modelGenerator;
  const deviceSpawner = selectedEntity.components.deviceSpawner;
  const agvMap = selectedEntity.components.agvMap;
  const paintingLineGenerator = selectedEntity.components.paintingLineGenerator;
  const clickEventBinding = selectedEntity.components.clickEventBinding
    ?? (paintingLineGenerator ? createGeneratorClickEventBindingComponent() : undefined);
  const deviceFloatingBoard = selectedEntity.components.deviceFloatingBoard;
  const poiEffect = selectedEntity.components.poiEffect;
  const autoPatrol = selectedEntity.components.autoPatrol;
  const manualRoamSpawn = selectedEntity.components.manualRoamSpawn;
  const devicePart = selectedEntity.components.devicePartBinding;
  const devicePartDataDrivenConfig = devicePartDeclaration ? {
    device: devicePartDeclaration.device,
    ...(devicePartDeclaration.cargo ? { cargo: devicePartDeclaration.cargo } : {}),
    fixedNodes: devicePartDeclaration.fixedNodes,
  } : null;
  const isCompactModelInspector = Boolean(
    modelAsset || devicePart || meshRenderer || skybox || modelGenerator || deviceSpawner || agvMap || paintingLineGenerator || clickEventBinding || deviceFloatingBoard || poiEffect || autoPatrol || manualRoamSpawn || locator,
  );
  const isGeneratorEntity = Boolean(modelGenerator || deviceSpawner || paintingLineGenerator);
  const isBuiltInBound = Boolean(locator?.builtInBinding);
  const transformDisabled = isLocked || isBuiltInBound;
  const transformFields: readonly TransformField[] = skybox || devicePart ? [] : light
    ? getLightEditorCapabilities(light.lightKind).transformFields
    : autoPatrol || manualRoamSpawn
      ? fields.filter((field) => field !== 'scale')
      : fields;

  return (
    <section className={isCompactModelInspector ? 'panel inspector-panel inspector-panel-compact-model' : 'panel inspector-panel'}>
      <h2>{modelGenerator ? '模型生成器' : agvMap ? 'AGV产生器' : paintingLineGenerator ? '涂装线产生器' : deviceSpawner ? '设备产生器' : clickEventBinding ? '点击事件绑定' : deviceFloatingBoard ? '设备跟随立标' : poiEffect ? 'EFF 特效' : autoPatrol ? '自动巡检' : manualRoamSpawn ? '手动漫游' : 'Inspector'}</h2>
      <label className="inspector-row">
        <span>{selectedEntity.components.alarmManager || paintingLineGenerator || deviceFloatingBoard ? 'POI名称' : poiEffect ? '特效名称' : modelGenerator || clickEventBinding || autoPatrol || selectedEntity.components.chartMarker ? 'POI名称' : '名称'}</span>
        <input
          type="text"
          disabled={isLocked}
          value={nameDraft}
          onBlur={handleNameBlur}
          onChange={(event) => setNameDraft(event.target.value)}
          onKeyDown={handleNameKeyDown}
        />
      </label>
      {(modelAsset || meshRenderer || modelGenerator || deviceSpawner) && <LightingBakeInspector entityIds={[selectedEntity.id]} disabled={isLocked} />}
      {transformFields.map((field) => (
        <fieldset className="transform-fieldset transform-axis-fieldset" key={field}>
          <legend>{getTransformLegend(field, meshRenderer?.meshKind, light?.lightKind)}</legend>
          {axes.map((axis) => (
            <label className="number-row" data-axis={axis} key={`${field}-${axis}`}>
              <span>{axis.toUpperCase()}</span>
              <input
                type="number"
                disabled={transformDisabled || Boolean(manualRoamSpawn && field === 'rotation' && axis !== 'y')}
                step={getTransformInputStep(field)}
                value={getTransformInputValue(field, transform[field][axis])}
                onChange={(event) => handleTransformChange(field, axis, event.target.value)}
              />
            </label>
          ))}
          {isBuiltInBound && field === 'position' ? <p className="muted">位置由货架驱动，解绑后可编辑。</p> : null}
        </fieldset>
      ))}
      {manualRoamSpawn ? <ManualRoamAvatarInspector key={selectedEntity.id} entityId={selectedEntity.id} component={manualRoamSpawn} disabled={isLocked} /> : null}
      {manualRoamSpawn ? (
        <fieldset className="transform-fieldset" aria-label="手动漫游初始位置提示">
          <legend>初始姿态</legend>
          <p className="muted">位置表示人物脚底的世界坐标，旋转 Y 表示开始漫游时的水平朝向。</p>
        </fieldset>
      ) : null}
      {selectedEntity.components.alarmManager ? <AlarmManagerInspector key={selectedEntity.id} entity={selectedEntity} disabled={isLocked} /> : null}
      {deviceFloatingBoard ? (
        <Suspense fallback={null}>
          <DeviceFloatingBoardInspector key={selectedEntity.id} entity={selectedEntity} disabled={isLocked} />
        </Suspense>
      ) : null}
      {modelGenerator ? (
        <fieldset className="transform-fieldset" aria-label="模型生成器标记提示">
          <legend>重要提示</legend>
          <p className="muted model-generator-global-note">
            注意：此标记位置仅用于编辑模型生成器配置，不影响任何自动生成模型的位置。
          </p>
        </fieldset>
      ) : null}
      {modelGenerator ? (
        <ModelGeneratorInspector component={modelGenerator} disabled={isLocked} />
      ) : null}
      {deviceSpawner ? (
        <fieldset className="transform-fieldset" aria-label="设备产生器标记提示">
          <legend>重要提示</legend>
          <p className="muted model-generator-global-note">
            {agvMap
              ? 'AGV产生器的位置就是地图原点；动态实例的初始位置仍取模板实体位置。'
              : '注意：此标记位置仅用于编辑设备产生器配置；动态实例的初始位置取模板实体位置。'}
          </p>
        </fieldset>
      ) : null}
      {deviceSpawner && agvMap ? (
        <AgvSpawnerInspector entityId={selectedEntity.id} spawner={deviceSpawner} map={agvMap} disabled={isLocked} />
      ) : deviceSpawner ? (
        <DeviceSpawnerInspector component={deviceSpawner} disabled={isLocked} />
      ) : null}
      {/* 生成器自带的绑定作用域是它的产物，不参与全场设备类型匹配，因此不与 POI 标记共用说明与渲染分支。 */}
      {isGeneratorEntity && clickEventBinding ? (
        <ClickEventBindingInspector
          component={clickEventBinding}
          disabled={isLocked}
          variant={paintingLineGenerator ? 'painting-line-generator' : 'generator'}
        />
      ) : null}
      {!isGeneratorEntity && clickEventBinding ? (
        <fieldset className="transform-fieldset" aria-label="点击事件绑定标记提示">
          <legend>重要提示</legend>
          <p className="muted model-generator-global-note">
            注意：此标记位置仅用于编辑绑定配置，运行态在全场范围内按设备类型匹配点击命中。
          </p>
        </fieldset>
      ) : null}
      {!isGeneratorEntity && clickEventBinding ? (
        <ClickEventBindingInspector component={clickEventBinding} disabled={isLocked} />
      ) : null}
      {paintingLineGenerator ? (
        <Suspense fallback={null}>
          <PaintingLineGeneratorInspector component={paintingLineGenerator} disabled={isLocked} />
        </Suspense>
      ) : null}
      {poiEffect ? (
        <PoiEffectInspector component={poiEffect} disabled={isLocked} />
      ) : null}
      {autoPatrol ? (
        <AutoPatrolInspector
          component={autoPatrol}
          disabled={isLocked}
          entityId={selectedEntity.id}
          transform={transform}
        />
      ) : null}
      {selectedEntity.components.chartMarker ? <ChartMarkerInspector key={selectedEntity.id} entity={selectedEntity} disabled={isLocked} /> : null}
      {meshRenderer && !selectedEntity.components.chartMarker && !selectedEntity.components.alarmManager && !deviceFloatingBoard ? (
        <fieldset className="transform-fieldset">
          <legend>Mesh Renderer</legend>
          <label className="inspector-row">
            <span>颜色</span>
            <input
              type="color"
              disabled={isLocked}
              value={meshRenderer.materialColor}
              onChange={(event) => updateSelectedMaterialColor(event.target.value)}
            />
          </label>
          <p className="muted">{getBuiltInMeshMeterDescription(meshRenderer.meshKind)}</p>
        </fieldset>
      ) : null}
      {dataPlatformScreen && !selectedEntity.components.chartMarker ? (
        <fieldset className="transform-fieldset">
          <legend>数据中台大屏</legend>
          <label className="inspector-row">
            <span>显示模式</span>
            <select
              disabled={isLocked}
              value={dataPlatformScreen.renderMode}
              onChange={(event) => updateSelectedDataPlatformScreen({
                renderMode: event.target.value as DataPlatformScreenRenderMode,
              })}
            >
              <option value="iframe">iframe Overlay（交互）</option>
              <option value="texture">纹理截图（遮挡/失败降级）</option>
            </select>
          </label>
          <p className="muted">iframe 适合交互；纹理模式适合跨域限制或三维对象遮挡较强的场景。</p>
        </fieldset>
      ) : null}
      {skybox ? (
        <fieldset className="transform-fieldset">
          <legend>无限远天空背景</legend>
          <p className="muted asset-path" title={skybox.sourcePath}>{skybox.sourcePath || '运行包仅保留源身份'}</p>
          <p className="muted">源格式：{skybox.format.toUpperCase()} · 运行格式：ENV</p>
          <div className="inspector-row">
            <span>环境反射强度</span>
            <output aria-label="环境反射强度">{skyboxEnvironmentIntensity ?? 0}</output>
          </div>
          <button type="button" onClick={() => openLightingManager({ tab: 'overview' })}>在管理器中调整</button>
          <label className="inspector-row">
            <span>纹理分辨率</span>
            <select
              disabled={isLocked}
              value={skybox.resolution}
              onChange={(event) => handleSkyboxResolutionChange(event.target.value)}
            >
              {SCENE_SKYBOX_RESOLUTIONS.map((resolution) => (
                <option key={resolution} value={resolution}>{resolution} × {resolution}</option>
              ))}
            </select>
          </label>
          <p className="muted">背景始终位于无限远。水平旋转在场景设置中调整，旧位置和尺寸仅保留为兼容数据。</p>
        </fieldset>
      ) : null}
      {locator ? (
        <LocatorInspector component={locator} disabled={isLocked} />
      ) : null}
      {cadReference ? (
        <fieldset className="transform-fieldset">
          <legend>CAD参考图</legend>
          <p className="muted asset-path" title={cadReference.sourcePath}>{cadReference.sourcePath}</p>
          <label className="inspector-row">
            <span>线色</span>
            <input
              type="color"
              disabled={isLocked}
              value={cadReference.lineColor}
              onChange={(event) => updateSelectedCadReference({ lineColor: event.target.value })}
            />
          </label>
          <label className="number-row">
            <span>透明度</span>
            <input
              type="number"
              disabled={isLocked}
              min="0"
              max="1"
              step="0.05"
              value={cadReference.opacity}
              onChange={(event) => handleCadReferenceOpacityChange(event.target.value)}
            />
          </label>
          <p className="muted">源单位：{formatCadReferenceUnitSummary(cadReference)}</p>
          <p className="muted">
            尺寸：X {formatCadReferenceMeters(cadReference.bounds.size.x)} / Z {formatCadReferenceMeters(cadReference.bounds.size.z)}
          </p>
          <p className="muted">
            图层：{cadReference.layerStats.length}，折线：{cadReference.polylineCount}，点：{cadReference.pointCount}
          </p>
        </fieldset>
      ) : null}
      {light ? (
        <fieldset className="transform-fieldset">
          <legend>光源 Light</legend>
          <p className="muted">{LIGHT_DESCRIPTIONS[light.lightKind]}</p>
          <label className="inspector-row">
            <span>类型</span>
            <select
              value={light.lightKind}
              disabled={isLocked}
              onChange={(event) => updateSelectedLight({ lightKind: event.target.value as LightKind })}
            >
              {LIGHT_KINDS.map((lightKind) => (
                <option key={lightKind} value={lightKind}>{LIGHT_LABELS[lightKind]}</option>
              ))}
            </select>
          </label>
          <label className="number-row">
            <span>强度</span>
            <input
              type="number"
              disabled={isLocked}
              min="0"
              step="0.1"
              value={light.intensity}
              onChange={(event) => handleLightIntensityChange(event.target.value)}
            />
          </label>
          <label className="inspector-row">
            <span>{light.lightKind === 'hemispheric' ? '上方颜色' : '灯光颜色'}</span>
            <input
              type="color"
              disabled={isLocked}
              value={light.color ?? '#ffffff'}
              onChange={(event) => updateSelectedLight({ color: event.target.value })}
            />
          </label>
          {light.lightKind === 'hemispheric' ? (
            <label className="inspector-row">
              <span>地面方向颜色</span>
              <input
                type="color"
                disabled={isLocked}
                value={light.groundColor ?? '#000000'}
                onChange={(event) => updateSelectedLight({ groundColor: event.target.value })}
              />
            </label>
          ) : null}
          {light.lightKind === 'point' || light.lightKind === 'spot' ? (
            <>
              <label className="number-row">
                <span>照射范围 (m)</span>
                <input
                  type="number"
                  disabled={isLocked}
                  min="0.1"
                  step="1"
                  placeholder="无限制"
                  value={light.range ?? ''}
                  onChange={(event) => {
                    const raw = event.target.value;
                    if (raw === '') {
                      updateSelectedLight({ range: undefined });
                      return;
                    }
                    const range = Number(raw);
                    if (Number.isFinite(range) && range > 0) updateSelectedLight({ range });
                  }}
                />
              </label>
              {light.lightKind === 'point' ? (
                <button type="button" disabled={isLocked} onClick={() => updateSelectedLight(WARM_WORK_LIGHT_SETTINGS)}>暖白作业灯</button>
              ) : null}
            </>
          ) : null}
          {light.lightKind === 'spot' ? (
            <>
              <label className="number-row">
                <span>光锥角度 (°)</span>
                <input type="number" disabled={isLocked} min="1" max="179" step="1"
                  value={Number(radiansToDegrees(light.angle ?? DEFAULT_SPOT_ANGLE).toFixed(2))}
                  onChange={(event) => {
                    const degrees = Number(event.target.value);
                    if (event.target.value !== '' && Number.isFinite(degrees) && degrees > 0 && degrees < 180) updateSelectedLight({ angle: degreesToRadians(degrees) });
                  }} />
              </label>
              <label className="number-row">
                <span>光束衰减</span>
                <input type="number" disabled={isLocked} min="0" step="0.1"
                  value={light.exponent ?? DEFAULT_SPOT_EXPONENT}
                  onChange={(event) => {
                    const exponent = Number(event.target.value);
                    if (event.target.value !== '' && Number.isFinite(exponent) && exponent >= 0) updateSelectedLight({ exponent });
                  }} />
              </label>
            </>
          ) : null}
          {light.lightKind === 'rectArea' ? (
            <>
              {(['width', 'height'] as const).map((dimension) => (
                <label className="number-row" key={dimension}>
                  <span>{dimension === 'width' ? '发光面宽度 (m)' : '发光面高度 (m)'}</span>
                  <input type="number" disabled={isLocked} min="0.01" step="0.1"
                    value={light[dimension] ?? DEFAULT_AREA_LIGHT_SIZE}
                    onChange={(event) => {
                      const value = Number(event.target.value);
                      if (event.target.value !== '' && Number.isFinite(value) && value > 0) updateSelectedLight({ [dimension]: value });
                    }} />
                </label>
              ))}
            </>
          ) : null}
          <label className="inspector-row">
            <span>夜间行为</span>
            <select
              value={light.nightBehavior ?? 'dim'}
              disabled={isLocked}
              onChange={(event) => updateSelectedLight({ nightBehavior: event.target.value as 'dim' | 'keep' })}
            >
              <option value="dim">随昼夜变化变暗</option>
              <option value="keep">保持作业照明亮度</option>
            </select>
          </label>
        </fieldset>
      ) : null}
      {devicePart ? (
        <>
          <fieldset className="transform-fieldset">
            <legend>逻辑设备</legend>
            <p className="muted">与宿主模型共享几何和整体位姿，独立接收本部件的 MQTT 消息。</p>
            <label className="inspector-row">
              <span>宿主模型</span>
              <button type="button" onClick={() => requestRevealHierarchyEntity(devicePart.hostEntityId)}>
                {devicePartHostName ?? '宿主已删除'}
              </button>
            </label>
            <p className="muted">角色：{devicePart.role}{devicePartDeclaration ? ` · ${devicePartDeclaration.displayName}` : '（模型包声明缺失）'}</p>
          </fieldset>
          <TelemetryBindingInspector
            entityId={selectedEntity.id}
            binding={selectedEntity.components.telemetryBinding}
            dataDrivenConfig={devicePartDataDrivenConfig}
            disabled={isLocked}
            modelAssetCode=""
            secondAssetCodeRequired
            onChange={updateSelectedTelemetryBinding}
            onRestoreDefault={restoreSelectedTelemetryBindingDefault}
          />
          <CargoGeneratorInspector
            binding={selectedEntity.components.telemetryBinding}
            modelDevType={devicePartDeclaration?.device.devType}
            disabled={isLocked}
            onChange={updateSelectedTelemetryBinding}
          />
        </>
      ) : null}
      {modelAsset ? (
        <>
          <Suspense fallback={null}>
            <PaintingLineMapInspector
              key={selectedEntity.id}
              entityId={selectedEntity.id}
              modelAsset={modelAsset}
              selectedDeviceId={selectedPaintingLineDeviceId}
              disabled={isLocked}
              onSelectDevice={selectPaintingLineDevice}
            />
          </Suspense>
          <fieldset className="transform-fieldset">
            <legend>Model Asset</legend>
            <label className="inspector-row">
              <span>资产编号</span>
              <input
                maxLength={128}
                type="text"
                disabled={isLocked}
                value={modelAsset.assetCode}
                onChange={(event) => updateSelectedModelAssetCode(event.target.value)}
              />
            </label>
            <div className="model-asset-meta">
              <p className="muted asset-path" title={modelAsset.sourcePath}>{modelAsset.sourcePath}</p>
              <p className="muted">源单位：{formatModelLengthUnit(modelAsset.lengthUnit)}</p>
              <p className="muted">换算到米：×{modelAsset.unitScaleToMeters}</p>
              <div aria-live="polite" className="model-measurement">
                <p className="muted">实际尺寸 (m)</p>
                {modelMeasurement?.status === 'ready' ? (
                  <>
                    <p className="muted">X：{formatModelMeasurementMeters(modelMeasurement.sizeMeters.x)}</p>
                    <p className="muted">Y：{formatModelMeasurementMeters(modelMeasurement.sizeMeters.y)}</p>
                    <p className="muted">Z：{formatModelMeasurementMeters(modelMeasurement.sizeMeters.z)}</p>
                  </>
                ) : modelMeasurement?.status === 'unavailable' ? (
                  <p className="muted">暂无可测量几何。</p>
                ) : (
                  <p className="muted">正在计算模型几何尺寸…</p>
                )}
              </div>
            </div>
            {builtInSlotEntities.map((slotEntity) => {
              const rowIndex = slotEntity.components.locator?.builtInBinding?.rowIndex ?? 0;
              return (
                <label className="inspector-row" key={slotEntity.id}>
                  <span>{builtInSlotEntities.length > 1 ? `内置货格 第${rowIndex + 1}排` : '内置货格'}</span>
                  <button
                    type="button"
                    disabled={isLocked}
                    onClick={() => requestRevealHierarchyEntity(slotEntity.id)}
                  >
                    跳转定位
                  </button>
                </label>
              );
            })}
            {layerChangePlatformEntity ? (
              <label className="inspector-row">
                <span>换层站台</span>
                <button
                  type="button"
                  disabled={isLocked}
                  onClick={() => requestRevealHierarchyEntity(layerChangePlatformEntity.id)}
                >
                  跳转定位
                </button>
              </label>
            ) : null}
          </fieldset>
          {isSpecializedTelemetryDeviceType(modelDataDrivenConfig?.device.devType) ? (
            <>
              <TelemetryBindingInspector
                entityId={selectedEntity.id}
                binding={selectedEntity.components.telemetryBinding}
                dataDrivenConfig={modelDataDrivenConfig}
                disabled={isLocked}
                modelAssetCode={modelAsset.assetCode}
                onChange={updateSelectedTelemetryBinding}
                onRestoreDefault={restoreSelectedTelemetryBindingDefault}
              />
              {modelDataDrivenConfig?.device.devType !== 'led' && modelDataDrivenConfig?.device.devType !== 'lift_tz' ? (
                <CargoGeneratorInspector
                  binding={selectedEntity.components.telemetryBinding}
                  modelDevType={modelDataDrivenConfig?.device.devType}
                  disabled={isLocked}
                  onChange={updateSelectedTelemetryBinding}
                />
              ) : null}
            </>
          ) : (
            <GenericGeoTelemetryInspector
              entityId={selectedEntity.id}
              binding={selectedEntity.components.telemetryBinding}
              disabled={isLocked}
              modelAssetCode={modelAsset.assetCode}
              onChange={updateSelectedTelemetryBinding}
            />
          )}
          <ModelParametersInspector
            key={selectedEntity.id}
            modelAsset={modelAsset}
            disabled={isLocked}
            compact={isCompactModelInspector}
            isFloatingOpen={props.modelParametersFloatingOpen}
            onOpenFloating={props.onOpenModelParametersFloating}
            onFocusFloating={props.onFocusModelParametersFloating}
            onCloseFloating={props.onCloseModelParametersFloating}
          />
          <InspectionBindingInspector key={selectedEntity.id} modelAsset={modelAsset} disabled={isLocked} />
        </>
      ) : null}
    </section>
  );
}
