import type { Command } from './Command.ts';
import type { SceneDocument } from '../model/SceneDocument.ts';
import {
  cloneSceneSlotInteractionSettings,
  normalizeSceneSlotInteractionSettings,
  type SceneSlotInteractionSettings,
} from '../model/sceneSlotInteraction.ts';

function replaceSceneSlotInteraction(
  scene: SceneDocument,
  value: SceneSlotInteractionSettings | undefined,
): SceneDocument {
  const nextSettings = { ...scene.sceneSettings };
  if (value === undefined) {
    delete nextSettings.slotInteraction;
  } else {
    nextSettings.slotInteraction = cloneSceneSlotInteractionSettings(value);
  }
  return {
    ...scene,
    sceneSettings: nextSettings,
  };
}

/** 每条命令保留独立配置快照，撤销仅还原货格交互配置，不回滚相机、开场及其他场景设置。 */
export function updateSceneSlotInteractionCommand(
  before: SceneSlotInteractionSettings | undefined,
  after: SceneSlotInteractionSettings | undefined,
  label = '修改虚拟货格交互配置',
): Command {
  const previous = normalizeSceneSlotInteractionSettings(before);
  const next = normalizeSceneSlotInteractionSettings(after);
  return {
    label,
    execute: (scene) => replaceSceneSlotInteraction(scene, next),
    undo: (scene) => replaceSceneSlotInteraction(scene, previous),
  };
}
