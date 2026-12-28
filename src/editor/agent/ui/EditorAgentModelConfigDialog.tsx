import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  hasEditorAgentFeature,
  type EditorAgentModelAuthType,
  type EditorAgentModelConfigSnapshot,
  type EditorAgentModelConfigTestResult,
} from '../../../../electron/shared/editorAgent';
import {
  getWindowEditorAgentApi,
  useAgentLicenseLiteStore,
} from '../store/agentLicenseLiteStore';
import { useEditorAgentStore } from '../store/editorAgentStore';
import {
  buildDraftFromModelGatewayPreset,
  createModelDialogHydrationGuard,
  EDITOR_AGENT_MODEL_GATEWAY_PRESETS,
  extractAgentIpcErrorMessage,
  matchModelGatewayPresetId,
  normalizeModelGatewayOrigin,
  resolveModelGatewayPreset,
  validateAgentModelConfigDraft,
} from './agentUiUtils';
import '../../license/EditorLicenseDialog.css';

export interface EditorAgentModelConfigDialogProps {
  open: boolean;
  onClose: () => void;
}

/**
 * OpenAI 兼容大模型网关配置对话框（支持主网关 + 视觉/Embedding 子模型 + 备用熔断网关）：
 * - 支持企业内网明文 http://（如 vLLM / Ollama / LocalAI）与公网 https:// 模型网关；
 * - API Key 由主进程静态加密存储，前端绝不回显明文，跨源站修改 Base URL 强制重新输入凭据；
 * - 支持保存前草稿连通性直测（返回延迟与模型响应预览）。
 */
export function EditorAgentModelConfigDialog({ open, onClose }: EditorAgentModelConfigDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const hydrationGuardRef = useRef(createModelDialogHydrationGuard());
  const licenseStatus = useAgentLicenseLiteStore((s) => s.licenseStatus);
  const storedConfig = useEditorAgentStore((s) => s.modelConfig);
  const setModelConfig = useEditorAgentStore((s) => s.setModelConfig);

  const [enabled, setEnabled] = useState(true);
  const [providerName, setProviderName] = useState('OpenAI 兼容网关');
  const [baseUrl, setBaseUrl] = useState('http://127.0.0.1:11434/v1');
  const [modelName, setModelName] = useState('');
  const [authType, setAuthType] = useState<EditorAgentModelAuthType>('BEARER');
  const [apiKeyDraft, setApiKeyDraft] = useState('');
  const [clearApiKey, setClearApiKey] = useState(false);
  const [temperature, setTemperature] = useState(0.2);
  const [maxTokens, setMaxTokens] = useState(2048);
  const [timeoutMs, setTimeoutMs] = useState(45000);
  const [enableBuiltinKnowledge, setEnableBuiltinKnowledge] = useState(true);

  const [showAdvanced, setShowAdvanced] = useState(false);
  const [visionModelName, setVisionModelName] = useState('');
  const [enableEmbeddings, setEnableEmbeddings] = useState(false);
  const [embeddingModelName, setEmbeddingModelName] = useState('');
  const [fallbackEnabled, setFallbackEnabled] = useState(false);
  const [fallbackBaseUrl, setFallbackBaseUrl] = useState('');
  const [fallbackModelName, setFallbackModelName] = useState('');
  const [fallbackAuthType, setFallbackAuthType] = useState<EditorAgentModelAuthType>('NONE');
  const [fallbackApiKeyDraft, setFallbackApiKeyDraft] = useState('');
  const [clearFallbackApiKey, setClearFallbackApiKey] = useState(false);

  const [isSaving, setSaving] = useState(false);
  const [isTesting, setTesting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<EditorAgentModelConfigTestResult | null>(null);

  const knowledgeLicensed = hasEditorAgentFeature(licenseStatus, 'agent.knowledge');
  const visionLicensed = hasEditorAgentFeature(licenseStatus, 'agent.vision');
  const isBusy = isSaving || isTesting;

  const hydrateFromSnapshot = useCallback((snap: EditorAgentModelConfigSnapshot | null) => {
    if (!snap) return;
    setEnabled(snap.enabled);
    setProviderName(snap.providerName || 'OpenAI 兼容网关');
    setBaseUrl(snap.baseUrl || '');
    setModelName(snap.modelName || '');
    setAuthType(snap.authType || 'BEARER');
    setApiKeyDraft('');
    setClearApiKey(false);
    setTemperature(Number.isFinite(snap.temperature) ? snap.temperature : 0.2);
    setMaxTokens(Number.isFinite(snap.maxTokens) ? snap.maxTokens : 2048);
    setTimeoutMs(Number.isFinite(snap.timeoutMs) ? snap.timeoutMs : 45000);
    setEnableBuiltinKnowledge(snap.enableBuiltinKnowledge);
    setVisionModelName(snap.visionModelName || '');
    setEnableEmbeddings(Boolean(snap.enableEmbeddings));
    setEmbeddingModelName(snap.embeddingModelName || '');
    setFallbackEnabled(Boolean(snap.fallbackEnabled));
    setFallbackBaseUrl(snap.fallbackBaseUrl || '');
    setFallbackModelName(snap.fallbackModelName || '');
    setFallbackAuthType(snap.fallbackAuthType || 'NONE');
    setFallbackApiKeyDraft('');
    setClearFallbackApiKey(false);
  }, []);

  const markTouched = useCallback(() => {
    hydrationGuardRef.current.markUserTouched();
  }, []);

  const handleSelectGatewayPreset = useCallback(
    (presetId: string) => {
      const preset = resolveModelGatewayPreset(presetId);
      if (!preset || isBusy) return;
      hydrationGuardRef.current.markUserTouched();
      const patch = buildDraftFromModelGatewayPreset(preset);
      setEnabled(patch.enabled);
      setProviderName(patch.providerName);
      setBaseUrl(patch.baseUrl);
      setModelName(patch.modelName);
      setAuthType(patch.authType);
      if (patch.visionModelName !== undefined) {
        setVisionModelName(patch.visionModelName);
      }
      if (patch.embeddingModelName !== undefined) {
        setEmbeddingModelName(patch.embeddingModelName);
      }
      setErrorMessage(null);
      setSuccessMessage(null);
      setTestResult(null);
    },
    [isBusy],
  );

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
    if (!open) return undefined;
    const cycleId = hydrationGuardRef.current.beginOpenCycle();
    setErrorMessage(null);
    setSuccessMessage(null);
    setTestResult(null);
    // 仅在弹窗打开瞬间用当前 store 快照初始化一次，严禁将 storedConfig 放入依赖数组引发无限回填死循环！
    hydrateFromSnapshot(useEditorAgentStore.getState().modelConfig);

    let cancelled = false;
    const api = getWindowEditorAgentApi();
    if (api) {
      void api
        .getModelConfig()
        .then((latest) => {
          if (cancelled) return;
          setModelConfig(latest);
          if (hydrationGuardRef.current.canApplyAsyncSnapshot(cycleId)) {
            hydrateFromSnapshot(latest);
          }
        })
        .catch(() => undefined);
    }
    return () => {
      cancelled = true;
    };
  }, [hydrateFromSnapshot, open, setModelConfig]);

  const handleTestConnection = useCallback(async () => {
    if (isBusy) return;
    const validationError = validateAgentModelConfigDraft({
      enabled: true,
      baseUrl,
      modelName,
      authType,
      apiKeyDraft,
      clearApiKey,
      existingBaseUrl: storedConfig?.baseUrl,
      hasExistingApiKey: storedConfig?.hasApiKey,
      forTestOnly: true,
    });
    if (validationError) {
      setErrorMessage(validationError);
      setTestResult(null);
      return;
    }

    const api = getWindowEditorAgentApi();
    if (!api) {
      setErrorMessage('模型连通性测试需要在 Electron 桌面环境中使用。');
      return;
    }

    setTesting(true);
    setErrorMessage(null);
    setSuccessMessage(null);
    setTestResult(null);
    try {
      const sameOrigin =
        storedConfig?.baseUrl &&
        normalizeModelGatewayOrigin(storedConfig.baseUrl) === normalizeModelGatewayOrigin(baseUrl);
      const keyToSend =
        authType === 'NONE'
          ? null
          : apiKeyDraft.trim()
            ? apiKeyDraft.trim()
            : sameOrigin && storedConfig?.hasApiKey && !clearApiKey
              ? undefined
              : null;

      const result = await api.testModelConfig({
        baseUrl: baseUrl.trim(),
        modelName: modelName.trim(),
        authType,
        apiKey: keyToSend,
        timeoutMs,
      });
      setTestResult(result);
      if (!result.ok) {
        setErrorMessage(result.errorMessage ?? '模型网关连通性测试未通过。');
      }
    } catch (error) {
      setErrorMessage(extractAgentIpcErrorMessage(error, '模型网关连通性测试失败。'));
    } finally {
      setTesting(false);
    }
  }, [
    apiKeyDraft,
    authType,
    baseUrl,
    clearApiKey,
    isBusy,
    modelName,
    storedConfig?.baseUrl,
    storedConfig?.hasApiKey,
    timeoutMs,
  ]);

  const handleSave = useCallback(
    async (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      if (isBusy) return;

      const validationError = validateAgentModelConfigDraft({
        enabled,
        baseUrl,
        modelName,
        authType,
        apiKeyDraft,
        clearApiKey,
        existingBaseUrl: storedConfig?.baseUrl,
        hasExistingApiKey: storedConfig?.hasApiKey,
      });
      if (validationError) {
        setErrorMessage(validationError);
        return;
      }

      if (fallbackEnabled) {
        const fbError = validateAgentModelConfigDraft({
          enabled: true,
          baseUrl: fallbackBaseUrl,
          modelName: fallbackModelName,
          authType: fallbackAuthType,
          apiKeyDraft: fallbackApiKeyDraft,
          clearApiKey: clearFallbackApiKey,
          existingBaseUrl: storedConfig?.fallbackBaseUrl,
          hasExistingApiKey: storedConfig?.hasFallbackApiKey,
        });
        if (fbError) {
          setErrorMessage(`备用熔断网关校验未通过：${fbError}`);
          return;
        }
      }

      const api = getWindowEditorAgentApi();
      if (!api) {
        setErrorMessage('保存模型配置需要在 Electron 桌面环境中使用。');
        return;
      }

      setSaving(true);
      setErrorMessage(null);
      setSuccessMessage(null);
      try {
        const result = await api.saveModelConfig({
          enabled,
          providerName: providerName.trim() || 'OpenAI 兼容网关',
          baseUrl: baseUrl.trim(),
          modelName: modelName.trim(),
          authType,
          apiKey: apiKeyDraft.trim() ? apiKeyDraft.trim() : undefined,
          clearApiKey: authType === 'NONE' ? true : clearApiKey,
          temperature,
          maxTokens,
          timeoutMs,
          enableBuiltinKnowledge: knowledgeLicensed ? enableBuiltinKnowledge : false,
          visionModelName: visionModelName.trim(),
          enableEmbeddings: knowledgeLicensed && enableEmbeddings,
          embeddingModelName: embeddingModelName.trim(),
          fallbackEnabled,
          fallbackBaseUrl: fallbackBaseUrl.trim(),
          fallbackModelName: fallbackModelName.trim(),
          fallbackAuthType,
          fallbackApiKey: fallbackApiKeyDraft.trim() ? fallbackApiKeyDraft.trim() : undefined,
          clearFallbackApiKey: fallbackAuthType === 'NONE' ? true : clearFallbackApiKey,
        });

        if (!result.ok) {
          setErrorMessage(result.errorMessage ?? '保存模型网关配置失败。');
          return;
        }

        setModelConfig(result.config);
        setApiKeyDraft('');
        setClearApiKey(false);
        setFallbackApiKeyDraft('');
        setClearFallbackApiKey(false);
        setSuccessMessage('大模型与多模态/备用网关配置已加密保存并立即生效。');
      } catch (error) {
        setErrorMessage(extractAgentIpcErrorMessage(error, '保存模型网关配置失败。'));
      } finally {
        setSaving(false);
      }
    },
    [
      apiKeyDraft,
      authType,
      baseUrl,
      clearApiKey,
      clearFallbackApiKey,
      embeddingModelName,
      enableBuiltinKnowledge,
      enableEmbeddings,
      enabled,
      fallbackApiKeyDraft,
      fallbackAuthType,
      fallbackBaseUrl,
      fallbackEnabled,
      fallbackModelName,
      isBusy,
      knowledgeLicensed,
      maxTokens,
      modelName,
      providerName,
      setModelConfig,
      storedConfig?.baseUrl,
      storedConfig?.fallbackBaseUrl,
      storedConfig?.hasApiKey,
      storedConfig?.hasFallbackApiKey,
      temperature,
      timeoutMs,
      visionModelName,
    ],
  );

  if (!open) return null;

  return (
    <dialog
      ref={dialogRef}
      className="editor-license-dialog"
      data-agent-model-dialog="true"
      role="dialog"
      aria-modal="true"
      aria-labelledby="editor-agent-model-config-title"
      onKeyDown={(event) => event.stopPropagation()}
      onCancel={(event) => {
        event.preventDefault();
        if (!isBusy) onClose();
      }}
    >
      <form className="editor-license-dialog-surface" onSubmit={(event) => void handleSave(event)}>
        <header className="editor-license-header">
          <div className="editor-license-header-main">
            <div className="editor-license-brand-row">
              <span className="editor-license-brand-tag">OPENAI COMPATIBLE GATEWAY</span>
            </div>
            <div className="editor-license-title-row">
              <h2 id="editor-agent-model-config-title">智能体大模型网关配置</h2>
              <span
                className={`editor-license-badge editor-license-badge-${
                  storedConfig?.enabled && storedConfig.baseUrl ? 'success' : 'neutral'
                }`}
              >
                {storedConfig?.enabled && storedConfig.baseUrl ? '已启用外部大模型' : '本地确定性副驾驶模式'}
              </span>
            </div>
          </div>
          <button
            aria-label="关闭模型网关配置"
            className="editor-license-close-btn"
            disabled={isBusy}
            onClick={onClose}
            type="button"
          >
            ×
          </button>
        </header>

        <div className="editor-license-body">
          <p className="editor-license-lead">
            支持企业内网明文 <code>http://</code>（vLLM / Ollama / SGLang）与公网 <code>https://</code> OpenAI 兼容接口；API Key 采用本机 AES-256-GCM / SafeStorage 静态加密且绝不回显明文。未启用外部模型时，10 大场景快捷副驾驶工作流仍可通过本地确定性引擎直接诊断与搭建。
          </p>

          <section
            aria-label="常用大模型网关预设选择"
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 7,
              padding: '10px 12px',
              borderRadius: 8,
              background: 'rgb(13 20 33 / 78%)',
              border: '1px solid rgb(56 189 248 / 22%)',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
              <span style={{ fontSize: 12, fontWeight: 600, color: '#bae6fd' }}>
                快速选择常用网关预设（点击自动填入地址与推荐模型，亦可下方自由修改）
              </span>
              <select
                aria-label="选择大模型网关预设"
                data-model-preset-select="true"
                disabled={isBusy}
                style={{
                  height: 30,
                  padding: '2px 8px',
                  borderRadius: 6,
                  border: '1px solid rgb(148 179 219 / 30%)',
                  backgroundColor: '#0f1622',
                  color: '#eef5ff',
                  colorScheme: 'dark',
                  fontSize: 12,
                  cursor: 'pointer',
                }}
                value={matchModelGatewayPresetId(baseUrl)}
                onChange={(e) => {
                  if (e.target.value !== 'custom') {
                    handleSelectGatewayPreset(e.target.value);
                  }
                }}
              >
                <option value="custom" style={{ backgroundColor: '#0f1622', color: '#eef5ff' }}>
                  自定义网关配置
                </option>
                {EDITOR_AGENT_MODEL_GATEWAY_PRESETS.map((preset) => (
                  <option
                    key={preset.id}
                    value={preset.id}
                    style={{ backgroundColor: '#0f1622', color: '#eef5ff' }}
                  >
                    {preset.shortLabel}
                  </option>
                ))}
              </select>
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              {EDITOR_AGENT_MODEL_GATEWAY_PRESETS.map((preset) => {
                const isSelected = matchModelGatewayPresetId(baseUrl) === preset.id;
                return (
                  <button
                    key={preset.id}
                    data-model-preset-id={preset.id}
                    disabled={isBusy}
                    onClick={() => handleSelectGatewayPreset(preset.id)}
                    style={{
                      height: 28,
                      padding: '0 10px',
                      borderRadius: 6,
                      border: isSelected
                        ? '1px solid #38bdf8'
                        : '1px solid rgb(148 179 219 / 24%)',
                      background: isSelected
                        ? 'rgb(14 116 144 / 45%)'
                        : 'rgb(24 35 52 / 78%)',
                      color: isSelected ? '#e0f2fe' : '#cbd5e1',
                      fontSize: 11.5,
                      fontWeight: isSelected ? 600 : 400,
                      cursor: isBusy ? 'not-allowed' : 'pointer',
                    }}
                    title={preset.description}
                    type="button"
                  >
                    {preset.shortLabel}
                  </button>
                );
              })}
            </div>
          </section>

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
              gap: 10,
            }}
          >
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, cursor: 'pointer' }}>
              <input
                checked={enabled}
                disabled={isBusy}
                onChange={(e) => {
                  markTouched();
                  setEnabled(e.target.checked);
                }}
                type="checkbox"
              />
              <span>启用 OpenAI 兼容流式推理网关</span>
            </label>

            <label
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                fontSize: 13,
                opacity: knowledgeLicensed ? 1 : 0.55,
                cursor: knowledgeLicensed ? 'pointer' : 'not-allowed',
              }}
              title={
                knowledgeLicensed
                  ? '自动检索编辑器内置全量专题文档与私有台账知识片段注入提示词'
                  : '当前授权未开通 agent.knowledge 功能包'
              }
            >
              <input
                checked={knowledgeLicensed && enableBuiltinKnowledge}
                disabled={isBusy || !knowledgeLicensed}
                onChange={(e) => {
                  markTouched();
                  setEnableBuiltinKnowledge(e.target.checked);
                }}
                type="checkbox"
              />
              <span>启用双层领域知识增强 (RAG)</span>
            </label>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12 }}>
              <span style={{ color: '#98acc7' }}>网关显示名称</span>
              <input
                className="editor-license-textarea"
                style={{ minHeight: 34, height: 34, padding: '6px 10px', resize: 'none' }}
                disabled={isBusy}
                placeholder="企业内网 Qwen / DeepSeek"
                value={providerName}
                onChange={(e) => {
                  markTouched();
                  setProviderName(e.target.value);
                }}
              />
            </label>

            <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12 }}>
              <span style={{ color: '#98acc7' }}>主推理模型标识 (modelName) *</span>
              <input
                className="editor-license-textarea"
                style={{ minHeight: 34, height: 34, padding: '6px 10px', resize: 'none' }}
                disabled={isBusy}
                placeholder="如 Qwen2.5-72B-Instruct / deepseek-chat"
                value={modelName}
                onChange={(e) => {
                  markTouched();
                  setModelName(e.target.value);
                }}
              />
            </label>
          </div>

          <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12 }}>
            <span style={{ color: '#98acc7' }}>
              主网关 Base URL *（支持 http:// 内网与 https:// 公网，主进程自动硬拦截云元数据 SSRF）
            </span>
            <input
              className="editor-license-textarea"
              style={{ minHeight: 34, height: 34, padding: '6px 10px', resize: 'none' }}
              disabled={isBusy}
              placeholder="例如 http://192.168.1.50:8000/v1 或 https://api.deepseek.com/v1"
              value={baseUrl}
              onChange={(e) => {
                markTouched();
                setBaseUrl(e.target.value);
              }}
            />
          </label>

          <div style={{ display: 'grid', gridTemplateColumns: '170px 1fr', gap: 10 }}>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12 }}>
              <span style={{ color: '#98acc7' }}>鉴权方式</span>
              <select
                className="editor-license-textarea"
                style={{
                  minHeight: 34,
                  height: 34,
                  padding: '4px 8px',
                  backgroundColor: '#0f1622',
                  color: '#eef5ff',
                  colorScheme: 'dark',
                  cursor: 'pointer',
                }}
                disabled={isBusy}
                value={authType}
                onChange={(e) => {
                  markTouched();
                  setAuthType(e.target.value === 'NONE' ? 'NONE' : 'BEARER');
                }}
              >
                <option value="BEARER" style={{ backgroundColor: '#0f1622', color: '#eef5ff' }}>
                  Bearer API Key
                </option>
                <option value="NONE" style={{ backgroundColor: '#0f1622', color: '#eef5ff' }}>
                  免鉴权 (NONE)
                </option>
              </select>
            </label>

            <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12 }}>
              <span style={{ color: '#98acc7', display: 'flex', justifyContent: 'space-between' }}>
                <span>API Key（本机静态加密）</span>
                {storedConfig?.hasApiKey && !clearApiKey ? (
                  <code style={{ color: '#6ee7b7', fontSize: 11 }}>
                    已加密保存：{storedConfig.apiKeyMasked || '********'}
                  </code>
                ) : null}
              </span>
              <input
                className="editor-license-textarea"
                style={{ minHeight: 34, height: 34, padding: '6px 10px', resize: 'none' }}
                disabled={isBusy || authType === 'NONE'}
                type="password"
                autoComplete="off"
                placeholder={
                  authType === 'NONE'
                    ? '当前为免鉴权模式'
                    : storedConfig?.hasApiKey && !clearApiKey
                      ? '留空则复用已加密保存的密钥；输入新值则覆盖'
                      : '请输入 sk-... 密钥'
                }
                value={apiKeyDraft}
                onChange={(e) => {
                  markTouched();
                  setApiKeyDraft(e.target.value);
                  if (e.target.value) setClearApiKey(false);
                }}
              />
            </label>
          </div>

          {storedConfig?.hasApiKey && authType === 'BEARER' ? (
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, color: '#fca5a5', cursor: 'pointer' }}>
              <input
                checked={clearApiKey}
                disabled={isBusy}
                onChange={(e) => {
                  markTouched();
                  setClearApiKey(e.target.checked);
                }}
                type="checkbox"
              />
              <span>保存时清除本机已存储的主网关 API Key</span>
            </label>
          ) : null}

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 10 }}>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12 }}>
              <span style={{ color: '#98acc7' }}>采样温度 (0 - 1.5)</span>
              <input
                className="editor-license-textarea"
                style={{ minHeight: 34, height: 34, padding: '6px 10px', resize: 'none' }}
                disabled={isBusy}
                type="number"
                min="0"
                max="1.5"
                step="0.05"
                value={temperature}
                onChange={(e) => {
                  markTouched();
                  setTemperature(Number(e.target.value));
                }}
              />
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12 }}>
              <span style={{ color: '#98acc7' }}>最大输出 Tokens</span>
              <input
                className="editor-license-textarea"
                style={{ minHeight: 34, height: 34, padding: '6px 10px', resize: 'none' }}
                disabled={isBusy}
                type="number"
                min="256"
                max="16384"
                step="128"
                value={maxTokens}
                onChange={(e) => {
                  markTouched();
                  setMaxTokens(Number(e.target.value));
                }}
              />
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12 }}>
              <span style={{ color: '#98acc7' }}>请求超时 (ms)</span>
              <input
                className="editor-license-textarea"
                style={{ minHeight: 34, height: 34, padding: '6px 10px', resize: 'none' }}
                disabled={isBusy}
                type="number"
                min="3000"
                max="180000"
                step="1000"
                value={timeoutMs}
                onChange={(e) => {
                  markTouched();
                  setTimeoutMs(Number(e.target.value));
                }}
              />
            </label>
          </div>

          <section
            style={{
              padding: '10px 12px',
              borderRadius: 8,
              background: 'rgb(13 19 30 / 68%)',
              border: '1px solid rgb(148 179 219 / 16%)',
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <strong style={{ fontSize: 12.5, color: '#e0f2fe' }}>
                多模态视觉、向量检索与备用熔断网关（高级可选）
              </strong>
              <button
                className="editor-license-btn editor-license-btn-sm"
                onClick={() => setShowAdvanced((v) => !v)}
                type="button"
              >
                {showAdvanced ? '收起' : '展开配置'}
              </button>
            </div>

            {showAdvanced ? (
              <>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                  <label
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 4,
                      fontSize: 12,
                      opacity: visionLicensed ? 1 : 0.6,
                    }}
                  >
                    <span style={{ color: '#98acc7' }}>
                      多模态视觉模型 (visionModelName，留空复用主模型)
                    </span>
                    <input
                      className="editor-license-textarea"
                      style={{ minHeight: 32, height: 32, padding: '4px 8px', resize: 'none' }}
                      disabled={isBusy || !visionLicensed}
                      placeholder="如 Qwen2.5-VL-72B-Instruct / gpt-4o"
                      value={visionModelName}
                      onChange={(e) => {
                        markTouched();
                        setVisionModelName(e.target.value);
                      }}
                    />
                  </label>

                  <label
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 4,
                      fontSize: 12,
                      opacity: knowledgeLicensed ? 1 : 0.6,
                    }}
                  >
                    <span style={{ color: '#98acc7', display: 'flex', alignItems: 'center', gap: 6 }}>
                      <input
                        checked={knowledgeLicensed && enableEmbeddings}
                        disabled={isBusy || !knowledgeLicensed}
                        onChange={(e) => {
                          markTouched();
                          setEnableEmbeddings(e.target.checked);
                        }}
                        type="checkbox"
                      />
                      <span>启用 /v1/embeddings 向量混合检索</span>
                    </span>
                    <input
                      className="editor-license-textarea"
                      style={{ minHeight: 32, height: 32, padding: '4px 8px', resize: 'none' }}
                      disabled={isBusy || !knowledgeLicensed || !enableEmbeddings}
                      placeholder="如 bge-m3 / text-embedding-3-small"
                      value={embeddingModelName}
                      onChange={(e) => {
                        markTouched();
                        setEmbeddingModelName(e.target.value);
                      }}
                    />
                  </label>
                </div>

                <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, cursor: 'pointer' }}>
                  <input
                    checked={fallbackEnabled}
                    disabled={isBusy}
                    onChange={(e) => {
                      markTouched();
                      setFallbackEnabled(e.target.checked);
                    }}
                    type="checkbox"
                  />
                  <span>
                    启用备用推理网关（主网关连续超时自动触发 60 秒熔断并无缝切换至本地 Ollama/备用网关）
                  </span>
                </label>

                {fallbackEnabled ? (
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                    <input
                      className="editor-license-textarea"
                      style={{ minHeight: 32, height: 32, padding: '4px 8px', resize: 'none' }}
                      disabled={isBusy}
                      placeholder="备用 Base URL（如 http://127.0.0.1:11434/v1）"
                      value={fallbackBaseUrl}
                      onChange={(e) => {
                        markTouched();
                        setFallbackBaseUrl(e.target.value);
                      }}
                    />
                    <input
                      className="editor-license-textarea"
                      style={{ minHeight: 32, height: 32, padding: '4px 8px', resize: 'none' }}
                      disabled={isBusy}
                      placeholder="备用模型名（如 qwen2.5:14b）"
                      value={fallbackModelName}
                      onChange={(e) => {
                        markTouched();
                        setFallbackModelName(e.target.value);
                      }}
                    />
                    <select
                      className="editor-license-textarea"
                      style={{
                        minHeight: 32,
                        height: 32,
                        padding: '4px 8px',
                        backgroundColor: '#0f1622',
                        color: '#eef5ff',
                        colorScheme: 'dark',
                        cursor: 'pointer',
                      }}
                      disabled={isBusy}
                      value={fallbackAuthType}
                      onChange={(e) => {
                        markTouched();
                        setFallbackAuthType(e.target.value === 'BEARER' ? 'BEARER' : 'NONE');
                      }}
                    >
                      <option value="NONE" style={{ backgroundColor: '#0f1622', color: '#eef5ff' }}>
                        备用免鉴权 (NONE)
                      </option>
                      <option value="BEARER" style={{ backgroundColor: '#0f1622', color: '#eef5ff' }}>
                        备用 Bearer API Key
                      </option>
                    </select>
                    <input
                      className="editor-license-textarea"
                      style={{ minHeight: 32, height: 32, padding: '4px 8px', resize: 'none' }}
                      disabled={isBusy || fallbackAuthType === 'NONE'}
                      type="password"
                      autoComplete="off"
                      placeholder={
                        storedConfig?.hasFallbackApiKey
                          ? `已保存 (${storedConfig.fallbackApiKeyMasked ?? '****'})，留空复用`
                          : '备用网关 API Key'
                      }
                      value={fallbackApiKeyDraft}
                      onChange={(e) => {
                        markTouched();
                        setFallbackApiKeyDraft(e.target.value);
                      }}
                    />
                  </div>
                ) : null}
              </>
            ) : null}
          </section>

          {testResult?.ok ? (
            <div className="editor-license-inline-success" role="status">
              <strong>
                连通性测试通过（耗时 {testResult.latencyMs} ms
                {testResult.statusCode ? ` · HTTP ${testResult.statusCode}` : ''}）
              </strong>
              {testResult.modelReplyPreview ? (
                <div style={{ marginTop: 4, fontSize: 12, opacity: 0.9 }}>
                  模型响应预览：{testResult.modelReplyPreview}
                </div>
              ) : null}
            </div>
          ) : null}

          {errorMessage ? (
            <p className="editor-license-inline-error" role="alert">
              {errorMessage}
            </p>
          ) : null}

          {successMessage ? (
            <p className="editor-license-inline-success" role="status">
              {successMessage}
            </p>
          ) : null}
        </div>

        <footer className="editor-license-footer">
          <button
            className="editor-license-btn"
            disabled={isBusy}
            onClick={() => void handleTestConnection()}
            type="button"
          >
            {isTesting ? '正在直连测试…' : '测试连通性'}
          </button>
          <div className="editor-license-actions">
            <button
              className="editor-license-btn"
              disabled={isBusy}
              onClick={onClose}
              type="button"
            >
              关闭
            </button>
            <button
              className="editor-license-btn editor-license-btn-primary"
              disabled={isBusy}
              type="submit"
            >
              {isSaving ? '正在加密保存…' : '保存配置'}
            </button>
          </div>
        </footer>
      </form>
    </dialog>
  );
}
