import { useState, type FormEvent } from 'react';
import { Archive, Check, ClipboardCheck, FileClock, Plus, Trash2 } from 'lucide-react';
import { saveBlobDownload } from '../../shell/documentPreview';
import { newId } from '../../shell/id';
import { useOfficialAppState } from '../useOfficialAppState';
import { bodyLimit, isoDate, sourceLimit, sourceLines } from '../text-evidence/source';
import {
  citation,
  confirmedDecision,
  decisionLimit,
  decodeHandoff,
  handoffArchive,
  reviewSources,
} from './handoff';
import type { Handoff, SourceMark, Version } from './handoff';
import { handoffId } from './manifest';
import './handoff.css';

type HandoffState = ReturnType<typeof useOfficialAppState<Handoff>>;
const emptySource = { title: '', date: '', body: '' };
const sample: Version[] = [
  {
    id: 'sample-initial',
    title: '演示 · 初审纪要',
    date: '2026-11-20',
    body: '客服知识台一期验收\n决定：开放范围｜首周开放给全部坐席\n待办：整理常见问答｜林晓｜2026-12-07',
  },
  {
    id: 'sample-approved',
    title: '演示 · 验收纪要',
    date: '2026-12-04',
    body: '已完成权限复核\n决定：开放范围｜首周仅向两个试点班组开放\n待办：整理常见问答｜周青｜2026-12-08\n待办：补查坐席权限｜林晓｜2026-12-09',
  },
];

export default function App() {
  const state = useOfficialAppState(handoffId, decodeHandoff);
  return (
    <div className="handoff">
      {state.data && state.scopeKey !== null ? (
        <HandoffDesk key={state.scopeKey} initial={state.data} state={state} />
      ) : (
        <section className="handoff-placeholder">
          <h1>工作交接助手</h1>
          {state.error ? (
            <>
              <p role="alert">{state.error.message}</p>
              <button type="button" onClick={() => void state.reload()}>
                重新加载
              </button>
            </>
          ) : (
            <p role="status">
              {state.status === 'unavailable' ? '当前账号无法访问交接草稿。' : '正在读取交接草稿…'}
            </p>
          )}
        </section>
      )}
    </div>
  );
}

function HandoffDesk({ initial, state }: { initial: Handoff; state: HandoffState }) {
  const [draft, setDraft] = useState(initial);
  const [source, setSource] = useState(emptySource);
  const [sourceError, setSourceError] = useState('');
  const [saveError, setSaveError] = useState('');
  const [marking, setMarking] = useState<string>();
  const [archived, setArchived] = useState(false);
  const { decisions, actions } = reviewSources(draft.sources, draft.marked);
  const archive = handoffArchive(draft);
  const busy = state.status === 'loading' || state.status === 'saving';
  const conflict = state.status === 'conflict';
  const dirty = JSON.stringify(draft) !== JSON.stringify(state.data);
  const confirmed = decisions.filter(({ current }) => confirmedDecision(draft, current)).length;

  function addVersion(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSourceError('');
    if (draft.sources.length >= sourceLimit) return;
    const title = source.title.trim();
    if (!title || !source.body.trim() || !isoDate(source.date)) {
      setSourceError('请输入标题、完整的版本日期和记录正文。');
      return;
    }
    const next = [...draft.sources, { ...source, id: newId(), title }];
    const review = reviewSources(next, draft.marked);
    if (review.decisions.length > 100 || review.actions.length > 100) {
      setSourceError('最多跟踪 100 项决定和 100 项待办，请拆分项目记录。');
      return;
    }
    setDraft({ ...draft, sources: next });
    setSource(emptySource);
  }

  function removeVersion(id: string) {
    setDraft({
      ...draft,
      sources: draft.sources.filter((item) => item.id !== id),
      marked: Object.fromEntries(
        Object.entries(draft.marked ?? {}).filter(([anchor]) => !anchor.startsWith(`${id}:`)),
      ),
      confirmed: Object.fromEntries(
        Object.entries(draft.confirmed).filter(([, value]) => !value.anchor.startsWith(`${id}:`)),
      ),
      actionEdits: Object.fromEntries(
        Object.entries(draft.actionEdits).filter(([anchor]) => !anchor.startsWith(`${id}:`)),
      ),
    });
    if (marking === id) setMarking(undefined);
  }

  function saveMark(anchor: string, mark: SourceMark) {
    const marked = { ...draft.marked, [anchor]: mark };
    const next = reviewSources(draft.sources, marked);
    if (
      Object.keys(marked).length > 200 ||
      next.decisions.length > 100 ||
      next.actions.length > 100
    ) {
      return false;
    }
    setDraft({
      ...draft,
      marked,
      confirmed: Object.fromEntries(
        Object.entries(draft.confirmed).filter(([, value]) => value.anchor !== anchor),
      ),
      actionEdits: Object.fromEntries(
        Object.entries(draft.actionEdits).filter(([key]) => key !== anchor),
      ),
    });
    return true;
  }

  async function reload() {
    const latest = await state.reload();
    if (latest) {
      setSaveError('');
      setDraft(latest);
    }
  }

  async function saveDraft() {
    setSaveError('');
    if (Object.values(draft.confirmed).some(({ value }) => value.length > decisionLimit)) {
      setSaveError(`请将拟交接决定精简到 ${decisionLimit} 字以内，再保存草稿。`);
      return;
    }
    let normalized: Handoff;
    try {
      normalized = decodeHandoff(draft);
    } catch {
      setSaveError('请检查决定结论和待办期限后再保存。');
      return;
    }
    if (await state.save(normalized)) {
      setDraft((current) => (current === draft ? normalized : current));
    }
  }

  function exportArchive() {
    if (!archive) return;
    const title = (draft.title.trim() || '工作交接').replace(/[^\p{L}\p{N}_-]+/gu, '-');
    saveBlobDownload(
      new Blob([archive], { type: 'text/plain;charset=utf-8' }),
      `${title}-交接包.txt`,
    );
    setArchived(true);
  }

  return (
    <>
      <header className="handoff-header">
        <div>
          <h1>工作交接助手</h1>
          <p>核对项目记录，把确认的决定与下一步交给接手人。</p>
        </div>
        <div className="handoff-buttons">
          <button
            type="button"
            onClick={() => void saveDraft()}
            disabled={busy || conflict || !dirty}
          >
            保存草稿
          </button>
          <button
            type="button"
            className="handoff-primary"
            disabled={!archive}
            onClick={exportArchive}
          >
            <Archive size={16} aria-hidden="true" /> 导出交接包
          </button>
        </div>
      </header>
      <div className="handoff-meta">
        <label>
          交接项目
          <input
            value={draft.title}
            maxLength={100}
            onChange={(event) => setDraft({ ...draft, title: event.currentTarget.value })}
          />
        </label>
        <label>
          接手人
          <input
            value={draft.recipient}
            maxLength={80}
            onChange={(event) => setDraft({ ...draft, recipient: event.currentTarget.value })}
          />
        </label>
        <div className="handoff-save">
          <p role="status">
            {busy ? '正在处理…' : dirty ? '有未保存的修改' : state.revision ? '交接草稿已保存' : ''}
          </p>
          {archived && <p role="status">已导出交接包</p>}
          {saveError && <p role="alert">{saveError}</p>}
          {state.error && (
            <div role="alert">
              {state.error.message}
              {(conflict || state.error.phase === 'load') && (
                <button type="button" disabled={busy} onClick={() => void reload()}>
                  采用已保存的草稿
                </button>
              )}
            </div>
          )}
        </div>
      </div>
      <div className="handoff-desk">
        <aside className="handoff-sources" aria-label="版本材料">
          <h2>
            <FileClock size={18} aria-hidden="true" /> 材料版本
          </h2>
          {draft.sources.length ? (
            <ol>
              {[...draft.sources]
                .sort((left, right) => right.date.localeCompare(left.date))
                .map((item) => (
                  <li key={item.id}>
                    <details>
                      <summary>
                        <time dateTime={item.date}>{item.date}</time> {item.title}
                      </summary>
                      <pre>{item.body}</pre>
                      <button
                        type="button"
                        onClick={() => setMarking(marking === item.id ? undefined : item.id)}
                      >
                        {marking === item.id ? '收起原文标注' : '从原文标注'}
                      </button>
                      {marking === item.id && (
                        <SourceMarker
                          key={item.id}
                          source={item}
                          marked={draft.marked}
                          saveMark={saveMark}
                        />
                      )}
                      <button
                        type="button"
                        aria-label={`移除 ${item.title}`}
                        onClick={() => removeVersion(item.id)}
                      >
                        <Trash2 size={14} aria-hidden="true" /> 移除
                      </button>
                    </details>
                  </li>
                ))}
            </ol>
          ) : (
            <button type="button" onClick={() => setDraft({ ...draft, sources: sample })}>
              使用示例记录
            </button>
          )}
          {draft.sources.length < sourceLimit ? (
            <form onSubmit={addVersion}>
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
                版本日期
                <input
                  type="date"
                  value={source.date}
                  onChange={(event) => setSource({ ...source, date: event.currentTarget.value })}
                  required
                />
              </label>
              <label>
                记录正文
                <textarea
                  value={source.body}
                  rows={5}
                  maxLength={bodyLimit}
                  onChange={(event) => setSource({ ...source, body: event.currentTarget.value })}
                  required
                  aria-describedby="handoff-format"
                />
              </label>
              <p id="handoff-format">
                可粘贴普通纪要并直接标注原文。结构化记录也支持「决定：事项｜结论」及「待办：事项｜负责人｜日期」。
              </p>
              {sourceError && <p role="alert">{sourceError}</p>}
              <button type="submit">
                <Plus size={16} aria-hidden="true" /> 添加版本
              </button>
            </form>
          ) : (
            <p>这份草稿已包含 {sourceLimit} 版材料。</p>
          )}
        </aside>
        <main>
          <section aria-label="决定复核" className="handoff-reviews">
            <h2>
              <ClipboardCheck size={18} aria-hidden="true" /> 决定复核{' '}
              {decisions.length > 0 && (
                <small>
                  {confirmed}/{decisions.length} 已确认
                </small>
              )}
            </h2>
            {decisions.length === 0 && (
              <p>添加标记为「决定」的记录，查看按版本整理的结论和原文。</p>
            )}
            {decisions.map(({ topic, current, superseded, sameDayChange }) => {
              const local = Object.hasOwn(draft.confirmed, topic) ? draft.confirmed[topic] : null;
              const sourceNeedsSummary = current.value.length > decisionLimit;
              const value =
                local?.anchor === current.anchor
                  ? local.value
                  : sourceNeedsSummary
                    ? ''
                    : current.value;
              const tooLong = value.length > decisionLimit;
              const reviewed = confirmedDecision(draft, current);
              return (
                <article key={topic}>
                  <h3>
                    {topic}{' '}
                    {reviewed && (
                      <small>
                        <Check size={14} aria-hidden="true" /> 已确认
                      </small>
                    )}
                  </h3>
                  {sameDayChange && <p>同一天有不同结论，请打开原文核对后确认。</p>}
                  {(sourceNeedsSummary || tooLong) && (
                    <p>
                      请展开原文核对，填写不超过 {decisionLimit} 字的交接结论。原文会随交接包保留。
                    </p>
                  )}
                  <label>
                    拟交接决定
                    <textarea
                      rows={2}
                      aria-invalid={tooLong || undefined}
                      value={value}
                      onChange={(event) => {
                        setSaveError('');
                        setDraft({
                          ...draft,
                          confirmed: {
                            ...draft.confirmed,
                            [topic]: {
                              anchor: current.anchor,
                              value: event.currentTarget.value,
                              approved: false,
                            },
                          },
                        });
                      }}
                    />
                  </label>
                  <details className="handoff-evidence">
                    <summary>
                      {citation(current)} 与原文{Boolean(superseded.length) && '、旧版'}
                    </summary>
                    <blockquote>{current.text}</blockquote>
                    {superseded.map((prior) => (
                      <p key={prior.anchor}>
                        旧版 {citation(prior)}
                        <br />
                        {prior.text}
                      </p>
                    ))}
                  </details>
                  <button
                    type="button"
                    disabled={tooLong || !value.trim() || Boolean(reviewed)}
                    onClick={() =>
                      setDraft({
                        ...draft,
                        confirmed: {
                          ...draft.confirmed,
                          [topic]: { anchor: current.anchor, value: value.trim(), approved: true },
                        },
                      })
                    }
                  >
                    确认当前决定
                  </button>
                </article>
              );
            })}
          </section>
          <section aria-label="交接待办" className="handoff-actions">
            <h2>交接待办</h2>
            {actions.length === 0 && <p>材料中的「待办」会列在这里，便于补齐负责人和期限。</p>}
            {actions.map((action) => {
              const { owner, deadline } = draft.actionEdits[action.anchor] ?? action;
              return (
                <article key={action.anchor}>
                  <h3>{action.topic}</h3>
                  <details className="handoff-evidence">
                    <summary>{citation(action)}</summary>
                    <blockquote>{action.text}</blockquote>
                  </details>
                  <div className="handoff-action-fields">
                    <label>
                      负责人
                      <input
                        value={owner}
                        maxLength={80}
                        onChange={(event) =>
                          setDraft({
                            ...draft,
                            actionEdits: {
                              ...draft.actionEdits,
                              [action.anchor]: { owner: event.currentTarget.value, deadline },
                            },
                          })
                        }
                      />
                    </label>
                    <label>
                      期限
                      <input
                        type="date"
                        value={deadline}
                        onChange={(event) =>
                          setDraft({
                            ...draft,
                            actionEdits: {
                              ...draft.actionEdits,
                              [action.anchor]: { owner, deadline: event.currentTarget.value },
                            },
                          })
                        }
                      />
                    </label>
                  </div>
                </article>
              );
            })}
          </section>
          {!archive && (
            <p className="handoff-hint">填写接手人，添加至少两版材料并确认全部决定后即可导出。</p>
          )}
        </main>
      </div>
    </>
  );
}

function SourceMarker({
  source,
  marked,
  saveMark,
}: {
  source: Version;
  marked: Handoff['marked'];
  saveMark: (anchor: string, value: SourceMark) => boolean;
}) {
  const lines = sourceLines(source);
  const [anchor, setAnchor] = useState('');
  const [kind, setKind] = useState<SourceMark['kind']>('decision');
  const [topic, setTopic] = useState('');
  const [owner, setOwner] = useState('');
  const [deadline, setDeadline] = useState('');
  const [notice, setNotice] = useState('');

  function chooseLine(next: string) {
    setAnchor(next);
    const current = marked?.[next];
    setTopic(current?.topic ?? '');
    setKind(current?.kind ?? 'decision');
    setOwner(current?.kind === 'action' ? current.owner : '');
    setDeadline(current?.kind === 'action' ? current.deadline : '');
    setNotice('');
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!anchor || !topic.trim()) return;
    const entry: SourceMark =
      kind === 'action'
        ? { kind, topic: topic.trim(), owner: owner.trim(), deadline }
        : { kind, topic: topic.trim() };
    setNotice(saveMark(anchor, entry) ? '原文标注已加入复核' : '条目已达上限，请拆分交接记录。');
  }
  return (
    <form aria-label={`标注 ${source.title}`} className="handoff-marker" onSubmit={submit}>
      <label>
        原文行
        <select value={anchor} onChange={(event) => chooseLine(event.currentTarget.value)} required>
          <option value="">选择原文行</option>
          {lines.map((item) => (
            <option key={item.anchor} value={item.anchor}>
              第 {item.line} 行 · {item.text.slice(0, 70)}
            </option>
          ))}
        </select>
      </label>
      <label>
        条目类型
        <select
          value={kind}
          onChange={(event) =>
            setKind(event.currentTarget.value === 'action' ? 'action' : 'decision')
          }
        >
          <option value="decision">决定</option>
          <option value="action">待办</option>
        </select>
      </label>
      <label>
        事项名称
        <input
          value={topic}
          maxLength={100}
          onChange={(event) => setTopic(event.currentTarget.value)}
          required
        />
      </label>
      {kind === 'action' && (
        <>
          <label>
            负责人
            <input
              value={owner}
              maxLength={80}
              onChange={(event) => setOwner(event.currentTarget.value)}
            />
          </label>
          <label>
            期限
            <input
              type="date"
              value={deadline}
              onChange={(event) => setDeadline(event.currentTarget.value)}
            />
          </label>
        </>
      )}
      <p>同一事项在各版本使用相同名称，复核时可对照各自的原文。</p>
      <button type="submit">加入复核</button>
      {notice && <p role="status">{notice}</p>}
    </form>
  );
}
