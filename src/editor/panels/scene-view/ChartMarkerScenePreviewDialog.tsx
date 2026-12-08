import { memo } from 'react';

type ChartMarkerScenePreviewDialogProps = {
  previewSceneUrl: string;
  onClose: () => void;
};

/** 预览模式下图表立标触发的场景切换嵌入式预审弹窗。 */
export const ChartMarkerScenePreviewDialog = memo(function ChartMarkerScenePreviewDialog({
  previewSceneUrl,
  onClose,
}: ChartMarkerScenePreviewDialogProps) {
  return (
    <div role="dialog" aria-label="场景切换预览" className="chart-marker-scene-preview">
      <div className="chart-marker-scene-preview-toolbar">
        <strong>场景切换预览</strong>
        <a href={previewSceneUrl} target="_blank" rel="noopener noreferrer">新窗口打开</a>
        <button type="button" onClick={onClose}>返回预览</button>
        <span>页面空白时，目标场景可能不允许嵌入。</span>
      </div>
      <iframe
        title="目标场景预览"
        src={previewSceneUrl}
        sandbox="allow-scripts allow-same-origin allow-forms allow-pointer-lock allow-popups"
      />
    </div>
  );
});
