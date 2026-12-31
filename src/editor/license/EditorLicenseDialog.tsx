import { useCallback, useEffect, useRef, useState, type DragEvent, type FormEvent } from 'react';
import type {
  EditorLicenseActivateResult,
  EditorLicenseDeactivateResult,
  EditorLicensePickFileResult,
  EditorLicenseStatusSnapshot,
} from '../../../electron/shared/editorLicense';
import { APPLICATION_NAME, BrandLogo } from '../ui/BrandLogo';
import { IconLicenseShield } from '../ui/PrismIcons';
import {
  copyTextToClipboard,
  extractLicenseErrorMessage,
  formatLicenseBindingMode,
  formatLicenseDateTime,
  formatLicenseEdition,
  formatLicenseRemainingDays,
  formatLicenseSource,
  getEditorLicenseStatusUi,
  precheckLicenseKeyInput,
  validateLicenseFileMeta,
} from './licenseUiUtils';
import './EditorLicenseDialog.css';

export type EditorLicenseDialogProps = {
  open: boolean;
  /** true = 未授权/失效时的强制门禁模式（不可关闭）；false = 日常查看/续期管理模式。 */
  blocking: boolean;
  status: EditorLicenseStatusSnapshot | null;
  statusError?: string | null;
  /** 当运行途中授权失效且用户已在编辑或参数化工作台时为 true，展示防丢稿保护提示。 */
  inWorkSession?: boolean;
  hasUnsavedChanges?: boolean;
  onClose?: () => void;
  onRetryStatus?: () => Promise<void>;
  onActivate: (licenseKey: string) => Promise<EditorLicenseActivateResult>;
  onPickLicenseFile?: () => Promise<EditorLicensePickFileResult>;
  onActivateFromFileContent?: (
    fileName: string,
    content: string,
  ) => Promise<EditorLicenseActivateResult>;
  onDeactivate?: () => Promise<EditorLicenseDeactivateResult>;
  onEmergencySave?: () => string | null;
  onStatusUpdated: (nextStatus: EditorLicenseStatusSnapshot) => void;
};

type ImportedFileDraft = {
  fileName: string;
  content: string;
};

/** 编辑器离线商业授权对话框：同时承载启动强制激活门禁与日常授权管理/续期/停用。 */
export function EditorLicenseDialog({
  open,
  blocking,
  status,
  statusError = null,
  inWorkSession = false,
  hasUnsavedChanges = false,
  onClose,
  onRetryStatus,
  onActivate,
  onPickLicenseFile,
  onActivateFromFileContent,
  onDeactivate,
  onEmergencySave,
  onStatusUpdated,
}: EditorLicenseDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const submitButtonRef = useRef<HTMLButtonElement>(null);
  const copyTimerRef = useRef<number | null>(null);

  const [licenseDraft, setLicenseDraft] = useState('');
  const [importedFile, setImportedFile] = useState<ImportedFileDraft | null>(null);
  const [isDraggingFile, setDraggingFile] = useState(false);
  const [isSubmitting, setSubmitting] = useState(false);
  const [isPickingFile, setPickingFile] = useState(false);
  const [isDeactivating, setDeactivating] = useState(false);
  const [isRetryingStatus, setRetryingStatus] = useState(false);
  const [copiedMachineCode, setCopiedMachineCode] = useState(false);
  const [showRenewPanel, setShowRenewPanel] = useState(false);
  const [showDeactivateConfirm, setShowDeactivateConfirm] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [formSuccess, setFormSuccess] = useState<string | null>(null);
  const [emergencyBackupNotice, setEmergencyBackupNotice] = useState<string | null>(null);

  const isBusy = isSubmitting || isPickingFile || isDeactivating || isRetryingStatus;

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

  // 每次重新打开或切换模式时重置临时表单反馈，避免残留旧错误或旧确认框。
  useEffect(() => {
    if (!open) return;
    setFormError(null);
    setFormSuccess(null);
    setShowDeactivateConfirm(false);
    setEmergencyBackupNotice(null);
    if (blocking) {
      setShowRenewPanel(true);
    } else {
      setShowRenewPanel(false);
    }
  }, [open, blocking]);

  useEffect(() => () => {
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
  }, []);

  const handleCopyMachineCode = useCallback(async () => {
    const machineCode = status?.machineCode?.trim() ?? '';
    if (!machineCode) return;
    const copied = await copyTextToClipboard(machineCode);
    if (!copied) {
      setFormError('未能自动写入剪贴板，请手动选中机器码按 Ctrl+C 复制。');
      return;
    }
    setCopiedMachineCode(true);
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = window.setTimeout(() => {
      setCopiedMachineCode(false);
      copyTimerRef.current = null;
    }, 2500);
  }, [status?.machineCode]);

  const handlePickFile = useCallback(async () => {
    if (!onPickLicenseFile || isBusy) return;
    setPickingFile(true);
    setFormError(null);
    setFormSuccess(null);
    try {
      const result = await onPickLicenseFile();
      if (result.canceled) return;
      if (result.errorMessage || result.content === null) {
        setFormError(result.errorMessage ?? '读取授权文件失败，请确认文件为有效文本格式的 .lic 或 .txt。');
        return;
      }
      const trimmed = result.content.trim();
      setLicenseDraft(trimmed);
      setImportedFile(result.fileName ? { fileName: result.fileName, content: trimmed } : null);
      setFormSuccess(
        result.fileName
          ? `已从文件「${result.fileName}」载入激活码，点击下方激活按钮即可验证。`
          : '已载入授权文件内容，点击下方激活按钮即可验证。',
      );
      window.requestAnimationFrame(() => submitButtonRef.current?.focus());
    } catch (error) {
      setFormError(extractLicenseErrorMessage(error, '读取授权文件失败。'));
    } finally {
      setPickingFile(false);
    }
  }, [isBusy, onPickLicenseFile]);

  const handleDragOver = useCallback((event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    if (!isDraggingFile) setDraggingFile(true);
  }, [isDraggingFile]);

  const handleDragLeave = useCallback((event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
    setDraggingFile(false);
  }, []);

  const handleDropFile = useCallback((event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    setDraggingFile(false);
    if (isBusy) return;

    const file = event.dataTransfer?.files?.[0];
    if (!file) return;

    const metaCheck = validateLicenseFileMeta({ name: file.name, size: file.size });
    if (!metaCheck.ok) {
      setFormError(metaCheck.message);
      setFormSuccess(null);
      return;
    }

    setFormError(null);
    setFormSuccess(null);
    void file.text().then((content) => {
      const trimmed = content.trim();
      const formatCheck = precheckLicenseKeyInput(trimmed);
      setLicenseDraft(trimmed);
      setImportedFile({ fileName: file.name, content: trimmed });
      if (!formatCheck.ok) {
        setFormError(formatCheck.message);
        return;
      }
      setFormSuccess(`已拖入文件「${file.name}」，点击下方激活按钮即可完成验签。`);
      window.requestAnimationFrame(() => submitButtonRef.current?.focus());
    }).catch((error: unknown) => {
      setFormError(extractLicenseErrorMessage(error, '读取拖入的授权文件失败。'));
    });
  }, [isBusy]);

  const handleSubmitActivation = useCallback(async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (isBusy) return;

    const precheck = precheckLicenseKeyInput(licenseDraft);
    if (!precheck.ok) {
      setFormError(precheck.message);
      setFormSuccess(null);
      textareaRef.current?.focus();
      return;
    }

    setSubmitting(true);
    setFormError(null);
    setFormSuccess(null);
    try {
      const shouldUseFileApi = Boolean(
        onActivateFromFileContent
        && importedFile
        && importedFile.content === licenseDraft.trim(),
      );
      const result = shouldUseFileApi && onActivateFromFileContent && importedFile
        ? await onActivateFromFileContent(importedFile.fileName, licenseDraft)
        : await onActivate(precheck.normalizedKey);

      if (result.status) {
        onStatusUpdated(result.status);
      }

      if (!result.ok || !result.status.licensed) {
        setFormError(
          result.errorMessage
          || result.status?.message
          || '激活码验签未通过，请确认激活码完整且与本机匹配。',
        );
        return;
      }

      setLicenseDraft('');
      setImportedFile(null);
      setFormError(null);
      if (!blocking) {
        setShowRenewPanel(false);
        setFormSuccess('新离线商业授权已验证并生效。');
      }
    } catch (error) {
      setFormError(extractLicenseErrorMessage(error, '激活失败，请检查激活码或稍后重试。'));
    } finally {
      setSubmitting(false);
    }
  }, [
    blocking,
    importedFile,
    isBusy,
    licenseDraft,
    onActivate,
    onActivateFromFileContent,
    onStatusUpdated,
  ]);

  const handleConfirmDeactivate = useCallback(async () => {
    if (!onDeactivate || isBusy) return;
    setDeactivating(true);
    setFormError(null);
    setFormSuccess(null);
    try {
      const result = await onDeactivate();
      setShowDeactivateConfirm(false);
      onStatusUpdated(result.status);
      if (result.status.licensed) {
        setFormSuccess('已停用本机激活记录；但检测到外部挂载授权文件仍生效。');
      }
    } catch (error) {
      setFormError(extractLicenseErrorMessage(error, '停用本机授权失败，请重试。'));
    } finally {
      setDeactivating(false);
    }
  }, [isBusy, onDeactivate, onStatusUpdated]);

  const handleRetryCheck = useCallback(async () => {
    if (!onRetryStatus || isBusy) return;
    setRetryingStatus(true);
    setFormError(null);
    try {
      await onRetryStatus();
    } catch (error) {
      setFormError(extractLicenseErrorMessage(error, '重新读取授权状态失败。'));
    } finally {
      setRetryingStatus(false);
    }
  }, [isBusy, onRetryStatus]);

  const handleEmergencyBackup = useCallback(() => {
    if (!onEmergencySave) return;
    try {
      const savedFileName = onEmergencySave();
      if (savedFileName) {
        setEmergencyBackupNotice(`已导出紧急场景备份：${savedFileName}（可在激活恢复后继续使用）`);
      }
    } catch (error) {
      setFormError(extractLicenseErrorMessage(error, '导出紧急备份失败。'));
    }
  }, [onEmergencySave]);

  if (!open) return null;

  const currentStatus = status?.status ?? 'UNLICENSED';
  const statusUi = getEditorLicenseStatusUi(currentStatus);
  const showFailureAlert = blocking && (Boolean(statusError) || currentStatus !== 'UNLICENSED');
  const isExpiringSoon = !blocking && (currentStatus === 'EXPIRING_SOON' || Boolean(status?.expiringSoon));

  const activationForm = (
    <form className="editor-license-form" onSubmit={(event) => void handleSubmitActivation(event)}>
      <div className="editor-license-field-header">
        <label htmlFor="editor-license-key-input">
          {blocking ? '离线激活码' : '输入新的离线激活码'}
        </label>
        <div className="editor-license-field-tools">
          {onPickLicenseFile ? (
            <button
              className="editor-license-btn editor-license-btn-sm"
              disabled={isBusy}
              onClick={() => void handlePickFile()}
              type="button"
            >
              {isPickingFile ? '读取中…' : '从 .lic 文件导入'}
            </button>
          ) : null}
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
          id="editor-license-key-input"
          className="editor-license-textarea"
          autoFocus={blocking}
          disabled={isBusy}
          placeholder="请粘贴离线激活码（CDP-LIC-V2.xxxx.xxxx），或直接将 .lic / .txt 授权文件拖拽到此处"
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
        支持直接粘贴整段激活码或拖拽 `.lic` / `.txt` 离线授权文件（上限 64KB，自动忽略首尾换行和空格）。
      </p>

      {formError ? (
        <p className="editor-license-inline-error" role="alert">
          {formError}
        </p>
      ) : null}

      {formSuccess ? (
        <p className="editor-license-inline-success" role="status" aria-live="polite">
          {formSuccess}
        </p>
      ) : null}

      <div className="editor-license-actions">
        {!blocking ? (
          <button
            className="editor-license-btn"
            disabled={isBusy}
            onClick={() => {
              setShowRenewPanel(false);
              setFormError(null);
              setFormSuccess(null);
            }}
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
          {isSubmitting ? '正在验签并激活…' : blocking ? '立即激活' : '应用新激活码'}
        </button>
      </div>
    </form>
  );

  return (
    <dialog
      ref={dialogRef}
      className={
        blocking
          ? 'editor-license-dialog editor-license-dialog-blocking'
          : 'editor-license-dialog'
      }
      role="dialog"
      aria-modal="true"
      aria-labelledby="editor-license-dialog-title"
      onKeyDown={(event) => {
        if (blocking && event.key === 'Escape') {
          event.preventDefault();
        }
        event.stopPropagation();
      }}
      onCancel={(event) => {
        event.preventDefault();
        if (!blocking && !isBusy) {
          onClose?.();
        }
      }}
      onClose={() => {
        if (open && blocking) {
          window.queueMicrotask(() => {
            const dialog = dialogRef.current;
            if (dialog && !dialog.open) {
              dialog.showModal();
            }
          });
        }
      }}
    >
      <div className="editor-license-dialog-surface">
        <header className="editor-license-header">
          <div className="editor-license-header-main">
            <div className="editor-license-brand-row">
              <BrandLogo className="editor-license-brand-logo" surface="dark" />
              <span className="editor-license-brand-tag">3D EDITOR</span>
            </div>
            <div className="editor-license-title-row">
              <IconLicenseShield warning={blocking || isExpiringSoon} />
              <h2 id="editor-license-dialog-title">
                {blocking ? statusUi.headline : '软件商业授权信息'}
              </h2>
              <span className={`editor-license-badge editor-license-badge-${statusUi.tone}`}>
                {statusUi.label}
              </span>
            </div>
          </div>

          {!blocking ? (
            <button
              aria-label="关闭授权信息"
              className="editor-license-close-btn"
              disabled={isBusy}
              onClick={() => onClose?.()}
              type="button"
            >
              ×
            </button>
          ) : null}
        </header>

        <div className="editor-license-body">
          {/* 1. 强制门禁模式：状态引导与失效告警 */}
          {blocking ? (
            showFailureAlert ? (
              <div className="editor-license-banner editor-license-banner-danger" role="alert">
                <strong>{statusError ? '授权服务校验异常' : statusUi.headline}</strong>
                <p>{statusError || status?.message || statusUi.guidance}</p>
                {status?.message && status.message !== statusUi.guidance ? (
                  <p>{statusUi.guidance}</p>
                ) : null}
                {statusError && onRetryStatus ? (
                  <div className="editor-license-banner-actions">
                    <button
                      className="editor-license-btn editor-license-btn-sm"
                      disabled={isBusy}
                      onClick={() => void handleRetryCheck()}
                      type="button"
                    >
                      {isRetryingStatus ? '检测中…' : '重试授权检测'}
                    </button>
                  </div>
                ) : null}
              </div>
            ) : (
              <p className="editor-license-lead">{statusUi.guidance}</p>
            )
          ) : null}

          {/* 2. 运行途中授权失效防丢稿保护条 */}
          {blocking && inWorkSession ? (
            <div className="editor-license-banner editor-license-banner-warning" role="status">
              <strong>当前工作台场景已安全保留在内存中</strong>
              <p>
                {hasUnsavedChanges
                  ? '检测到您存在未保存的编辑内容。当场输入新的有效激活码即可无缝恢复继续工作；您也可以先导出本地 JSON 备份避免意外丢稿。'
                  : '您的当前工作台未关闭。当场输入新的有效激活码激活成功后，即可无缝恢复继续操作。'}
              </p>
              {onEmergencySave ? (
                <div className="editor-license-banner-actions">
                  <button
                    className="editor-license-btn editor-license-btn-sm editor-license-btn-warning"
                    disabled={isBusy}
                    onClick={handleEmergencyBackup}
                    type="button"
                  >
                    紧急导出本地场景备份
                  </button>
                </div>
              ) : null}
              {emergencyBackupNotice ? <p>{emergencyBackupNotice}</p> : null}
            </div>
          ) : null}

          {/* 3. 管理模式临期预警条 */}
          {isExpiringSoon ? (
            <div className="editor-license-banner editor-license-banner-warning" role="status">
              <strong>
                商业授权即将到期（{formatLicenseRemainingDays(status?.remainingDays, currentStatus)}）
              </strong>
              <p>
                到期时间：{formatLicenseDateTime(status?.expiresAt)}。建议提前联系管理员续期并更换激活码，避免到期中断编辑任务。
              </p>
              {!showRenewPanel ? (
                <div className="editor-license-banner-actions">
                  <button
                    className="editor-license-btn editor-license-btn-sm editor-license-btn-warning"
                    onClick={() => {
                      setShowRenewPanel(true);
                      setShowDeactivateConfirm(false);
                    }}
                    type="button"
                  >
                    立即续期 / 更换激活码
                  </button>
                </div>
              ) : null}
            </div>
          ) : null}

          {/* 4. 本机机器码卡片（两种模式常驻，一键复制） */}
          <section className="editor-license-machine-card" aria-label="本机机器码">
            <div className="editor-license-machine-meta">
              <span className="editor-license-machine-label">
                本机机器码（发给授权管理员用于单机绑定签发）
              </span>
              <code className="editor-license-machine-code">
                {status?.machineCode || '正在获取本机机器码…'}
              </code>
            </div>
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
          </section>

          {/* 5. 强制门禁模式直接呈现激活表单 */}
          {blocking ? activationForm : null}

          {/* 6. 管理模式：完整授权信息卡片 + 可折叠续期区 + 停用二次确认 */}
          {!blocking && status ? (
            <>
              <dl className="editor-license-details-grid" aria-label="授权详细信息">
                <div className="editor-license-detail-item">
                  <dt>客户名称</dt>
                  <dd>{status.customerName || '—'}</dd>
                </div>
                <div className="editor-license-detail-item">
                  <dt>授权版本</dt>
                  <dd>{formatLicenseEdition(status.edition)}</dd>
                </div>
                <div className="editor-license-detail-item">
                  <dt>授权编号</dt>
                  <dd className="editor-license-detail-mono">{status.licenseId || '—'}</dd>
                </div>
                <div className="editor-license-detail-item">
                  <dt>设备绑定模式</dt>
                  <dd>{formatLicenseBindingMode(status.machineBindingMode)}</dd>
                </div>
                <div className="editor-license-detail-item">
                  <dt>生效时间</dt>
                  <dd>{formatLicenseDateTime(status.notBefore)}</dd>
                </div>
                <div className="editor-license-detail-item">
                  <dt>到期时间与剩余天数</dt>
                  <dd>
                    {formatLicenseDateTime(status.expiresAt)}
                    {status.remainingDays !== null
                      ? `（${formatLicenseRemainingDays(status.remainingDays, currentStatus)}）`
                      : ''}
                  </dd>
                </div>
                <div className="editor-license-detail-item">
                  <dt>授权来源</dt>
                  <dd>{formatLicenseSource(status.source)}</dd>
                </div>
                <div className="editor-license-detail-item">
                  <dt>本机激活时间</dt>
                  <dd>{formatLicenseDateTime(status.activatedAt)}</dd>
                </div>
                {status.remark ? (
                  <div className="editor-license-detail-item editor-license-detail-item-full">
                    <dt>授权备注</dt>
                    <dd>{status.remark}</dd>
                  </div>
                ) : null}
              </dl>

              {!showRenewPanel && formSuccess ? (
                <p className="editor-license-inline-success" role="status" aria-live="polite">
                  {formSuccess}
                </p>
              ) : null}

              {!showRenewPanel && formError ? (
                <p className="editor-license-inline-error" role="alert">
                  {formError}
                </p>
              ) : null}

              <section className="editor-license-renew-section" aria-label="更换或续期激活码">
                <div className="editor-license-renew-toggle">
                  <div>
                    <strong>更换 / 续期激活码</strong>
                    <span>粘贴新激活码或导入 .lic 文件即可无缝更新，无需重启编辑器。</span>
                  </div>
                  <button
                    className="editor-license-btn editor-license-btn-sm"
                    disabled={isBusy}
                    onClick={() => {
                      setShowRenewPanel((prev) => !prev);
                      setShowDeactivateConfirm(false);
                      setFormError(null);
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
                  aria-label="确认停用本机授权"
                  role="alertdialog"
                >
                  <p>
                    确认停用本机当前离线商业授权？停用后编辑器将立即锁定并返回强制激活门禁，需重新输入有效激活码方可继续使用（历史防时间回拨水位会被保留）。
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
                      {isDeactivating ? '正在停用…' : '确认停用本机授权'}
                    </button>
                  </div>
                </section>
              ) : null}
            </>
          ) : null}
        </div>

        <footer className="editor-license-footer">
          <div className="editor-license-fingerprint">
            <span>{APPLICATION_NAME} · 离线 Ed25519 验签</span>
            {status?.publicKeyFingerprint ? (
              <code title={status.publicKeyFingerprint}>
                公钥指纹：{status.publicKeyFingerprint}
              </code>
            ) : null}
          </div>

          {!blocking ? (
            <div className="editor-license-actions">
              {onDeactivate && !showDeactivateConfirm ? (
                <button
                  className="editor-license-btn editor-license-btn-danger-ghost"
                  disabled={isBusy}
                  onClick={() => {
                    setShowDeactivateConfirm(true);
                    setFormError(null);
                  }}
                  type="button"
                >
                  停用本机授权
                </button>
              ) : null}
              <button
                className="editor-license-btn"
                disabled={isBusy}
                onClick={() => onClose?.()}
                type="button"
              >
                关闭
              </button>
            </div>
          ) : null}
        </footer>
      </div>
    </dialog>
  );
}
