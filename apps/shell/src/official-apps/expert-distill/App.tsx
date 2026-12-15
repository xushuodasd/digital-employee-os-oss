import { ArrowRight, FileDown, FlaskConical, Plus, RotateCcw, Save, Trash2 } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { saveBlobDownload } from '../../shell/documentPreview';
import { newId } from '../../shell/id';
import { isoDate, sourceLines } from '../text-evidence/source';
import { useOfficialAppState } from '../useOfficialAppState';
import { expertDistillId } from './manifest';
import {
  answerLimit,
  citationOf,
  decodePlaybook,
  evidenceLimit,
  followUpKinds,
  followUpLabel,
  followUpPrompt,
  nextStep,
  playbookDocument,
  playbookFileName,
  quoteOf,
  recordBodyLimit,
  recordLimit,
  recordTitleLimit,
  reviewPlaybook,
  sampleArchive,
  snippet,
  stepActionLimit,
  stepEvidenceLimit,
  stepLimit,
  stepNoteLimit,
  stepTitleLimit,
  subjectLimit,
  subjectNameLimit,
  subjectRoleLimit,
  titleLimit,
  type CapturedEvidence,
  type DecisionStep,
  type FollowUpKind,
  type InterviewRecord,
  type InterviewSubject,
  type Playbook,
} from './playbook';
import './playbook.css';

type DistillState = ReturnType<typeof useOfficialAppState<Playbook>>;
type StepPatch = Partial<
  Pick<
    DecisionStep,
    'title' | 'action' | 'prerequisites' | 'exceptions' | 'counterexample' | 'evidenceIds'
  >
>;
type Capture = {
  recordId: string;
  line: string;
  followUp: FollowUpKind;
  answer: string;
};

function today() {
  return new Date().toISOString().slice(0, 10);
}

function withoutRecords(playbook: Playbook, recordIds: Set<string>): Playbook {
  const removedEvidence = new Set(
    playbook.evidence.filter((item) => recordIds.has(item.recordId)).map((item) => item.id),
  );
  return {
    ...playbook,
    records: playbook.records.filter((item) => !recordIds.has(item.id)),
    evidence: playbook.evidence.filter((item) => !recordIds.has(item.recordId)),
    steps: playbook.steps.map((step) => {
      if (!step.evidenceIds.some((id) => removedEvidence.has(id))) return step;
      return {
        ...step,
        evidenceIds: step.evidenceIds.filter((id) => !removedEvidence.has(id)),
        reviewed: false,
      };
    }),
  };
}

export default function App() {
  const state = useOfficialAppState(expertDistillId, decodePlaybook);
  return (
    <div className="expert-distill">
      {state.data && state.scopeKey !== null ? (
        <DistillDesk key={state.scopeKey} initial={state.data} state={state} />
      ) : (
        <section className="distill-placeholder">
          <FlaskConical size={30} aria-hidden="true" />
          <h1>专家经验蒸馏器</h1>
          {state.error ? (
            <div role="alert">
              <p>{state.error.message}</p>
              <button type="button" onClick={() => void state.reload()}>
                <RotateCcw size={15} aria-hidden="true" /> 重新加载
              </button>
            </div>
          ) : (
            <p role="status">
              {state.status === 'unavailable' ? '当前账号无法访问经验手册。' : '正在读取经验手册…'}
            </p>
          )}
        </section>
      )}
    </div>
  );
}

function DistillDesk({ initial, state }: { initial: Playbook; state: DistillState }) {
  const [draft, setDraft] = useState<Playbook>(initial);
  const [subjectForm, setSubjectForm] = useState({ name: '', role: '' });
  const [recordForm, setRecordForm] = useState({
    subjectId: initial.subjects[0]?.id ?? '',
    title: '',
    date: today(),
    body: '',
  });
  const [capture, setCapture] = useState<Capture>({
    recordId: initial.records[0]?.id ?? '',
    line: '',
    followUp: 'reasoning',
    answer: '',
  });
  const [openRecord, setOpenRecord] = useState(initial.records[0]?.id ?? '');
  const [subjectError, setSubjectError] = useState('');
  const [recordError, setRecordError] = useState('');
  const [captureError, setCaptureError] = useState('');
  const [captureNotice, setCaptureNotice] = useState('');
  const [saveError, setSaveError] = useState('');
  const [exportAttempted, setExportAttempted] = useState(false);
  const [exported, setExported] = useState(false);
  const [reloaded, setReloaded] = useState(false);

  const readiness = reviewPlaybook(draft);
  const busy = state.status === 'loading' || state.status === 'saving';
  const needsReload =
    state.status === 'conflict' || state.error?.phase === 'load' || state.error?.kind === 'decode';
  const dirty = JSON.stringify(draft) !== JSON.stringify(state.data);
  const captureRecord = draft.records.find((item) => item.id === capture.recordId);
  const captureLines = captureRecord ? sourceLines(captureRecord) : [];
  const captureLine = captureLines.find((item) => String(item.line) === capture.line);

  function commit(next: Playbook) {
    setDraft(next);
    setExported(false);
  }

  function addSubject(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubjectError('');
    const name = subjectForm.name.trim();
    const role = subjectForm.role.trim();
    if (!name) {
      setSubjectError('请填写访谈对象姓名。');
      return;
    }
    if (name.length > subjectNameLimit || role.length > subjectRoleLimit) {
      setSubjectError('访谈对象姓名或岗位过长，请精简后再添加。');
      return;
    }
    if (draft.subjects.length >= subjectLimit) {
      setSubjectError(`最多记录 ${subjectLimit} 位访谈对象。`);
      return;
    }
    const subject: InterviewSubject = { id: newId(), name, role };
    commit({ ...draft, subjects: [...draft.subjects, subject] });
    setSubjectForm({ name: '', role: '' });
    setRecordForm((current) => ({
      ...current,
      subjectId: current.subjectId || subject.id,
    }));
  }

  function removeSubject(subjectId: string) {
    const recordIds = new Set(
      draft.records.filter((item) => item.subjectId === subjectId).map((item) => item.id),
    );
    const next = withoutRecords(draft, recordIds);
    commit({ ...next, subjects: next.subjects.filter((item) => item.id !== subjectId) });
    if (recordIds.has(openRecord)) {
      setOpenRecord(next.records[0]?.id ?? '');
    }
    if (recordIds.has(capture.recordId)) {
      setCapture((current) => ({ ...current, recordId: '', line: '' }));
    }
    if (recordForm.subjectId === subjectId) {
      setRecordForm((current) => ({ ...current, subjectId: '' }));
    }
  }

  function addRecord(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setRecordError('');
    if (!isoDate(recordForm.date)) {
      setRecordError('请选择有效的访谈日期。');
      return;
    }
    if (!draft.subjects.some((item) => item.id === recordForm.subjectId)) {
      setRecordError('请先添加并选择访谈对象。');
      return;
    }
    const title = recordForm.title.trim();
    if (!title) {
      setRecordError('请填写访谈记录的主题。');
      return;
    }
    if (title.length > recordTitleLimit) {
      setRecordError(`记录主题请控制在 ${recordTitleLimit} 字以内。`);
      return;
    }
    if (!recordForm.body.trim()) {
      setRecordError('请粘贴或输入访谈正文。');
      return;
    }
    if (recordForm.body.length > recordBodyLimit) {
      setRecordError(`访谈正文请控制在 ${recordBodyLimit} 字以内。`);
      return;
    }
    if (draft.records.length >= recordLimit) {
      setRecordError(`最多保留 ${recordLimit} 份访谈记录。`);
      return;
    }
    const record: InterviewRecord = {
      id: newId(),
      subjectId: recordForm.subjectId,
      title,
      date: recordForm.date,
      body: recordForm.body,
    };
    commit({ ...draft, records: [...draft.records, record] });
    setRecordForm((current) => ({ ...current, title: '', body: '' }));
    setOpenRecord(record.id);
    setCapture((current) =>
      current.recordId ? current : { ...current, recordId: record.id, line: '' },
    );
  }

  function removeRecord(recordId: string) {
    const next = withoutRecords(draft, new Set([recordId]));
    commit(next);
    setOpenRecord((current) => (current === recordId ? (next.records[0]?.id ?? '') : current));
    if (capture.recordId === recordId) {
      setCapture((current) => ({ ...current, recordId: '', line: '' }));
    }
    setCaptureError('');
  }

  function chooseRecord(recordId: string) {
    setCapture((current) => ({ ...current, recordId, line: '' }));
    setCaptureError('');
    setCaptureNotice('');
  }

  function chooseLine(recordId: string, line: number) {
    setCapture((current) => ({ ...current, recordId, line: String(line) }));
    setCaptureError('');
    setCaptureNotice('');
  }

  function addEvidence(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setCaptureError('');
    setCaptureNotice('');
    if (!captureRecord) {
      setCaptureError('请选择一份访谈记录。');
      return;
    }
    if (!captureLine) {
      setCaptureError('请选择一条原文行。');
      return;
    }
    const answer = capture.answer.trim();
    if (!answer) {
      setCaptureError('请逐字记录专家回答。');
      return;
    }
    if (answer.length > answerLimit) {
      setCaptureError(`专家回答请控制在 ${answerLimit} 字以内。`);
      return;
    }
    if (draft.evidence.length >= evidenceLimit) {
      setCaptureError(`最多保留 ${evidenceLimit} 条追问摘录。`);
      return;
    }
    if (
      draft.evidence.some(
        (item) =>
          item.recordId === captureRecord.id &&
          item.line === captureLine.line &&
          item.followUp === capture.followUp,
      )
    ) {
      setCaptureError('这条原文已经按该追问方向摘录过。');
      return;
    }
    const evidence: CapturedEvidence = {
      id: newId(),
      recordId: captureRecord.id,
      line: captureLine.line,
      followUp: capture.followUp,
      answer,
    };
    commit({ ...draft, evidence: [...draft.evidence, evidence] });
    setCapture((current) => ({ ...current, answer: '' }));
    setCaptureNotice('已加入追问摘录，可转为经验步骤。');
  }

  function editEvidence(id: string, change: Pick<CapturedEvidence, 'followUp' | 'answer'>) {
    commit({
      ...draft,
      evidence: draft.evidence.map((item) => (item.id === id ? { ...item, ...change } : item)),
      steps: draft.steps.map((step) =>
        step.evidenceIds.includes(id) ? { ...step, reviewed: false } : step,
      ),
    });
  }

  function removeEvidence(id: string) {
    commit({
      ...draft,
      evidence: draft.evidence.filter((item) => item.id !== id),
      steps: draft.steps.map((step) =>
        step.evidenceIds.includes(id)
          ? {
              ...step,
              evidenceIds: step.evidenceIds.filter((evidenceId) => evidenceId !== id),
              reviewed: false,
            }
          : step,
      ),
    });
  }

  function convertEvidence(evidence: CapturedEvidence) {
    if (draft.steps.length >= stepLimit) return;
    commit({
      ...draft,
      steps: [...draft.steps, nextStep(evidence, quoteOf(draft, evidence))],
    });
    setExportAttempted(false);
  }

  function addStep() {
    if (draft.steps.length >= stepLimit) return;
    commit({
      ...draft,
      steps: [
        ...draft.steps,
        {
          id: newId(),
          title: '',
          action: '',
          prerequisites: '',
          exceptions: '',
          counterexample: '',
          evidenceIds: [],
          reviewed: false,
        },
      ],
    });
  }

  function updateStep(id: string, patch: StepPatch) {
    commit({
      ...draft,
      steps: draft.steps.map((step) =>
        step.id === id ? { ...step, ...patch, reviewed: false } : step,
      ),
    });
  }

  function toggleEvidence(step: DecisionStep, evidenceId: string) {
    const linked = step.evidenceIds.includes(evidenceId);
    if (!linked && step.evidenceIds.length >= stepEvidenceLimit) return;
    updateStep(step.id, {
      evidenceIds: linked
        ? step.evidenceIds.filter((id) => id !== evidenceId)
        : [...step.evidenceIds, evidenceId],
    });
  }

  function setReviewed(id: string, reviewed: boolean) {
    commit({
      ...draft,
      steps: draft.steps.map((step) => (step.id === id ? { ...step, reviewed } : step)),
    });
  }

  function removeStep(id: string) {
    commit({ ...draft, steps: draft.steps.filter((step) => step.id !== id) });
  }

  function loadSample() {
    const sample = sampleArchive();
    commit({
      ...draft,
      subjects: sample.subjects,
      records: sample.records,
      evidence: [],
      steps: [],
    });
    setSubjectForm({ name: '', role: '' });
    setRecordForm((current) => ({ ...current, subjectId: sample.subjects[0]?.id ?? '' }));
    setOpenRecord(sample.records[0]?.id ?? '');
    setCapture({
      recordId: sample.records[0]?.id ?? '',
      line: '',
      followUp: 'reasoning',
      answer: '',
    });
    setSubjectError('');
    setRecordError('');
    setCaptureError('');
    setCaptureNotice('');
    setExportAttempted(false);
  }

  async function saveDraft() {
    setSaveError('');
    let normalized: Playbook;
    try {
      normalized = decodePlaybook(draft);
    } catch {
      setSaveError('当前内容无法保存：请检查字段长度、原文行和证据引用。');
      return;
    }
    if (await state.save(normalized)) {
      setDraft((current) => (current === draft ? normalized : current));
      setReloaded(false);
    }
  }

  async function reload() {
    const latest = await state.reload();
    setReloaded(latest !== null);
  }

  function adoptSaved() {
    if (!state.data) return;
    commit(state.data);
    setReloaded(false);
    setSaveError('');
    setExportAttempted(false);
  }

  function exportPlaybook() {
    setExportAttempted(true);
    setExported(false);
    if (!readiness.exportable) return;
    const markdown = playbookDocument(draft);
    if (!markdown) return;
    saveBlobDownload(
      new Blob([markdown], { type: 'text/markdown;charset=utf-8' }),
      playbookFileName(draft.title),
    );
    setExported(true);
  }

  const status = busy
    ? '正在处理…'
    : dirty
      ? '有未保存的编辑'
      : state.revision
        ? '经验手册已保存'
        : '尚未保存';

  return (
    <>
      <header className="distill-header">
        <div className="distill-heading">
          <FlaskConical size={26} aria-hidden="true" />
          <div>
            <h1>专家经验蒸馏器</h1>
            <p>把访谈中的判断、例外和边界，整理成有原文证据的经验步骤。</p>
          </div>
        </div>
        <div className="distill-actions">
          <button type="button" onClick={exportPlaybook} disabled={busy}>
            <FileDown size={15} aria-hidden="true" /> 导出经验手册
          </button>
          <button
            type="button"
            className="distill-primary"
            onClick={() => void saveDraft()}
            disabled={busy || needsReload || !dirty}
          >
            <Save size={15} aria-hidden="true" /> 保存手册
          </button>
        </div>
        <p role="status" className="distill-status">
          {status}
        </p>
      </header>

      <div className="distill-banners">
        {state.error && (
          <div role="alert" className="distill-banner">
            <p>{state.error.message}</p>
            {needsReload && (
              <button type="button" onClick={() => void reload()} disabled={busy}>
                <RotateCcw size={15} aria-hidden="true" /> 重新加载版本
              </button>
            )}
          </div>
        )}
        {reloaded && (
          <div className="distill-banner distill-banner-ok">
            <p role="status">已加载最新版本，当前编辑已保留。</p>
            <button type="button" onClick={adoptSaved} disabled={busy}>
              采用已保存版本
            </button>
          </div>
        )}
        {saveError && (
          <p role="alert" className="distill-banner">
            {saveError}
          </p>
        )}
        {exported && (
          <p role="status" className="distill-banner distill-banner-ok">
            已导出经验手册
          </p>
        )}
      </div>

      <section className="distill-meta" aria-label="手册信息">
        <label>
          手册标题
          <input
            value={draft.title}
            maxLength={titleLimit}
            placeholder="例如：售后上门判断经验"
            onChange={(event) => commit({ ...draft, title: event.currentTarget.value })}
          />
        </label>
        <p className="distill-counts">
          访谈对象 {draft.subjects.length} 位 · 访谈记录 {draft.records.length} 份 · 追问摘录{' '}
          {draft.evidence.length} 条 · 经验步骤 {draft.steps.length} 条
        </p>
      </section>

      <div className="distill-grid">
        <aside className="distill-sources" aria-label="访谈档案">
          <div className="distill-column-head">
            <h2>访谈档案</h2>
            <span>{draft.records.length} 份记录</span>
          </div>

          <section className="distill-subsection" aria-label="访谈对象">
            <h3>访谈对象</h3>
            {draft.subjects.length ? (
              <ul className="distill-subjects">
                {draft.subjects.map((subject) => {
                  const count = draft.records.filter(
                    (item) => item.subjectId === subject.id,
                  ).length;
                  return (
                    <li key={subject.id}>
                      <div>
                        <strong>{subject.name}</strong>
                        {subject.role && <span>{subject.role}</span>}
                      </div>
                      <span>{count} 份</span>
                      <button
                        type="button"
                        aria-label={`移除访谈对象 ${subject.name}`}
                        onClick={() => removeSubject(subject.id)}
                      >
                        <Trash2 size={14} aria-hidden="true" />
                      </button>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="distill-hint">先记录接受访谈的专家。</p>
            )}
            <form className="distill-subject-form" onSubmit={addSubject}>
              <label>
                访谈对象姓名
                <input
                  value={subjectForm.name}
                  maxLength={subjectNameLimit}
                  onChange={(event) =>
                    setSubjectForm({ ...subjectForm, name: event.currentTarget.value })
                  }
                />
              </label>
              <label>
                身份或岗位
                <input
                  value={subjectForm.role}
                  maxLength={subjectRoleLimit}
                  onChange={(event) =>
                    setSubjectForm({ ...subjectForm, role: event.currentTarget.value })
                  }
                />
              </label>
              <button type="submit" disabled={draft.subjects.length >= subjectLimit}>
                <Plus size={15} aria-hidden="true" /> 添加对象
              </button>
              {subjectError && <p role="alert">{subjectError}</p>}
            </form>
          </section>

          <section className="distill-subsection" aria-label="访谈记录">
            <h3>访谈记录</h3>
            {draft.records.length ? (
              <ol className="distill-records">
                {draft.records.map((record) => {
                  const subject = draft.subjects.find((item) => item.id === record.subjectId);
                  const open = openRecord === record.id;
                  return (
                    <li key={record.id}>
                      <section className="distill-record">
                        <button
                          type="button"
                          className="distill-record-toggle"
                          aria-expanded={open}
                          onClick={() => setOpenRecord(open ? '' : record.id)}
                        >
                          <span className="distill-record-title">{record.title}</span>
                          <span className="distill-record-meta">
                            {subject?.name ?? '未署名'} · {record.date}
                          </span>
                          <span className="distill-record-action">
                            {open ? '收起原文' : '查看原文'}
                          </span>
                        </button>
                        {open && (
                          <>
                            <ol className="distill-lines">
                              {sourceLines(record).map((line) => (
                                <li key={line.line} className="distill-line">
                                  <span className="distill-line-no" aria-hidden="true">
                                    {line.line}
                                  </span>
                                  <span className="distill-line-text">{line.text}</span>
                                  <button
                                    type="button"
                                    aria-label={`摘录第 ${line.line} 句`}
                                    onClick={() => chooseLine(record.id, line.line)}
                                  >
                                    摘录此句
                                  </button>
                                </li>
                              ))}
                            </ol>
                            <div className="distill-record-actions">
                              <button
                                type="button"
                                aria-label={`移除记录 ${record.title}`}
                                onClick={() => removeRecord(record.id)}
                              >
                                <Trash2 size={14} aria-hidden="true" /> 移除记录
                              </button>
                            </div>
                          </>
                        )}
                      </section>
                    </li>
                  );
                })}
              </ol>
            ) : (
              <div className="distill-empty">
                <p>还没有访谈记录。</p>
                {!draft.subjects.length && (
                  <button type="button" onClick={loadSample}>
                    载入示例访谈
                  </button>
                )}
              </div>
            )}
            <form className="distill-record-form" onSubmit={addRecord}>
              <label>
                所属对象
                <select
                  value={recordForm.subjectId}
                  onChange={(event) =>
                    setRecordForm({ ...recordForm, subjectId: event.currentTarget.value })
                  }
                >
                  <option value="">
                    {draft.subjects.length ? '选择访谈对象' : '请先添加访谈对象'}
                  </option>
                  {draft.subjects.map((subject) => (
                    <option key={subject.id} value={subject.id}>
                      {subject.name}
                      {subject.role ? `（${subject.role}）` : ''}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                记录主题
                <input
                  value={recordForm.title}
                  maxLength={recordTitleLimit}
                  onChange={(event) =>
                    setRecordForm({ ...recordForm, title: event.currentTarget.value })
                  }
                />
              </label>
              <label>
                访谈日期
                <input
                  type="date"
                  value={recordForm.date}
                  onChange={(event) =>
                    setRecordForm({ ...recordForm, date: event.currentTarget.value })
                  }
                />
              </label>
              <label>
                访谈正文
                <textarea
                  rows={5}
                  value={recordForm.body}
                  maxLength={recordBodyLimit}
                  placeholder="一行一句粘贴访谈原话，添加后原文按原样保留。"
                  onChange={(event) =>
                    setRecordForm({ ...recordForm, body: event.currentTarget.value })
                  }
                />
              </label>
              <p className="distill-hint">
                访谈原文是证据来源，添加后不可改写；如需更正请移除后重录。
              </p>
              <button type="submit" disabled={draft.records.length >= recordLimit}>
                <Plus size={15} aria-hidden="true" /> 添加记录
              </button>
              {recordError && <p role="alert">{recordError}</p>}
            </form>
          </section>
        </aside>

        <section className="distill-evidence" aria-label="追问摘录">
          <div className="distill-column-head">
            <h2>追问摘录</h2>
            <span>
              {draft.evidence.length} / {evidenceLimit} 条
            </span>
          </div>

          <form className="distill-capture" onSubmit={addEvidence}>
            <label>
              选择访谈记录
              <select
                value={capture.recordId}
                onChange={(event) => chooseRecord(event.currentTarget.value)}
                disabled={!draft.records.length}
              >
                <option value="">{draft.records.length ? '选择记录' : '请先添加访谈记录'}</option>
                {draft.records.map((record) => {
                  const subject = draft.subjects.find((item) => item.id === record.subjectId);
                  return (
                    <option key={record.id} value={record.id}>
                      {subject?.name ?? '未署名'} · {record.title}
                    </option>
                  );
                })}
              </select>
            </label>
            <label>
              选择原文行
              <select
                value={capture.line}
                onChange={(event) => {
                  const line = event.currentTarget.value;
                  setCapture((current) => ({ ...current, line }));
                  setCaptureError('');
                  setCaptureNotice('');
                }}
                disabled={!captureRecord}
              >
                <option value="">{captureRecord ? '选择原文行' : '先选择访谈记录'}</option>
                {captureLines.map((line) => (
                  <option key={line.line} value={line.line}>
                    第 {line.line} 行 · {snippet(line.text, 42)}
                  </option>
                ))}
              </select>
            </label>

            <fieldset className="distill-followups">
              <legend>追问方向</legend>
              {followUpKinds.map((item) => (
                <label key={item.id}>
                  <input
                    type="radio"
                    name="distill-followup"
                    value={item.id}
                    checked={capture.followUp === item.id}
                    onChange={() => setCapture((current) => ({ ...current, followUp: item.id }))}
                  />
                  <span>{item.label}</span>
                </label>
              ))}
            </fieldset>

            {captureLine ? (
              <div className="distill-context">
                <p className="distill-quote">「{captureLine.text}」</p>
                <p className="distill-prompt">
                  {followUpPrompt(captureLine.text, capture.followUp)}
                </p>
              </div>
            ) : (
              <p className="distill-hint">选择原文行后，这里会给出对应的追问提示。</p>
            )}

            <label>
              专家回答（逐字）
              <textarea
                rows={3}
                value={capture.answer}
                maxLength={answerLimit}
                placeholder="逐字记录，不改写、不概括。"
                onChange={(event) => {
                  const answer = event.currentTarget.value;
                  setCapture((current) => ({ ...current, answer }));
                  setCaptureError('');
                }}
              />
            </label>
            <button type="submit" className="distill-capture-submit">
              <ArrowRight size={15} aria-hidden="true" /> 加入追问摘录
            </button>
            {captureError && <p role="alert">{captureError}</p>}
            {captureNotice && <p role="status">{captureNotice}</p>}
          </form>

          {draft.evidence.length ? (
            <ol className="distill-evidence-list">
              {draft.evidence.map((evidence, index) => {
                const source = draft.records.find((item) => item.id === evidence.recordId);
                const subject = draft.subjects.find((item) => item.id === source?.subjectId);
                const quote = quoteOf(draft, evidence);
                const linkedCount = draft.steps.filter((step) =>
                  step.evidenceIds.includes(evidence.id),
                ).length;
                return (
                  <EvidenceCard
                    key={`${evidence.id}:${evidence.followUp}:${evidence.answer}`}
                    position={index + 1}
                    evidence={evidence}
                    quote={quote}
                    citation={citationOf(draft, evidence)}
                    subject={subject?.name ?? '未署名'}
                    recordTitle={source?.title ?? '访谈记录'}
                    linkedCount={linkedCount}
                    canConvert={draft.steps.length < stepLimit}
                    onEdit={(change) => editEvidence(evidence.id, change)}
                    onRemove={() => removeEvidence(evidence.id)}
                    onConvert={() => convertEvidence(evidence)}
                  />
                );
              })}
            </ol>
          ) : (
            <p className="distill-empty">
              还没有摘录。选择一条原文行，按判断依据、例外情形或边界条件追问，并逐字记录回答。
            </p>
          )}
        </section>

        <section className="distill-steps" aria-label="经验步骤">
          <div className="distill-column-head">
            <h2>经验步骤</h2>
            <span>
              {draft.steps.length} / {stepLimit} 条
            </span>
          </div>
          <p className="distill-hint">
            每条步骤需关联至少一条逐字摘录并标记复核，才能导出为有证据的手册。
          </p>
          {exportAttempted && readiness.issues.length > 0 && (
            <div className="distill-export-issues" role="alert">
              <p>暂时无法导出，请先处理：</p>
              <ul>
                {readiness.issues.map((issue, index) => (
                  <li key={`${issue.stepId ?? 'general'}-${index}`}>{issue.message}</li>
                ))}
              </ul>
            </div>
          )}
          {draft.steps.length ? (
            <div className="distill-step-list">
              {draft.steps.map((step, index) => (
                <StepCard
                  key={step.id}
                  position={index + 1}
                  step={step}
                  playbook={draft}
                  onChange={(patch) => updateStep(step.id, patch)}
                  onToggleEvidence={(evidenceId) => toggleEvidence(step, evidenceId)}
                  onReviewed={(reviewed) => setReviewed(step.id, reviewed)}
                  onRemove={() => removeStep(step.id)}
                />
              ))}
            </div>
          ) : (
            <p className="distill-empty">
              还没有经验步骤。先在中间摘录一条追问回答，再转为可编辑的步骤。
            </p>
          )}
          <button
            type="button"
            className="distill-add-step"
            onClick={addStep}
            disabled={draft.steps.length >= stepLimit}
          >
            <Plus size={15} aria-hidden="true" /> 添加经验步骤
          </button>
        </section>
      </div>
    </>
  );
}

function EvidenceCard({
  position,
  evidence,
  quote,
  citation,
  subject,
  recordTitle,
  linkedCount,
  canConvert,
  onEdit,
  onRemove,
  onConvert,
}: {
  position: number;
  evidence: CapturedEvidence;
  quote: string;
  citation: string;
  subject: string;
  recordTitle: string;
  linkedCount: number;
  canConvert: boolean;
  onEdit: (change: Pick<CapturedEvidence, 'followUp' | 'answer'>) => void;
  onRemove: () => void;
  onConvert: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [kind, setKind] = useState<FollowUpKind>(evidence.followUp);
  const [answer, setAnswer] = useState(evidence.answer);
  const [error, setError] = useState('');

  function submitEdit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = answer.trim();
    if (!value) {
      setError('请保留专家原话。');
      return;
    }
    if (value.length > answerLimit) {
      setError(`专家回答请控制在 ${answerLimit} 字以内。`);
      return;
    }
    onEdit({ followUp: kind, answer: value });
    setEditing(false);
    setError('');
  }

  function cancelEdit() {
    setKind(evidence.followUp);
    setAnswer(evidence.answer);
    setError('');
    setEditing(false);
  }

  return (
    <li className="distill-evidence-card">
      <header>
        <p className="distill-citation">
          {subject} · {recordTitle} · 第 {evidence.line} 行
        </p>
        <span className="distill-kicker">{followUpLabel(evidence.followUp)}</span>
      </header>
      <blockquote>{quote}</blockquote>
      {editing ? (
        <form className="distill-evidence-edit" onSubmit={submitEdit}>
          <label>
            追问方向
            <select
              value={kind}
              onChange={(event) => setKind(event.currentTarget.value as FollowUpKind)}
            >
              {followUpKinds.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.label}
                </option>
              ))}
            </select>
          </label>
          <label>
            专家回答（逐字）
            <textarea
              rows={3}
              value={answer}
              maxLength={answerLimit}
              onChange={(event) => setAnswer(event.currentTarget.value)}
            />
          </label>
          {error && <p role="alert">{error}</p>}
          <div className="distill-inline-actions">
            <button type="submit">应用修订</button>
            <button type="button" onClick={cancelEdit}>
              取消
            </button>
          </div>
        </form>
      ) : (
        <p className="distill-answer">{evidence.answer}</p>
      )}
      <p className="distill-prompt distill-prompt-small">
        追问提示：{followUpPrompt(quote, evidence.followUp)}
      </p>
      <div className="distill-inline-actions">
        <button type="button" onClick={onConvert} disabled={!canConvert}>
          <ArrowRight size={14} aria-hidden="true" /> 转为经验步骤
        </button>
        <button type="button" onClick={() => setEditing(true)} disabled={editing}>
          修订摘录
        </button>
        <button type="button" aria-label={`移除摘录 ${position}`} onClick={onRemove}>
          <Trash2 size={14} aria-hidden="true" /> 移除
        </button>
      </div>
      <p className="distill-linked">
        {linkedCount
          ? `已关联 ${linkedCount} 条经验步骤；修订或移除会解除其复核标记。`
          : '尚未关联经验步骤。'}
        <span className="distill-citation"> {citation}</span>
      </p>
    </li>
  );
}

function StepCard({
  position,
  step,
  playbook,
  onChange,
  onToggleEvidence,
  onReviewed,
  onRemove,
}: {
  position: number;
  step: DecisionStep;
  playbook: Playbook;
  onChange: (patch: StepPatch) => void;
  onToggleEvidence: (evidenceId: string) => void;
  onReviewed: (reviewed: boolean) => void;
  onRemove: () => void;
}) {
  return (
    <article className="distill-step">
      <header>
        <h3>经验步骤 {position}</h3>
        <p className={step.reviewed ? 'distill-review-state is-reviewed' : 'distill-review-state'}>
          {step.reviewed ? '已复核' : '待复核'}
        </p>
      </header>
      <label>
        判断事项
        <input
          aria-label={`判断事项 ${position}`}
          value={step.title}
          maxLength={stepTitleLimit}
          placeholder="这条经验判断的是什么情况？"
          onChange={(event) => onChange({ title: event.currentTarget.value })}
        />
      </label>
      <label>
        做法
        <textarea
          aria-label={`做法 ${position}`}
          rows={2}
          value={step.action}
          maxLength={stepActionLimit}
          placeholder="专家会怎么做？"
          onChange={(event) => onChange({ action: event.currentTarget.value })}
        />
      </label>
      <div className="distill-step-notes">
        <label>
          前提条件
          <textarea
            aria-label={`前提条件 ${position}`}
            rows={2}
            value={step.prerequisites}
            maxLength={stepNoteLimit}
            placeholder="什么条件下才成立？"
            onChange={(event) => onChange({ prerequisites: event.currentTarget.value })}
          />
        </label>
        <label>
          例外情形
          <textarea
            aria-label={`例外情形 ${position}`}
            rows={2}
            value={step.exceptions}
            maxLength={stepNoteLimit}
            placeholder="什么情况下不适用？"
            onChange={(event) => onChange({ exceptions: event.currentTarget.value })}
          />
        </label>
        <label>
          反例
          <textarea
            aria-label={`反例 ${position}`}
            rows={2}
            value={step.counterexample}
            maxLength={stepNoteLimit}
            placeholder="哪种相似做法是错的？"
            onChange={(event) => onChange({ counterexample: event.currentTarget.value })}
          />
        </label>
      </div>
      <fieldset className="distill-links">
        <legend>证据引用</legend>
        {playbook.evidence.length ? (
          playbook.evidence.map((evidence, index) => {
            const checked = step.evidenceIds.includes(evidence.id);
            const disabled = !checked && step.evidenceIds.length >= stepEvidenceLimit;
            return (
              <label key={evidence.id}>
                <input
                  type="checkbox"
                  checked={checked}
                  disabled={disabled}
                  aria-label={`经验步骤 ${position} 选择证据 ${index + 1}`}
                  onChange={() => onToggleEvidence(evidence.id)}
                />
                <span>
                  {citationOf(playbook, evidence)} {snippet(quoteOf(playbook, evidence), 36)}
                </span>
              </label>
            );
          })
        ) : (
          <p>尚无摘录。先在追问区选择原文并记录专家回答。</p>
        )}
        {!step.evidenceIds.length && <p className="distill-missing">未关联证据，导出会被阻止。</p>}
      </fieldset>
      <div className="distill-inline-actions">
        <button type="button" onClick={() => onReviewed(!step.reviewed)}>
          {step.reviewed ? '撤销复核' : '标记已复核'}
        </button>
        <button type="button" onClick={onRemove}>
          <Trash2 size={14} aria-hidden="true" /> 删除步骤
        </button>
      </div>
    </article>
  );
}
