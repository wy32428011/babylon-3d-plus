import type { SceneRuntimeModelLoadProgress } from '../runtime/babylon/SceneRuntime';
import type { ModelEntranceSnapshot } from '../runtime/babylon/ModelEntranceRuntime';

export type PlayerLoadingProgressInput = {
  /** 当前启动阶段。 */
  phase: 'loading' | 'ready' | 'blocked';
  /** 启动阶段（配置、场景文档、引擎创建等）已完成的百分比。 */
  startupPercent: number;
  /** 场景模型/环境资源加载进度；尚无加载单元时为 null。 */
  modelLoadProgress: Pick<
    SceneRuntimeModelLoadProgress,
    'completedCount' | 'currentFile' | 'loading' | 'percent' | 'totalCount'
  > | null;
  /** 首次场景加载是否已全部结算；结算后按需加载（如 MQTT 货物模板）不再弹出蒙版。 */
  initialLoadCompleted: boolean;
  /** 启动阶段文案（runtime-config.json 的 page.loadingText）。 */
  message: string;
  entrancePreparation?: Pick<ModelEntranceSnapshot, 'status' | 'preparedBindingCount' | 'totalBindingCount'> | null;
};

export type PlayerLoadingProgress = {
  /** 是否应显示全屏加载蒙版。 */
  visible: boolean;
  /** 0-100 的总体进度。 */
  percent: number;
  /** 蒙版标题。 */
  label: string;
  /** 蒙版详情；无在途加载时为 null。 */
  detail: string | null;
};

/** 仅格式化加载详情；先移除 URL 后缀，再安全解码中文文件名，避免裸 %XX 编码串或 query 暴露到进度页。 */
export function formatLoadingFileName(currentFile: string | null): string {
  const raw = (currentFile ?? '').trim();
  if (!raw) return '';
  const withoutSuffix = raw.split(/[?#]/, 1)[0];
  let decoded = withoutSuffix;
  for (let round = 0; round < 2; round += 1) {
    if (!/%[0-9a-f]{2}/i.test(decoded)) break;
    try {
      const next = decodeURIComponent(decoded);
      if (next === decoded) break;
      decoded = next;
    } catch {
      // 旧资源可能含有裸 % 或不完整转义，保留上一次有效文本，避免显示文案异常阻断场景加载。
      break;
    }
  }
  return decoded;
}

/** 合并主进度详情与慢加载监控提示，避免正常加载阶段重复显示同一文件名。 */
export function formatPlayerLoadingDetail(
  maskDetail: string | null,
  initialLoadNotice: string,
): string {
  const primary = maskDetail?.trim() ?? '';
  const notice = initialLoadNotice.trim();
  if (!notice) return primary;
  if (!primary) return notice;
  const isWarning = notice.startsWith('加载较慢');
  if (!isWarning && notice.startsWith('加载模型资源')) return primary;
  if (primary.includes(notice)) return primary;
  return `${primary} · ${notice}`;
}

/**
 * 计算发布 Viewer 首次加载蒙版的状态。
 * 启动阶段按固定里程碑推进，模型/环境资源加载开始后由实际进度单元接管剩余百分比。
 */
export function computePlayerLoadingProgress(
  input: PlayerLoadingProgressInput,
): PlayerLoadingProgress {
  const { phase, startupPercent, modelLoadProgress, initialLoadCompleted, message } = input;
  const modelPercent = modelLoadProgress
    ? Math.min(1, Math.max(0, modelLoadProgress.percent))
    : (phase === 'ready' ? 1 : 0);
  const percent = Math.round(startupPercent + (100 - startupPercent) * modelPercent);
  const loadingInProgress = modelLoadProgress?.loading === true
    && modelLoadProgress.totalCount > 0
    && !initialLoadCompleted;
  const verifyingRender = phase === 'ready' && !initialLoadCompleted && !loadingInProgress;
  const preparingEntrance = !initialLoadCompleted && input.entrancePreparation?.status === 'preparing';
  const visible = phase !== 'blocked' && (phase !== 'ready' || loadingInProgress || verifyingRender);
  const currentFile = loadingInProgress ? formatLoadingFileName(modelLoadProgress.currentFile) : '';
  const detail = loadingInProgress
    ? `模型 ${modelLoadProgress.completedCount}/${modelLoadProgress.totalCount}`
      + (currentFile ? ` · ${currentFile}` : '')
    : null;
  return {
    visible,
    percent: Math.max(0, Math.min(initialLoadCompleted ? 100 : 99, percent)),
    label: preparingEntrance ? '正在准备入场材质' : verifyingRender ? '正在验证场景首帧' : loadingInProgress ? '正在加载场景模型' : message,
    detail: preparingEntrance ? `入场网格 ${input.entrancePreparation!.preparedBindingCount}/${input.entrancePreparation!.totalBindingCount}`
      : verifyingRender ? '模型资源已准备，等待材质与实际渲染完成…' : detail,
  };
}
