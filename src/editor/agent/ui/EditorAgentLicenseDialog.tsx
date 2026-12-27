import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type DragEvent,
  type FormEvent,
} from 'react';
import {
  EDITOR_AGENT_LICENSE_PRODUCT_CODE,
  hasEditorAgentFeature,
  type EditorAgentLicenseStatusSnapshot,
} from '../../../../electron/shared/editorAgent';
import { copyTextToClipboard } from '../../license/licenseUiUtils';
import { APPLICATION_NAME, BrandLogo } from '../../ui/BrandLogo';
import { IconAgentSpark } from '../../ui/PrismIcons';
import {
  getWindowEditorAgentApi,
  useAgentLicenseLiteStore,
} from '../store/agentLicenseLiteStore';
import {
  EDITOR_AGENT_FEATURE_CATALOG,
  EDITOR_AGENT_STATUS_UI,
  extractAgentIpcErrorMessage,
  formatAgentBindingMode,
  formatAgentLicenseDateTime,
  formatAgentLicenseEdition,
  formatAgentLicenseSource,
  formatAgentRemainingDays,
  precheckAgentLicenseKeyInput,
  validateAgentLicenseFileMeta,
} from './agentUiUtils';
import '../../license/EditorLicenseDialog.css';

export interface EditorAgentLicenseDialogProps {
  open: boolean;
  onClose: () => void;
}

type ImportedFileDraft = {
  fileName: string;
  content: string;
};

/**
 * 数字孪生 3D 编辑器智能体独立离线商业授权对话框（productCode: zending-3d-editor-agent）：
 * - 与基础编辑器商业授权（zending-3d-editor）彻底独立，非阻塞式开关；
 * - 未授权时悬浮球与智能体面板完全隐身，激活成功当场免重启实时解锁悬浮球！
 */
export function EditorAgentLicenseDialog({ open, onClose }: EditorAgentLicenseDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const submitButtonRef = useRef<HTMLButtonElement>(null);
  const copyTimerRef = useRef<number | null>(null);

  const status = useAgentLicenseLiteStore((s) => s.licenseStatus);
  const statusError = useAgentLicenseLiteStore((s) => s.licenseError);
  const setLicenseStatus = useAgentLicenseLiteStore((s) => s.setLicenseStatus);
  const setDrawerOpen = useAgentLicenseLiteStore((s) => s.setDrawerOpen);

  const [licenseDraft, setLicenseDraft] = useState('');
  const [importedFile, setImportedFile] = useState<ImportedFileDraft | null>(null);
  const [isDraggingFile, setDraggingFile] = useState(false);
  const [isSubmitting, setSubmitting] = useState(false);
  const [isPickingFile, setPickingFile] = useState(false);
  const [isDeactivating, setDeactivating] = useState(false);
  const [isRefreshing, setRefreshing] = useState(false);
  const [copiedMachineCode, setCopiedMachineCode] = useState(false);
  const [showRenewPanel, setShowRenewPanel] = useState(false);
  const [showDeactivateConfirm, setShowDeactivateConfirm] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [formSuccess, setFormSuccess] = useState<string | null>(null);

  const isLicensed = Boolean(status?.licensed);
  const isBusy = isSubmitting || isPickingFile || isDeactivating || isRefreshing;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open) {
      const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      if (!dialog.open) dialog.showModal();
      return () => {
        if (dialog.open) dialog.close();
        if (previous?.isConnected) previous.focus();
      };
    }
    if (dialog.open) dialog.close();
    return undefined;
  }, [open]);

  useEffect(() => {
    if (!open) return;
    setFormError(null);
    setFormSuccess(null);
    setShowDeactivateConfirm(false);
    setShowRenewPanel(!status?.licensed);
    const api = getWindowEditorAgentApi();
    if (api) {
      void api
        .getLicenseStatus()
        .then((latest) => setLicenseStatus(latest))
        .catch(() => undefined);
    }
  }, [open, setLicenseStatus, status?.licensed]);

  useEffect(
    () => () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
    },
    [],
  );

  const handleCopyMachineCode = useCallback(async () => {
    const machineCode = status?.machineCode?.trim() ?? '';
    if (!machineCode) return;
    const copied = await copyTextToClipboard(machineCode);
    if (!copied) {
      setFormError('未能自动写入剪贴板，请手动选中机器码按 Ctrl+C 复制。');
      return;
    }
    setCopiedMachineCode(true);
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    copyTimerRef.current = window.setTimeout(() => {
      setCopiedMachineCode(false);
      copyTimerRef.current = null;
    }, 2500);
  }, [status?.machineCode]);

  const handleRefreshStatus = useCallback(async () => {
    const api = getWindowEditorAgentApi();
    if (!api || isBusy) return;
    setRefreshing(true);
    setFormError(null);
    try {
      const latest = await api.getLicenseStatus();
      setLicenseStatus(latest);
    } catch (error) {
      setFormError(extractAgentIpcErrorMessage(error, '刷新智能体授权状态失败。'));
    } finally {
      setRefreshing(false);
    }
  }, [isBusy, setLicenseStatus]);

  const handlePickFile = useCallback(async () => {
    const api = getWindowEditorAgentApi();
    if (!api || isBusy) return;
    setPickingFile(true);
    setFormError(null);
    setFormSuccess(null);
    try {
      const result = await api.pickLicenseFileContent();
      if (result.canceled) return;
      if (result.errorMessage || result.content === null) {
        setFormError(
          result.errorMessage ?? '读取智能体授权文件失败，请确认为有效 .lic 或 .txt 文本文件。',
        );
        return;
      }
      const trimmed = result.content.trim();
      setLicenseDraft(trimmed);
      setImportedFile(result.fileName ? { fileName: result.fileName, content: trimmed } : null);
      setFormSuccess(
        result.fileName
          ? `已载入智能体授权文件「${result.fileName}」，点击下方激活按钮即可验签解锁。`
          : '已载入授权文件内容，点击下方激活按钮即可验签解锁。',
      );
      window.requestAnimationFrame(() => submitButtonRef.current?.focus());
    } catch (error) {
      setFormError(extractAgentIpcErrorMessage(error, '读取智能体授权文件失败。'));
    } finally {
      setPickingFile(false);
    }
  }, [isBusy]);

  const handleDragOver = useCallback(
    (event: DragEvent<HTMLDivElement>) => {
      event.preventDefault();
      event.stopPropagation();
      if (!isDraggingFile) setDraggingFile(true);
    },
    [isDraggingFile],
  );

  const handleDragLeave = useCallback((event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
    setDraggingFile(false);
  }, []);

  const handleDropFile = useCallback(
    (event: DragEvent<HTMLDivElement>) => {
      event.preventDefault();
      event.stopPropagation();
      setDraggingFile(false);
      if (isBusy) return;

      const file = event.dataTransfer?.files?.[0];
      if (!file) return;
      const check = validateAgentLicenseFileMeta({ name: file.name, size: file.size });
      if (!check.ok) {
        setFormError(check.message);
        setFormSuccess(null);
        return;
      }
      setFormError(null);
      setFormSuccess(null);
      void file
        .text()
        .then((content) => {
          const trimmed = content.trim();
          const precheck = precheckAgentLicenseKeyInput(trimmed);
          setLicenseDraft(trimmed);
          setImportedFile({ fileName: file.name, content: trimmed });
          if (!precheck.ok) {
            setFormError(precheck.message);
            return;
          }
          setFormSuccess(`已拖入文件「${file.name}」，点击下方激活按钮即可完成验签。`);
          window.requestAnimationFrame(() => submitButtonRef.current?.focus());
        })
        .catch((error: unknown) => {
          setFormError(extractAgentIpcErrorMessage(error, '读取拖入的智能体授权文件失败。'));
        });
    },
    [isBusy],
  );

  const handleSubmitActivation = useCallback(
    async (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      if (isBusy) return;

      const precheck = precheckAgentLicenseKeyInput(licenseDraft);
      if (!precheck.ok) {
        setFormError(precheck.message);
        setFormSuccess(null);
        textareaRef.current?.focus();
        return;
      }

      const api = getWindowEditorAgentApi();
      if (!api) {
        setFormError('离线验签激活需要在 Electron 桌面应用中使用。');
        return;
      }

      setSubmitting(true);
      setFormError(null);
      setFormSuccess(null);
      try {
        const useFileApi = Boolean(importedFile && importedFile.content === licenseDraft.trim());
        const result =
          useFileApi && importedFile
            ? await api.activateLicenseFromFileContent({
                fileName: importedFile.fileName,
                content: licenseDraft,
              })
            : await api.activateLicense({ licenseKey: precheck.normalizedKey });

        if (result.status) {
          setLicenseStatus(result.status);
        }

        if (!result.ok || !result.status.licensed) {
          setFormError(
            result.errorMessage ||
              result.status?.message ||
              '智能体激活码验签未通过，请确认使用的是 zending-3d-editor-agent 专属离线授权码。',
          );
          return;
        }

        setLicenseDraft('');
        setImportedFile(null);
        setShowRenewPanel(false);
        setFormError(null);
        setFormSuccess('智能体离线数字签名授权已验证通过！右下角智能体星核悬浮球已免重启实时解锁。');
      } catch (error) {
        setFormError(extractAgentIpcErrorMessage(error, '智能体授权激活失败，请稍后重试。'));
      } finally {
        setSubmitting(false);
      }
    },
    [importedFile, isBusy, licenseDraft, setLicenseStatus],
  );

  const handleConfirmDeactivate = useCallback(async () => {
    const api = getWindowEditorAgentApi();
    if (!api || isBusy) return;
    setDeactivating(true);
    setFormError(null);
    setFormSuccess(null);
    try {
      const result = await api.deactivateLicense();
      setShowDeactivateConfirm(false);
      setLicenseStatus(result.status);
      if (result.status.licensed) {
        setFormSuccess('已移除本机智能体激活记录；但检测到外部旁置授权文件仍处于生效状态。');
      } else {
        setShowRenewPanel(true);
        setFormSuccess('已停用本机智能体授权，悬浮球与智能体入口已自动收起隐藏（基础编辑器不受影响）。');
      }
    } catch (error) {
      setFormError(extractAgentIpcErrorMessage(error, '停用本机智能体授权失败。'));
    } finally {
      setDeactivating(false);
    }
  }, [isBusy, setLicenseStatus]);

  if (!open) return null;

  const currentStatus = status?.status ?? 'UNLICENSED';
  const statusUi = EDITOR_AGENT_STATUS_UI[currentStatus];
  const isExpiringSoon = currentStatus === 'EXPIRING_SOON' || Boolean(status?.expiringSoon);

  const renderFeatureMatrix = (snapshot: EditorAgentLicenseStatusSnapshot | null) => (
    <section
      aria-label="智能体功能包授权清单"
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 8,
        padding: '12px 14px',
        borderRadius: 8,
        background: 'rgb(15 22 34 / 72%)',
        border: '1px solid rgb(148 179 219 / 18%)',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
        <strong style={{ fontSize: 13, color: '#eef4fc' }}>智能体功能包开通矩阵</strong>
        <code style={{ fontSize: 11, color: '#98acc7' }}>产品标识：{EDITOR_AGENT_LICENSE_PRODUCT_CODE}</code>
      </div>
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
          gap: 8,
        }}
      >
        {EDITOR_AGENT_FEATURE_CATALOG.map((item) => {
          const enabled = hasEditorAgentFeature(snapshot, item.code);
          return (
            <div
              key={item.code}
              data-feature-code={item.code}
              data-feature-enabled={enabled ? 'true' : 'false'}
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 3,
                padding: '8px 10px',
                borderRadius: 6,
                border: enabled
                  ? '1px solid rgb(56 189 248 / 45%)'
                  : '1px solid rgb(148 179 219 / 14%)',
                background: enabled ? 'rgb(14 116 144 / 18%)' : 'rgb(13 18 27 / 45%)',
                opacity: snapshot?.licensed && !enabled ? 0.58 : 1,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                <span style={{ fontSize: 12, fontWeight: 600, color: enabled ? '#e0f2fe' : '#cbd5e1' }}>
                  {item.title}
                </span>
                <span
                  style={{
                    padding: '1px 6px',
                    borderRadius: 999,
                    fontSize: 10,
                    fontWeight: 600,
                    color: enabled ? '#6ee7b7' : '#94a3b8',
                    background: enabled ? 'rgb(6 95 70 / 48%)' : 'rgb(30 41 59 / 60%)',
                  }}
                >
                  {enabled ? '已开通' : '未开通'}
                </span>
              </div>
              <span style={{ fontSize: 11, color: '#98acc7', lineHeight: 1.4 }}>{item.description}</span>
              <code style={{ fontSize: 10, color: '#64748b' }}>{item.code}</code>
            </div>
          );
        })}
      </div>
    </section>
  );

  const activationForm = (
    <form className="editor-license-form" onSubmit={(event) => void handleSubmitActivation(event)}>
      <div className="editor-license-field-header">
        <label htmlFor="editor-agent-license-key-input">
          {isLicensed ? '输入新的智能体离线激活码' : '智能体离线激活码'}
        </label>
        <div className="editor-license-field-tools">
          <button
            className="editor-license-btn editor-license-btn-sm"
            disabled={isBusy}
            onClick={() => void handlePickFile()}
            type="button"
          >
            {isPickingFile ? '读取中…' : '从 .lic 文件导入'}
          </button>
          {licenseDraft.length > 0 ? (
            <button
              className="editor-license-btn editor-license-btn-sm"
              disabled={isBusy}
              onClick={() => {
                setLicenseDraft('');
                setImportedFile(null);
                setFormError(null);
                setFormSuccess(null);
                textareaRef.current?.focus();
              }}
              type="button"
            >
              清空
            </button>
          ) : null}
        </div>
      </div>

      <div
        className={
          isDraggingFile
            ? 'editor-license-dropzone editor-license-dropzone-active'
            : 'editor-license-dropzone'
        }
        onDragLeave={handleDragLeave}
        onDragOver={handleDragOver}
        onDrop={handleDropFile}
      >
        <textarea
          ref={textareaRef}
          id="editor-agent-license-key-input"
          className="editor-license-textarea"
          autoFocus={!isLicensed}
          disabled={isBusy}
          placeholder="请粘贴智能体专属离线激活码（CDP-LIC-V2.xxxx.xxxx），或直接将 .lic / .txt 授权文件拖拽至此处"
          rows={4}
          spellCheck={false}
          value={licenseDraft}
          onChange={(event) => {
            setLicenseDraft(event.target.value);
            if (formError) setFormError(null);
            if (formSuccess) setFormSuccess(null);
          }}
        />
      </div>

      <p className="editor-license-field-hint">
        支持直接粘贴整段激活码或拖拽 `.lic` / `.txt` 离线授权文件（上限 64KB，仅接受产品码 `zending-3d-editor-agent`）。
      </p>

      <div className="editor-license-actions">
        {isLicensed ? (
          <button
            className="editor-license-btn"
            disabled={isBusy}
            onClick={() => setShowRenewPanel(false)}
            type="button"
          >
            收起
          </button>
        ) : null}
        <button
          ref={submitButtonRef}
          className="editor-license-btn editor-license-btn-primary"
          disabled={isBusy || licenseDraft.trim().length === 0}
          type="submit"
        >
          {isSubmitting ? '正在 Ed25519 验签并解锁…' : isLicensed ? '应用新激活码' : '立即激活智能体'}
        </button>
      </div>
    </form>
  );

  return (
    <dialog
      ref={dialogRef}
      className="editor-license-dialog"
      data-agent-license-dialog="true"
      role="dialog"
      aria-modal="true"
      aria-labelledby="editor-agent-license-dialog-title"
      onKeyDown={(event) => event.stopPropagation()}
      onCancel={(event) => {
        event.preventDefault();
        if (!isBusy) onClose();
      }}
    >
      <div className="editor-license-dialog-surface">
        <header className="editor-license-header">
          <div className="editor-license-header-main">
            <div className="editor-license-brand-row">
              <BrandLogo className="editor-license-brand-logo" surface="dark" />
              <span className="editor-license-brand-tag">AI AGENT · 独立智能体授权</span>
            </div>
            <div className="editor-license-title-row">
              <IconAgentSpark active={isLicensed} warning={isExpiringSoon} />
              <h2 id="editor-agent-license-dialog-title">数字孪生智能体商业授权</h2>
              <span className={`editor-license-badge editor-license-badge-${statusUi.tone}`}>
                {statusUi.label}
              </span>
            </div>
          </div>

          <button
            aria-label="关闭智能体授权窗口"
            className="editor-license-close-btn"
            disabled={isBusy}
            onClick={onClose}
            type="button"
          >
            ×
          </button>
        </header>

        <div className="editor-license-body">
          <div
            className={
              statusUi.tone === 'danger'
                ? 'editor-license-banner editor-license-banner-danger'
                : statusUi.tone === 'warning'
                  ? 'editor-license-banner editor-license-banner-warning'
                  : 'editor-license-lead'
            }
            role={statusUi.tone === 'danger' ? 'alert' : 'status'}
          >
            {statusUi.tone === 'danger' || statusUi.tone === 'warning' ? (
              <>
                <strong>{statusError ? '智能体授权状态读取异常' : statusUi.headline}</strong>
                <p>{statusError || status?.message || statusUi.guidance}</p>
              </>
            ) : (
              statusUi.guidance
            )}
          </div>

          {formError ? (
            <p className="editor-license-inline-error" role="alert">
              {formError}
            </p>
          ) : null}

          {formSuccess ? (
            <div
              className="editor-license-inline-success"
              role="status"
              aria-live="polite"
              style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}
            >
              <span>{formSuccess}</span>
              {isLicensed ? (
                <button
                  className="editor-license-btn editor-license-btn-sm editor-license-btn-primary"
                  onClick={() => {
                    onClose();
                    setDrawerOpen(true);
                  }}
                  type="button"
                >
                  立即打开智能体助手
                </button>
              ) : null}
            </div>
          ) : null}

          <section className="editor-license-machine-card" aria-label="本机机器码">
            <div className="editor-license-machine-meta">
              <span className="editor-license-machine-label">
                本机申请机器码（发送给管理员用于签发 zending-3d-editor-agent 授权）
              </span>
              <code className="editor-license-machine-code">
                {status?.machineCode || '正在获取本机机器码…'}
              </code>
            </div>
            <div style={{ display: 'flex', gap: 6 }}>
              <button
                className="editor-license-btn editor-license-btn-sm"
                disabled={isBusy}
                onClick={() => void handleRefreshStatus()}
                type="button"
              >
                {isRefreshing ? '刷新中…' : '刷新检测'}
              </button>
              <button
                className={
                  copiedMachineCode
                    ? 'editor-license-btn editor-license-btn-sm editor-license-btn-copied'
                    : 'editor-license-btn editor-license-btn-sm'
                }
                disabled={!status?.machineCode}
                onClick={() => void handleCopyMachineCode()}
                type="button"
              >
                {copiedMachineCode ? '已复制' : '一键复制'}
              </button>
            </div>
          </section>

          {renderFeatureMatrix(status)}

          {isLicensed && status ? (
            <>
              <dl className="editor-license-details-grid" aria-label="智能体授权详情">
                <div className="editor-license-detail-item">
                  <dt>授权客户</dt>
                  <dd>{status.customerName || '—'}</dd>
                </div>
                <div className="editor-license-detail-item">
                  <dt>授权版本</dt>
                  <dd>{formatAgentLicenseEdition(status.edition)}</dd>
                </div>
                <div className="editor-license-detail-item">
                  <dt>授权单号</dt>
                  <dd className="editor-license-detail-mono">{status.licenseId || '—'}</dd>
                </div>
                <div className="editor-license-detail-item">
                  <dt>设备绑定模式</dt>
                  <dd>{formatAgentBindingMode(status.machineBindingMode)}</dd>
                </div>
                <div className="editor-license-detail-item">
                  <dt>生效时间</dt>
                  <dd>{formatAgentLicenseDateTime(status.notBefore)}</dd>
                </div>
                <div className="editor-license-detail-item">
                  <dt>到期时间与剩余天数</dt>
                  <dd>
                    {formatAgentLicenseDateTime(status.expiresAt)}
                    {status.remainingDays !== null
                      ? `（${formatAgentRemainingDays(status.remainingDays, currentStatus)}）`
                      : ''}
                  </dd>
                </div>
                <div className="editor-license-detail-item">
                  <dt>授权来源</dt>
                  <dd>{formatAgentLicenseSource(status.source)}</dd>
                </div>
                <div className="editor-license-detail-item">
                  <dt>激活时间</dt>
                  <dd>{formatAgentLicenseDateTime(status.activatedAt)}</dd>
                </div>
                <div className="editor-license-detail-item">
                  <dt>单次确认实体配额</dt>
                  <dd>
                    {status.quotas?.maxEntitiesPerConfirm && status.quotas.maxEntitiesPerConfirm > 0
                      ? `${status.quotas.maxEntitiesPerConfirm} 个 / 次`
                      : '不限'}
                  </dd>
                </div>
                <div className="editor-license-detail-item">
                  <dt>私有知识库文档配额</dt>
                  <dd>
                    {status.quotas?.maxPrivateKnowledgeDocs && status.quotas.maxPrivateKnowledgeDocs > 0
                      ? `${status.quotas.maxPrivateKnowledgeDocs} 篇`
                      : '不限'}
                  </dd>
                </div>
                {status.remark ? (
                  <div className="editor-license-detail-item editor-license-detail-item-full">
                    <dt>授权备注</dt>
                    <dd>{status.remark}</dd>
                  </div>
                ) : null}
              </dl>

              <section className="editor-license-renew-section" aria-label="更换或续期智能体激活码">
                <div className="editor-license-renew-toggle">
                  <div>
                    <strong>升级功能包 / 续期激活码</strong>
                    <span>粘贴新激活码或导入 .lic 文件即可免重启无缝升级功能包与有效期。</span>
                  </div>
                  <button
                    className="editor-license-btn editor-license-btn-sm"
                    disabled={isBusy}
                    onClick={() => {
                      setShowRenewPanel((prev) => !prev);
                      setShowDeactivateConfirm(false);
                    }}
                    type="button"
                  >
                    {showRenewPanel ? '收起' : '更换激活码'}
                  </button>
                </div>
                {showRenewPanel ? activationForm : null}
              </section>

              {showDeactivateConfirm ? (
                <section
                  className="editor-license-deactivate-confirm"
                  aria-label="确认停用智能体授权"
                  role="alertdialog"
                >
                  <p>
                    确认停用本机智能体授权？停用后智能体悬浮球与对话面板将立即收起并隐藏，基础 3D 编辑器全部功能仍可继续正常使用。
                  </p>
                  <div className="editor-license-deactivate-actions">
                    <button
                      className="editor-license-btn editor-license-btn-sm"
                      disabled={isBusy}
                      onClick={() => setShowDeactivateConfirm(false)}
                      type="button"
                    >
                      取消
                    </button>
                    <button
                      className="editor-license-btn editor-license-btn-sm editor-license-btn-danger"
                      disabled={isBusy}
                      onClick={() => void handleConfirmDeactivate()}
                      type="button"
                    >
                      {isDeactivating ? '正在停用…' : '确认停用智能体授权'}
                    </button>
                  </div>
                </section>
              ) : null}
            </>
          ) : (
            activationForm
          )}
        </div>

        <footer className="editor-license-footer">
          <div className="editor-license-fingerprint">
            <span>{APPLICATION_NAME} · 智能体离线 Ed25519 验签</span>
            {status?.publicKeyFingerprint ? (
              <code title={status.publicKeyFingerprint}>
                公钥指纹：{status.publicKeyFingerprint}
                {status.publicKeySource === 'OVERRIDE_FILE' ? ' (外部公钥)' : ''}
              </code>
            ) : null}
          </div>

          <div className="editor-license-actions">
            {isLicensed && !showDeactivateConfirm ? (
              <button
                className="editor-license-btn editor-license-btn-danger-ghost"
                disabled={isBusy}
                onClick={() => {
                  setShowDeactivateConfirm(true);
                  setFormError(null);
                }}
                type="button"
              >
                停用智能体授权
              </button>
            ) : null}
            {isLicensed ? (
              <button
                className="editor-license-btn editor-license-btn-primary"
                disabled={isBusy}
                onClick={() => {
                  onClose();
                  setDrawerOpen(true);
                }}
                type="button"
              >
                打开智能体助手
              </button>
            ) : null}
            <button
              className="editor-license-btn"
              disabled={isBusy}
              onClick={onClose}
              type="button"
            >
              关闭
            </button>
          </div>
        </footer>
      </div>
    </dialog>
  );
}
