import type { Command } from './Command.ts';
import type { Entity } from '../model/Entity.ts';
import type { SceneDocument } from '../model/SceneDocument.ts';
import {
  cloneSceneGisConfig,
  normalizeSceneGisConfig,
  type SceneGisConfig,
} from '../model/sceneGis.ts';
import {
  getSceneLightingConfig,
  normalizeSceneLightingConfig,
} from '../../../electron/shared/sceneLightingConfig.ts';

function replaceSceneGis(
  scene: SceneDocument,
  value: SceneGisConfig | undefined,
): SceneDocument {
  const nextSettings = { ...scene.sceneSettings };
  if (value === undefined) {
    delete nextSettings.gis;
  } else {
    nextSettings.gis = cloneSceneGisConfig(value);
  }
  return {
    ...scene,
    sceneSettings: nextSettings,
  };
}

/**
 * 更新场景级 GIS 配置的可撤销命令；每条命令持有独立快照，
 * 撤销仅还原 `sceneSettings.gis`，不影响相机、光照及其他设置。
 */
export function updateSceneGisCommand(
  before: SceneGisConfig | undefined,
  after: SceneGisConfig | undefined,
  label = '修改 GIS 地理融合配置',
): Command {
  const previous = normalizeSceneGisConfig(before);
  const next = normalizeSceneGisConfig(after);
  return {
    label,
    execute: (scene) => replaceSceneGis(scene, next),
    undo: (scene) => replaceSceneGis(scene, previous),
  };
}

/** 根据地理锚点与日期同步真实物理太阳方位角与高度角到主光源的可撤销命令。 */
export function syncSceneGisSolarAnglesCommand(
  azimuthDegrees: number,
  elevationDegrees: number,
  label = '按 GIS 锚点同步真实太阳角',
): Command {
  let capturedBefore: ReturnType<typeof getSceneLightingConfig> | null = null;
  const clampedAzimuth = Math.round((((azimuthDegrees % 360) + 360) % 360) * 100) / 100;
  const clampedElevation = Math.round(Math.max(-90, Math.min(90, elevationDegrees)) * 100) / 100;

  return {
    label,
    execute: (scene) => {
      const current = getSceneLightingConfig(scene);
      capturedBefore ??= structuredClone(current);
      const nextLighting = normalizeSceneLightingConfig({
        ...current,
        main: {
          ...current.main,
          source: 'managed',
          enabled: true,
          azimuthDegrees: clampedAzimuth,
          elevationDegrees: clampedElevation,
        },
      });
      return {
        ...scene,
        sceneSettings: {
          ...scene.sceneSettings,
          lighting: nextLighting,
        },
      };
    },
    undo: (scene) => {
      if (!capturedBefore) return scene;
      return {
        ...scene,
        sceneSettings: {
          ...scene.sceneSettings,
          lighting: structuredClone(capturedBefore),
        },
      };
    },
  };
}

/** 将从 GeoJSON 导出的光墙围栏实体（单个或多个）以原子事务写入场景并支持一键撤销。 */
export function createLightWallFencesFromGisCommand(
  entitiesToAdd: readonly Entity[],
  label = '从 GeoJSON 生成光墙围栏实体',
): Command {
  const snapshots = entitiesToAdd.map((entity) => structuredClone(entity));
  let previousSelectedId: string | null = null;

  return {
    label,
    execute: (scene) => {
      previousSelectedId = scene.selectedEntityId;
      if (snapshots.length === 0) return scene;
      const nextEntities = { ...scene.entities };
      const nextIds = [...scene.entityIds];
      for (const item of snapshots) {
        nextEntities[item.id] = structuredClone(item);
        if (!nextIds.includes(item.id)) nextIds.push(item.id);
      }
      return {
        ...scene,
        entities: nextEntities,
        entityIds: nextIds,
        selectedEntityId: snapshots[snapshots.length - 1].id,
      };
    },
    undo: (scene) => {
      if (snapshots.length === 0) return scene;
      const removeSet = new Set(snapshots.map((item) => item.id));
      const nextEntities = { ...scene.entities };
      for (const id of removeSet) delete nextEntities[id];
      const nextIds = scene.entityIds.filter((id) => !removeSet.has(id));
      return {
        ...scene,
        entities: nextEntities,
        entityIds: nextIds,
        selectedEntityId: previousSelectedId && nextEntities[previousSelectedId] ? previousSelectedId : null,
      };
    },
  };
}
