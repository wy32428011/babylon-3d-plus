import type { AuthoringProject } from '../authoring/types';

export interface ParametricWorkbenchSessionHook {
  getProject: () => AuthoringProject | null;
  getSelectedNodeIds?: () => string[];
  applyProjectMutation: (
    mutate: (draft: AuthoringProject) => void,
    label?: string,
  ) => void;
  canUndo?: () => boolean;
  canRedo?: () => boolean;
  undo?: () => void;
  redo?: () => void;
}

let activeWorkbenchSessionHook: ParametricWorkbenchSessionHook | null = null;
const workbenchSessionListeners = new Set<() => void>();

export function notifyParametricWorkbenchSessionChanged(): void {
  for (const listener of workbenchSessionListeners) {
    try {
      listener();
    } catch {
      // 忽略单个订阅方渲染异常
    }
  }
}

export function subscribeParametricWorkbenchSession(listener: () => void): () => void {
  workbenchSessionListeners.add(listener);
  return () => {
    workbenchSessionListeners.delete(listener);
  };
}

/**
 * 注册或注销当前活跃的独立参数化工作台（ParametricWorkbench）会话钩子。
 * 独立轻量文件避免 ParametricWorkbench 同步打入大型智能体引擎代码。
 */
export function registerParametricWorkbenchSessionHook(
  hook: ParametricWorkbenchSessionHook | null,
): () => void {
  activeWorkbenchSessionHook = hook;
  notifyParametricWorkbenchSessionChanged();
  return () => {
    if (activeWorkbenchSessionHook === hook) {
      activeWorkbenchSessionHook = null;
      notifyParametricWorkbenchSessionChanged();
    }
  };
}

export function getRegisteredParametricWorkbenchSessionHook(): ParametricWorkbenchSessionHook | null {
  return activeWorkbenchSessionHook;
}
