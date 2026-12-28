import { useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  hasEditorAgentFeature,
  type EditorAgentModelAuthType,
  type EditorAgentModelConfigSnapshot,
  type EditorAgentModelConfigTestResult,
  type EditorAgentModelProfileSnapshot,
  type EditorAgentModelProviderType,
} from '../../../../electron/shared/editorAgent';
import {
  getWindowEditorAgentApi,
  useAgentLicenseLiteStore,
} from '../store/agentLicenseLiteStore';
import { useEditorAgentStore } from '../store/editorAgentStore';
import {
  buildDraftFromModelGatewayPreset,
  containsMaskedApiKeyPlaceholder,
  createModelDialogHydrationGuard,
  EDITOR_AGENT_MODEL_AUTH_OPTIONS,
  EDITOR_AGENT_MODEL_GATEWAY_PRESETS,
  EDITOR_AGENT_MODEL_PROVIDER_OPTIONS,
  extractAgentIpcErrorMessage,
  matchModelGatewayPresetId,
  needsLanPlainHttpAuthNotice,
  normalizeModelGatewayOrigin,
  parseModelGatewayProtocolTag,
  resolveModelGatewayPreset,
  sanitizeAgentModelApiKeyDraft,
  validateAgentModelConfigDraft,
} from './agentUiUtils';
import '../../license/EditorLicenseDialog.css';

export interface EditorAgentModelConfigDialogProps {
  open: boolean;
  onClose: () => void;
}

const SELECT_DARK_STYLE = {
  minHeight: 34,
  height: 34,
  padding: '4px 8px',
  backgroundColor: '#0f1622',
  color: '#eef5ff',
  colorScheme: 'dark' as const,
  cursor: 'pointer',
};

const OPTION_DARK_STYLE = {
  backgroundColor: '#0f1622',
  color: '#eef5ff',
};

/**
 * 智能体大模型网关配置弹窗（借鉴并对齐数据中台 `/system/agent-models` 多网关台账与诊断体系）：
 * - 支持多条模型网关配置管理（新增、编辑、设默认、单行测连通、删除、主备容灾关联）；
 * - 对齐数据中台 4 类协议（OPENAI_COMPATIBLE / OLLAMA_NATIVE / AZURE_OPENAI / ANTHROPIC_COMPATIBLE）
 *   与 3 类认证方式（NONE / BEARER / API_KEY_HEADER 自定义请求头，默认 api-key）；
 * - API Key 采用本机 AES-256-GCM / SafeStorage 静态加密存储；输入框提供明文显示/隐藏核对按钮、
 *   自动剥离重复 `Bearer ` 前缀并实时拦截误粘贴的 `****` 脱敏掩码；
 * - 支持一键从网关拉取 `/v1/models` 可用模型列表及带探测 URL / 认证头脱敏摘要的草稿连通性诊断。
 */
export function EditorAgentModelConfigDialog({ open, onClose }: EditorAgentModelConfigDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const hydrationGuardRef = useRef(createModelDialogHydrationGuard());
  const datalistId = useId();
  const licenseStatus = useAgentLicenseLiteStore((s) => s.licenseStatus);
  const storedConfig = useEditorAgentStore((s) => s.modelConfig);
  const setModelConfig = useEditorAgentStore((s) => s.setModelConfig);

  const [editingProfileId, setEditingProfileId] = useState<string | null>(null);
  const [configCode, setConfigCode] = useState('default-gateway');
  const [isDefault, setIsDefault] = useState(true);
  const [enabled, setEnabled] = useState(true);
  const [providerName, setProviderName] = useState('OpenAI 兼容网关');
  const [providerType, setProviderType] =
    useState<EditorAgentModelProviderType>('OPENAI_COMPATIBLE');
  const [baseUrl, setBaseUrl] = useState('http://127.0.0.1:11434/v1');
  const [modelName, setModelName] = useState('');
  const [authType, setAuthType] = useState<EditorAgentModelAuthType>('NONE');
  const [apiKeyHeaderName, setApiKeyHeaderName] = useState('api-key');
  const [apiKeyDraft, setApiKeyDraft] = useState('');
  const [showApiKeyPlain, setShowApiKeyPlain] = useState(false);
  const [clearApiKey, setClearApiKey] = useState(false);

  const [supportsToolCalling, setSupportsToolCalling] = useState(true);
  const [supportsStreaming, setSupportsStreaming] = useState(true);
  const [supportsReasoning, setSupportsReasoning] = useState(true);
  const [enableBuiltinKnowledge, setEnableBuiltinKnowledge] = useState(true);

  const [temperature, setTemperature] = useState(0.2);
  const [maxContextTokens, setMaxContextTokens] = useState(32768);
  const [maxTokens, setMaxTokens] = useState(4096);
  const [connectTimeoutMs, setConnectTimeoutMs] = useState(5000);
  const [firstTokenTimeoutMs, setFirstTokenTimeoutMs] = useState(30000);
  const [idleTimeoutMs, setIdleTimeoutMs] = useState(30000);

  const [showAdvanced, setShowAdvanced] = useState(false);
  const [visionModelName, setVisionModelName] = useState('');
  const [enableEmbeddings, setEnableEmbeddings] = useState(false);
  const [embeddingModelName, setEmbeddingModelName] = useState('');
  const [fallbackProfileId, setFallbackProfileId] = useState<string>('');
  const [fallbackEnabled, setFallbackEnabled] = useState(false);
  const [fallbackBaseUrl, setFallbackBaseUrl] = useState('');
  const [fallbackModelName, setFallbackModelName] = useState('');
  const [fallbackAuthType, setFallbackAuthType] = useState<EditorAgentModelAuthType>('NONE');
  const [fallbackApiKeyDraft, setFallbackApiKeyDraft] = useState('');
  const [clearFallbackApiKey, setClearFallbackApiKey] = useState(false);

  const [isSaving, setSaving] = useState(false);
  const [isTesting, setTesting] = useState(false);
  const [isDiscoveringModels, setDiscoveringModels] = useState(false);
  const [rowTestingId, setRowTestingId] = useState<string | null>(null);
  const [discoveredModels, setDiscoveredModels] = useState<string[]>([]);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [draftTestState, setDraftTestState] = useState<{
    result: EditorAgentModelConfigTestResult;
    stale: boolean;
  } | null>(null);

  const knowledgeLicensed = hasEditorAgentFeature(licenseStatus, 'agent.knowledge');
  const visionLicensed = hasEditorAgentFeature(licenseStatus, 'agent.vision');
  const isBusy = isSaving || isTesting || isDiscoveringModels || rowTestingId !== null;

  const profiles = useMemo<EditorAgentModelProfileSnapshot[]>(
    () => storedConfig?.profiles ?? [],
    [storedConfig?.profiles],
  );

  const editingStoredProfile = useMemo<EditorAgentModelProfileSnapshot | null>(() => {
    if (!editingProfileId || editingProfileId === '__new__') return null;
    return profiles.find((p) => p.id === editingProfileId) ?? null;
  }, [editingProfileId, profiles]);

  const effectiveHasStoredKey = editingStoredProfile
    ? editingStoredProfile.hasApiKey
    : editingProfileId === '__new__'
      ? false
      : Boolean(storedConfig?.hasApiKey);
  const effectiveStoredMasked = editingStoredProfile
    ? editingStoredProfile.apiKeyMasked
    : editingProfileId === '__new__'
      ? null
      : storedConfig?.apiKeyMasked ?? null;
  const effectiveExistingBaseUrl = editingStoredProfile
    ? editingStoredProfile.baseUrl
    : editingProfileId === '__new__'
      ? undefined
      : storedConfig?.baseUrl;

  const hydrateFromProfile = useCallback(
    (
      profile: EditorAgentModelProfileSnapshot,
      rootSnap?: EditorAgentModelConfigSnapshot | null,
    ) => {
      setEditingProfileId(profile.id);
      setConfigCode(profile.configCode || 'default-gateway');
      setIsDefault(profile.isDefault);
      setEnabled(profile.enabled);
      setProviderName(profile.providerName || 'OpenAI 兼容网关');
      setProviderType(profile.providerType || 'OPENAI_COMPATIBLE');
      setBaseUrl(profile.baseUrl || '');
      setModelName(profile.modelName || '');
      setAuthType(profile.authType || 'NONE');
      setApiKeyHeaderName(profile.apiKeyHeaderName || 'api-key');
      setApiKeyDraft('');
      setShowApiKeyPlain(false);
      setClearApiKey(false);
      setSupportsToolCalling(profile.supportsToolCalling !== false);
      setSupportsStreaming(profile.supportsStreaming !== false);
      setSupportsReasoning(profile.supportsReasoning !== false);
      setEnableBuiltinKnowledge(profile.enableBuiltinKnowledge !== false);
      setTemperature(Number.isFinite(profile.temperature) ? profile.temperature : 0.2);
      setMaxContextTokens(
        Number.isFinite(profile.maxContextTokens) ? profile.maxContextTokens : 32768,
      );
      setMaxTokens(Number.isFinite(profile.maxTokens) ? profile.maxTokens : 4096);
      setConnectTimeoutMs(
        Number.isFinite(profile.connectTimeoutMs) ? profile.connectTimeoutMs : 5000,
      );
      setFirstTokenTimeoutMs(
        Number.isFinite(profile.firstTokenTimeoutMs) ? profile.firstTokenTimeoutMs : 30000,
      );
      setIdleTimeoutMs(Number.isFinite(profile.idleTimeoutMs) ? profile.idleTimeoutMs : 30000);
      setVisionModelName(profile.visionModelName || '');
      setEnableEmbeddings(Boolean(profile.enableEmbeddings));
      setEmbeddingModelName(profile.embeddingModelName || '');
      setFallbackProfileId(profile.fallbackProfileId || '');
      if (rootSnap) {
        setFallbackEnabled(Boolean(!profile.fallbackProfileId && rootSnap.fallbackEnabled));
        setFallbackBaseUrl(rootSnap.fallbackBaseUrl || '');
        setFallbackModelName(rootSnap.fallbackModelName || '');
        setFallbackAuthType(rootSnap.fallbackAuthType || 'NONE');
      }
      setFallbackApiKeyDraft('');
      setClearFallbackApiKey(false);
    },
    [],
  );

  const hydrateFromSnapshot = useCallback(
    (snap: EditorAgentModelConfigSnapshot | null) => {
      if (!snap) return;
      const snapProfiles = snap.profiles ?? [];
      const activeProf =
        snapProfiles.find((p) => p.id === snap.activeProfileId) ??
        snapProfiles.find((p) => p.isDefault) ??
        snapProfiles[0] ??
        null;
      if (activeProf) {
        hydrateFromProfile(activeProf, snap);
        return;
      }
      setEditingProfileId(null);
      setConfigCode(snap.configCode || 'default-gateway');
      setIsDefault(true);
      setEnabled(snap.enabled);
      setProviderName(snap.providerName || 'OpenAI 兼容网关');
      setProviderType(snap.providerType || 'OPENAI_COMPATIBLE');
      setBaseUrl(snap.baseUrl || '');
      setModelName(snap.modelName || '');
      setAuthType(snap.authType || 'NONE');
      setApiKeyHeaderName(snap.apiKeyHeaderName || 'api-key');
      setApiKeyDraft('');
      setShowApiKeyPlain(false);
      setClearApiKey(false);
      setSupportsToolCalling(snap.supportsToolCalling !== false);
      setSupportsStreaming(snap.supportsStreaming !== false);
      setSupportsReasoning(snap.supportsReasoning !== false);
      setEnableBuiltinKnowledge(snap.enableBuiltinKnowledge !== false);
      setTemperature(Number.isFinite(snap.temperature) ? snap.temperature : 0.2);
      setMaxContextTokens(
        Number.isFinite(snap.maxContextTokens) ? snap.maxContextTokens! : 32768,
      );
      setMaxTokens(Number.isFinite(snap.maxTokens) ? snap.maxTokens : 4096);
      setConnectTimeoutMs(
        Number.isFinite(snap.connectTimeoutMs) ? snap.connectTimeoutMs! : 5000,
      );
      setFirstTokenTimeoutMs(
        Number.isFinite(snap.firstTokenTimeoutMs)
          ? snap.firstTokenTimeoutMs!
          : Number.isFinite(snap.timeoutMs)
            ? snap.timeoutMs
            : 30000,
      );
      setIdleTimeoutMs(
        Number.isFinite(snap.idleTimeoutMs)
          ? snap.idleTimeoutMs!
          : Number.isFinite(snap.timeoutMs)
            ? snap.timeoutMs
            : 30000,
      );
      setVisionModelName(snap.visionModelName || '');
      setEnableEmbeddings(Boolean(snap.enableEmbeddings));
      setEmbeddingModelName(snap.embeddingModelName || '');
      setFallbackProfileId(snap.fallbackProfileId || '');
      setFallbackEnabled(Boolean(snap.fallbackEnabled));
      setFallbackBaseUrl(snap.fallbackBaseUrl || '');
      setFallbackModelName(snap.fallbackModelName || '');
      setFallbackAuthType(snap.fallbackAuthType || 'NONE');
      setFallbackApiKeyDraft('');
      setClearFallbackApiKey(false);
    },
    [hydrateFromProfile],
  );

  const markTouched = useCallback((markTestStale = false) => {
    hydrationGuardRef.current.markUserTouched();
    setErrorMessage(null);
    setSuccessMessage(null);
    if (markTestStale) {
      setDraftTestState((prev) => (prev ? { ...prev, stale: true } : null));
    }
  }, []);

  const handleStartCreateNewProfile = useCallback(() => {
    if (isBusy) return;
    hydrationGuardRef.current.markUserTouched();
    setEditingProfileId('__new__');
    setConfigCode(`lan-gateway-${profiles.length + 1}`);
    setIsDefault(profiles.length === 0);
    setEnabled(true);
    setProviderName('企业内网推理网关');
    setProviderType('OPENAI_COMPATIBLE');
    setBaseUrl('http://192.168.60.172:9090/v1');
    setModelName('');
    setAuthType('NONE');
    setApiKeyHeaderName('api-key');
    setApiKeyDraft('');
    setShowApiKeyPlain(false);
    setClearApiKey(false);
    setSupportsToolCalling(true);
    setSupportsStreaming(true);
    setSupportsReasoning(true);
    setFallbackProfileId('');
    setDiscoveredModels([]);
    setErrorMessage(null);
    setSuccessMessage(null);
    setDraftTestState(null);
  }, [isBusy, profiles.length]);

  const handleEditExistingProfile = useCallback(
    (profile: EditorAgentModelProfileSnapshot) => {
      if (isBusy) return;
      hydrationGuardRef.current.markUserTouched();
      hydrateFromProfile(profile, storedConfig);
      setDiscoveredModels([]);
      setErrorMessage(null);
      setSuccessMessage(null);
      setDraftTestState(null);
    },
    [hydrateFromProfile, isBusy, storedConfig],
  );

  const handleSelectGatewayPreset = useCallback(
    (presetId: string) => {
      const preset = resolveModelGatewayPreset(presetId);
      if (!preset || isBusy) return;
      hydrationGuardRef.current.markUserTouched();
      const patch = buildDraftFromModelGatewayPreset(preset);
      setEnabled(patch.enabled);
      if (!editingStoredProfile) {
        setConfigCode(patch.configCode);
      }
      setProviderName(patch.providerName);
      setProviderType(patch.providerType);
      setBaseUrl(patch.baseUrl);
      setModelName(patch.modelName);
      setAuthType(patch.authType);
      setApiKeyHeaderName(patch.apiKeyHeaderName);
      if (patch.visionModelName !== undefined) {
        setVisionModelName(patch.visionModelName);
      }
      if (patch.embeddingModelName !== undefined) {
        setEmbeddingModelName(patch.embeddingModelName);
      }
      setDiscoveredModels([]);
      setErrorMessage(null);
      setSuccessMessage(null);
      setDraftTestState(null);
    },
    [editingStoredProfile, isBusy],
  );

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open) {
      const previous =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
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
    setDraftTestState(null);
    setDiscoveredModels([]);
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

  const resolveKeyToSendForDraft = useCallback(
    (overrideAuthType: EditorAgentModelAuthType) => {
      if (overrideAuthType === 'NONE') return null;
      const cleanedDraft = sanitizeAgentModelApiKeyDraft(apiKeyDraft, overrideAuthType);
      if (cleanedDraft && cleanedDraft !== effectiveStoredMasked) {
        return cleanedDraft;
      }
      const sameOrigin = Boolean(
        effectiveExistingBaseUrl &&
          normalizeModelGatewayOrigin(effectiveExistingBaseUrl) ===
            normalizeModelGatewayOrigin(baseUrl),
      );
      if (sameOrigin && effectiveHasStoredKey && !clearApiKey) {
        return undefined;
      }
      return null;
    },
    [
      apiKeyDraft,
      baseUrl,
      clearApiKey,
      effectiveExistingBaseUrl,
      effectiveHasStoredKey,
      effectiveStoredMasked,
    ],
  );

  const runDraftConnectionTest = useCallback(
    async (overrideAuthType?: EditorAgentModelAuthType) => {
      if (isBusy) return;
      const targetAuthType = overrideAuthType ?? authType;
      if (overrideAuthType && overrideAuthType !== authType) {
        hydrationGuardRef.current.markUserTouched();
        setAuthType(overrideAuthType);
      }

      const validationError = validateAgentModelConfigDraft({
        enabled: true,
        providerType,
        baseUrl,
        modelName,
        authType: targetAuthType,
        apiKeyHeaderName,
        apiKeyDraft,
        clearApiKey,
        existingBaseUrl: effectiveExistingBaseUrl,
        hasExistingApiKey: effectiveHasStoredKey,
        existingApiKeyMasked: effectiveStoredMasked,
        forTestOnly: true,
      });
      if (validationError) {
        setErrorMessage(validationError);
        setDraftTestState(null);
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
      setDraftTestState(null);
      try {
        const result = await api.testModelConfig({
          profileId:
            editingProfileId && editingProfileId !== '__new__' ? editingProfileId : undefined,
          providerType,
          baseUrl: baseUrl.trim(),
          modelName: modelName.trim(),
          authType: targetAuthType,
          apiKeyHeaderName: apiKeyHeaderName.trim() || 'api-key',
          apiKey: resolveKeyToSendForDraft(targetAuthType),
          connectTimeoutMs,
          firstTokenTimeoutMs,
          timeoutMs: Math.max(firstTokenTimeoutMs, idleTimeoutMs),
        });
        setDraftTestState({ result, stale: false });
        if (!result.ok) {
          setErrorMessage(result.errorMessage ?? '模型网关连通性测试未通过。');
        }
      } catch (error) {
        setErrorMessage(extractAgentIpcErrorMessage(error, '模型网关连通性测试失败。'));
      } finally {
        setTesting(false);
      }
    },
    [
      apiKeyDraft,
      apiKeyHeaderName,
      authType,
      baseUrl,
      clearApiKey,
      connectTimeoutMs,
      editingProfileId,
      effectiveExistingBaseUrl,
      effectiveHasStoredKey,
      effectiveStoredMasked,
      firstTokenTimeoutMs,
      idleTimeoutMs,
      isBusy,
      modelName,
      providerType,
      resolveKeyToSendForDraft,
    ],
  );

  const handleDiscoverGatewayModels = useCallback(async () => {
    if (isBusy) return;
    const validationError = validateAgentModelConfigDraft({
      enabled: true,
      providerType,
      baseUrl,
      modelName,
      authType,
      apiKeyHeaderName,
      apiKeyDraft,
      clearApiKey,
      existingBaseUrl: effectiveExistingBaseUrl,
      hasExistingApiKey: effectiveHasStoredKey,
      existingApiKeyMasked: effectiveStoredMasked,
      discoverModelsOnly: true,
    });
    if (validationError) {
      setErrorMessage(validationError);
      return;
    }

    const api = getWindowEditorAgentApi();
    if (!api) {
      setErrorMessage('拉取网关模型列表需要在 Electron 桌面环境中使用。');
      return;
    }

    setDiscoveringModels(true);
    setErrorMessage(null);
    setSuccessMessage(null);
    try {
      const result = await api.testModelConfig({
        profileId:
          editingProfileId && editingProfileId !== '__new__' ? editingProfileId : undefined,
        providerType,
        baseUrl: baseUrl.trim(),
        authType,
        apiKeyHeaderName: apiKeyHeaderName.trim() || 'api-key',
        apiKey: resolveKeyToSendForDraft(authType),
        connectTimeoutMs,
        firstTokenTimeoutMs,
        discoverModels: true,
      });
      if (!result.ok) {
        setDraftTestState({ result, stale: false });
        setErrorMessage(result.errorMessage ?? '拉取网关模型列表失败。');
        return;
      }
      const list = result.availableModels ?? [];
      setDiscoveredModels(list);
      if (list.length > 0 && !modelName.trim()) {
        hydrationGuardRef.current.markUserTouched();
        setModelName(list[0]);
      }
      setSuccessMessage(
        list.length > 0
          ? `网关鉴权通过（${result.latencyMs}ms），已获取 ${list.length} 个模型：点击下方模型芯片可一键填入。`
          : `网关鉴权通过（${result.latencyMs}ms），但该网关 /v1/models 未返回模型列表，请手动填写模型标识。`,
      );
    } catch (error) {
      setErrorMessage(extractAgentIpcErrorMessage(error, '拉取网关模型列表失败。'));
    } finally {
      setDiscoveringModels(false);
    }
  }, [
    apiKeyDraft,
    apiKeyHeaderName,
    authType,
    baseUrl,
    clearApiKey,
    connectTimeoutMs,
    editingProfileId,
    effectiveExistingBaseUrl,
    effectiveHasStoredKey,
    effectiveStoredMasked,
    firstTokenTimeoutMs,
    isBusy,
    modelName,
    providerType,
    resolveKeyToSendForDraft,
  ]);

  const handleTestSavedProfileRow = useCallback(
    async (profile: EditorAgentModelProfileSnapshot) => {
      if (isBusy) return;
      const api = getWindowEditorAgentApi();
      if (!api) return;
      setRowTestingId(profile.id);
      setErrorMessage(null);
      setSuccessMessage(null);
      try {
        const result = await api.testModelConfig({
          profileId: profile.id,
          connectTimeoutMs: profile.connectTimeoutMs,
          firstTokenTimeoutMs: profile.firstTokenTimeoutMs,
        });
        setDraftTestState({ result, stale: false });
        if (result.ok) {
          setSuccessMessage(
            `网关「${profile.providerName}」连通性正常（${result.latencyMs}ms${
              result.modelEcho ? ` · 返回模型：${result.modelEcho}` : ''
            }）。`,
          );
        } else {
          setErrorMessage(result.errorMessage ?? `网关「${profile.providerName}」测试失败。`);
        }
      } catch (error) {
        setErrorMessage(extractAgentIpcErrorMessage(error, '网关连通性测试失败。'));
      } finally {
        setRowTestingId(null);
      }
    },
    [isBusy],
  );

  const handleSetDefaultProfile = useCallback(
    async (profile: EditorAgentModelProfileSnapshot) => {
      if (isBusy) return;
      const api = getWindowEditorAgentApi();
      if (!api) return;
      setSaving(true);
      setErrorMessage(null);
      setSuccessMessage(null);
      try {
        const res = await api.saveModelConfig({
          action: 'set_default',
          profileId: profile.id,
        });
        if (!res.ok) {
          setErrorMessage(res.errorMessage ?? '切换默认模型网关失败。');
          return;
        }
        setModelConfig(res.config);
        if (editingProfileId === profile.id) {
          setIsDefault(true);
        }
        setSuccessMessage(`已将「${profile.providerName} (${profile.modelName})」设为默认推理网关。`);
      } catch (error) {
        setErrorMessage(extractAgentIpcErrorMessage(error, '切换默认模型网关失败。'));
      } finally {
        setSaving(false);
      }
    },
    [editingProfileId, isBusy, setModelConfig],
  );

  const handleDeleteProfile = useCallback(
    async (profile: EditorAgentModelProfileSnapshot) => {
      if (isBusy) return;
      const api = getWindowEditorAgentApi();
      if (!api) return;
      setSaving(true);
      setErrorMessage(null);
      setSuccessMessage(null);
      try {
        const res = await api.saveModelConfig({
          action: 'delete',
          profileId: profile.id,
        });
        if (!res.ok) {
          setErrorMessage(res.errorMessage ?? '删除模型网关失败。');
          return;
        }
        setModelConfig(res.config);
        hydrateFromSnapshot(res.config);
        setSuccessMessage(`已删除模型网关「${profile.providerName}」。`);
      } catch (error) {
        setErrorMessage(extractAgentIpcErrorMessage(error, '删除模型网关失败。'));
      } finally {
        setSaving(false);
      }
    },
    [hydrateFromSnapshot, isBusy, setModelConfig],
  );

  const handleSave = useCallback(
    async (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      if (isBusy) return;

      const validationError = validateAgentModelConfigDraft({
        enabled,
        configCode,
        providerType,
        baseUrl,
        modelName,
        authType,
        apiKeyHeaderName,
        apiKeyDraft,
        clearApiKey,
        existingBaseUrl: effectiveExistingBaseUrl,
        hasExistingApiKey: effectiveHasStoredKey,
        existingApiKeyMasked: effectiveStoredMasked,
        enableEmbeddings: knowledgeLicensed && enableEmbeddings,
        embeddingModelName,
      });
      if (validationError) {
        setErrorMessage(validationError);
        return;
      }

      if (!fallbackProfileId && fallbackEnabled) {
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
        const cleanedApiKey = sanitizeAgentModelApiKeyDraft(apiKeyDraft, authType);
        const cleanedFallbackKey = sanitizeAgentModelApiKeyDraft(
          fallbackApiKeyDraft,
          fallbackAuthType,
        );
        const effectiveTimeoutMs = Math.max(firstTokenTimeoutMs, idleTimeoutMs);

        const result = await api.saveModelConfig({
          action: 'upsert',
          profileId: editingProfileId ?? undefined,
          configCode: configCode.trim() || undefined,
          isDefault,
          enabled,
          providerName: providerName.trim() || 'OpenAI 兼容网关',
          providerType,
          baseUrl: baseUrl.trim(),
          modelName: modelName.trim(),
          authType,
          apiKeyHeaderName: apiKeyHeaderName.trim() || 'api-key',
          apiKey: cleanedApiKey ? cleanedApiKey : undefined,
          clearApiKey: authType === 'NONE' ? true : clearApiKey,
          temperature,
          maxContextTokens,
          maxTokens,
          connectTimeoutMs,
          firstTokenTimeoutMs,
          idleTimeoutMs,
          timeoutMs: effectiveTimeoutMs,
          supportsToolCalling,
          supportsStreaming,
          supportsReasoning,
          enableBuiltinKnowledge: knowledgeLicensed ? enableBuiltinKnowledge : false,
          visionModelName: visionModelName.trim(),
          enableEmbeddings: knowledgeLicensed && enableEmbeddings,
          embeddingModelName: embeddingModelName.trim(),
          fallbackProfileId: fallbackProfileId || null,
          fallbackEnabled: fallbackProfileId ? false : fallbackEnabled,
          fallbackBaseUrl: fallbackBaseUrl.trim(),
          fallbackModelName: fallbackModelName.trim(),
          fallbackAuthType,
          fallbackApiKey: cleanedFallbackKey ? cleanedFallbackKey : undefined,
          clearFallbackApiKey: fallbackAuthType === 'NONE' ? true : clearFallbackApiKey,
        });

        if (!result.ok) {
          setErrorMessage(result.errorMessage ?? '保存模型网关配置失败。');
          return;
        }

        setModelConfig(result.config);
        hydrateFromSnapshot(result.config);
        setSuccessMessage('大模型网关配置已加密保存并立即生效。');
      } catch (error) {
        setErrorMessage(extractAgentIpcErrorMessage(error, '保存模型网关配置失败。'));
      } finally {
        setSaving(false);
      }
    },
    [
      apiKeyDraft,
      apiKeyHeaderName,
      authType,
      baseUrl,
      clearApiKey,
      clearFallbackApiKey,
      configCode,
      connectTimeoutMs,
      editingProfileId,
      effectiveExistingBaseUrl,
      effectiveHasStoredKey,
      effectiveStoredMasked,
      embeddingModelName,
      enableBuiltinKnowledge,
      enableEmbeddings,
      enabled,
      fallbackApiKeyDraft,
      fallbackAuthType,
      fallbackBaseUrl,
      fallbackEnabled,
      fallbackModelName,
      fallbackProfileId,
      firstTokenTimeoutMs,
      hydrateFromSnapshot,
      idleTimeoutMs,
      isBusy,
      isDefault,
      knowledgeLicensed,
      maxContextTokens,
      maxTokens,
      modelName,
      providerName,
      providerType,
      setModelConfig,
      storedConfig?.fallbackBaseUrl,
      storedConfig?.hasFallbackApiKey,
      supportsReasoning,
      supportsStreaming,
      supportsToolCalling,
      temperature,
      visionModelName,
    ],
  );

  const fallbackProfileOptions = useMemo(
    () =>
      profiles.filter(
        (p) => p.enabled && (!editingProfileId || p.id !== editingProfileId),
      ),
    [editingProfileId, profiles],
  );

  const showLanHttpAuthNotice = needsLanPlainHttpAuthNotice(baseUrl, authType);
  const showMaskedKeyWarning =
    authType !== 'NONE' &&
    Boolean(apiKeyDraft.trim()) &&
    apiKeyDraft.trim() !== effectiveStoredMasked &&
    containsMaskedApiKeyPlaceholder(apiKeyDraft);
  const hasBearerPrefixAutoStripHint =
    authType === 'BEARER' && /^bearer\s+/i.test(apiKeyDraft.trim());
  const is401Failure =
    draftTestState?.result.ok === false && draftTestState.result.statusCode === 401;

  if (!open) return null;

  return (
    <dialog
      ref={dialogRef}
      className="editor-license-dialog"
      data-agent-model-dialog="true"
      aria-labelledby="editor-agent-model-config-title"
      style={{ width: 'min(860px, calc(100vw - 32px))' }}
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
              <span className="editor-license-brand-tag">OPENAI &amp; INTRANET LLM GATEWAY</span>
            </div>
            <div className="editor-license-title-row">
              <h2 id="editor-agent-model-config-title">智能体大模型网关配置</h2>
              <span
                className={`editor-license-badge editor-license-badge-${
                  storedConfig?.enabled && storedConfig.baseUrl && storedConfig.modelName
                    ? 'success'
                    : 'neutral'
                }`}
              >
                {storedConfig?.enabled && storedConfig.baseUrl && storedConfig.modelName
                  ? `已启用：${storedConfig.providerName} (${storedConfig.modelName})`
                  : '本地确定性副驾驶模式'}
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
            与数据中台智能体网关配置完全对齐：支持多网关台账管理、企业内网明文{' '}
            <code>http://</code>（vLLM / FastAPI / Ollama / SGLang）与公网{' '}
            <code>https://</code>，支持 <code>NONE</code>（免密）、<code>BEARER</code> 与{' '}
            <code>API_KEY_HEADER</code>（<code>api-key</code> 头）三种鉴权方式；API Key 本机静态加密存储。
          </p>

          {/* 1. 已保存的多模型网关台账列表（对齐数据中台 /system/agent-models 表格） */}
          {profiles.length > 0 ? (
            <section
              aria-label="已配置的模型网关列表"
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
                padding: '10px 12px',
                borderRadius: 8,
                background: 'rgb(11 18 29 / 86%)',
                border: '1px solid rgb(56 189 248 / 24%)',
              }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                  flexWrap: 'wrap',
                }}
              >
                <span style={{ fontSize: 12.5, fontWeight: 600, color: '#e0f2fe' }}>
                  已保存的模型网关台账（共 {profiles.length} 条 · 可随时切换默认网关或单行测连通）
                </span>
                <button
                  className="editor-license-btn editor-license-btn-sm"
                  disabled={isBusy}
                  onClick={handleStartCreateNewProfile}
                  type="button"
                >
                  + 新增模型网关
                </button>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                {profiles.map((prof) => {
                  const proto = parseModelGatewayProtocolTag(prof.baseUrl);
                  const isCurrentEditing = editingProfileId === prof.id;
                  return (
                    <div
                      key={prof.id}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 10,
                        flexWrap: 'wrap',
                        padding: '8px 10px',
                        borderRadius: 7,
                        background: isCurrentEditing
                          ? 'rgb(14 116 144 / 22%)'
                          : 'rgb(18 27 42 / 78%)',
                        border: isCurrentEditing
                          ? '1px solid rgb(56 189 248 / 55%)'
                          : '1px solid rgb(148 179 219 / 16%)',
                      }}
                    >
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 3, minWidth: 0 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                          <strong style={{ fontSize: 12.5, color: '#f1f5f9' }}>
                            {prof.providerName}
                          </strong>
                          {prof.isDefault ? (
                            <span
                              style={{
                                fontSize: 10.5,
                                padding: '1px 6px',
                                borderRadius: 4,
                                background: 'rgb(14 165 233 / 26%)',
                                color: '#7dd3fc',
                                border: '1px solid rgb(56 189 248 / 38%)',
                              }}
                            >
                              默认
                            </span>
                          ) : null}
                          <span
                            style={{
                              fontSize: 10.5,
                              padding: '1px 6px',
                              borderRadius: 4,
                              background:
                                proto === 'https'
                                  ? 'rgb(16 185 129 / 20%)'
                                  : 'rgb(59 130 246 / 20%)',
                              color: proto === 'https' ? '#6ee7b7' : '#93c5fd',
                            }}
                          >
                            {proto === 'https' ? 'HTTPS' : 'HTTP 内网'}
                          </span>
                          <span
                            style={{
                              fontSize: 10.5,
                              padding: '1px 6px',
                              borderRadius: 4,
                              background:
                                prof.authType === 'NONE'
                                  ? 'rgb(100 116 139 / 25%)'
                                  : 'rgb(245 158 11 / 20%)',
                              color: prof.authType === 'NONE' ? '#cbd5e1' : '#fcd34d',
                            }}
                          >
                            {prof.authType === 'API_KEY_HEADER'
                              ? `HEADER (${prof.apiKeyHeaderName || 'api-key'})`
                              : prof.authType}
                          </span>
                          {!prof.enabled ? (
                            <span style={{ fontSize: 10.5, color: '#94a3b8' }}>（已禁用）</span>
                          ) : null}
                        </div>
                        <div style={{ fontSize: 11.5, color: '#94a3b8', wordBreak: 'break-all' }}>
                          <code>{prof.modelName}</code> · {prof.baseUrl}
                          {prof.authType !== 'NONE' && prof.apiKeyMasked
                            ? ` · 密钥 ${prof.apiKeyMasked}`
                            : prof.authType === 'NONE'
                              ? ' · 内网免密'
                              : ''}
                        </div>
                      </div>

                      <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
                        <button
                          className="editor-license-btn editor-license-btn-sm"
                          disabled={isBusy}
                          onClick={() => void handleTestSavedProfileRow(prof)}
                          type="button"
                        >
                          {rowTestingId === prof.id ? '探测中…' : '测连通'}
                        </button>
                        {!prof.isDefault && prof.enabled ? (
                          <button
                            className="editor-license-btn editor-license-btn-sm"
                            disabled={isBusy}
                            onClick={() => void handleSetDefaultProfile(prof)}
                            type="button"
                          >
                            设默认
                          </button>
                        ) : null}
                        <button
                          className="editor-license-btn editor-license-btn-sm"
                          disabled={isBusy}
                          onClick={() => handleEditExistingProfile(prof)}
                          type="button"
                        >
                          {isCurrentEditing ? '正在编辑' : '编辑'}
                        </button>
                        <button
                          className="editor-license-btn editor-license-btn-sm"
                          disabled={isBusy}
                          onClick={() => void handleDeleteProfile(prof)}
                          style={{ color: '#fca5a5' }}
                          type="button"
                        >
                          删除
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          ) : null}

          {/* 2. 常用网关快速预设 */}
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
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
                flexWrap: 'wrap',
              }}
            >
              <span style={{ fontSize: 12, fontWeight: 600, color: '#bae6fd' }}>
                {editingProfileId === '__new__'
                  ? '新增模型网关 · 快速选择预设模板（或直接在下方按数据中台配置填写）'
                  : '快速选择常用网关预设（点击自动填入地址与推荐参数，亦可下方自由修改）'}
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
                <option value="custom" style={OPTION_DARK_STYLE}>
                  自定义网关配置
                </option>
                {EDITOR_AGENT_MODEL_GATEWAY_PRESETS.map((preset) => (
                  <option key={preset.id} value={preset.id} style={OPTION_DARK_STYLE}>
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

          {/* 3. 启用/默认/能力核心开关栏（对齐数据中台开关矩阵） */}
          <div
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              gap: '8px 16px',
              padding: '8px 10px',
              borderRadius: 7,
              background: 'rgb(15 23 36 / 65%)',
              border: '1px solid rgb(148 179 219 / 14%)',
            }}
          >
            <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12.5, cursor: 'pointer' }}>
              <input
                checked={enabled}
                disabled={isBusy}
                onChange={(e) => {
                  markTouched();
                  setEnabled(e.target.checked);
                }}
                type="checkbox"
              />
              <span>启用该网关</span>
            </label>

            <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12.5, cursor: 'pointer' }}>
              <input
                checked={isDefault}
                disabled={isBusy}
                onChange={(e) => {
                  markTouched();
                  setIsDefault(e.target.checked);
                }}
                type="checkbox"
              />
              <span>设为默认网关</span>
            </label>

            <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12.5, cursor: 'pointer' }}>
              <input
                checked={supportsToolCalling}
                disabled={isBusy}
                onChange={(e) => {
                  markTouched();
                  setSupportsToolCalling(e.target.checked);
                }}
                type="checkbox"
              />
              <span>支持 ToolCalling</span>
            </label>

            <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12.5, cursor: 'pointer' }}>
              <input
                checked={supportsStreaming}
                disabled={isBusy}
                onChange={(e) => {
                  markTouched(true);
                  setSupportsStreaming(e.target.checked);
                }}
                type="checkbox"
              />
              <span>支持 SSE 流式</span>
            </label>

            <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12.5, cursor: 'pointer' }}>
              <input
                checked={supportsReasoning}
                disabled={isBusy}
                onChange={(e) => {
                  markTouched();
                  setSupportsReasoning(e.target.checked);
                }}
                type="checkbox"
              />
              <span>支持思考链 (Reasoning)</span>
            </label>

            <label
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 6,
                fontSize: 12.5,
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
              <span>领域知识增强 (RAG)</span>
            </label>
          </div>

          {/* 4. 配置编码 + 展示名称 + 协议类型 + 模型标识（对齐数据中台两行四格布局） */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12 }}>
              <span style={{ color: '#98acc7' }}>配置编码 (configCode)</span>
              <input
                className="editor-license-textarea"
                style={{ minHeight: 34, height: 34, padding: '6px 10px', resize: 'none' }}
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                disabled={isBusy}
                placeholder="如 lan-zdzn-vllm"
                value={configCode}
                onChange={(e) => {
                  markTouched();
                  setConfigCode(e.target.value);
                }}
              />
            </label>

            <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12 }}>
              <span style={{ color: '#98acc7' }}>展示名称</span>
              <input
                className="editor-license-textarea"
                style={{ minHeight: 34, height: 34, padding: '6px 10px', resize: 'none' }}
                disabled={isBusy}
                placeholder="如 内网 ZDZN / Qwen2.5-72B"
                value={providerName}
                onChange={(e) => {
                  markTouched();
                  setProviderName(e.target.value);
                }}
              />
            </label>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12 }}>
              <span style={{ color: '#98acc7' }}>协议类型 (providerType)</span>
              <select
                className="editor-license-textarea"
                style={SELECT_DARK_STYLE}
                disabled={isBusy}
                value={providerType}
                onChange={(e) => {
                  markTouched(true);
                  const nextType = e.target.value as EditorAgentModelProviderType;
                  setProviderType(nextType);
                  if (nextType === 'ANTHROPIC_COMPATIBLE' && apiKeyHeaderName === 'api-key') {
                    setApiKeyHeaderName('x-api-key');
                  } else if (
                    nextType !== 'ANTHROPIC_COMPATIBLE' &&
                    apiKeyHeaderName === 'x-api-key'
                  ) {
                    setApiKeyHeaderName('api-key');
                  }
                }}
              >
                {EDITOR_AGENT_MODEL_PROVIDER_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value} style={OPTION_DARK_STYLE}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </label>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12 }}>
              <span
                style={{
                  color: '#98acc7',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: 6,
                }}
              >
                <span>模型标识 (modelName) *</span>
                <button
                  className="editor-license-btn editor-license-btn-sm"
                  disabled={isBusy || !baseUrl.trim()}
                  onClick={() => void handleDiscoverGatewayModels()}
                  style={{ height: 22, padding: '0 8px', fontSize: 11 }}
                  title="向当前网关请求 /v1/models，既能验证 API Key 是否正确，又能自动列出可用模型名"
                  type="button"
                >
                  {isDiscoveringModels ? '拉取中…' : '从网关获取模型'}
                </button>
              </span>
              <input
                aria-label="模型标识 (modelName)"
                className="editor-license-textarea"
                style={{ minHeight: 34, height: 34, padding: '6px 10px', resize: 'none' }}
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                list={discoveredModels.length > 0 ? datalistId : undefined}
                disabled={isBusy}
                placeholder="如 ZDZN / Qwen2.5-72B-Instruct / deepseek-chat"
                value={modelName}
                onChange={(e) => {
                  markTouched(true);
                  setModelName(e.target.value);
                }}
              />
              {discoveredModels.length > 0 ? (
                <datalist id={datalistId}>
                  {discoveredModels.map((m) => (
                    <option key={m} value={m} />
                  ))}
                </datalist>
              ) : null}
            </div>
          </div>

          {discoveredModels.length > 0 ? (
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                flexWrap: 'wrap',
                gap: 6,
                padding: '6px 10px',
                borderRadius: 6,
                background: 'rgb(6 78 59 / 28%)',
                border: '1px solid rgb(16 185 129 / 35%)',
                fontSize: 11.5,
              }}
            >
              <span style={{ color: '#6ee7b7', fontWeight: 600 }}>网关可用模型（点击填入）：</span>
              {discoveredModels.slice(0, 16).map((m) => (
                <button
                  key={m}
                  className="editor-license-btn editor-license-btn-sm"
                  disabled={isBusy}
                  onClick={() => {
                    markTouched(true);
                    setModelName(m);
                  }}
                  style={{
                    height: 24,
                    padding: '0 8px',
                    fontSize: 11.5,
                    borderColor: modelName === m ? '#34d399' : undefined,
                  }}
                  type="button"
                >
                  {m}
                </button>
              ))}
            </div>
          ) : null}

          {/* 5. Base URL */}
          <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12 }}>
            <span style={{ color: '#98acc7' }}>
              模型网关 Base URL *（支持内网 http:// 与公网 https://，未带 /v1 时自动补齐，硬拦截云元数据 SSRF）
            </span>
            <input
              className="editor-license-textarea"
              style={{ minHeight: 34, height: 34, padding: '6px 10px', resize: 'none' }}
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              disabled={isBusy}
              placeholder="例如 http://192.168.60.172:9090/v1 或 http://127.0.0.1:11434/v1"
              value={baseUrl}
              onChange={(e) => {
                markTouched(true);
                setBaseUrl(e.target.value);
              }}
            />
          </label>

          {/* 6. 认证方式（对齐数据中台 3 项）+ 自定义 Header 名 + 带明文核对按钮的 API Key */}
          <div
            style={{
              display: 'grid',
              gridTemplateColumns:
                authType === 'API_KEY_HEADER' ? '230px 140px 1fr' : '250px 1fr',
              gap: 10,
            }}
          >
            <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12 }}>
              <span style={{ color: '#98acc7' }}>认证方式 (authType)</span>
              <select
                aria-label="认证方式"
                className="editor-license-textarea"
                style={SELECT_DARK_STYLE}
                disabled={isBusy}
                value={authType}
                onChange={(e) => {
                  markTouched(true);
                  const val = e.target.value;
                  setAuthType(
                    val === 'NONE'
                      ? 'NONE'
                      : val === 'API_KEY_HEADER'
                        ? 'API_KEY_HEADER'
                        : 'BEARER',
                  );
                }}
              >
                {EDITOR_AGENT_MODEL_AUTH_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value} style={OPTION_DARK_STYLE}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </label>

            {authType === 'API_KEY_HEADER' ? (
              <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12 }}>
                <span style={{ color: '#98acc7' }}>请求头名称</span>
                <input
                  className="editor-license-textarea"
                  style={{ minHeight: 34, height: 34, padding: '6px 10px', resize: 'none' }}
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  disabled={isBusy}
                  placeholder="api-key"
                  value={apiKeyHeaderName}
                  onChange={(e) => {
                    markTouched(true);
                    setApiKeyHeaderName(e.target.value);
                  }}
                />
              </label>
            ) : null}

            <div style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12 }}>
              <span
                style={{
                  color: '#98acc7',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: 6,
                }}
              >
                <span>API Key（AES-256-GCM 静态加密存储）</span>
                {effectiveHasStoredKey && !clearApiKey && authType !== 'NONE' ? (
                  <code style={{ color: '#6ee7b7', fontSize: 11 }}>
                    已加密保存：{effectiveStoredMasked || '********'}
                  </code>
                ) : null}
              </span>
              <div style={{ display: 'flex', gap: 6 }}>
                <input
                  aria-label="API Key"
                  className="editor-license-textarea"
                  style={{
                    flex: 1,
                    minHeight: 34,
                    height: 34,
                    padding: '6px 10px',
                    resize: 'none',
                  }}
                  autoCapitalize="none"
                  autoComplete="new-password"
                  autoCorrect="off"
                  spellCheck={false}
                  disabled={isBusy || authType === 'NONE'}
                  type={showApiKeyPlain ? 'text' : 'password'}
                  placeholder={
                    authType === 'NONE'
                      ? '免密网关无需填写'
                      : effectiveHasStoredKey && !clearApiKey
                        ? `留空保持原密钥（${effectiveStoredMasked || '****'}）不变；输入新值则覆盖`
                        : '请输入完整原始 API Key（切勿粘贴 **** 脱敏掩码）'
                  }
                  value={apiKeyDraft}
                  onChange={(e) => {
                    markTouched(true);
                    setApiKeyDraft(e.target.value);
                    if (e.target.value) setClearApiKey(false);
                  }}
                />
                {authType !== 'NONE' ? (
                  <button
                    aria-label={showApiKeyPlain ? '隐藏 API Key 明文' : '显示 API Key 明文以核对输入'}
                    aria-pressed={showApiKeyPlain}
                    className="editor-license-btn editor-license-btn-sm"
                    disabled={isBusy}
                    onClick={() => setShowApiKeyPlain((v) => !v)}
                    style={{ height: 34, padding: '0 10px', whiteSpace: 'nowrap' }}
                    type="button"
                  >
                    {showApiKeyPlain ? '隐藏' : '显示'}
                  </button>
                ) : null}
              </div>
            </div>
          </div>

          {showMaskedKeyWarning ? (
            <div
              role="alert"
              style={{
                padding: '8px 10px',
                borderRadius: 7,
                background: 'rgb(120 53 15 / 36%)',
                border: '1px solid rgb(245 158 11 / 48%)',
                color: '#fde68a',
                fontSize: 12,
              }}
            >
              检测到您输入的 API Key 含有 <code>****</code> 脱敏掩码：数据中台表格中展示的{' '}
              <code>sk-****xxxx</code> 仅为脱敏摘要，直接用于请求会触发{' '}
              <strong>HTTP 401 Unauthorized</strong>。请填写真实的完整原始 API Key（若该内网网关无需密钥，请将上方「认证方式」切换为{' '}
              <code>NONE（内网免密网关）</code>）。
            </div>
          ) : null}

          {hasBearerPrefixAutoStripHint ? (
            <div
              style={{
                padding: '6px 10px',
                borderRadius: 6,
                background: 'rgb(14 116 144 / 24%)',
                border: '1px solid rgb(56 189 248 / 32%)',
                color: '#bae6fd',
                fontSize: 11.5,
              }}
            >
              已自动识别输入框开头的 <code>Bearer </code> 前缀，测试与保存时会自动清洗，避免重复拼接导致 401。
            </div>
          ) : null}

          {showLanHttpAuthNotice ? (
            <div
              style={{
                padding: '7px 10px',
                borderRadius: 6,
                background: 'rgb(15 35 62 / 55%)',
                border: '1px solid rgb(59 130 246 / 30%)',
                color: '#bfdbfe',
                fontSize: 11.5,
              }}
            >
              局域网明文 HTTP 凭据提示（不阻断保存）：当前使用明文 <code>http://</code> 携带认证凭据，请确保仅在受信任的企业内网网段内使用。
            </div>
          ) : null}

          {effectiveHasStoredKey && authType !== 'NONE' ? (
            <label
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                fontSize: 12,
                color: '#fca5a5',
                cursor: 'pointer',
              }}
            >
              <input
                checked={clearApiKey}
                disabled={isBusy}
                onChange={(e) => {
                  markTouched(true);
                  setClearApiKey(e.target.checked);
                }}
                type="checkbox"
              />
              <span>保存时清除本条网关已加密存储的 API Key</span>
            </label>
          ) : null}

          {/* 7. 上下文、输出上限、采样温度与三段超时（对齐数据中台） */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 10 }}>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12 }}>
              <span style={{ color: '#98acc7' }}>上下文上限 (Tokens)</span>
              <input
                className="editor-license-textarea"
                style={{ minHeight: 34, height: 34, padding: '6px 10px', resize: 'none' }}
                disabled={isBusy}
                type="number"
                min="2048"
                max="2000000"
                step="4096"
                value={maxContextTokens}
                onChange={(e) => {
                  markTouched();
                  setMaxContextTokens(Number(e.target.value));
                }}
              />
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12 }}>
              <span style={{ color: '#98acc7' }}>单次输出上限 (Tokens)</span>
              <input
                className="editor-license-textarea"
                style={{ minHeight: 34, height: 34, padding: '6px 10px', resize: 'none' }}
                disabled={isBusy}
                type="number"
                min="128"
                max="65536"
                step="256"
                value={maxTokens}
                onChange={(e) => {
                  markTouched();
                  setMaxTokens(Number(e.target.value));
                }}
              />
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12 }}>
              <span style={{ color: '#98acc7' }}>采样温度 (0 - 2.0)</span>
              <input
                className="editor-license-textarea"
                style={{ minHeight: 34, height: 34, padding: '6px 10px', resize: 'none' }}
                disabled={isBusy}
                type="number"
                min="0"
                max="2"
                step="0.05"
                value={temperature}
                onChange={(e) => {
                  markTouched();
                  setTemperature(Number(e.target.value));
                }}
              />
            </label>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 10 }}>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12 }}>
              <span style={{ color: '#98acc7' }}>连接超时 (ms)</span>
              <input
                className="editor-license-textarea"
                style={{ minHeight: 34, height: 34, padding: '6px 10px', resize: 'none' }}
                disabled={isBusy}
                type="number"
                min="1000"
                max="60000"
                step="1000"
                value={connectTimeoutMs}
                onChange={(e) => {
                  markTouched(true);
                  setConnectTimeoutMs(Number(e.target.value));
                }}
              />
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12 }}>
              <span style={{ color: '#98acc7' }}>首字超时 (ms)</span>
              <input
                className="editor-license-textarea"
                style={{ minHeight: 34, height: 34, padding: '6px 10px', resize: 'none' }}
                disabled={isBusy}
                type="number"
                min="2000"
                max="300000"
                step="1000"
                value={firstTokenTimeoutMs}
                onChange={(e) => {
                  markTouched(true);
                  setFirstTokenTimeoutMs(Number(e.target.value));
                }}
              />
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12 }}>
              <span style={{ color: '#98acc7' }}>空闲静默超时 (ms)</span>
              <input
                className="editor-license-textarea"
                style={{ minHeight: 34, height: 34, padding: '6px 10px', resize: 'none' }}
                disabled={isBusy}
                type="number"
                min="2000"
                max="300000"
                step="1000"
                value={idleTimeoutMs}
                onChange={(e) => {
                  markTouched();
                  setIdleTimeoutMs(Number(e.target.value));
                }}
              />
            </label>
          </div>

          {/* 8. 备选容灾模型、多模态视觉与 Embedding 向量检索（高级可选） */}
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
                备选容灾模型、多模态视觉与 /v1/embeddings 向量检索（高级可选）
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
                <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12 }}>
                  <span style={{ color: '#98acc7' }}>
                    备选容灾网关（主网关连续失败触发 60 秒熔断时自动无缝降级）
                  </span>
                  <select
                    className="editor-license-textarea"
                    style={SELECT_DARK_STYLE}
                    disabled={isBusy}
                    value={fallbackProfileId}
                    onChange={(e) => {
                      markTouched();
                      setFallbackProfileId(e.target.value);
                    }}
                  >
                    <option value="" style={OPTION_DARK_STYLE}>
                      无关联台账备选网关（或使用下方自定义备用地址）
                    </option>
                    {fallbackProfileOptions.map((p) => (
                      <option key={p.id} value={p.id} style={OPTION_DARK_STYLE}>
                        {p.providerName} ({p.modelName} · {p.baseUrl})
                      </option>
                    ))}
                  </select>
                </label>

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
                      autoCapitalize="none"
                      autoCorrect="off"
                      spellCheck={false}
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
                      <span>开启内网 /v1/embeddings 向量混合检索</span>
                    </span>
                    <input
                      className="editor-license-textarea"
                      style={{ minHeight: 32, height: 32, padding: '4px 8px', resize: 'none' }}
                      autoCapitalize="none"
                      autoCorrect="off"
                      spellCheck={false}
                      disabled={isBusy || !knowledgeLicensed || !enableEmbeddings}
                      placeholder="如 bge-m3 / nomic-embed-text / text-embedding-3-small"
                      value={embeddingModelName}
                      onChange={(e) => {
                        markTouched();
                        setEmbeddingModelName(e.target.value);
                      }}
                    />
                  </label>
                </div>

                {!fallbackProfileId ? (
                  <>
                    <label
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 8,
                        fontSize: 12.5,
                        cursor: 'pointer',
                      }}
                    >
                      <input
                        checked={fallbackEnabled}
                        disabled={isBusy}
                        onChange={(e) => {
                          markTouched();
                          setFallbackEnabled(e.target.checked);
                        }}
                        type="checkbox"
                      />
                      <span>或手动指定内联备用推理网关地址</span>
                    </label>

                    {fallbackEnabled ? (
                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                        <input
                          className="editor-license-textarea"
                          style={{ minHeight: 32, height: 32, padding: '4px 8px', resize: 'none' }}
                          autoCapitalize="none"
                          autoCorrect="off"
                          spellCheck={false}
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
                          autoCapitalize="none"
                          autoCorrect="off"
                          spellCheck={false}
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
                          style={{ ...SELECT_DARK_STYLE, minHeight: 32, height: 32 }}
                          disabled={isBusy}
                          value={fallbackAuthType}
                          onChange={(e) => {
                            markTouched();
                            const val = e.target.value;
                            setFallbackAuthType(
                              val === 'BEARER'
                                ? 'BEARER'
                                : val === 'API_KEY_HEADER'
                                  ? 'API_KEY_HEADER'
                                  : 'NONE',
                            );
                          }}
                        >
                          <option value="NONE" style={OPTION_DARK_STYLE}>
                            备用免鉴权 (NONE)
                          </option>
                          <option value="BEARER" style={OPTION_DARK_STYLE}>
                            备用 Bearer API Key
                          </option>
                          <option value="API_KEY_HEADER" style={OPTION_DARK_STYLE}>
                            备用 API_KEY_HEADER (api-key)
                          </option>
                        </select>
                        <input
                          className="editor-license-textarea"
                          style={{ minHeight: 32, height: 32, padding: '4px 8px', resize: 'none' }}
                          autoComplete="new-password"
                          disabled={isBusy || fallbackAuthType === 'NONE'}
                          type="password"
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
              </>
            ) : null}
          </section>

          {/* 9. 连通性探测诊断面板（对齐数据中台 draftTestState + 401 一键切换诊断） */}
          {draftTestState?.result.ok ? (
            <div className="editor-license-inline-success" role="status">
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <strong>
                  连通性测试通过（耗时 {draftTestState.result.latencyMs} ms
                  {draftTestState.result.statusCode
                    ? ` · HTTP ${draftTestState.result.statusCode}`
                    : ''}
                  ）
                </strong>
                {draftTestState.stale ? (
                  <span
                    style={{
                      fontSize: 11,
                      padding: '1px 6px',
                      borderRadius: 4,
                      background: 'rgb(245 158 11 / 25%)',
                      color: '#fde68a',
                    }}
                  >
                    参数已变更，建议重新测试
                  </span>
                ) : null}
              </div>
              {draftTestState.result.modelEcho ? (
                <div style={{ marginTop: 4, fontSize: 12 }}>
                  返回模型：<strong>{draftTestState.result.modelEcho}</strong>
                </div>
              ) : null}
              {draftTestState.result.modelReplyPreview ? (
                <div style={{ marginTop: 3, fontSize: 12, opacity: 0.92 }}>
                  模型响应预览：{draftTestState.result.modelReplyPreview}
                </div>
              ) : null}
              {draftTestState.result.endpointUrl ? (
                <div style={{ marginTop: 3, fontSize: 11.5, opacity: 0.85, wordBreak: 'break-all' }}>
                  实际探测地址：<code>{draftTestState.result.endpointUrl}</code>
                  {draftTestState.result.authHeaderSummary
                    ? ` · 鉴权头：${draftTestState.result.authHeaderSummary}`
                    : ''}
                </div>
              ) : null}
            </div>
          ) : null}

          {errorMessage ? (
            <div className="editor-license-inline-error" role="alert">
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <span>{errorMessage}</span>
                {draftTestState?.stale ? (
                  <span
                    style={{
                      fontSize: 11,
                      padding: '1px 6px',
                      borderRadius: 4,
                      background: 'rgb(245 158 11 / 25%)',
                      color: '#fde68a',
                    }}
                  >
                    参数已变更，建议重新测试
                  </span>
                ) : null}
              </div>

              {is401Failure ? (
                <div
                  style={{
                    marginTop: 8,
                    paddingTop: 8,
                    borderTop: '1px solid rgb(248 113 113 / 28%)',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                    flexWrap: 'wrap',
                    fontSize: 11.5,
                  }}
                >
                  <span style={{ color: '#fecaca' }}>快速排查认证方式：</span>
                  {authType !== 'API_KEY_HEADER' && (apiKeyDraft.trim() || effectiveHasStoredKey) ? (
                    <button
                      className="editor-license-btn editor-license-btn-sm"
                      disabled={isBusy}
                      onClick={() => void runDraftConnectionTest('API_KEY_HEADER')}
                      type="button"
                    >
                      改用 API_KEY_HEADER (api-key 头) 重测
                    </button>
                  ) : null}
                  {authType !== 'BEARER' && (apiKeyDraft.trim() || effectiveHasStoredKey) ? (
                    <button
                      className="editor-license-btn editor-license-btn-sm"
                      disabled={isBusy}
                      onClick={() => void runDraftConnectionTest('BEARER')}
                      type="button"
                    >
                      改用 BEARER 重测
                    </button>
                  ) : null}
                  {authType !== 'NONE' ? (
                    <button
                      className="editor-license-btn editor-license-btn-sm"
                      disabled={isBusy}
                      onClick={() => void runDraftConnectionTest('NONE')}
                      type="button"
                    >
                      改用 NONE（内网免密）重测
                    </button>
                  ) : null}
                </div>
              ) : null}
            </div>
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
            onClick={() => void runDraftConnectionTest()}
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
              {isSaving
                ? '正在加密保存…'
                : editingProfileId === '__new__'
                  ? '保存新增网关'
                  : '保存配置'}
            </button>
          </div>
        </footer>
      </form>
    </dialog>
  );
}
