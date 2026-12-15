type PaintingLineSimulation = {
  sceneSessionId: string;
  entityId: string;
  runId: number;
};

let active: PaintingLineSimulation | null = null;
let nextRunId = 0;
const diagnostics = new Map<string, string>();
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) listener();
}

/** 编辑态模拟只存在于当前场景会话，不进入场景文档、撤销历史或发布包。 */
export const paintingLineSimulationSession = {
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  },
  start(sceneSessionId: string, entityId: string): void {
    active = { sceneSessionId, entityId, runId: ++nextRunId };
    diagnostics.set(entityId, '正在等待小车模型和路线准备完成。');
    notify();
  },
  stop(entityId: string): void {
    if (active?.entityId !== entityId) return;
    active = null;
    diagnostics.set(entityId, '模拟已停止，小车已恢复编辑姿态。');
    notify();
  },
  isActive(entityId: string): boolean {
    return active?.entityId === entityId;
  },
  getRunId(entityId: string): number {
    return active?.entityId === entityId ? active.runId : 0;
  },
  getSceneSessionId(entityId: string): string | null {
    return active?.entityId === entityId ? active.sceneSessionId : null;
  },
  setDiagnostic(entityId: string, message: string): void {
    if (diagnostics.get(entityId) === message) return;
    diagnostics.set(entityId, message);
    notify();
  },
  getDiagnostic(entityId: string): string {
    return diagnostics.get(entityId) ?? '';
  },
  remove(entityId: string): void {
    const diagnosticRemoved = diagnostics.delete(entityId);
    const simulationRemoved = active?.entityId === entityId;
    if (simulationRemoved) active = null;
    if (diagnosticRemoved || simulationRemoved) notify();
  },
};
