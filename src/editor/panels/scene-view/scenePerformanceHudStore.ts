import type { ScenePerformanceSnapshot } from '../../../runtime/babylon/ScenePerformanceMonitor';
import type { EditorPerformanceRunSnapshot } from '../../runtime/editorPerformanceRunSession';

export type ScenePerformanceHudStoreSnapshot = {
  readonly performanceSnapshot: ScenePerformanceSnapshot | null;
  readonly performanceRunSnapshot: EditorPerformanceRunSnapshot | null;
};

export type ScenePerformanceHudStore = {
  subscribe: (listener: () => void) => () => void;
  getSnapshot: () => ScenePerformanceHudStoreSnapshot;
  /** 当 HUD 隐藏且仅需展示已停止的报告按钮时，返回剥离了 1Hz performanceSnapshot 的稳定快照，阻断后台空转重绘。 */
  getStoppedReportOnlySnapshot: () => ScenePerformanceHudStoreSnapshot;
  setPerformanceSnapshot: (snapshot: ScenePerformanceSnapshot | null) => void;
  setPerformanceRunSnapshot: (snapshot: EditorPerformanceRunSnapshot | null) => void;
  reset: () => void;
};

const EMPTY_SNAPSHOT: ScenePerformanceHudStoreSnapshot = Object.freeze({
  performanceSnapshot: null,
  performanceRunSnapshot: null,
});

/** 零依赖外部存储，将 1Hz 性能监控快照从 SceneViewPanel 顶层状态解耦，阻断后台空转重绘。 */
export function createScenePerformanceHudStore(): ScenePerformanceHudStore {
  let snapshot: ScenePerformanceHudStoreSnapshot = EMPTY_SNAPSHOT;
  let stoppedOnlySnapshot: ScenePerformanceHudStoreSnapshot = EMPTY_SNAPSHOT;
  const listeners = new Set<() => void>();

  const emit = (): void => {
    for (const listener of listeners) listener();
  };

  const updateStoppedOnlyCache = (
    nextRunSnapshot: EditorPerformanceRunSnapshot | null,
  ): void => {
    if (nextRunSnapshot?.phase !== 'stopped') {
      stoppedOnlySnapshot = EMPTY_SNAPSHOT;
      return;
    }
    if (stoppedOnlySnapshot.performanceRunSnapshot === nextRunSnapshot) return;
    stoppedOnlySnapshot = Object.freeze({
      performanceSnapshot: null,
      performanceRunSnapshot: nextRunSnapshot,
    });
  };

  return {
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => snapshot,
    getStoppedReportOnlySnapshot: () => stoppedOnlySnapshot,
    setPerformanceSnapshot: (nextPerformanceSnapshot) => {
      if (Object.is(snapshot.performanceSnapshot, nextPerformanceSnapshot)) return;
      snapshot = {
        performanceSnapshot: nextPerformanceSnapshot,
        performanceRunSnapshot: snapshot.performanceRunSnapshot,
      };
      emit();
    },
    setPerformanceRunSnapshot: (nextPerformanceRunSnapshot) => {
      if (Object.is(snapshot.performanceRunSnapshot, nextPerformanceRunSnapshot)) return;
      snapshot = {
        performanceSnapshot: snapshot.performanceSnapshot,
        performanceRunSnapshot: nextPerformanceRunSnapshot,
      };
      updateStoppedOnlyCache(nextPerformanceRunSnapshot);
      emit();
    },
    reset: () => {
      if (snapshot.performanceSnapshot === null && snapshot.performanceRunSnapshot === null) return;
      snapshot = EMPTY_SNAPSHOT;
      stoppedOnlySnapshot = EMPTY_SNAPSHOT;
      emit();
    },
  };
}
