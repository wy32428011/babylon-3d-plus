import type { SkyboxEnvironmentResource } from '../../../electron/shared/sceneSkyboxContract';
import {
  getSceneSkyboxSettings,
  type SceneDocument,
  type SceneSkyboxSettings,
} from '../model/SceneDocument';
import type { EditorState } from '../store/slices/editorStoreTypes';

export function selectProjectPanelSceneId(state: EditorState): string {
  return state.scene.id;
}

export function selectProjectPanelActiveEnvironmentVariantUrl(state: EditorState): string | null {
  return state.scene.sceneSettings.environment?.activeVariantUrl ?? null;
}

export function selectProjectPanelHasEnvironment(state: EditorState): boolean {
  return Boolean(state.scene.sceneSettings.environment);
}

function areSkyboxEnvironmentResourcesEqual(
  left: SkyboxEnvironmentResource | undefined,
  right: SkyboxEnvironmentResource | undefined,
): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  return left.version === right.version
    && left.format === right.format
    && left.sourceSha256 === right.sourceSha256
    && left.sourceRevision === right.sourceRevision
    && left.recipeKey === right.recipeKey
    && left.sha256 === right.sha256
    && left.byteLength === right.byteLength
    && left.faceSize === right.faceSize
    && left.sourceUrl === right.sourceUrl
    && left.sourcePath === right.sourcePath
    && left.packagePath === right.packagePath;
}

/** 浅比较两份归一化天空盒设置是否完全等价，用于阻断无关场景编辑引发的 ProjectPanel 重渲染。 */
export function areSceneSkyboxSettingsShallowEqual(
  left: SceneSkyboxSettings | null,
  right: SceneSkyboxSettings | null,
): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  return left.sourceAvailable === right.sourceAvailable
    && left.packagePath === right.packagePath
    && left.sourcePath === right.sourcePath
    && left.sourceUrl === right.sourceUrl
    && left.assetRevision === right.assetRevision
    && left.dataPlatformResourceId === right.dataPlatformResourceId
    && left.format === right.format
    && left.rotationDegrees === right.rotationDegrees
    && left.intensity === right.intensity
    && left.resolution === right.resolution
    && areSkyboxEnvironmentResourcesEqual(left.environment, right.environment);
}

/**
 * 创建带单槽浅比较记忆化的天空盒 selector：
 * 相同 SceneDocument 直接 O(1) 返回；模型变换/灯光等无关编辑生成新 SceneDocument 时，
 * 若天空盒配置字段浅相等，仍返回上次恒等引用，避免触发 ProjectPanel 重渲染。
 */
export function createProjectPanelSkyboxSelector(): (state: EditorState) => SceneSkyboxSettings | null {
  let prevScene: SceneDocument | null = null;
  let prevSkybox: SceneSkyboxSettings | null = null;
  return (state: EditorState): SceneSkyboxSettings | null => {
    if (state.scene === prevScene) return prevSkybox;
    const next = getSceneSkyboxSettings(state.scene);
    prevScene = state.scene;
    if (areSceneSkyboxSettingsShallowEqual(prevSkybox, next)) {
      return prevSkybox;
    }
    prevSkybox = next;
    return next;
  };
}
