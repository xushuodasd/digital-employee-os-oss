import {
  Check,
  ClipboardList,
  Download,
  ListChecks,
  Plus,
  RotateCcw,
  Save,
  Trash2,
} from 'lucide-react';
import { useId, useState, type FormEvent } from 'react';
import { saveBlobDownload } from '../../shell/documentPreview';
import { newId } from '../../shell/id';
import { useOfficialAppState } from '../useOfficialAppState';
import { surveyAppId } from './manifest';
import {
  choiceDistribution,
  decodeSurvey,
  formatMoment,
  MAX_INTRO,
  MAX_OPTION_LABEL,
  MAX_OPTIONS,
  MAX_QUESTION_TITLE,
  MAX_QUESTIONS,
  MAX_RESPONSES,
  MAX_TEXT_ANSWER,
  MAX_TITLE,
  newOption,
  newQuestion,
  questionTypeLabel,
  questionTypes,
  RATING_MAX,
  ratingSummary,
  reviewSurvey,
  sampleSurvey,
  surveyCsv,
  surveyFileName,
  textAnswers,
  type QuestionType,
  type Survey,
  type SurveyAnswer,
  type SurveyQuestion,
  type SurveyResponse,
} from './survey';
import './survey.css';

type SurveyState = ReturnType<typeof useOfficialAppState<Survey>>;
type View = 'design' | 'fill' | 'results';

type FillValue = {
  text?: string;
  optionId?: string;
  optionIds?: string[];
  rating?: number;
};

const views: Array<{ id: View; label: string }> = [
  { id: 'design', label: '设计问卷' },
  { id: 'fill', label: '填写测试' },
  { id: 'results', label: '答卷汇总' },
];

export default function App() {
  const state = useOfficialAppState(surveyAppId, decodeSurvey);
  return (
    <div className="survey-app">
      {state.data && state.scopeKey !== null ? (
        <SurveyDesk key={state.scopeKey} initial={state.data} state={state} />
      ) : (
        <div className="survey-gate">
          <ListChecks size={30} aria-hidden="true" />
          <h1>AI 问卷</h1>
          {state.error ? (
            <>
              <p role="alert">{state.error.message}</p>
              <button type="button" onClick={() => void state.reload()}>
                <RotateCcw size={15} aria-hidden="true" /> 重新加载
              </button>
            </>
          ) : (
            <p role="status">
              {state.status === 'unavailable' ? '当前账号无法访问问卷。' : '正在读取已保存的问卷…'}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

function SurveyDesk({ initial, state }: { initial: Survey; state: SurveyState }) {
  const [draft, setDraft] = useState<Survey>(initial);
  const [view, setView] = useState<View>('design');
  const [selectedId, setSelectedId] = useState<string | null>(initial.questions[0]?.id ?? null);
  const [addType, setAddType] = useState<QuestionType>('text');
  const [questionNotice, setQuestionNotice] = useState('');
  const [fill, setFill] = useState<Record<string, FillValue>>({});
  const [fillErrors, setFillErrors] = useState<Record<string, string>>({});
  const [fillNotice, setFillNotice] = useState('');
  const [saveIssues, setSaveIssues] = useState<string[]>([]);
  const [reloaded, setReloaded] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const titleInputId = useId();
  const introInputId = useId();
  const addTypeId = useId();

  const selectedQuestion =
    draft.questions.find((question) => question.id === selectedId) ?? draft.questions[0] ?? null;
  const selectedIndex = selectedQuestion
    ? draft.questions.findIndex((question) => question.id === selectedQuestion.id)
    : -1;
  const dirty = JSON.stringify(draft) !== JSON.stringify(state.data);
  const busy = state.status === 'saving' || state.status === 'loading';
  const conflict =
    state.status === 'conflict' || state.error?.phase === 'load' || state.error?.kind === 'decode';
  const currentSaved = !dirty && state.revision !== null;
  const canSample = draft.questions.length === 0 && draft.responses.length === 0;
  const latest = draft.responses.at(-1);

  function patchQuestion(id: string, patch: Partial<SurveyQuestion>) {
    setDraft((previous) => ({
      ...previous,
      questions: previous.questions.map((question) =>
        question.id === id ? { ...question, ...patch } : question,
      ),
    }));
    setSaveIssues([]);
    setReloaded(false);
  }

  function questionHasAnswers(questionId: string) {
    return draft.responses.some((response) => Object.hasOwn(response.answers, questionId));
  }

  function addQuestion() {
    if (draft.questions.length >= MAX_QUESTIONS) return;
    const question = newQuestion(addType);
    setDraft((previous) => ({ ...previous, questions: [...previous.questions, question] }));
    setSelectedId(question.id);
    setQuestionNotice('');
    setSaveIssues([]);
  }

  function removeQuestion(question: SurveyQuestion) {
    if (questionHasAnswers(question.id)) {
      setQuestionNotice('这道题已有答卷作答，不能删除。可在答卷汇总中清空全部答卷后再调整。');
      return;
    }
    const index = draft.questions.findIndex((item) => item.id === question.id);
    const remaining = draft.questions.filter((item) => item.id !== question.id);
    const next = remaining[Math.min(Math.max(index, 0), remaining.length - 1)];
    setDraft((previous) => ({ ...previous, questions: remaining }));
    setSelectedId(next?.id ?? null);
    setFill((previous) => {
      const nextFill = { ...previous };
      delete nextFill[question.id];
      return nextFill;
    });
    setFillErrors((previous) => {
      if (!previous[question.id]) return previous;
      const nextErrors = { ...previous };
      delete nextErrors[question.id];
      return nextErrors;
    });
    setQuestionNotice('');
    setSaveIssues([]);
  }

  function changeType(question: SurveyQuestion, type: QuestionType) {
    if (question.type === type) return;
    if (questionHasAnswers(question.id)) {
      setQuestionNotice('这道题已有答卷作答，不能更改题型。可在答卷汇总中清空全部答卷后再调整。');
      return;
    }
    const options =
      type === 'text' || type === 'rating'
        ? []
        : question.options.length >= 2
          ? question.options
          : [newOption('选项 1'), newOption('选项 2')];
    patchQuestion(question.id, { type, options });
    setQuestionNotice('');
  }

  function addOption(question: SurveyQuestion) {
    if (question.options.length >= MAX_OPTIONS) return;
    patchQuestion(question.id, {
      options: [...question.options, newOption(`选项 ${question.options.length + 1}`)],
    });
  }

  function updateOptionLabel(question: SurveyQuestion, optionId: string, label: string) {
    const savedLabel = label.trim() ? label : null;
    setDraft((previous) => ({
      ...previous,
      questions: previous.questions.map((item) =>
        item.id === question.id
          ? {
              ...item,
              options: item.options.map((option) =>
                option.id === optionId ? { ...option, label } : option,
              ),
            }
          : item,
      ),
      responses: previous.responses.map((response) => {
        const answer = response.answers[question.id];
        if (!answer || !savedLabel) return response;
        const labelValue = savedLabel;
        if (answer.kind === 'single' && answer.optionId === optionId) {
          return {
            ...response,
            answers: { ...response.answers, [question.id]: { ...answer, label: labelValue } },
          };
        }
        if (
          answer.kind === 'multiple' &&
          answer.choices.some((choice) => choice.optionId === optionId)
        ) {
          return {
            ...response,
            answers: {
              ...response.answers,
              [question.id]: {
                ...answer,
                choices: answer.choices.map((choice) =>
                  choice.optionId === optionId ? { ...choice, label: labelValue } : choice,
                ),
              },
            },
          };
        }
        return response;
      }),
    }));
    setSaveIssues([]);
    setReloaded(false);
  }

  function removeOption(question: SurveyQuestion, optionId: string) {
    if (question.options.length <= 2) {
      setQuestionNotice('单选题和多选题至少保留两个选项。');
      return;
    }
    const usedByEarlierAnswer = draft.responses.some((response) => {
      const answer = response.answers[question.id];
      if (!answer) return false;
      return answer.kind === 'single'
        ? answer.optionId === optionId
        : answer.kind === 'multiple' &&
            answer.choices.some((choice) => choice.optionId === optionId);
    });
    patchQuestion(question.id, {
      options: question.options.filter((option) => option.id !== optionId),
    });
    setQuestionNotice(
      usedByEarlierAnswer
        ? '选项已移除。已有答卷会按提交或改名后的选项名称保留，并标记为已移除。'
        : '',
    );
  }

  function loadSample() {
    if (!canSample) {
      setQuestionNotice('当前草稿已有题目或答卷，为避免覆盖未保存的内容，未载入示例问卷。');
      return;
    }
    const sample = sampleSurvey();
    setDraft(sample);
    setSelectedId(sample.questions[0]?.id ?? null);
    setQuestionNotice('');
    setSaveIssues([]);
    setFill({});
    setFillErrors({});
    setFillNotice('');
    setView('design');
  }

  /**
   * Leaves the built-in sample report behind and keeps the sample questions as
   * the starting point for a real collection. Sample replies never reach live
   * counts or exports because they are dropped in the same transition.
   */
  function startCollection() {
    if (!draft.sample) return;
    // Keep any answers already typed into the fill form: they belong to the
    // user, not to the sample report, and clearing them would lose work.
    setDraft((previous) => ({ ...previous, responses: [], sample: false }));
    setFillNotice('已清空示例答卷，现在提交的答卷会计入正式收集。');
    setQuestionNotice('');
    setConfirmClear(false);
    setSaveIssues([]);
    setView('fill');
  }

  function updateFill(questionId: string, patch: FillValue) {
    setFill((previous) => ({
      ...previous,
      [questionId]: { ...(previous[questionId] ?? {}), ...patch },
    }));
    setFillErrors((previous) => {
      if (!previous[questionId]) return previous;
      const next = { ...previous };
      delete next[questionId];
      return next;
    });
    setFillNotice('');
  }

  function clearFill() {
    setFill({});
    setFillErrors({});
    setFillNotice('填写内容已清空。');
  }

  function submitResponse(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (draft.responses.length >= MAX_RESPONSES) return;

    const errors: Record<string, string> = {};
    const answers: Record<string, SurveyAnswer> = {};

    for (const [index, question] of draft.questions.entries()) {
      const value = fill[question.id] ?? {};
      if (question.type === 'text') {
        const text = (value.text ?? '').trim();
        if (text) {
          answers[question.id] = { kind: 'text', value: text };
        } else if (question.required) {
          errors[question.id] = `第 ${index + 1} 题为必答，请输入内容。`;
        }
      } else if (question.type === 'single') {
        const option = question.options.find((item) => item.id === value.optionId);
        if (option && option.label.trim()) {
          answers[question.id] = {
            kind: 'single',
            optionId: option.id,
            label: option.label.trim(),
          };
        } else if (question.required) {
          errors[question.id] = `第 ${index + 1} 题为必答，请选择一个选项。`;
        }
      } else if (question.type === 'multiple') {
        const choices = question.options
          .filter((option) => value.optionIds?.includes(option.id) && option.label.trim())
          .map((option) => ({ optionId: option.id, label: option.label.trim() }));
        if (choices.length) {
          answers[question.id] = { kind: 'multiple', choices };
        } else if (question.required) {
          errors[question.id] = `第 ${index + 1} 题为必答，请至少选择一个选项。`;
        }
      } else {
        const rating = value.rating;
        if (rating && Number.isInteger(rating) && rating >= 1 && rating <= RATING_MAX) {
          answers[question.id] = { kind: 'rating', value: rating };
        } else if (question.required) {
          errors[question.id] = `第 ${index + 1} 题为必答，请选择评分。`;
        }
      }
    }

    setFillErrors(errors);
    if (Object.keys(errors).length) {
      setFillNotice('');
      return;
    }

    const response: SurveyResponse = {
      id: newId(),
      submittedAt: new Date().toISOString(),
      answers,
    };
    setDraft((previous) => ({ ...previous, responses: [...previous.responses, response] }));
    setFill({});
    setFillNotice(`已提交第 ${draft.responses.length + 1} 份答卷。点击「保存问卷」写入当前账号。`);
    setSaveIssues([]);
  }

  function clearResponses() {
    setDraft((previous) => ({ ...previous, responses: [] }));
    setFill({});
    setFillErrors({});
    setFillNotice('已清空全部答卷，题目和选项仍保留。');
    setConfirmClear(false);
    setSaveIssues([]);
  }

  function exportCsv() {
    if (!draft.responses.length) return;
    saveBlobDownload(
      new Blob([surveyCsv(draft)], { type: 'text/csv;charset=utf-8' }),
      surveyFileName(draft.title),
    );
  }

  async function saveSurvey() {
    const { survey, issues } = reviewSurvey(draft);
    if (issues.length) {
      setSaveIssues(issues);
      return;
    }
    let payload: Survey;
    try {
      payload = decodeSurvey(survey as unknown as Record<string, unknown>);
    } catch (error) {
      setSaveIssues([error instanceof Error ? error.message : '问卷数据未通过校验。']);
      return;
    }
    setSaveIssues([]);
    const saved = await state.save(payload);
    if (saved) setDraft(payload);
  }

  async function reloadVersion() {
    const latestVersion = await state.reload();
    if (latestVersion) {
      setReloaded(true);
      setSaveIssues([]);
    }
  }

  function adoptSaved() {
    if (!state.data) return;
    setDraft(state.data);
    setSelectedId(state.data.questions[0]?.id ?? null);
    setFill({});
    setFillErrors({});
    setFillNotice('');
    setSaveIssues([]);
    setReloaded(false);
  }

  return (
    <>
      <header className="survey-header">
        <div className="survey-brand">
          <span className="survey-brand-mark" aria-hidden="true">
            <ListChecks size={24} />
          </span>
          <div>
            <h1>AI 问卷</h1>
            <p>设计问卷、试填答卷，并在本地查看分布与导出。</p>
          </div>
        </div>
        <button
          type="button"
          className="survey-primary"
          disabled={busy || conflict || currentSaved}
          onClick={() => void saveSurvey()}
        >
          <Save size={16} aria-hidden="true" /> 保存问卷
        </button>
      </header>

      <nav className="survey-nav" aria-label="问卷工作区">
        {views.map((item) => (
          <button
            key={item.id}
            type="button"
            aria-pressed={view === item.id}
            onClick={() => {
              setView(item.id);
              if (item.id !== 'results') setConfirmClear(false);
            }}
          >
            {item.label}
            {item.id === 'results' && draft.responses.length > 0 && (
              <span className="survey-nav-count">{draft.responses.length}</span>
            )}
          </button>
        ))}
      </nav>

      <div className="survey-body">
        {draft.sample && (
          <div className="survey-sample-note" role="note">
            <p>
              示例模式：当前 {draft.responses.length} 份答卷为内置示例，仅用于演示，不计入正式收集。
            </p>
            <button type="button" onClick={startCollection}>
              清空示例答卷并开始收集
            </button>
          </div>
        )}

        <section className="survey-status" aria-label="保存状态">
          <p role="status">
            {state.status === 'saving'
              ? '正在保存…'
              : state.status === 'loading'
                ? '正在加载…'
                : dirty
                  ? '有未保存的修改'
                  : state.revision !== null && state.revision > 0
                    ? '问卷已保存'
                    : '已载入'}
          </p>
          {reloaded && !state.error && (
            <div className="survey-reloaded">
              <p role="status">已加载最新版本，当前编辑已保留。</p>
              <button type="button" onClick={adoptSaved}>
                采用已保存版本
              </button>
            </div>
          )}
          {state.error && (
            <div className="survey-alert" role="alert">
              <p>{state.error.message}</p>
              {conflict && (
                <button type="button" disabled={busy} onClick={() => void reloadVersion()}>
                  <RotateCcw size={15} aria-hidden="true" /> 重新加载版本
                </button>
              )}
            </div>
          )}
          {saveIssues.length > 0 && (
            <div className="survey-alert" role="alert">
              <p>问卷尚未保存：</p>
              <ul>
                {saveIssues.map((issue) => (
                  <li key={issue}>{issue}</li>
                ))}
              </ul>
            </div>
          )}
        </section>

        {view === 'design' && (
          <section className="survey-meta" aria-label="问卷信息">
            <label className="survey-field" htmlFor={titleInputId}>
              <span>问卷标题</span>
              <input
                id={titleInputId}
                value={draft.title}
                maxLength={MAX_TITLE}
                onChange={(event) => {
                  setDraft({ ...draft, title: event.currentTarget.value });
                  setSaveIssues([]);
                }}
                placeholder="例如：培训需求调研"
              />
            </label>
            <label className="survey-field" htmlFor={introInputId}>
              <span>问卷说明</span>
              <textarea
                id={introInputId}
                rows={2}
                value={draft.intro}
                maxLength={MAX_INTRO}
                onChange={(event) => {
                  setDraft({ ...draft, intro: event.currentTarget.value });
                  setSaveIssues([]);
                }}
                placeholder="说明用途、填写范围或注意事项（选填）"
              />
            </label>
          </section>
        )}

        {view === 'design' && (
          <div className="survey-design">
            <aside className="survey-rail" aria-label="题目列表">
              <div className="survey-rail-head">
                <h2>题目</h2>
                <span>
                  {draft.questions.length} / {MAX_QUESTIONS}
                </span>
              </div>
              {draft.questions.length ? (
                <ol>
                  {draft.questions.map((question, index) => (
                    <li key={question.id}>
                      <button
                        type="button"
                        className="survey-question-link"
                        aria-current={selectedQuestion?.id === question.id ? 'true' : undefined}
                        aria-label={`编辑第 ${index + 1} 题：${question.title.trim() || '未命名题目'}`}
                        onClick={() => {
                          setSelectedId(question.id);
                          setQuestionNotice('');
                        }}
                      >
                        <span className="survey-q-index">{index + 1}</span>
                        <span className="survey-q-copy">
                          <strong>{question.title.trim() || '未命名题目'}</strong>
                          <span>
                            {questionTypeLabel[question.type]}
                            {question.required ? ' · 必答' : ' · 选答'}
                          </span>
                        </span>
                      </button>
                    </li>
                  ))}
                </ol>
              ) : (
                <p className="survey-empty-small">还没有题目。选择题型后添加第一道题。</p>
              )}
              <div className="survey-add">
                <label htmlFor={addTypeId}>新增题型</label>
                <div className="survey-add-row">
                  <select
                    id={addTypeId}
                    value={addType}
                    disabled={draft.questions.length >= MAX_QUESTIONS}
                    onChange={(event) => setAddType(event.currentTarget.value as QuestionType)}
                  >
                    {questionTypes.map((type) => (
                      <option key={type} value={type}>
                        {questionTypeLabel[type]}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    disabled={draft.questions.length >= MAX_QUESTIONS}
                    onClick={addQuestion}
                  >
                    <Plus size={15} aria-hidden="true" /> 添加题目
                  </button>
                </div>
                {draft.questions.length >= MAX_QUESTIONS && (
                  <p className="survey-hint">一份问卷最多 {MAX_QUESTIONS} 道题。</p>
                )}
              </div>
            </aside>

            <section className="survey-question-editor" aria-label="题目设置">
              {selectedQuestion ? (
                <>
                  <div className="survey-editor-head">
                    <div>
                      <p className="survey-kicker">正在编辑第 {selectedIndex + 1} 题</p>
                      <h2>{questionTypeLabel[selectedQuestion.type]}</h2>
                    </div>
                    <button
                      type="button"
                      className="survey-danger-outline"
                      onClick={() => removeQuestion(selectedQuestion)}
                    >
                      <Trash2 size={15} aria-hidden="true" /> 删除题目
                    </button>
                  </div>

                  <div className="survey-type-row">
                    <label className="survey-field">
                      <span>题型</span>
                      <select
                        value={selectedQuestion.type}
                        onChange={(event) =>
                          changeType(selectedQuestion, event.currentTarget.value as QuestionType)
                        }
                      >
                        {questionTypes.map((type) => (
                          <option key={type} value={type}>
                            {questionTypeLabel[type]}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="survey-toggle">
                      <input
                        type="checkbox"
                        checked={selectedQuestion.required}
                        onChange={(event) =>
                          patchQuestion(selectedQuestion.id, {
                            required: event.currentTarget.checked,
                          })
                        }
                      />
                      <span>必答题</span>
                    </label>
                  </div>

                  <label className="survey-field">
                    <span>题干</span>
                    <input
                      value={selectedQuestion.title}
                      maxLength={MAX_QUESTION_TITLE}
                      placeholder="输入希望了解的问题"
                      onChange={(event) =>
                        patchQuestion(selectedQuestion.id, { title: event.currentTarget.value })
                      }
                    />
                  </label>

                  {(selectedQuestion.type === 'single' || selectedQuestion.type === 'multiple') && (
                    <fieldset className="survey-options">
                      <legend>选项</legend>
                      {selectedQuestion.options.map((option, optionIndex) => (
                        <div className="survey-option-row" key={option.id}>
                          <label>
                            <span>选项 {optionIndex + 1}</span>
                            <input
                              value={option.label}
                              maxLength={MAX_OPTION_LABEL}
                              onChange={(event) =>
                                updateOptionLabel(
                                  selectedQuestion,
                                  option.id,
                                  event.currentTarget.value,
                                )
                              }
                            />
                          </label>
                          <button
                            type="button"
                            aria-label={`删除选项 ${optionIndex + 1}`}
                            disabled={selectedQuestion.options.length <= 2}
                            onClick={() => removeOption(selectedQuestion, option.id)}
                          >
                            <Trash2 size={15} aria-hidden="true" />
                          </button>
                        </div>
                      ))}
                      <button
                        type="button"
                        disabled={selectedQuestion.options.length >= MAX_OPTIONS}
                        onClick={() => addOption(selectedQuestion)}
                      >
                        <Plus size={15} aria-hidden="true" /> 添加选项
                      </button>
                      <p className="survey-hint">
                        改名会同步到已有答卷；移除选项后，旧答卷按提交或改名后的名称保留。单选题和多选题至少保留两个选项。
                      </p>
                      {selectedQuestion.options.length >= MAX_OPTIONS && (
                        <p className="survey-hint">每题最多 {MAX_OPTIONS} 个选项。</p>
                      )}
                    </fieldset>
                  )}

                  {selectedQuestion.type === 'text' && (
                    <p className="survey-hint">填写者可以输入一段文字。</p>
                  )}
                  {selectedQuestion.type === 'rating' && (
                    <p className="survey-hint">填写者从 1 到 {RATING_MAX} 分中选择。</p>
                  )}

                  {questionNotice && (
                    <p role="status" className="survey-notice">
                      {questionNotice}
                    </p>
                  )}
                </>
              ) : (
                <div className="survey-blank">
                  <ListChecks size={30} aria-hidden="true" />
                  <h2>从一道题开始</h2>
                  <p>
                    在左侧选择题型并添加题目，或载入示例问卷查看四种题型、填写和汇总的完整流程。
                  </p>
                  {canSample && (
                    <button type="button" onClick={loadSample}>
                      载入示例问卷
                    </button>
                  )}
                  <p className="survey-hint">
                    示例问卷包含 4 道题和 3 份示例答卷，载入后会显示示例提示。
                  </p>
                </div>
              )}
            </section>
          </div>
        )}

        {view === 'fill' && (
          <section className="survey-panel">
            <header className="survey-panel-head">
              <div>
                <p className="survey-kicker">填写测试</p>
                <h2>{draft.title.trim() || '未命名问卷'}</h2>
                {draft.intro.trim() && <p className="survey-intro">{draft.intro.trim()}</p>}
              </div>
              <p className="survey-count">
                {draft.sample
                  ? `${draft.responses.length} 份示例答卷（不计入收集）`
                  : `${draft.responses.length} 份答卷在此草稿中`}
              </p>
            </header>

            {draft.questions.length ? (
              <form className="survey-fill-form" onSubmit={submitResponse} noValidate>
                {Object.keys(fillErrors).length > 0 && (
                  <div className="survey-alert" role="alert">
                    <p>答卷尚未提交，请完成必答题：</p>
                    <ul>
                      {Object.values(fillErrors).map((message) => (
                        <li key={message}>{message}</li>
                      ))}
                    </ul>
                  </div>
                )}
                {draft.questions.map((question, index) => (
                  <FillQuestion
                    key={question.id}
                    question={question}
                    index={index}
                    value={fill[question.id] ?? {}}
                    error={fillErrors[question.id]}
                    onChange={(patch) => updateFill(question.id, patch)}
                  />
                ))}
                <div className="survey-fill-actions">
                  <button
                    type="submit"
                    className="survey-primary"
                    disabled={draft.sample || draft.responses.length >= MAX_RESPONSES}
                  >
                    <Check size={16} aria-hidden="true" /> 提交答卷
                  </button>
                  <button type="button" onClick={clearFill}>
                    清空填写
                  </button>
                  <p role="status" className="survey-fill-notice">
                    {draft.sample
                      ? '示例模式不会记录新答卷，请先点击「清空示例答卷并开始收集」。'
                      : draft.responses.length >= MAX_RESPONSES
                        ? `已达到 ${MAX_RESPONSES} 份答卷上限，可在汇总中清空后继续。`
                        : fillNotice}
                  </p>
                </div>
              </form>
            ) : (
              <div className="survey-empty-results">
                <ClipboardList size={28} aria-hidden="true" />
                <h3>还没有可填写的题目</h3>
                <p>先在设计问卷中添加题目，再回来填写测试答卷。</p>
                <button type="button" onClick={() => setView('design')}>
                  去设计问卷
                </button>
              </div>
            )}
          </section>
        )}

        {view === 'results' && (
          <section className="survey-panel">
            <header className="survey-panel-head">
              <div>
                <p className="survey-kicker">{draft.sample ? '示例报告' : '答卷汇总'}</p>
                <h2>
                  {draft.sample
                    ? `共 ${draft.responses.length} 份示例答卷`
                    : `共 ${draft.responses.length} 份答卷`}
                </h2>
                <p className="survey-intro">
                  {draft.sample
                    ? '以下为内置示例答卷，仅用于演示，不计入正式收集。'
                    : latest
                      ? `最近提交：${formatMoment(latest.submittedAt)}`
                      : '提交测试答卷后，这里会显示各题计数与分布。'}
                </p>
              </div>
              <div className="survey-result-actions">
                <button
                  type="button"
                  className="survey-primary"
                  disabled={!draft.responses.length}
                  onClick={exportCsv}
                >
                  <Download size={15} aria-hidden="true" />{' '}
                  {draft.sample ? '导出示例 CSV' : '导出 CSV'}
                </button>
                <button
                  type="button"
                  className="survey-danger-outline"
                  disabled={!draft.responses.length || confirmClear}
                  onClick={() => setConfirmClear(true)}
                >
                  清空答卷
                </button>
              </div>
            </header>

            {confirmClear && (
              <div className="survey-confirm" role="alert">
                <p>确定清空全部 {draft.responses.length} 份答卷？题目和选项会保留。</p>
                <div>
                  <button type="button" className="survey-danger" onClick={clearResponses}>
                    确认清空
                  </button>
                  <button type="button" onClick={() => setConfirmClear(false)}>
                    取消
                  </button>
                </div>
              </div>
            )}

            {!draft.responses.length ? (
              <div className="survey-empty-results">
                <ClipboardList size={28} aria-hidden="true" />
                <h3>还没有答卷</h3>
                <p>
                  {canSample
                    ? '切换到「填写测试」提交一份，或载入示例问卷体验汇总与导出。'
                    : '切换到「填写测试」提交第一份答卷。'}
                </p>
                {canSample ? (
                  <button type="button" onClick={loadSample}>
                    载入示例问卷
                  </button>
                ) : (
                  <button type="button" onClick={() => setView('fill')}>
                    去填写测试
                  </button>
                )}
              </div>
            ) : (
              <>
                <p className="survey-results-note">
                  {draft.sample
                    ? '以上为示例数据；点击「清空示例答卷并开始收集」后，示例答卷会被清空，之后的答卷才会计入正式收集与导出。'
                    : '显示本地草稿中的答卷；点击「保存问卷」后写入账号。带「已移除」的选项来自修改前收到的答案。'}
                </p>
                <div className="survey-results-grid">
                  {draft.questions.map((question, index) => (
                    <ResultCard
                      key={question.id}
                      question={question}
                      index={index}
                      responses={draft.responses}
                    />
                  ))}
                </div>
              </>
            )}
          </section>
        )}
      </div>
    </>
  );
}

type FillQuestionProps = {
  question: SurveyQuestion;
  index: number;
  value: FillValue;
  error?: string;
  onChange: (patch: FillValue) => void;
};

function FillQuestion({ question, index, value, error, onChange }: FillQuestionProps) {
  const errorId = useId();
  const title = question.title.trim() || '未命名题目';
  const name = `survey-${question.id}`;

  return (
    <fieldset
      className="survey-question-field"
      aria-invalid={error ? true : undefined}
      aria-describedby={error ? errorId : undefined}
    >
      <legend>
        <span className="survey-q-number">{index + 1}</span>
        {title}
        {question.required && <span className="survey-required">（必答）</span>}
      </legend>

      {question.type === 'text' && (
        <textarea
          aria-label={`第 ${index + 1} 题作答`}
          rows={3}
          maxLength={MAX_TEXT_ANSWER}
          value={value.text ?? ''}
          placeholder="输入你的回答"
          onChange={(event) => onChange({ text: event.currentTarget.value })}
        />
      )}

      {question.type === 'single' && (
        <div className="survey-choice-list">
          {question.options.length ? (
            question.options.map((option) => (
              <label key={option.id} className="survey-choice">
                <input
                  type="radio"
                  name={name}
                  checked={value.optionId === option.id}
                  onChange={() => onChange({ optionId: option.id })}
                />
                <span>{option.label || '（未命名选项）'}</span>
              </label>
            ))
          ) : (
            <p className="survey-hint">该题尚未设置选项，请返回设计问卷补充。</p>
          )}
        </div>
      )}

      {question.type === 'multiple' && (
        <div className="survey-choice-list">
          {question.options.length ? (
            question.options.map((option) => (
              <label key={option.id} className="survey-choice">
                <input
                  type="checkbox"
                  checked={value.optionIds?.includes(option.id) ?? false}
                  onChange={(event) => {
                    const selected = new Set(value.optionIds ?? []);
                    if (event.currentTarget.checked) selected.add(option.id);
                    else selected.delete(option.id);
                    onChange({ optionIds: [...selected] });
                  }}
                />
                <span>{option.label || '（未命名选项）'}</span>
              </label>
            ))
          ) : (
            <p className="survey-hint">该题尚未设置选项，请返回设计问卷补充。</p>
          )}
        </div>
      )}

      {question.type === 'rating' && (
        <div className="survey-rating" role="group" aria-label={`第 ${index + 1} 题评分`}>
          {Array.from({ length: RATING_MAX }, (_, scoreIndex) => scoreIndex + 1).map((score) => (
            <label key={score}>
              <input
                type="radio"
                name={name}
                checked={value.rating === score}
                onChange={() => onChange({ rating: score })}
              />
              <span>{score} 分</span>
            </label>
          ))}
        </div>
      )}

      {error && (
        <p className="survey-field-error" id={errorId}>
          {error}
        </p>
      )}
    </fieldset>
  );
}

type ResultCardProps = {
  question: SurveyQuestion;
  index: number;
  responses: SurveyResponse[];
};

function ResultCard({ question, index, responses }: ResultCardProps) {
  const title = question.title.trim() || '未命名题目';
  const heading = `第 ${index + 1} 题：${title}`;
  const meta = `${questionTypeLabel[question.type]} · ${question.required ? '必答' : '选答'}`;

  if (question.type === 'text') {
    const answers = textAnswers(question, responses);
    return (
      <section className="survey-result-card" aria-label={heading}>
        <header>
          <h3>
            {index + 1}. {title}
          </h3>
          <p>
            {meta} · {answers.length} 份作答
          </p>
        </header>
        {answers.length ? (
          <ol className="survey-text-answers">
            {answers
              .slice(-12)
              .reverse()
              .map((answer) => (
                <li key={answer.index}>
                  <span>第 {answer.index} 份</span>
                  <p>{answer.text}</p>
                </li>
              ))}
          </ol>
        ) : (
          <p className="survey-empty-line">暂无作答。</p>
        )}
        {answers.length > 12 && (
          <p className="survey-note">仅显示最近 12 份，导出 CSV 包含全部文本。</p>
        )}
        {answers.length < responses.length && (
          <p className="survey-note">{responses.length - answers.length} 份未作答。</p>
        )}
      </section>
    );
  }

  if (question.type === 'rating') {
    const summary = ratingSummary(question, responses);
    return (
      <section className="survey-result-card" aria-label={heading}>
        <header>
          <h3>
            {index + 1}. {title}
          </h3>
          <p>
            {meta} · {summary.answered} 份作答
          </p>
        </header>
        <p className="survey-average">
          平均 <strong>{summary.average === null ? '—' : summary.average.toFixed(1)}</strong> 分
        </p>
        <ul className="survey-distribution">
          {summary.counts.map((row) => {
            const percent = summary.answered ? Math.round((row.count / summary.answered) * 100) : 0;
            return (
              <li key={row.value}>
                <div className="survey-dist-label">
                  <span>{row.value} 分</span>
                  <span>
                    {row.count} 份 · {percent}%
                  </span>
                </div>
                <div className="survey-track" aria-hidden="true">
                  <span style={{ width: `${percent}%` }} />
                </div>
              </li>
            );
          })}
        </ul>
        {summary.answered < responses.length && (
          <p className="survey-note">{responses.length - summary.answered} 份未作答。</p>
        )}
      </section>
    );
  }

  const summary = choiceDistribution(question, responses);
  return (
    <section className="survey-result-card" aria-label={heading}>
      <header>
        <h3>
          {index + 1}. {title}
        </h3>
        <p>
          {meta} · {summary.answered} 份作答
        </p>
      </header>
      <ul className="survey-distribution">
        {summary.rows.map((row) => {
          const percent = summary.answered ? Math.round((row.count / summary.answered) * 100) : 0;
          return (
            <li key={row.optionId}>
              <div className="survey-dist-label">
                <span>
                  {row.label || '未命名选项'}
                  {row.removed && <em className="survey-removed">已移除</em>}
                </span>
                <span>
                  {row.count} 份 · {percent}%
                </span>
              </div>
              <div className="survey-track" aria-hidden="true">
                <span style={{ width: `${percent}%` }} />
              </div>
            </li>
          );
        })}
      </ul>
      {question.type === 'multiple' && (
        <p className="survey-note">可多选，百分比按作答人数计算。</p>
      )}
      {summary.answered < responses.length && (
        <p className="survey-note">{responses.length - summary.answered} 份未作答。</p>
      )}
    </section>
  );
}
