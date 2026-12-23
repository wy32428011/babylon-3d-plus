import { Camera } from '@babylonjs/core/Cameras/camera.js';
import type { ArcRotateCamera } from '@babylonjs/core';
import {
  DEFAULT_SLOT_FOCUS_SETTINGS,
  SLOT_INTERACTION_RANGES,
  type SlotFocusSettings,
} from '../../editor/model/sceneSlotInteraction.ts';

/** 数字孪生相机灵敏度；数值只调整运动幅度，不允许改变原有键位。 */
export type DigitalTwinCameraSensitivity = {
  zoom: number;
  pan: number;
  rotate: number;
};

/** 相机位姿的最小结构，用于编辑器拾取与视角拖拽冲突判断。 */
export type DigitalTwinCameraPose = {
  alpha: number;
  beta: number;
  radius: number;
  target: { x: number; y: number; z: number };
};

/**
 * 数字孪生相机运动幅度标准 V2。
 * 键位沿用编辑器既有习惯；编辑态、运行预览和发布 Viewer 只统一旋转、平移与缩放幅度。
 */
export const DIGITAL_TWIN_CAMERA_CONTROL_STANDARD = {
  version: 2,
  pointer: {
    selectButton: 0,
    rotateButton: 2,
    panButton: 1,
    alternatePanButton: 0,
    alternatePanRequiresCtrl: true,
  },
  rotation: {
    degreesPerPixelAtDefault: 0.3,
    radiansPerPixelAtDefault: Math.PI / 600,
  },
  pan: {
    screenPixelsPerPointerPixelAtDefault: 1,
  },
  wheel: {
    interaction: 'zoom',
    radiusPercentagePerStepAtDefault: 0.05,
    zoomToMouseLocation: false,
  },
  zoom: {
    minRadiusMeters: 0.2,
    minZMeters: 0.02,
    perspectiveMinZRadiusRatio: 0.001,
    perspectivePrecisionRadiusRatio: 0.01,
    perspectivePrecisionMaxZMeters: 0.2,
  },
  focus: {
    minCameraHeightMeters: 0.05,
    maxRadiusMeters: 3,
    preferredRadiusMeters: 2,
    defaultBetaRadians: Math.PI / 4,
  },
  sensitivity: {
    min: 1,
    max: 20,
    default: 10,
  },
  selection: {
    clickTolerancePx: 4,
    poseChangeEpsilon: 1e-6,
  },
} as const;

const panSensitivityMultiplierByCamera = new WeakMap<ArcRotateCamera, number>();
const depthPrecisionCameras = new WeakSet<ArcRotateCamera>();
const previousNearPlaneByCamera = new WeakMap<ArcRotateCamera, number>();

/** 漫游接管近裁剪面期间，轨道相机仍更新平移灵敏度。释放时还原接管前的裁剪距离。 */
export function setDigitalTwinCameraNearPlaneOverride(camera: ArcRotateCamera, near: number | null): void {
  if (near !== null) {
    if (!Number.isFinite(near) || near <= 0) return;
    if (!previousNearPlaneByCamera.has(camera)) previousNearPlaneByCamera.set(camera, camera.minZ);
    if (camera.minZ !== near) camera.minZ = near;
    return;
  }
  const previous = previousNearPlaneByCamera.get(camera);
  if (previous === undefined) return;
  camera.minZ = previous;
  previousNearPlaneByCamera.delete(camera);
}

/** 编辑器与 Viewer 的轨道视口可启用有限的深度精度补偿，人物漫游由漫游运行时动态控制近裁剪面。 */
export function setDigitalTwinCameraDepthPrecision(camera: ArcRotateCamera, enabled: boolean): void {
  if (enabled) depthPrecisionCameras.add(camera);
  else depthPrecisionCameras.delete(camera);
}

function sanitizeSensitivityValue(value: number): number {
  const { min, max, default: fallback } = DIGITAL_TWIN_CAMERA_CONTROL_STANDARD.sensitivity;
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

function getSensitivityMultiplier(value: number): number {
  return sanitizeSensitivityValue(value) / DIGITAL_TWIN_CAMERA_CONTROL_STANDARD.sensitivity.default;
}

/** 将半径限制到统一近距保护范围，避免缩放越过观察中心或被近裁剪面裁空。 */
export function clampDigitalTwinCameraRadius(radiusMeters: number): number {
  if (!Number.isFinite(radiusMeters)) return DIGITAL_TWIN_CAMERA_CONTROL_STANDARD.zoom.minRadiusMeters;
  return Math.max(radiusMeters, DIGITAL_TWIN_CAMERA_CONTROL_STANDARD.zoom.minRadiusMeters);
}

/**
 * 计算聚焦半径：以模型中心为 Target，常规模型优先使用 2 m，所有模型硬性限制在 3 m 内。
 * 环境等非模型目标可显式传入 Infinity 取消该上限。
 */
export function resolveDigitalTwinCameraFocusRadius(
  fitDistanceMeters: number,
  targetYMeters: number,
  maxRadiusMeters: number = DIGITAL_TWIN_CAMERA_CONTROL_STANDARD.focus.maxRadiusMeters,
): number {
  const { minCameraHeightMeters, preferredRadiusMeters, defaultBetaRadians } =
    DIGITAL_TWIN_CAMERA_CONTROL_STANDARD.focus;
  const heightRadiusMeters = Math.max(0, (minCameraHeightMeters - targetYMeters) / Math.cos(defaultBetaRadians));
  const requestedRadiusMeters = Math.max(preferredRadiusMeters, fitDistanceMeters, heightRadiusMeters);
  return clampDigitalTwinCameraRadius(Math.min(maxRadiusMeters, requestedRadiusMeters));
}

/**
 * 聚焦时把相机置于模型斜上方 45°；alpha 保留当前水平方向，beta=π/4 表示 45° 仰角。
 */
export function resolveDigitalTwinCameraFocusBeta(): number {
  return DIGITAL_TWIN_CAMERA_CONTROL_STANDARD.focus.defaultBetaRadians;
}

/** 将虚拟货格聚焦俯角（度，水平面向上夹角）转换为 Babylon ArcRotateCamera 的极角 beta（弧度）。 */
export function resolveSlotFocusCameraBeta(pitchDegrees: number): number {
  const { min, max } = SLOT_INTERACTION_RANGES.pitchDegrees;
  const fallback = DEFAULT_SLOT_FOCUS_SETTINGS.pitchDegrees;
  const pitch = typeof pitchDegrees === 'number' && Number.isFinite(pitchDegrees)
    ? Math.min(max, Math.max(min, pitchDegrees))
    : fallback;
  return ((90 - pitch) * Math.PI) / 180;
}

/**
 * 基于货格世界正面法向轴（局部 +Z 在 XZ 平面的投影）计算聚焦水平角 alpha：
 * 自动选取与当前相机视线方向点积更大的一侧（即离当前相机更近的巷道开口正面）；
 * 法向缺失或退化时回退保留当前水平角。
 */
export function resolveSlotFocusCameraAlpha(
  currentAlpha: number,
  frontAxisXZ: { x: number; z: number } | null | undefined,
  cameraPositionXZ?: { x: number; z: number },
  targetXZ?: { x: number; z: number },
): number {
  if (!frontAxisXZ || !Number.isFinite(frontAxisXZ.x) || !Number.isFinite(frontAxisXZ.z)) {
    return currentAlpha;
  }
  const length = Math.hypot(frontAxisXZ.x, frontAxisXZ.z);
  if (length < 1e-6) return currentAlpha;
  const nx = frontAxisXZ.x / length;
  const nz = frontAxisXZ.z / length;

  let vx = Math.cos(currentAlpha);
  let vz = Math.sin(currentAlpha);
  if (
    cameraPositionXZ
    && targetXZ
    && Number.isFinite(cameraPositionXZ.x)
    && Number.isFinite(cameraPositionXZ.z)
    && Number.isFinite(targetXZ.x)
    && Number.isFinite(targetXZ.z)
  ) {
    const dx = cameraPositionXZ.x - targetXZ.x;
    const dz = cameraPositionXZ.z - targetXZ.z;
    if (Math.hypot(dx, dz) > 1e-4) {
      vx = dx;
      vz = dz;
    }
  }

  const sign = nx * vx + nz * vz >= 0 ? 1 : -1;
  return Math.atan2(nz * sign, nx * sign);
}

/**
 * 计算虚拟货格聚焦半径：先按 fitDistance * 1.08 * radiusScale 扩展留白，再按 [minRadiusMeters, maxRadiusMeters] 钳制。
 * maxRadiusMeters <= 0 表示无上限；显式调用上限（若传入）优先收紧。
 */
export function resolveSlotFocusCameraRadius(
  fitDistanceMeters: number,
  settings: Pick<SlotFocusSettings, 'radiusScale' | 'minRadiusMeters' | 'maxRadiusMeters'>,
  explicitMaxRadiusMeters?: number,
): number {
  const safeFit = Number.isFinite(fitDistanceMeters) && fitDistanceMeters > 0 ? fitDistanceMeters : 0;
  const scale = Number.isFinite(settings.radiusScale) && settings.radiusScale > 0
    ? settings.radiusScale
    : DEFAULT_SLOT_FOCUS_SETTINGS.radiusScale;
  const minRadius = Math.max(
    DIGITAL_TWIN_CAMERA_CONTROL_STANDARD.zoom.minRadiusMeters,
    Number.isFinite(settings.minRadiusMeters)
      ? settings.minRadiusMeters
      : DEFAULT_SLOT_FOCUS_SETTINGS.minRadiusMeters,
  );
  const configuredMax = Number.isFinite(settings.maxRadiusMeters) && settings.maxRadiusMeters > 0
    ? Math.max(minRadius, settings.maxRadiusMeters)
    : Number.POSITIVE_INFINITY;
  const maxRadius = typeof explicitMaxRadiusMeters === 'number'
    && Number.isFinite(explicitMaxRadiusMeters)
    && explicitMaxRadiusMeters > 0
    ? Math.min(
        configuredMax,
        Math.max(DIGITAL_TWIN_CAMERA_CONTROL_STANDARD.zoom.minRadiusMeters, explicitMaxRadiusMeters),
      )
    : configuredMax;
  const scaledDistance = safeFit * 1.08 * scale;
  return clampDigitalTwinCameraRadius(Math.min(maxRadius, Math.max(minRadius, scaledDistance)));
}

/**
 * 透视聚焦防钻地保护：当 targetY + radius * cos(beta) 低于地面安全高度时，
 * 自动减小 beta 将相机托起至安全高度以上（适用于 preserve 及所有透视聚焦模式）。
 */
export function resolveSafeFocusCameraPoseBelowGround(
  radiusMeters: number,
  betaRadians: number,
  targetYMeters: number,
  minCameraHeightMeters: number = DIGITAL_TWIN_CAMERA_CONTROL_STANDARD.focus.minCameraHeightMeters,
  maxRadiusMeters: number = Number.POSITIVE_INFINITY,
): { radius: number; beta: number } {
  const safeRadius = clampDigitalTwinCameraRadius(radiusMeters);
  if (!Number.isFinite(betaRadians) || !Number.isFinite(targetYMeters) || !Number.isFinite(minCameraHeightMeters)) {
    return { radius: safeRadius, beta: betaRadians };
  }
  const cameraY = targetYMeters + safeRadius * Math.cos(betaRadians);
  if (cameraY >= minCameraHeightMeters - 1e-9) {
    return { radius: safeRadius, beta: betaRadians };
  }

  const neededCos = (minCameraHeightMeters - targetYMeters) / safeRadius;
  if (neededCos <= 1) {
    const safeBeta = Math.max(0.01, Math.min(Math.PI - 0.01, Math.acos(Math.max(-1, neededCos))));
    return { radius: safeRadius, beta: safeBeta };
  }

  // 目标深埋于地下、当前半径正上方也达不到地面高度时，抬升到斜上方 45° 并在上限内拉高半径。
  const safeBeta = Math.min(betaRadians, DIGITAL_TWIN_CAMERA_CONTROL_STANDARD.focus.defaultBetaRadians);
  const neededRadius = (minCameraHeightMeters - targetYMeters) / Math.max(0.01, Math.cos(safeBeta));
  const upperBound = Number.isFinite(maxRadiusMeters) && maxRadiusMeters > 0
    ? maxRadiusMeters
    : Number.POSITIVE_INFINITY;
  return {
    radius: clampDigitalTwinCameraRadius(Math.min(upperBound, Math.max(safeRadius, neededRadius))),
    beta: safeBeta,
  };
}

/**
 * 透视投影的深度精度主要集中在 near plane 附近；远景时按观察距离同步放大近裁剪面，
 * 中等距离增加有限的精度补偿，降低近乎共面表面的条纹，同时保留近景 2 cm 下限。
 */
function resolveDigitalTwinCameraMinZ(camera: ArcRotateCamera): number {
  const { minZMeters, perspectiveMinZRadiusRatio, perspectivePrecisionRadiusRatio, perspectivePrecisionMaxZMeters } =
    DIGITAL_TWIN_CAMERA_CONTROL_STANDARD.zoom;
  if (camera.mode !== Camera.PERSPECTIVE_CAMERA) return minZMeters;
  const radius = clampDigitalTwinCameraRadius(camera.radius);
  const precisionNear = depthPrecisionCameras.has(camera)
    ? Math.min(radius * perspectivePrecisionRadiusRatio, perspectivePrecisionMaxZMeters) : minZMeters;
  return Math.max(minZMeters, radius * perspectiveMinZRadiusRatio, precisionNear);
}

/** 仅在近裁剪面实际变化时更新投影矩阵，避免稳定画面每帧重复失效。 */
function syncDigitalTwinCameraNearPlane(camera: ArcRotateCamera): void {
  if (previousNearPlaneByCamera.has(camera)) return;
  const nextMinZ = resolveDigitalTwinCameraMinZ(camera);
  if (camera.minZ !== nextMinZ) camera.minZ = nextMinZ;
}

/**
 * 恢复并固化原有鼠标习惯：右键旋转、中键平移、Ctrl+左键平移、左键单击选择、滚轮缩放。
 * 先移除 Babylon 默认的左键旋转和右键平移，再添加标准项，重复执行不会产生重复映射。
 */
function applyDigitalTwinCameraInputMap(camera: ArcRotateCamera): void {
  const input = camera.movement.input;
  for (let index = input.inputMap.length - 1; index >= 0; index -= 1) {
    const entry = input.inputMap[index];
    const isPointerCameraGesture = entry.source === 'pointer'
      && (entry.interaction === 'rotate' || entry.interaction === 'pan');
    if (isPointerCameraGesture || entry.source === 'wheel') input.inputMap.splice(index, 1);
  }

  input.addEntry({
    source: 'pointer',
    button: DIGITAL_TWIN_CAMERA_CONTROL_STANDARD.pointer.alternatePanButton,
    modifiers: { ctrl: DIGITAL_TWIN_CAMERA_CONTROL_STANDARD.pointer.alternatePanRequiresCtrl },
    interaction: 'pan',
  });
  input.addEntry({
    source: 'pointer',
    button: DIGITAL_TWIN_CAMERA_CONTROL_STANDARD.pointer.rotateButton,
    interaction: 'rotate',
  });
  input.addEntry({
    source: 'pointer',
    button: DIGITAL_TWIN_CAMERA_CONTROL_STANDARD.pointer.panButton,
    interaction: 'pan',
  });
  input.addEntry({ source: 'wheel', interaction: DIGITAL_TWIN_CAMERA_CONTROL_STANDARD.wheel.interaction });
}

/**
 * 按相机当前取景高度计算世界单位/屏幕像素，使远近场景中的中键平移保持一致的屏幕幅度；
 * 同时同步依赖 radius 的透视近裁剪面。默认灵敏度 10 时，鼠标移动 1 px，画面中的观察目标也移动约 1 px。
 */
export function syncDigitalTwinCameraPanScale(camera: ArcRotateCamera): void {
  syncDigitalTwinCameraNearPlane(camera);
  const engine = camera.getEngine();
  const renderWidth = Math.max(1, engine.getRenderWidth());
  const renderHeight = Math.max(1, engine.getRenderHeight());
  const rawHardwareScalingLevel = typeof engine.getHardwareScalingLevel === 'function'
    ? engine.getHardwareScalingLevel()
    : 1;
  const hardwareScalingLevel = Number.isFinite(rawHardwareScalingLevel) && rawHardwareScalingLevel > 0
    ? rawHardwareScalingLevel
    : 1;
  const cssViewportHeight = Math.max(1, renderHeight * hardwareScalingLevel);
  const aspectRatio = renderWidth / renderHeight;
  const cameraFov = Number.isFinite(camera.fov) ? camera.fov : 0.8;
  const configuredHalfFov = Math.min(Math.PI / 2 - 0.001, Math.max(0.01, cameraFov / 2));
  const verticalHalfFov = camera.fovMode === Camera.FOVMODE_HORIZONTAL_FIXED
    ? Math.atan(Math.tan(configuredHalfFov) / aspectRatio)
    : configuredHalfFov;
  const radius = clampDigitalTwinCameraRadius(camera.radius);
  const visibleWorldHeight = 2 * radius * Math.tan(verticalHalfFov);
  const sensitivityMultiplier = panSensitivityMultiplierByCamera.get(camera) ?? 1;

  camera.movement.panSpeed = visibleWorldHeight
    / cssViewportHeight
    * DIGITAL_TWIN_CAMERA_CONTROL_STANDARD.pan.screenPixelsPerPointerPixelAtDefault
    * sensitivityMultiplier;
}

/** 将灵敏度映射为明确的角度/像素、屏幕空间平移倍率和半径百分比缩放。 */
export function applyDigitalTwinCameraSensitivity(
  camera: ArcRotateCamera,
  settings: DigitalTwinCameraSensitivity,
): void {
  const rotateMultiplier = getSensitivityMultiplier(settings.rotate);
  const panMultiplier = getSensitivityMultiplier(settings.pan);
  const zoomMultiplier = getSensitivityMultiplier(settings.zoom);
  const radiansPerPixel = DIGITAL_TWIN_CAMERA_CONTROL_STANDARD.rotation.radiansPerPixelAtDefault
    * rotateMultiplier;

  for (const entry of camera.movement.input.getEntries('pointer', 'rotate')) {
    entry.sensitivityX = radiansPerPixel;
    entry.sensitivityY = radiansPerPixel;
    delete entry.sensitivity;
  }
  for (const entry of camera.movement.input.getEntries('pointer', 'pan')) {
    entry.sensitivity = 1;
    delete entry.sensitivityX;
    delete entry.sensitivityY;
  }

  // 同步旧属性，保证 Babylon 内部仍使用 legacy fallback 的触摸路径获得相同幅度。
  camera.angularSensibilityX = 1 / radiansPerPixel;
  camera.angularSensibilityY = 1 / radiansPerPixel;
  camera.panningSensibility = 1;
  camera.wheelDeltaPercentage = DIGITAL_TWIN_CAMERA_CONTROL_STANDARD.wheel.radiusPercentagePerStepAtDefault
    * zoomMultiplier;
  // 像素灵敏度已经写进 inputMap；运动层保持 1，避免再乘一次把发布 Viewer 拖拽放大。
  camera.movement.rotationXSpeed = 1;
  camera.movement.rotationYSpeed = 1;
  camera.movement.zoomSpeed = 1;
  panSensitivityMultiplierByCamera.set(camera, panMultiplier);
  syncDigitalTwinCameraPanScale(camera);
}

/** 一次性应用相机运动标准；调用方应在 attachControl 之后执行，避免重绑恢复 Babylon 默认键位。 */
export function applyDigitalTwinCameraControlStandard(
  camera: ArcRotateCamera,
  settings: DigitalTwinCameraSensitivity,
): void {
  applyDigitalTwinCameraInputMap(camera);
  syncDigitalTwinCameraNearPlane(camera);
  camera.lowerRadiusLimit = DIGITAL_TWIN_CAMERA_CONTROL_STANDARD.zoom.minRadiusMeters;
  camera.zoomToMouseLocation = DIGITAL_TWIN_CAMERA_CONTROL_STANDARD.wheel.zoomToMouseLocation;
  applyDigitalTwinCameraSensitivity(camera, settings);
}

/**
 * 绑定 Babylon 相机控制，并在其兼容参数写入完成后恢复数字孪生键位。
 * 视角动画等流程重新 attachControl 时必须复用此入口，避免默认右键平移覆盖中键平移。
 */
export function attachDigitalTwinCameraControl(
  camera: ArcRotateCamera,
  settings: DigitalTwinCameraSensitivity,
): void {
  camera.attachControl(
    true,
    DIGITAL_TWIN_CAMERA_CONTROL_STANDARD.pointer.alternatePanRequiresCtrl,
    DIGITAL_TWIN_CAMERA_CONTROL_STANDARD.pointer.panButton,
  );
  applyDigitalTwinCameraControlStandard(camera, settings);
}

/** 判断指针会话前后是否发生有效位姿变化，让模型表面上的拖拽优先控制视角。 */
export function hasDigitalTwinCameraPoseChanged(
  before: DigitalTwinCameraPose | null,
  after: DigitalTwinCameraPose | null,
): boolean {
  if (!before || !after) return false;
  const epsilon = DIGITAL_TWIN_CAMERA_CONTROL_STANDARD.selection.poseChangeEpsilon;

  return (
    Math.abs(after.alpha - before.alpha) > epsilon
    || Math.abs(after.beta - before.beta) > epsilon
    || Math.abs(after.radius - before.radius) > epsilon
    || Math.abs(after.target.x - before.target.x) > epsilon
    || Math.abs(after.target.y - before.target.y) > epsilon
    || Math.abs(after.target.z - before.target.z) > epsilon
  );
}

/** 判断相机是否已累计本帧输入，覆盖快速微拖拽尚未刷新到位姿的窗口。 */
export function hasPendingDigitalTwinCameraInput(camera: ArcRotateCamera | null): boolean {
  const movement = camera?.movement;
  if (!movement) return false;
  const epsilon = DIGITAL_TWIN_CAMERA_CONTROL_STANDARD.selection.poseChangeEpsilon;

  return (
    movement.activeInput
    || Math.abs(movement.zoomAccumulatedPixels) > epsilon
    || movement.panAccumulatedPixels.lengthSquared() > epsilon
    || movement.rotationAccumulatedPixels.lengthSquared() > epsilon
  );
}
