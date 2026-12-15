import { useState, type FormEvent } from 'react';
import { ClipboardList, Download, FileCheck2, ListFilter, Plus, Trash2 } from 'lucide-react';
import { saveBlobDownload } from '../../shell/documentPreview';
import { newId } from '../../shell/id';
import { useOfficialAppState } from '../useOfficialAppState';
import { bodyLimit, evidenceText, sourceLimit } from '../text-evidence/source';
import {
  compareSop,
  correctionList,
  decodeSop,
  ruleLimit,
  sopStatus,
  type Sop,
  type SopRule,
} from './sop';
import { sopId } from './manifest';
import './sop.css';

type SopState = ReturnType<typeof useOfficialAppState<Sop>>;
const emptyRule = { id: '', title: '', required: '' };
const emptySource = { title: '', body: '' };
const sample: Sop = {
  version: 1,
  sources: [
    {
      id: 'demo-draft',
      title: '示例 · 草案',
      body: '档案保管：保存两年。\n发布审批：主管签字后生效。',
    },
    {
      id: 'demo-final',
      title: '示例 · 发布版',
      body: '档案保管：保存三年。\n职责分工：文控负责维护。',
    },
  ],
  rules: [
    { id: 'demo-retention', title: '档案保管', required: '保存三年' },
    { id: 'demo-approval', title: '发布审批', required: '主管签字' },
  ],
  notes: {},
};

export default function App() {
  const state = useOfficialAppState(sopId, decodeSop);
  return (
    <div className="sop-workbench">
      {state.data && state.scopeKey !== null ? (
        <SopDesk key={state.scopeKey} state={state} initial={state.data} />
      ) : (
        <section className="sop-placeholder">
          <h1>SOP 规范过滤器</h1>
          {state.error ? (
            <div role="alert">
              {state.error.message}{' '}
              <button type="button" onClick={() => void state.reload()}>
                重新加载
              </button>
            </div>
          ) : (
            <p role="status">
              {state.status === 'unavailable'
                ? '当前账号无法访问核对记录。'
                : '正在读取已保存的核对记录…'}
            </p>
          )}
        </section>
      )}
    </div>
  );
}

function SopDesk({ state, initial }: { state: SopState; initial: Sop }) {
  const [draft, setDraft] = useState(initial);
  const [rule, setRule] = useState<SopRule>(emptyRule);
  const [source, setSource] = useState(emptySource);
  const [ruleError, setRuleError] = useState('');
  const [sourceError, setSourceError] = useState('');
  const [sourceFilter, setSourceFilter] = useState('');
  const [onlyCorrections, setOnlyCorrections] = useState(false);
  const findings = compareSop(draft.sources, draft.rules);
  const correctionCount = findings.filter(({ status }) => status !== 'matched').length;
  const visible = findings.filter(
    ({ sourceId, status }) =>
      (!sourceFilter || sourceId === sourceFilter) && (!onlyCorrections || status !== 'matched'),
  );
  const dirty = JSON.stringify(draft) !== JSON.stringify(state.data);
  const busy = state.status === 'saving' || state.status === 'loading';
  const conflict = state.status === 'conflict' || state.error?.phase === 'load';

  function saveRule(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const title = rule.title.trim();
    if (!evidenceText(title)) {
      setRuleError('请填写可在材料原文中定位的条款名称。');
      return;
    }
    if (
      draft.rules.some(
        (item) => item.id !== rule.id && evidenceText(item.title) === evidenceText(title),
      )
    ) {
      setRuleError('已有同名核对项，请编辑现有规则。');
      return;
    }
    const row = { title, required: rule.required.trim(), id: rule.id || newId() };
    setDraft({
      ...draft,
      rules: rule.id
        ? draft.rules.map((item) => (item.id === rule.id ? row : item))
        : [...draft.rules, row],
    });
    setRuleError('');
    setRule(emptyRule);
  }

  function removeRule(id: string) {
    setDraft({
      ...draft,
      rules: draft.rules.filter((item) => item.id !== id),
      notes: Object.fromEntries(
        Object.entries(draft.notes).filter(([key]) => !key.endsWith(`:${id}`)),
      ),
    });
    if (rule.id === id) setRule(emptyRule);
  }

  function addSource(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!source.title.trim() || !source.body.trim()) {
      setSourceError('请输入材料标题和原文。');
      return;
    }
    setDraft({
      ...draft,
      sources: [...draft.sources, { ...source, title: source.title.trim(), id: newId() }],
    });
    setSource(emptySource);
    setSourceError('');
  }

  function removeSource(id: string) {
    setDraft({
      ...draft,
      sources: draft.sources.filter((item) => item.id !== id),
      notes: Object.fromEntries(
        Object.entries(draft.notes).filter(([key]) => !key.startsWith(`${id}:`)),
      ),
    });
    if (sourceFilter === id) setSourceFilter('');
  }

  async function reload() {
    const latest = await state.reload();
    if (!latest) return;
    setDraft(latest);
    setRule(emptyRule);
    setSourceFilter('');
  }

  return (
    <>
      <header className="sop-header">
        <div>
          <h1>SOP 规范过滤器</h1>
          <p>用同一组规则比对材料，保留原文和修订意见。</p>
        </div>
        <div className="sop-buttons">
          <button
            type="button"
            disabled={busy || conflict || !dirty}
            onClick={() => void state.save(draft)}
          >
            保存核对记录
          </button>
          <button
            type="button"
            className="sop-primary"
            disabled={!findings.length}
            onClick={() =>
              saveBlobDownload(
                new Blob([correctionList(draft)], { type: 'text/plain;charset=utf-8' }),
                'SOP-修订清单.txt',
              )
            }
          >
            <Download size={16} aria-hidden="true" /> 导出修订清单
          </button>
        </div>
      </header>
      <div className="sop-status-bar">
        <p role="status">
          {busy ? '正在处理…' : dirty ? '有未保存的修改' : state.revision ? '核对记录已保存' : ''}
        </p>
        {state.error && (
          <div role="alert">
            {state.error.message}
            {conflict && (
              <button type="button" disabled={busy} onClick={() => void reload()}>
                采用已保存版本
              </button>
            )}
          </div>
        )}
      </div>
      <div className="sop-layout">
        <section className="sop-findings" aria-label="版本核对结果">
          <h2>
            <ListFilter size={20} aria-hidden="true" /> 版本核对结果
          </h2>
          {findings.length > 0 && (
            <div className="sop-filters">
              <p>
                {findings.length} 项核对，{correctionCount} 项待修订或复核
              </p>
              <label>
                材料版本
                <select
                  value={sourceFilter}
                  onChange={(event) => setSourceFilter(event.currentTarget.value)}
                >
                  <option value="">所有材料</option>
                  {draft.sources.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.title}
                    </option>
                  ))}
                </select>
              </label>
              <label className="sop-check">
                <input
                  type="checkbox"
                  checked={onlyCorrections}
                  onChange={(event) => setOnlyCorrections(event.currentTarget.checked)}
                />{' '}
                只看需处理
              </label>
            </div>
          )}
          {visible.length ? (
            <div className="sop-grid">
              {visible.map((item) => (
                <article
                  key={item.key}
                  data-status={item.status}
                  aria-label={`${item.sourceTitle} · ${item.rule.title}`}
                >
                  <div className="sop-row-name">
                    <h3>{item.rule.title}</h3>
                    <p>{item.sourceTitle}</p>
                  </div>
                  <span className="sop-result-label">{sopStatus[item.status]}</span>
                  <div className="sop-result-evidence">
                    {item.evidence.length ? (
                      <details>
                        <summary>核对原文</summary>
                        <ul>
                          {item.evidence.map((line) => (
                            <li key={line.anchor}>
                              <strong>第 {line.line} 行</strong> {line.text}
                            </li>
                          ))}
                        </ul>
                      </details>
                    ) : (
                      <p>未定位对应条款</p>
                    )}
                    {item.status !== 'matched' && (
                      <label>
                        修订意见
                        <textarea
                          rows={2}
                          maxLength={240}
                          value={draft.notes[item.key] ?? ''}
                          onChange={(event) =>
                            setDraft({
                              ...draft,
                              notes: { ...draft.notes, [item.key]: event.currentTarget.value },
                            })
                          }
                        />
                      </label>
                    )}
                  </div>
                </article>
              ))}
            </div>
          ) : (
            <p className="sop-empty">
              {findings.length
                ? '当前筛选下没有核对项。'
                : '添加材料和核对项，查看每份材料的结果。'}
            </p>
          )}
        </section>
        <aside className="sop-controls" aria-label="规则与材料">
          {draft.sources.length === 0 && draft.rules.length === 0 && (
            <button type="button" onClick={() => setDraft(sample)}>
              载入示例规范
            </button>
          )}
          <section aria-label="核对规则">
            <h2>
              <ClipboardList size={18} aria-hidden="true" /> 核对规则
            </h2>
            {draft.rules.length > 0 && (
              <ul>
                {draft.rules.map((item) => (
                  <li key={item.id}>
                    <div>
                      <strong>{item.title}</strong>
                      <p>{item.required || '人工检查'}</p>
                    </div>
                    <div className="sop-item-buttons">
                      <button
                        type="button"
                        aria-label={`编辑 ${item.title}`}
                        onClick={() => {
                          setRule(item);
                          setRuleError('');
                        }}
                      >
                        编辑
                      </button>
                      <button
                        type="button"
                        aria-label={`移除规则 ${item.title}`}
                        onClick={() => removeRule(item.id)}
                      >
                        <Trash2 size={14} aria-hidden="true" />
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
            {(rule.id || draft.rules.length < ruleLimit) && (
              <form onSubmit={saveRule}>
                <label>
                  条款名称
                  <input
                    value={rule.title}
                    maxLength={80}
                    onChange={(event) => setRule({ ...rule, title: event.currentTarget.value })}
                    required
                  />
                </label>
                <label>
                  应包含的文字
                  <input
                    value={rule.required}
                    maxLength={200}
                    onChange={(event) => setRule({ ...rule, required: event.currentTarget.value })}
                    placeholder="留空则安排人工复核"
                  />
                </label>
                {ruleError && <p role="alert">{ruleError}</p>}
                <div className="sop-item-buttons">
                  <button type="submit">
                    <Plus size={15} aria-hidden="true" /> {rule.id ? '更新核对项' : '添加核对项'}
                  </button>
                  {rule.id && (
                    <button
                      type="button"
                      onClick={() => {
                        setRule(emptyRule);
                        setRuleError('');
                      }}
                    >
                      取消编辑
                    </button>
                  )}
                </div>
              </form>
            )}
          </section>
          <section aria-label="规范材料">
            <h2>
              <FileCheck2 size={18} aria-hidden="true" /> 规范材料
            </h2>
            <ul>
              {draft.sources.map((item) => (
                <li key={item.id}>
                  <details>
                    <summary>{item.title}</summary>
                    <pre>{item.body}</pre>
                  </details>
                  <button
                    type="button"
                    aria-label={`移除材料 ${item.title}`}
                    onClick={() => removeSource(item.id)}
                  >
                    <Trash2 size={14} aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ul>
            {draft.sources.length < sourceLimit && (
              <form onSubmit={addSource}>
                <label>
                  材料标题
                  <input
                    value={source.title}
                    maxLength={80}
                    onChange={(event) => setSource({ ...source, title: event.currentTarget.value })}
                    required
                  />
                </label>
                <label>
                  材料原文
                  <textarea
                    rows={4}
                    value={source.body}
                    maxLength={bodyLimit}
                    onChange={(event) => setSource({ ...source, body: event.currentTarget.value })}
                    required
                  />
                </label>
                <p>可用「档案保管：正文」标注条款，也可在独立标题下粘贴正文。</p>
                {sourceError && <p role="alert">{sourceError}</p>}
                <button type="submit">
                  <Plus size={15} aria-hidden="true" /> 添加材料
                </button>
              </form>
            )}
          </section>
        </aside>
      </div>
    </>
  );
}
