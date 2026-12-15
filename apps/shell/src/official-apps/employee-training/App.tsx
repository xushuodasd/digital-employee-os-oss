import { useId, useState, type ChangeEvent } from 'react';
import {
  AlertTriangle,
  Check,
  Download,
  FileText,
  GraduationCap,
  History,
  Play,
  Plus,
  RotateCcw,
  Save,
  Trash2,
  Upload,
} from 'lucide-react';
import { saveBlobDownload } from '../../shell/documentPreview';
import { useOfficialAppState } from '../useOfficialAppState';
import { employeeTrainingAppId } from './manifest';
import {
  adoptTrace,
  builtInTraces,
  createReport,
  decodeTraining,
  diffLines,
  formatArguments,
  MAX_FINAL,
  MAX_HISTORY,
  MAX_INPUT,
  MAX_NAME,
  MAX_OUTPUT,
  MAX_QUERY,
  MAX_PATH,
  MAX_SCENARIOS,
  MAX_STEPS,
  MAX_TRACE_JSON,
  newScenario,
  newStep,
  parseTrace,
  replay,
  reviewFileName,
  reviewMarkdown,
  reviewScenario,
  reviewTraining,
  sampleScenario,
  statusLabels,
  toolLabels,
  traceJson,
  type ExpectedStep,
  type ReplayResult,
  type RunReport,
  type Scenario,
  type StepResult,
  type ToolName,
  type ToolStatus,
  type Trace,
  type TrainingState,
} from './training';
import './employee-training.css';

type TrainingStateHook = ReturnType<typeof useOfficialAppState<TrainingState>>;

type RunView = {
  scenario: Scenario;
  trace: Trace;
  result: ReplayResult;
  report: RunReport;
};

type ImportNotice = { kind: 'error' | 'ok'; text: string };

export default function App() {
  const state = useOfficialAppState(employeeTrainingAppId, decodeTraining);
  return (
    <div className="training-app">
      {state.data && state.scopeKey !== null ? (
        <TrainingDesk key={state.scopeKey} initial={state.data} state={state} />
      ) : (
        <TrainingGate state={state} />
      )}
    </div>
  );
}

function TrainingGate({ state }: { state: TrainingStateHook }) {
  return (
    <section className="training-gate" aria-label="数字员工训练场">
      <span className="training-gate-mark">
        <GraduationCap size={30} aria-hidden="true" />
      </span>
      <h1>数字员工训练场</h1>
      {state.error ? (
        <>
          <p role="alert">{state.error.message}</p>
          <button type="button" onClick={() => void state.reload()}>
            <RotateCcw size={15} aria-hidden="true" /> 重新加载
          </button>
        </>
      ) : (
        <p role="status">
          {state.status === 'unavailable' ? '当前账号无法访问训练场数据。' : '正在加载训练场…'}
        </p>
      )}
      <p className="training-gate-note">
        使用本地合成夹具校准数字员工的工具调用与输出，不连接外部模型。
      </p>
    </section>
  );
}

function TrainingDesk({ initial, state }: { initial: TrainingState; state: TrainingStateHook }) {
  const [draft, setDraft] = useState<TrainingState>(initial);
  const [selectedId, setSelectedId] = useState<string | null>(initial.scenarios[0]?.id ?? null);
  const [traceChoice, setTraceChoice] = useState('builtin:0');
  const [imported, setImported] = useState<Trace | null>(null);
  const [importText, setImportText] = useState('');
  const [importNotice, setImportNotice] = useState<ImportNotice | null>(null);
  const [runView, setRunView] = useState<RunView | null>(null);
  const [attempted, setAttempted] = useState(false);
  const [reloaded, setReloaded] = useState(false);
  const [savedSnapshot, setSavedSnapshot] = useState<TrainingState | null>(null);
  const [saveIssue, setSaveIssue] = useState('');
  const [adoptNotice, setAdoptNotice] = useState('');
  const validationId = useId();

  const review = reviewTraining(draft);
  const showValidation = attempted && !review.valid;
  const selected =
    draft.scenarios.find((scenario) => scenario.id === selectedId) ?? draft.scenarios[0] ?? null;
  const trace = traceForChoice(traceChoice, imported);
  const busy = state.status === 'loading' || state.status === 'saving';
  const needsReload =
    state.status === 'conflict' || state.error?.phase === 'load' || state.error?.kind === 'decode';
  const dirty = JSON.stringify(draft) !== JSON.stringify(state.data);
  const currentRun = runView && selected && runView.scenario.id === selected.id ? runView : null;
  const stale =
    currentRun && selected
      ? JSON.stringify(currentRun.scenario) !== JSON.stringify(selected) ||
        currentRun.trace !== trace
      : false;
  const saveLabel =
    state.status === 'saving'
      ? '正在保存…'
      : state.status === 'loading'
        ? '正在加载…'
        : dirty
          ? '有未保存的编辑'
          : state.revision
            ? '已保存'
            : '训练场为空';

  function updateScenario(patch: Partial<Pick<Scenario, 'name' | 'input' | 'expectedOutput'>>) {
    if (!selected) return;
    const scenarioId = selected.id;
    setDraft((previous) => ({
      ...previous,
      scenarios: previous.scenarios.map((scenario) =>
        scenario.id === scenarioId ? { ...scenario, ...patch } : scenario,
      ),
    }));
  }

  function updateStep(stepId: string, patch: Partial<ExpectedStep>) {
    if (!selected) return;
    const scenarioId = selected.id;
    setDraft((previous) => ({
      ...previous,
      scenarios: previous.scenarios.map((scenario) =>
        scenario.id === scenarioId
          ? {
              ...scenario,
              steps: scenario.steps.map((step) =>
                step.id === stepId ? { ...step, ...patch } : step,
              ),
            }
          : scenario,
      ),
    }));
  }

  function addScenario() {
    if (draft.scenarios.length >= MAX_SCENARIOS) return;
    const scenario = newScenario(draft.scenarios.length + 1);
    setDraft((previous) => ({ ...previous, scenarios: [...previous.scenarios, scenario] }));
    setSelectedId(scenario.id);
    setAttempted(false);
    setAdoptNotice('');
  }

  function loadSample() {
    const scenario = sampleScenario();
    setDraft((previous) => ({
      ...previous,
      scenarios: [...previous.scenarios, scenario].slice(0, MAX_SCENARIOS),
    }));
    setSelectedId(scenario.id);
    setAttempted(false);
    setAdoptNotice('');
  }

  function deleteScenario(id: string) {
    const index = draft.scenarios.findIndex((scenario) => scenario.id === id);
    const remaining = draft.scenarios.filter((scenario) => scenario.id !== id);
    setDraft((previous) => ({
      ...previous,
      scenarios: previous.scenarios.filter((scenario) => scenario.id !== id),
    }));
    if (selected?.id === id) {
      const next = remaining[Math.min(index, remaining.length - 1)] ?? remaining[0] ?? null;
      setSelectedId(next?.id ?? null);
    }
    if (runView?.scenario.id === id) setRunView(null);
    setAdoptNotice('');
  }

  function addStep() {
    if (!selected || selected.steps.length >= MAX_STEPS) return;
    const scenarioId = selected.id;
    const step = newStep();
    setDraft((previous) => ({
      ...previous,
      scenarios: previous.scenarios.map((scenario) =>
        scenario.id === scenarioId ? { ...scenario, steps: [...scenario.steps, step] } : scenario,
      ),
    }));
  }

  function removeStep(stepId: string) {
    if (!selected) return;
    const scenarioId = selected.id;
    setDraft((previous) => ({
      ...previous,
      scenarios: previous.scenarios.map((scenario) =>
        scenario.id === scenarioId
          ? { ...scenario, steps: scenario.steps.filter((step) => step.id !== stepId) }
          : scenario,
      ),
    }));
  }

  function applyImport(text: string) {
    setImportText(text);
    const parsed = parseTrace(text);
    if (!parsed.ok) {
      setImportNotice({ kind: 'error', text: parsed.error });
      return;
    }
    setImported(parsed.trace);
    setTraceChoice('imported');
    setImportNotice({
      kind: 'ok',
      text: `已载入本地夹具「${parsed.trace.name}」，共 ${parsed.trace.calls.length} 个调用。`,
    });
  }

  async function importTraceFile(event: ChangeEvent<HTMLInputElement>) {
    const input = event.currentTarget;
    const file = input.files?.[0];
    if (!file) return;
    if (file.size > 200_000) {
      setImportNotice({ kind: 'error', text: '文件超过 200 KB，请精简后再导入。' });
      input.value = '';
      return;
    }
    try {
      const text = await file.text();
      applyImport(text);
    } catch {
      setImportNotice({ kind: 'error', text: '无法读取所选文件，请改用粘贴导入。' });
    } finally {
      input.value = '';
    }
  }

  function selectTrace(target: Trace) {
    const index = builtInTraces.indexOf(target);
    if (index >= 0) {
      setTraceChoice(`builtin:${index}`);
      setImported(null);
    } else {
      setImported(target);
      setTraceChoice('imported');
    }
  }

  function runReplay() {
    setAttempted(true);
    setAdoptNotice('');
    if (!selected || !reviewScenario(selected).valid) return;
    const result = replay(selected, trace);
    const report = createReport(selected, trace, result);
    setRunView({ scenario: selected, trace, result, report });
    setDraft((previous) => ({
      ...previous,
      history: [report, ...previous.history].slice(0, MAX_HISTORY),
    }));
  }

  function adoptActual() {
    if (!selected || !currentRun) return;
    const adopted = adoptTrace(selected, currentRun.trace);
    const scenarioId = selected.id;
    setDraft((previous) => ({
      ...previous,
      scenarios: previous.scenarios.map((scenario) =>
        scenario.id === scenarioId ? adopted : scenario,
      ),
    }));
    selectTrace(currentRun.trace);
    setRunView(null);
    setAttempted(false);
    setAdoptNotice('期望已按实际夹具修正，可重新回放。');
  }

  async function saveDraft() {
    setAttempted(true);
    setSaveIssue('');
    setAdoptNotice('');
    if (!review.valid) return;
    let payload: TrainingState;
    try {
      const raw: unknown = JSON.parse(JSON.stringify(draft));
      payload = decodeTraining(raw as Record<string, unknown>);
    } catch (error) {
      setSaveIssue(error instanceof Error ? error.message : '无法校验训练场数据。');
      return;
    }
    await state.save(payload);
  }

  async function reloadVersion() {
    const latest = await state.reload();
    if (!latest) return;
    setSavedSnapshot(latest);
    setReloaded(true);
  }

  function adoptSaved() {
    if (!savedSnapshot) return;
    setDraft(savedSnapshot);
    setSelectedId(savedSnapshot.scenarios[0]?.id ?? null);
    setRunView(null);
    setAttempted(false);
    setReloaded(false);
    setAdoptNotice('');
  }

  function exportRun() {
    if (!currentRun) return;
    saveBlobDownload(
      new Blob([reviewMarkdown(currentRun.report, currentRun.result)], {
        type: 'text/markdown;charset=utf-8',
      }),
      reviewFileName(currentRun.report),
    );
  }

  function exportHistory(report: RunReport) {
    saveBlobDownload(
      new Blob([reviewMarkdown(report)], { type: 'text/markdown;charset=utf-8' }),
      reviewFileName(report),
    );
  }

  return (
    <>
      <header className="training-header">
        <div className="training-identity">
          <span className="training-mark">
            <GraduationCap size={22} aria-hidden="true" />
          </span>
          <div>
            <h1>数字员工训练场</h1>
            <p>本地合成夹具回放 · 对齐工具调用与输出</p>
          </div>
        </div>
        <div className="training-header-actions">
          <p role="status" className="training-save-state">
            {saveLabel}
          </p>
          <button
            type="button"
            className="training-save"
            disabled={busy || needsReload || !dirty}
            onClick={() => void saveDraft()}
          >
            <Save size={15} aria-hidden="true" /> 保存场景与记录
          </button>
        </div>
      </header>

      <div className="training-alerts">
        {state.error && (
          <div role="alert" className="training-alert">
            <p>
              {state.error.message}
              {state.error.phase === 'save' ? '当前编辑已保留。' : ''}
            </p>
            {needsReload && (
              <button type="button" onClick={() => void reloadVersion()}>
                <RotateCcw size={15} aria-hidden="true" /> 重新加载版本
              </button>
            )}
          </div>
        )}
        {reloaded && (
          <div className="training-notice">
            <p role="status">已加载最新版本，当前编辑已保留。</p>
            <button type="button" onClick={adoptSaved}>
              采用已保存版本
            </button>
          </div>
        )}
        {saveIssue && (
          <div role="alert" className="training-alert">
            <p>{saveIssue}</p>
          </div>
        )}
        {showValidation && (
          <div role="alert" className="training-alert" id={validationId}>
            <p>请先补齐以下内容：</p>
            <ul>
              {review.issues.map((issue, index) => (
                <li key={index}>{issue}</li>
              ))}
            </ul>
          </div>
        )}
        {adoptNotice && (
          <p role="status" className="training-notice">
            {adoptNotice}
          </p>
        )}
      </div>

      <div className="training-body">
        <aside className="training-rail" aria-label="场景与运行记录">
          <section className="training-rail-card">
            <div className="training-rail-head">
              <h2>训练场景</h2>
              <button
                type="button"
                onClick={addScenario}
                disabled={draft.scenarios.length >= MAX_SCENARIOS}
              >
                <Plus size={14} aria-hidden="true" /> 新建
              </button>
            </div>
            {draft.scenarios.length ? (
              <ul className="training-scenario-list">
                {draft.scenarios.map((scenario) => {
                  const name = scenario.name.trim() || '未命名场景';
                  return (
                    <li className="training-scenario-item" key={scenario.id}>
                      <button
                        type="button"
                        className="training-scenario-select"
                        aria-current={selected?.id === scenario.id ? 'true' : undefined}
                        onClick={() => {
                          setSelectedId(scenario.id);
                          setAdoptNotice('');
                        }}
                      >
                        <span className="training-scenario-name">{name}</span>
                        <span className="training-scenario-meta">
                          {scenario.steps.length} 个期望步骤
                        </span>
                      </button>
                      <button
                        type="button"
                        className="training-icon-button"
                        aria-label={`删除场景 ${name}`}
                        title="删除场景"
                        onClick={() => deleteScenario(scenario.id)}
                      >
                        <Trash2 size={14} aria-hidden="true" />
                      </button>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="training-rail-empty">还没有训练场景。可在右侧新建或载入示例。</p>
            )}
            {draft.scenarios.length >= MAX_SCENARIOS && (
              <p className="training-rail-note">最多保留 {MAX_SCENARIOS} 个场景。</p>
            )}
          </section>

          <section className="training-rail-card">
            <div className="training-rail-head">
              <h2>
                <History size={15} aria-hidden="true" /> 运行记录
              </h2>
              <span className="training-count">{draft.history.length}</span>
            </div>
            {draft.history.length ? (
              <ul className="training-history-list">
                {draft.history.map((report) => (
                  <li
                    className="training-history-item"
                    key={report.id}
                    data-outcome={report.outcome}
                  >
                    <div className="training-history-head">
                      <span>{report.scenarioName}</span>
                      <span className="training-history-outcome" data-outcome={report.outcome}>
                        {report.outcome === 'passed' ? '通过' : '未通过'}
                      </span>
                    </div>
                    <p className="training-history-meta">
                      {formatRunTime(report.ranAt)} · {report.matchedSteps}/{report.totalSteps}{' '}
                      步一致
                    </p>
                    <p className="training-history-trace">
                      {report.traceName} ·{' '}
                      {report.finalOutputMatches ? '最终输出一致' : '最终输出不一致'}
                    </p>
                    {report.issues.length > 0 && (
                      <details>
                        <summary>查看差异（{report.issues.length}）</summary>
                        <ul>
                          {report.issues.map((issue, index) => (
                            <li key={index}>{issue}</li>
                          ))}
                        </ul>
                      </details>
                    )}
                    <button
                      type="button"
                      className="training-text-button"
                      onClick={() => exportHistory(report)}
                    >
                      <Download size={13} aria-hidden="true" /> 导出复核
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="training-rail-empty">尚无运行记录。回放并保存后会留存。</p>
            )}
          </section>
        </aside>

        <main className="training-main">
          {selected ? (
            <ScenarioEditor
              scenario={selected}
              errors={review.fieldErrors}
              attempted={attempted}
              validationId={validationId}
              canAddStep={selected.steps.length < MAX_STEPS}
              onChange={updateScenario}
              onStepChange={updateStep}
              onAddStep={addStep}
              onRemoveStep={removeStep}
              onDelete={() => deleteScenario(selected.id)}
            />
          ) : (
            <section className="training-card training-empty-state">
              <GraduationCap size={34} aria-hidden="true" />
              <h2>还没有训练场景</h2>
              <p>
                设置任务输入、期望工具调用和期望输出，再用本地合成夹具回放。重复回放会留下运行记录，便于比较。
              </p>
              <div className="training-empty-actions">
                <button type="button" className="training-primary" onClick={addScenario}>
                  <Plus size={15} aria-hidden="true" /> 新建场景
                </button>
                <button type="button" onClick={loadSample}>
                  <FileText size={15} aria-hidden="true" /> 载入示例场景
                </button>
              </div>
            </section>
          )}
        </main>

        <div className="training-bench">
          <FixturePanel
            trace={trace}
            traceChoice={traceChoice}
            imported={imported}
            importText={importText}
            importNotice={importNotice}
            selectedName={selected?.name.trim() || null}
            busy={busy}
            onChoice={setTraceChoice}
            onImportText={(value) => {
              setImportText(value);
              if (importNotice) setImportNotice(null);
            }}
            onImport={() => applyImport(importText)}
            onFillSample={() => {
              setImportText(traceJson(builtInTraces[1]!));
              setImportNotice(null);
            }}
            onFile={(event) => void importTraceFile(event)}
            onRun={runReplay}
          />
          {currentRun ? (
            <ResultPanel
              view={currentRun}
              stale={stale}
              onAdopt={adoptActual}
              onExport={exportRun}
            />
          ) : (
            <section className="training-card training-result" aria-label="回放结果">
              <div className="training-card-head">
                <span className="training-card-index">04</span>
                <h2>回放结果</h2>
              </div>
              <p className="training-result-empty">
                尚未回放。选择夹具后点击「开始本地回放」。结果先保留在当前窗口，保存后写入运行记录。
              </p>
            </section>
          )}
        </div>
      </div>
    </>
  );
}

function traceForChoice(choice: string, imported: Trace | null) {
  if (choice === 'imported' && imported) return imported;
  const index = Number(choice.startsWith('builtin:') ? choice.slice('builtin:'.length) : 0);
  return builtInTraces[index] ?? builtInTraces[0]!;
}

function formatRunTime(value: string) {
  const date = new Date(value);
  if (!Number.isFinite(date.valueOf())) return value;
  const pad = (part: number) => String(part).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`;
}

function ScenarioEditor({
  scenario,
  errors,
  attempted,
  validationId,
  canAddStep,
  onChange,
  onStepChange,
  onAddStep,
  onRemoveStep,
  onDelete,
}: {
  scenario: Scenario;
  errors: Record<string, string>;
  attempted: boolean;
  validationId: string;
  canAddStep: boolean;
  onChange: (patch: Partial<Pick<Scenario, 'name' | 'input' | 'expectedOutput'>>) => void;
  onStepChange: (stepId: string, patch: Partial<ExpectedStep>) => void;
  onAddStep: () => void;
  onRemoveStep: (stepId: string) => void;
  onDelete: () => void;
}) {
  const fieldError = (field: string) => (attempted ? errors[scenario.id + ':' + field] : undefined);
  const nameError = fieldError('name');
  const inputError = fieldError('input');
  const outputError = fieldError('output');
  const stepsError = fieldError('steps');

  return (
    <>
      <section className="training-card" aria-label="场景编辑">
        <div className="training-card-head">
          <span className="training-card-index">01</span>
          <h2>任务与期望</h2>
          <button type="button" className="training-danger-button" onClick={onDelete}>
            <Trash2 size={14} aria-hidden="true" /> 删除场景
          </button>
        </div>
        <div className="training-fields">
          <label className="training-field">
            <span>场景名称</span>
            <input
              aria-label="场景名称"
              value={scenario.name}
              maxLength={MAX_NAME}
              aria-invalid={nameError ? true : undefined}
              aria-describedby={nameError ? validationId : undefined}
              onChange={(event) => onChange({ name: event.currentTarget.value })}
            />
            {nameError && <span className="training-field-error">{nameError}</span>}
          </label>
          <label className="training-field training-field-wide">
            <span>任务输入</span>
            <textarea
              aria-label="任务输入"
              value={scenario.input}
              maxLength={MAX_INPUT}
              rows={3}
              placeholder="描述交给数字员工的任务，以及本地夹具中可读取的材料范围。"
              aria-invalid={inputError ? true : undefined}
              aria-describedby={inputError ? validationId : undefined}
              onChange={(event) => onChange({ input: event.currentTarget.value })}
            />
            {inputError && <span className="training-field-error">{inputError}</span>}
          </label>
          <label className="training-field training-field-wide">
            <span>期望最终输出</span>
            <textarea
              aria-label="期望最终输出"
              value={scenario.expectedOutput}
              maxLength={MAX_FINAL}
              rows={3}
              placeholder="填写可逐字核对的最终答复。"
              aria-invalid={outputError ? true : undefined}
              aria-describedby={outputError ? validationId : undefined}
              onChange={(event) => onChange({ expectedOutput: event.currentTarget.value })}
            />
            {outputError && <span className="training-field-error">{outputError}</span>}
          </label>
        </div>
      </section>

      <section className="training-card" aria-label="期望工具调用">
        <div className="training-card-head">
          <span className="training-card-index">02</span>
          <h2>期望工具调用</h2>
          <button type="button" onClick={onAddStep} disabled={!canAddStep}>
            <Plus size={14} aria-hidden="true" /> 添加步骤
          </button>
        </div>
        <p className="training-card-note">
          按调用顺序逐步比对；输出按换行和行尾空白归一后比较。最多 {MAX_STEPS} 步。
        </p>
        {stepsError && <p className="training-field-error">{stepsError}</p>}
        {!scenario.steps.length && (
          <p className="training-card-empty">
            还没有期望步骤。也可以只比较最终输出，或添加一个 read_file / find_files 调用。
          </p>
        )}
        {scenario.steps.map((step, index) => {
          const pathError = attempted ? errors[step.id + ':path'] : undefined;
          const queryError = attempted ? errors[step.id + ':query'] : undefined;
          const stepOutputError = attempted ? errors[step.id + ':output'] : undefined;
          return (
            <article className="training-step" key={step.id}>
              <div className="training-step-head">
                <h3>第 {index + 1} 步</h3>
                <button
                  type="button"
                  className="training-icon-button"
                  aria-label={`移除第 ${index + 1} 步`}
                  title="移除步骤"
                  onClick={() => onRemoveStep(step.id)}
                >
                  <Trash2 size={14} aria-hidden="true" />
                </button>
              </div>
              <div className="training-step-grid">
                <label className="training-field">
                  <span>工具</span>
                  <select
                    aria-label={`工具 ${index + 1}`}
                    value={step.tool}
                    onChange={(event) => {
                      const tool = event.currentTarget.value as ToolName;
                      onStepChange(step.id, tool === 'read_file' ? { tool, query: '' } : { tool });
                    }}
                  >
                    <option value="read_file">读取文件（read_file）</option>
                    <option value="find_files">检索文件（find_files）</option>
                  </select>
                </label>
                <label className="training-field">
                  <span>参数 path</span>
                  <input
                    aria-label={`参数 path ${index + 1}`}
                    value={step.path}
                    maxLength={MAX_PATH}
                    placeholder="例如 docs/handbook.md"
                    aria-invalid={pathError ? true : undefined}
                    aria-describedby={pathError ? validationId : undefined}
                    onChange={(event) => onStepChange(step.id, { path: event.currentTarget.value })}
                  />
                </label>
                {step.tool === 'find_files' && (
                  <label className="training-field">
                    <span>参数 query</span>
                    <input
                      aria-label={`参数 query ${index + 1}`}
                      value={step.query}
                      maxLength={MAX_QUERY}
                      placeholder="例如 报销"
                      aria-invalid={queryError ? true : undefined}
                      aria-describedby={queryError ? validationId : undefined}
                      onChange={(event) =>
                        onStepChange(step.id, { query: event.currentTarget.value })
                      }
                    />
                  </label>
                )}
                <label className="training-field">
                  <span>期望状态</span>
                  <select
                    aria-label={`期望状态 ${index + 1}`}
                    value={step.status}
                    onChange={(event) =>
                      onStepChange(step.id, {
                        status: event.currentTarget.value as ToolStatus,
                      })
                    }
                  >
                    <option value="ok">成功</option>
                    <option value="not_found">未找到</option>
                    <option value="error">工具错误</option>
                  </select>
                </label>
                <label className="training-field training-step-output">
                  <span>期望输出</span>
                  <textarea
                    aria-label={`期望输出 ${index + 1}`}
                    value={step.output}
                    maxLength={MAX_OUTPUT}
                    rows={2}
                    aria-invalid={stepOutputError ? true : undefined}
                    aria-describedby={stepOutputError ? validationId : undefined}
                    onChange={(event) =>
                      onStepChange(step.id, { output: event.currentTarget.value })
                    }
                  />
                </label>
              </div>
              {(pathError || queryError || stepOutputError) && (
                <p className="training-field-error">
                  {[pathError, queryError, stepOutputError].filter(Boolean).join(' ')}
                </p>
              )}
            </article>
          );
        })}
      </section>
    </>
  );
}

function FixturePanel({
  trace,
  traceChoice,
  imported,
  importText,
  importNotice,
  selectedName,
  busy,
  onChoice,
  onImportText,
  onImport,
  onFillSample,
  onFile,
  onRun,
}: {
  trace: Trace;
  traceChoice: string;
  imported: Trace | null;
  importText: string;
  importNotice: ImportNotice | null;
  selectedName: string | null;
  busy: boolean;
  onChoice: (choice: string) => void;
  onImportText: (value: string) => void;
  onImport: () => void;
  onFillSample: () => void;
  onFile: (event: ChangeEvent<HTMLInputElement>) => void;
  onRun: () => void;
}) {
  return (
    <section className="training-card training-fixture" aria-label="本地夹具">
      <div className="training-card-head">
        <span className="training-card-index">03</span>
        <h2>本地夹具</h2>
      </div>
      <p className="training-local-note">
        <Check size={14} aria-hidden="true" />
        <span>
          只接受 read_file / find_files
          合成夹具；回放只比较夹具记录，在浏览器本地完成，不执行真实工具、不调用模型或网络。
        </span>
      </p>
      <label className="training-field">
        <span>回放夹具</span>
        <select
          aria-label="回放夹具"
          value={traceChoice}
          onChange={(event) => onChoice(event.currentTarget.value)}
        >
          {builtInTraces.map((item, index) => (
            <option key={item.name} value={`builtin:${index}`}>
              {item.name}
            </option>
          ))}
          {imported && <option value="imported">已导入 · {imported.name}</option>}
        </select>
      </label>
      <p className="training-trace-meta">
        {trace.calls.length} 个工具调用 · 最终输出 {trace.finalOutput.length} 字
      </p>
      <details className="training-details">
        <summary>查看夹具调用</summary>
        {trace.calls.length ? (
          <ol className="training-trace-calls">
            {trace.calls.map((call, index) => (
              <li key={index}>
                <div className="training-call-line">
                  <span className="training-call-no">{String(index + 1).padStart(2, '0')}</span>
                  <code>{call.tool}</code>
                  <span className="training-call-status" data-status={call.status}>
                    {statusLabels[call.status]}
                  </span>
                </div>
                <code className="training-call-args">{formatArguments(call.arguments)}</code>
                <pre>{call.output || '（空）'}</pre>
              </li>
            ))}
          </ol>
        ) : (
          <p>夹具没有工具调用，只比较最终输出。</p>
        )}
      </details>
      <div className="training-details training-import">
        <h3>导入本地夹具</h3>
        <p className="training-card-note">
          夹具需包含 version、name、calls 与 finalOutput；每个调用使用
          tool、arguments、status、output， find_files 还需 arguments.query。
        </p>
        <label className="training-field">
          <span>夹具 JSON</span>
          <textarea
            aria-label="夹具 JSON"
            value={importText}
            maxLength={MAX_TRACE_JSON}
            rows={6}
            placeholder='{"version": 1, "name": "…", "calls": [...], "finalOutput": "…"}'
            onChange={(event) => onImportText(event.currentTarget.value)}
          />
        </label>
        <div className="training-button-row">
          <button type="button" onClick={onImport}>
            <Upload size={14} aria-hidden="true" /> 校验并载入
          </button>
          <button type="button" onClick={onFillSample}>
            <FileText size={14} aria-hidden="true" /> 填入偏差示例
          </button>
        </div>
        <label className="training-file-label">
          <span>选择 JSON 文件</span>
          <input type="file" accept="application/json,.json" onChange={onFile} />
        </label>
        <p className="training-card-note">
          导入仅校验结构与 read/find 合成工具，不改写你的原始 JSON；校验不通过时会保留输入内容。
        </p>
        {importNotice && (
          <p
            role={importNotice.kind === 'error' ? 'alert' : 'status'}
            className={
              importNotice.kind === 'error' ? 'training-field-error' : 'training-import-ok'
            }
          >
            {importNotice.text}
          </p>
        )}
      </div>
      <button
        type="button"
        className="training-run"
        disabled={!selectedName || busy}
        onClick={onRun}
      >
        <Play size={15} aria-hidden="true" /> 开始本地回放
      </button>
      <p className="training-hint">
        {selectedName ? `当前场景：${selectedName}` : '先选择一个训练场景。'}
      </p>
    </section>
  );
}

function ResultPanel({
  view,
  stale,
  onAdopt,
  onExport,
}: {
  view: RunView;
  stale: boolean;
  onAdopt: () => void;
  onExport: () => void;
}) {
  const { result } = view;
  const passed = result.outcome === 'passed';
  return (
    <section className="training-card training-result" aria-label="回放结果">
      <div className="training-card-head">
        <span className="training-card-index">04</span>
        <h2>回放结果</h2>
        <button type="button" onClick={onExport}>
          <Download size={14} aria-hidden="true" /> 导出本次复核
        </button>
      </div>
      <div className="training-outcome" data-outcome={result.outcome}>
        {passed ? (
          <Check size={18} aria-hidden="true" />
        ) : (
          <AlertTriangle size={18} aria-hidden="true" />
        )}
        <div>
          <strong>{passed ? '回放通过' : '回放未通过'}</strong>
          <p>
            {result.matchedSteps}/{result.totalSteps} 步一致 · 最终输出
            {result.finalOutputMatches ? '一致' : '不一致'}
          </p>
        </div>
      </div>
      {stale && (
        <p role="status" className="training-stale">
          场景或夹具在回放后已修改，以下是回放时的快照。
        </p>
      )}
      {!passed && (
        <div role="alert" className="training-alert training-recovery">
          <p>发现 {result.issues.length} 处差异。可查看逐步比对，或按实际夹具修正期望。</p>
          <button type="button" onClick={onAdopt}>
            用实际夹具修正期望
          </button>
        </div>
      )}
      <ol className="training-step-results">
        {result.steps.map((step) => (
          <StepResultItem key={step.index} step={step} />
        ))}
      </ol>
      <section className="training-final">
        <h3>最终输出</h3>
        <p className="training-final-flag" data-ok={result.finalOutputMatches}>
          {result.finalOutputMatches ? '与期望一致' : '与期望不一致'}
        </p>
        {result.finalOutputMatches ? (
          <pre className="training-output">{result.expectedOutput || '（空）'}</pre>
        ) : (
          <DiffBlock
            expected={result.expectedOutput}
            actual={result.actualOutput}
            label="最终输出差异"
          />
        )}
      </section>
    </section>
  );
}

function StepResultItem({ step }: { step: StepResult }) {
  const queryExpected = step.expected?.tool === 'find_files' ? step.expected.query : '';
  const queryActual = step.actual?.tool === 'find_files' ? (step.actual.arguments.query ?? '') : '';
  return (
    <li className="training-step-result" data-ok={step.ok}>
      <div className="training-result-head">
        <strong>第 {step.index + 1} 步</strong>
        {step.expected && <code>{step.expected.tool}</code>}
        <span className="training-result-flag" data-ok={step.ok}>
          {step.ok ? '一致' : '有差异'}
        </span>
      </div>
      {!step.expected && <p>夹具多出此调用。</p>}
      {!step.actual && <p>夹具中缺少此调用。</p>}
      {step.expected && step.actual && (
        <>
          <dl className="training-compare">
            <CompareRow
              label="工具"
              expected={toolLabels[step.expected.tool]}
              actual={toolLabels[step.actual.tool]}
              differ={!step.toolMatches}
            />
            <CompareRow
              label="path"
              expected={step.expected.path}
              actual={step.actual.arguments.path}
              differ={step.argumentDiffs.some((diff) => diff.field === 'path')}
            />
            {(step.expected.tool === 'find_files' || step.actual.tool === 'find_files') && (
              <CompareRow
                label="query"
                expected={queryExpected}
                actual={queryActual}
                differ={step.argumentDiffs.some((diff) => diff.field === 'query')}
              />
            )}
            <CompareRow
              label="状态"
              expected={statusLabels[step.expected.status]}
              actual={statusLabels[step.actual.status]}
              differ={!step.statusMatches}
            />
          </dl>
          <div className="training-output-block">
            <h4>输出</h4>
            {step.outputMatches ? (
              <pre className="training-output">{step.expected.output || '（空）'}</pre>
            ) : (
              <DiffBlock
                expected={step.expected.output}
                actual={step.actual.output}
                label={`第 ${step.index + 1} 步输出差异`}
              />
            )}
          </div>
        </>
      )}
    </li>
  );
}

function CompareRow({
  label,
  expected,
  actual,
  differ,
}: {
  label: string;
  expected: string;
  actual: string;
  differ: boolean;
}) {
  return (
    <div data-diff={differ}>
      <dt>{label}</dt>
      <dd>
        <span className="training-compare-tag">期望</span>
        {expected || '（空）'}
      </dd>
      <dd>
        <span className="training-compare-tag">实际</span>
        {actual || '（空）'}
      </dd>
    </div>
  );
}

function DiffBlock({
  expected,
  actual,
  label,
}: {
  expected: string;
  actual: string;
  label: string;
}) {
  const rows = diffLines(expected, actual);
  return (
    <div className="training-diff" role="group" aria-label={label}>
      {rows.map((row, index) => (
        <div key={index} data-kind={row.kind}>
          <span className="training-diff-mark" aria-hidden="true">
            {row.kind === 'added' ? '+' : row.kind === 'removed' ? '−' : ' '}
          </span>
          <code>{row.text || ' '}</code>
        </div>
      ))}
    </div>
  );
}
