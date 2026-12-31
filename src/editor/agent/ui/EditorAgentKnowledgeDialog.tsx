import { useCallback, useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  EDITOR_AGENT_PRIVATE_DOC_ALLOWED_EXTENSIONS,
  EDITOR_AGENT_PRIVATE_DOC_MAX_BYTES,
  isAllowedEditorAgentPrivateDocFileName,
  type EditorAgentKnowledgeCategory,
  type EditorAgentKnowledgeHit,
  type EditorAgentKnowledgeListDocsResult,
  type EditorAgentKnowledgeScope,
} from '../../../../electron/shared/editorAgent';
import { useEditorStore } from '../../store/editorStore';
import { getWindowEditorAgentApi } from '../store/agentLicenseLiteStore';
import {
  getRegisteredParametricWorkbenchSessionHook,
  subscribeParametricWorkbenchSession,
} from '../workbenchSessionBridge';
import { extractAgentIpcErrorMessage } from './agentUiUtils';
import '../../license/EditorLicenseDialog.css';

export interface EditorAgentKnowledgeDialogProps {
  open: boolean;
  onClose: () => void;
}

const CATEGORY_OPTIONS: ReadonlyArray<{ value: EditorAgentKnowledgeCategory; label: string }> = [
  { value: 'gis_spatial', label: 'GIS 地理配准与电子围栏规范' },
  { value: 'twin_telemetry', label: '设备编码与遥测台账' },
  { value: 'cad_units', label: 'CAD 图层与米制工艺标准' },
  { value: 'parametric', label: '参数化模型与尺寸规范' },
  { value: 'hybrid_lighting', label: '混合光照与 Cycles 烘焙规范' },
  { value: 'model_optimization', label: '模型与贴图性能优化标准' },
  { value: 'effects_screens', label: '中台大屏与场景特效规范' },
  { value: 'cinematics_roam', label: '镜头巡检与漫游路线标准' },
  { value: 'publish_history', label: '发布验收与时光回溯规范' },
  { value: 'scene_architecture', label: '场景通用架构约定' },
];

/**
 * 双层领域知识库管理弹窗（agent.knowledge）：
 * - 展示内置编译的 62 篇编辑器专题文档索引统计；
 * - 支持导入本地 .md/.txt/.json/.csv/.yaml/.yml (<=2MB UTF-8) 企业私有设备编码表、图层工艺规范；
 * - 支持 GLOBAL（本机全部工程通用）与 PROJECT（仅当前场景严格隔离，绝不跨项目泄露）两级作用域；
 * - 支持在线测试词法 + 可选 /v1/embeddings RRF 混合检索。
 */
export function EditorAgentKnowledgeDialog({ open, onClose }: EditorAgentKnowledgeDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const editorSceneId = useEditorStore((s) => s.scene.id);
  const editorSceneName = useEditorStore((s) => s.scene.name);
  const [, setWbTick] = useState(0);
  useEffect(() => subscribeParametricWorkbenchSession(() => setWbTick((v) => v + 1)), []);
  const activeWbProject = getRegisteredParametricWorkbenchSessionHook()?.getProject() ?? null;
  const currentSceneId = activeWbProject?.id || editorSceneId;
  const currentSceneName = activeWbProject?.name || editorSceneName;

  const [listState, setListState] = useState<EditorAgentKnowledgeListDocsResult | null>(null);
  const [title, setTitle] = useState('');
  const [fileName, setFileName] = useState('device-ledger.md');
  const [category, setCategory] = useState<EditorAgentKnowledgeCategory>('twin_telemetry');
  const [scope, setScope] = useState<EditorAgentKnowledgeScope>('PROJECT');
  const [content, setContent] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [searchHits, setSearchHits] = useState<EditorAgentKnowledgeHit[]>([]);
  const [retrievalMode, setRetrievalMode] = useState<'lexical' | 'hybrid_rrf' | null>(null);

  const [isBusy, setBusy] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  const refreshList = useCallback(async () => {
    const api = getWindowEditorAgentApi();
    if (!api) return;
    try {
      const res = await api.listKnowledgeDocs({ projectScopeId: currentSceneId });
      setListState(res);
    } catch (error) {
      setErrorMessage(extractAgentIpcErrorMessage(error, '读取知识库文档列表失败。'));
    }
  }, [currentSceneId]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open) {
      const prev = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      if (!dialog.open) dialog.showModal();
      return () => {
        if (dialog.open) dialog.close();
        if (prev?.isConnected) prev.focus();
      };
    }
    if (dialog.open) dialog.close();
    return undefined;
  }, [open]);

  useEffect(() => {
    if (!open) return;
    setErrorMessage(null);
    setSuccessMessage(null);
    void refreshList();
  }, [open, refreshList]);

  const handleFileChange = useCallback((event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    if (!isAllowedEditorAgentPrivateDocFileName(file.name)) {
      setErrorMessage(
        `仅支持导入 ${EDITOR_AGENT_PRIVATE_DOC_ALLOWED_EXTENSIONS.join(' / ')} 纯文本格式文档。`,
      );
      return;
    }
    if (file.size <= 0 || file.size > EDITOR_AGENT_PRIVATE_DOC_MAX_BYTES) {
      setErrorMessage('私有知识库单文档大小须在 1B ~ 2MB 之间。');
      return;
    }
    void file
      .text()
      .then((txt) => {
        setFileName(file.name);
        if (!title.trim()) {
          setTitle(file.name.replace(/\.[^.]+$/, ''));
        }
        setContent(txt);
        setErrorMessage(null);
        setSuccessMessage(`已读取文件「${file.name}」，核对作用域后点击「保存入库」即可建立分片索引。`);
      })
      .catch((error: unknown) => {
        setErrorMessage(extractAgentIpcErrorMessage(error, '读取本地文件失败。'));
      });
  }, [title]);

  const handleSaveDoc = useCallback(
    async (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      if (isBusy) return;
      if (!content.trim()) {
        setErrorMessage('请先导入本地文档或输入文本内容。');
        return;
      }
      const api = getWindowEditorAgentApi();
      if (!api) {
        setErrorMessage('私有知识库管理需要在 Electron 桌面环境中使用。');
        return;
      }

      setBusy(true);
      setErrorMessage(null);
      setSuccessMessage(null);
      try {
        const safeName = isAllowedEditorAgentPrivateDocFileName(fileName)
          ? fileName.trim()
          : `${(fileName.trim() || 'private-doc').replace(/\.[^.]+$/, '')}.md`;
        const res = await api.saveKnowledgeDoc({
          title: title.trim() || safeName,
          fileName: safeName,
          content,
          category,
          scope,
          projectScopeId: scope === 'PROJECT' ? currentSceneId : null,
        });
        if (!res.ok) {
          setErrorMessage(res.errorMessage ?? '保存私有知识文档失败。');
          return;
        }
        setTitle('');
        setContent('');
        setSuccessMessage(
          `已入库「${res.doc?.title}」（自动切分 ${res.doc?.chunkCount ?? 0} 个知识分片${
            res.doc?.hasEmbeddings ? '，已生成向量索引' : ''
          }）。`,
        );
        await refreshList();
      } catch (error) {
        setErrorMessage(extractAgentIpcErrorMessage(error, '保存私有知识文档失败。'));
      } finally {
        setBusy(false);
      }
    },
    [category, content, currentSceneId, fileName, isBusy, refreshList, scope, title],
  );

  const handleDeleteDoc = useCallback(
    async (docId: string) => {
      const api = getWindowEditorAgentApi();
      if (!api || isBusy) return;
      setBusy(true);
      setErrorMessage(null);
      try {
        await api.deleteKnowledgeDoc({ docId });
        await refreshList();
      } catch (error) {
        setErrorMessage(extractAgentIpcErrorMessage(error, '删除私有知识文档失败。'));
      } finally {
        setBusy(false);
      }
    },
    [isBusy, refreshList],
  );

  const handleTestSearch = useCallback(async () => {
    const q = searchQuery.trim();
    if (!q || isBusy) return;
    const api = getWindowEditorAgentApi();
    if (!api) return;
    setBusy(true);
    setErrorMessage(null);
    try {
      const res = await api.searchKnowledge({
        query: q,
        projectScopeId: currentSceneId,
        topK: 4,
      });
      setSearchHits(res.hits);
      setRetrievalMode(res.retrievalMode ?? 'lexical');
    } catch (error) {
      setErrorMessage(extractAgentIpcErrorMessage(error, '知识检索测试失败。'));
    } finally {
      setBusy(false);
    }
  }, [currentSceneId, isBusy, searchQuery]);

  if (!open) return null;

  return (
    <dialog
      ref={dialogRef}
      className="editor-license-dialog"
      data-agent-knowledge-dialog="true"
      role="dialog"
      aria-modal="true"
      aria-labelledby="editor-agent-knowledge-title"
      onKeyDown={(e) => e.stopPropagation()}
      onCancel={(e) => {
        e.preventDefault();
        if (!isBusy) onClose();
      }}
    >
      <div className="editor-license-dialog-surface">
        <header className="editor-license-header">
          <div className="editor-license-header-main">
            <div className="editor-license-brand-row">
              <span className="editor-license-brand-tag">DUAL-LAYER DOMAIN RAG</span>
            </div>
            <div className="editor-license-title-row">
              <h2 id="editor-agent-knowledge-title">智能体领域知识库与企业私有台账</h2>
              <span className="editor-license-badge editor-license-badge-success">
                内置 {listState?.builtinDocCount ?? 62} 篇 / {listState?.builtinChunkCount ?? 180} 分片
              </span>
            </div>
          </div>
          <button
            aria-label="关闭知识库管理窗口"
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
            内置层已离线编译编辑器全部架构与领域文档（只读保护）；您可在下方导入企业私有设备编码台账、CAD 图层字典或作业标准（<code>.md / .txt / .json / .csv / .yaml</code>，≤2MB）。选择「当前场景专属」时严格实施项目级隔离，绝不跨工程泄露。
          </p>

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

          <form
            onSubmit={(e) => void handleSaveDoc(e)}
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
              padding: 12,
              borderRadius: 8,
              background: 'rgb(15 22 34 / 72%)',
              border: '1px solid rgb(148 179 219 / 18%)',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
              <strong style={{ fontSize: 13, color: '#eef4fc' }}>
                新增私有知识文档（已存 {listState?.privateDocs.length ?? 0}
                {listState?.quotaMaxPrivateDocs ? ` / 配额上限 ${listState.quotaMaxPrivateDocs}` : ''} 篇）
              </strong>
              <div>
                <input
                  ref={fileInputRef}
                  accept=".md,.txt,.json,.csv,.yaml,.yml"
                  hidden
                  onChange={handleFileChange}
                  type="file"
                />
                <button
                  className="editor-license-btn editor-license-btn-sm"
                  disabled={isBusy}
                  onClick={() => fileInputRef.current?.click()}
                  type="button"
                >
                  导入本地文件
                </button>
              </div>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 8 }}>
              <input
                className="editor-license-textarea"
                style={{ minHeight: 32, height: 32, padding: '4px 8px', resize: 'none' }}
                disabled={isBusy}
                placeholder="文档标题（如 一号立库编码字典）"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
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
                value={category}
                onChange={(e) => setCategory(e.target.value as EditorAgentKnowledgeCategory)}
              >
                {CATEGORY_OPTIONS.map((opt) => (
                  <option
                    key={opt.value}
                    value={opt.value}
                    style={{ backgroundColor: '#0f1622', color: '#eef5ff' }}
                  >
                    {opt.label}
                  </option>
                ))}
              </select>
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
                value={scope}
                onChange={(e) => setScope(e.target.value === 'GLOBAL' ? 'GLOBAL' : 'PROJECT')}
              >
                <option value="PROJECT" style={{ backgroundColor: '#0f1622', color: '#eef5ff' }}>
                  当前场景专属（{currentSceneName || currentSceneId}）
                </option>
                <option value="GLOBAL" style={{ backgroundColor: '#0f1622', color: '#eef5ff' }}>
                  本机全局通用（GLOBAL）
                </option>
              </select>
            </div>

            <textarea
              className="editor-license-textarea"
              disabled={isBusy}
              placeholder="粘贴 Markdown / CSV / JSON 设备编码表、巷道映射规则或企业建模规范…"
              rows={4}
              value={content}
              onChange={(e) => setContent(e.target.value)}
            />

            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <button
                className="editor-license-btn editor-license-btn-sm editor-license-btn-primary"
                disabled={isBusy || !content.trim()}
                type="submit"
              >
                {isBusy ? '正在切分并建立索引…' : '保存入库'}
              </button>
            </div>
          </form>

          {listState && listState.privateDocs.length > 0 ? (
            <section style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <strong style={{ fontSize: 12.5, color: '#cbd5e1' }}>当前可见的私有知识文档</strong>
              {listState.privateDocs.map((doc) => (
                <div
                  key={doc.docId}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                    padding: '7px 10px',
                    borderRadius: 6,
                    background: 'rgb(13 19 30 / 68%)',
                    border: '1px solid rgb(148 179 219 / 14%)',
                    fontSize: 12,
                  }}
                >
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                    <strong style={{ color: '#e0f2fe' }}>
                      {doc.title}{' '}
                      <code style={{ fontSize: 10.5, color: '#7dd3fc' }}>
                        [{doc.scope === 'PROJECT' ? '当前场景隔离' : '全局'} · {doc.chunkCount} 分片
                        {doc.hasEmbeddings ? ' · Embedding' : ''}]
                      </code>
                    </strong>
                    <span style={{ fontSize: 11, color: '#94a3b8' }}>
                      {doc.fileName} · {(doc.byteLength / 1024).toFixed(1)} KB
                    </span>
                  </div>
                  <button
                    className="editor-license-btn editor-license-btn-sm editor-license-btn-danger-ghost"
                    disabled={isBusy}
                    onClick={() => void handleDeleteDoc(doc.docId)}
                    type="button"
                  >
                    删除
                  </button>
                </div>
              ))}
            </section>
          ) : null}

          <section
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
              padding: 10,
              borderRadius: 8,
              background: 'rgb(11 16 25 / 68%)',
              border: '1px solid rgb(148 179 219 / 14%)',
            }}
          >
            <div style={{ display: 'flex', gap: 8 }}>
              <input
                className="editor-license-textarea"
                style={{ minHeight: 32, height: 32, padding: '4px 10px', flex: 1, resize: 'none' }}
                placeholder="输入关键词测试检索命中（如：混合光照烘焙 static、堆垛机 aisleCode）…"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
              />
              <button
                className="editor-license-btn editor-license-btn-sm"
                disabled={isBusy || !searchQuery.trim()}
                onClick={() => void handleTestSearch()}
                type="button"
              >
                测试检索
              </button>
            </div>
            {retrievalMode ? (
              <span style={{ fontSize: 11, color: '#7dd3fc' }}>
                检索模式：{retrievalMode === 'hybrid_rrf' ? '词法 + Embedding 向量 RRF 混合检索' : '离线高频词法检索'}（命中 {searchHits.length} 条）
              </span>
            ) : null}
            {searchHits.map((hit) => (
              <div
                key={hit.chunkId}
                style={{
                  padding: '6px 8px',
                  borderRadius: 6,
                  background: 'rgb(19 28 43 / 65%)',
                  fontSize: 11.5,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', color: '#bae6fd' }}>
                  <strong>
                    [{hit.sourceKind === 'PRIVATE' ? '私有台账' : '内置规范'}] {hit.title}
                  </strong>
                  <code>score={hit.score.toFixed(2)}</code>
                </div>
                <div style={{ color: '#cbd5e1', marginTop: 3 }}>
                  {hit.content.slice(0, 200)}
                  {hit.content.length > 200 ? '…' : ''}
                </div>
              </div>
            ))}
          </section>
        </div>

        <footer className="editor-license-footer">
          <span style={{ fontSize: 11.5, color: '#94a3b8' }}>
            检索命中片段将自动附带溯源标签注入智能体推理上下文
          </span>
          <button className="editor-license-btn" disabled={isBusy} onClick={onClose} type="button">
            关闭
          </button>
        </footer>
      </div>
    </dialog>
  );
}
