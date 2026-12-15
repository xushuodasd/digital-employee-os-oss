import { useId, useMemo, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  Calculator,
  Check,
  CircleAlert,
  ClipboardList,
  Download,
  FileUp,
  ListChecks,
  Megaphone,
  Plus,
  RotateCcw,
  Save,
  Trash2,
} from 'lucide-react';
import { saveBlobDownload } from '../../shell/documentPreview';
import { newId } from '../../shell/id';
import { useOfficialAppState } from '../useOfficialAppState';
import { adOperationsAppId } from './manifest';
import {
  MAX_EDITS,
  MAX_NOTE,
  MAX_OWNER,
  MAX_REVIEWS,
  MAX_REVIEW_TEXT,
  MAX_ROWS,
  MAX_SOURCE_BYTES,
  MAX_SOURCE_CHARS,
  MAX_TITLE,
  SAMPLE_AD_SOURCE,
  adDateRange,
  decodeAdOperations,
  defaultWindows,
  draftFromAdOperations,
  formatCount,
  formatMetricValue,
  formatMoney,
  formatRoas,
  formatSignedCount,
  formatSignedMoney,
  metricChangeText,
  parseAdImport,
  parsePercentInput,
  parseSignedMoneyInput,
  plannedDeltaCents,
  reviewAdOperations,
  windowRows,
  type AdOperations,
  type AdOperationsDraft,
  type DateWindow,
  type ImportIssue,
  type ReviewItem,
} from './adOperations';
import {
  breakdownBy,
  comparisonOf,
  explainChanges,
  projectEdits,
  suggestReviews,
  totalsOf,
  type BreakdownRow,
  type ReviewSuggestion,
} from './analysis';
import { adReportDocument, adReportFileName } from './report';
import './ad-operations.css';

type AdOperationsState = ReturnType<typeof useOfficialAppState<AdOperations>>;
type KpiTone = 'neutral' | 'good' | 'bad' | 'cost';

const DETAIL_LIMIT = 300;

export default function App() {
  const state = useOfficialAppState(adOperationsAppId, decodeAdOperations);
  return (
    <div className="adops-app">
      {state.data && state.scopeKey !== null ? (
        <Desk key={state.scopeKey} initial={state.data} state={state} />
      ) : (
        <Gate state={state} />
      )}
    </div>
  );
}

function Gate({ state }: { state: AdOperationsState }) {
  return (
    <section className="adops-gate">
      <Megaphone size={30} aria-hidden="true" />
      <h1>电商投流数字员工</h1>
      {state.error ? (
        <div role="alert" className="adops-gate-error">
          <p>{state.error.message}</p>
          <button type="button" onClick={() => void state.reload()}>
            <RotateCcw size={15} aria-hidden="true" /> 重新加载
          </button>
        </div>
      ) : (
        <p role="status">
          {state.status === 'unavailable'
            ? '当前账号无法访问投放复盘。'
            : '正在读取已保存的投放复盘…'}
        </p>
      )}
    </section>
  );
}

function Desk({ initial, state }: { initial: AdOperations; state: AdOperationsState }) {
  const [draft, setDraft] = useState<AdOperationsDraft>(() => draftFromAdOperations(initial));
  const [attempted, setAttempted] = useState(false);
  const [actionError, setActionError] = useState('');
  const [reloaded, setReloaded] = useState(false);
  const [importIssues, setImportIssues] = useState<ImportIssue[]>([]);
  const [importNote, setImportNote] = useState('');
  const [editCampaign, setEditCampaign] = useState('');
  const [editMode, setEditMode] = useState<'amount' | 'percent'>('amount');
  const [editValue, setEditValue] = useState('');
  const [editNote, setEditNote] = useState('');
  const [editError, setEditError] = useState('');
  const [reviewTitle, setReviewTitle] = useState('');
  const [reviewDetail, setReviewDetail] = useState('');
  const [reviewOwner, setReviewOwner] = useState('我');
  const [reviewError, setReviewError] = useState('');
  const [detailQuery, setDetailQuery] = useState('');
  const helpId = useId();
  const validationId = useId();

  const reviewed = useMemo(() => reviewAdOperations(draft), [draft]);
  // Compare the canonical state that would be saved, not the raw draft: values such as
  // "300" and "300.00" persist identically, so they must not keep the editor marked dirty.
  const dirty = useMemo(
    () =>
      !reviewed.valid || JSON.stringify(reviewed.state) !== JSON.stringify(state.data ?? initial),
    [reviewed, state.data, initial],
  );
  const comparison = useMemo(
    () => comparisonOf(draft.rows, draft.current, draft.baseline),
    [draft.rows, draft.current, draft.baseline],
  );
  const campaignGroups = useMemo(
    () => breakdownBy(draft.rows, draft.current, draft.baseline, 'campaign'),
    [draft.rows, draft.current, draft.baseline],
  );
  const materialGroups = useMemo(
    () => breakdownBy(draft.rows, draft.current, draft.baseline, 'material'),
    [draft.rows, draft.current, draft.baseline],
  );
  const explanation = useMemo(
    () => explainChanges(draft.rows, draft.current, draft.baseline),
    [draft.rows, draft.current, draft.baseline],
  );
  const projection = useMemo(
    () => projectEdits(draft.rows, draft.current, reviewed.state.edits),
    [draft.rows, draft.current, reviewed.state.edits],
  );
  const currentRows = useMemo(
    () => windowRows(draft.rows, draft.current),
    [draft.rows, draft.current],
  );
  const campaignOptions = useMemo(() => {
    const spend = new Map<string, number>();
    for (const row of currentRows) {
      spend.set(row.campaign, (spend.get(row.campaign) ?? 0) + row.spendCents);
    }
    return [...spend.entries()]
      .filter(([, value]) => value > 0)
      .map(([name]) => name)
      .sort((left, right) => left.localeCompare(right, 'zh-CN'));
  }, [currentRows]);
  const suggestions = useMemo(
    () => suggestReviews(draft.rows, draft.current, draft.baseline),
    [draft.rows, draft.current, draft.baseline],
  );
  const range = useMemo(() => adDateRange(draft.rows), [draft.rows]);
  const filteredRows = useMemo(() => {
    const query = detailQuery.trim().toLocaleLowerCase('zh-CN');
    if (!query) return draft.rows;
    return draft.rows.filter(
      (row) =>
        row.campaign.toLocaleLowerCase('zh-CN').includes(query) ||
        row.material.toLocaleLowerCase('zh-CN').includes(query),
    );
  }, [draft.rows, detailQuery]);
  const filteredTotals = useMemo(() => totalsOf(filteredRows), [filteredRows]);
  const shownRows = filteredRows.slice(0, DETAIL_LIMIT);
  const pending = draft.reviews.filter((item) => item.status === 'pending').length;
  const done = draft.reviews.length - pending;
  const addedKeys = useMemo(
    () => new Set(draft.reviews.map((item) => item.suggestionKey).filter(Boolean)),
    [draft.reviews],
  );
  const selectedCampaign = campaignOptions.includes(editCampaign)
    ? editCampaign
    : (campaignOptions[0] ?? '');
  const editedForecasts = projection.forecasts.filter((forecast) => forecast.edited);
  const appliedEditCount = editedForecasts.length;
  const busy = state.status === 'saving' || state.status === 'loading';
  const needsReload =
    state.status === 'conflict' || state.error?.phase === 'load' || state.error?.kind === 'decode';
  const sourceUnapplied = draft.sourceText !== draft.appliedSourceText;
  const currentSaved = state.revision !== null && !dirty;
  const showValidation = attempted && !reviewed.valid;
  const validationMessages = Object.values(reviewed.errors);

  function saveStatus() {
    if (state.status === 'saving') return '正在保存…';
    if (state.status === 'loading') return '正在加载…';
    if (state.error) return '保存未完成，编辑仍保留';
    if (!draft.rows.length) return dirty ? '有未保存的编辑' : '尚未导入数据';
    if (sourceUnapplied) return '数据源有未应用的修改';
    if (currentSaved) return '复盘已保存';
    return '有未保存的编辑';
  }

  function windowLabel(window: DateWindow) {
    return window.start && window.end ? `${window.start} 至 ${window.end}` : '未设置';
  }

  function canonicalPayload(): AdOperations | null {
    if (!reviewed.valid) return null;
    try {
      return decodeAdOperations(reviewed.state);
    } catch {
      setActionError('保存前的完整校验未通过，请检查数据后重试。');
      return null;
    }
  }

  function submit() {
    setAttempted(true);
    setActionError('');
    const payload = canonicalPayload();
    if (!payload) return;
    setReloaded(false);
    void state.save(payload);
  }

  function exportReport() {
    setAttempted(true);
    setActionError('');
    if (!draft.rows.length) {
      setActionError('请先导入投放明细再导出报告。');
      return;
    }
    const payload = canonicalPayload();
    if (!payload) return;
    const saved = !dirty && state.revision !== null;
    saveBlobDownload(
      new Blob([adReportDocument(payload, new Date().toISOString(), saved)], {
        type: 'text/html;charset=utf-8',
      }),
      adReportFileName(payload.title),
    );
  }

  async function reloadVersion() {
    setActionError('');
    setReloaded((await state.reload()) !== null);
  }

  function adoptSaved() {
    if (!state.data) return;
    setDraft(draftFromAdOperations(state.data));
    setAttempted(false);
    setActionError('');
    setReloaded(false);
    setImportIssues([]);
    setImportNote('');
    setEditError('');
    setReviewError('');
  }

  function changeSource(value: string) {
    setDraft((previous) => ({ ...previous, sourceText: value, sourceName: '' }));
    setImportIssues([]);
    setImportNote('');
    setActionError('');
  }

  async function readFile(event: ChangeEvent<HTMLInputElement>) {
    const input = event.currentTarget;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    if (file.size > MAX_SOURCE_BYTES) {
      setImportIssues([{ line: 0, message: '文件超过 200 KiB，请拆分后导入或直接粘贴文本。' }]);
      setImportNote('');
      return;
    }
    try {
      const content = await file.text();
      if (content.length > MAX_SOURCE_CHARS) {
        setImportIssues([
          {
            line: 0,
            message: `文件内容超过 ${MAX_SOURCE_CHARS.toLocaleString('zh-CN')} 个字符，请拆分后导入。`,
          },
        ]);
        setImportNote('');
        return;
      }
      setDraft((previous) => ({
        ...previous,
        sourceText: content,
        sourceName: file.name.slice(0, 100),
      }));
      setImportIssues([]);
      setImportNote(
        `已读取本地文件「${file.name.slice(0, 100)}」，请点击“应用导入”校验并替换明细。`,
      );
      setActionError('');
    } catch {
      setImportIssues([{ line: 0, message: '无法读取此文件，请重试或直接粘贴文本。' }]);
      setImportNote('');
    }
  }

  function applyImport() {
    const result = parseAdImport(draft.sourceText);
    if (!result.ok) {
      setImportIssues(result.issues);
      setImportNote('');
      return;
    }
    const windows = defaultWindows(result.rows);
    const campaigns = new Set(result.rows.map((row) => row.campaign));
    const campaignsWithSpend = new Set(
      windowRows(result.rows, windows.current)
        .filter((row) => row.spendCents > 0)
        .map((row) => row.campaign),
    );
    const keptEdits = draft.edits.filter((edit) => campaignsWithSpend.has(edit.campaign));
    const dropped = draft.edits.length - keptEdits.length;
    const materialCount = new Set(result.rows.map((row) => row.material)).size;
    setDraft({
      ...draft,
      rows: result.rows,
      current: windows.current,
      baseline: windows.baseline,
      importedAt: new Date().toISOString(),
      sourceName: draft.sourceName.trim() || '粘贴文本',
      appliedSourceText: draft.sourceText,
      edits: keptEdits,
    });
    setImportIssues([]);
    setImportNote(
      `已导入 ${result.rows.length} 条明细，覆盖 ${campaigns.size} 个计划、${materialCount} 个素材；当前窗口 ${windows.current.start} 至 ${windows.current.end}。${
        dropped ? `已移除 ${dropped} 条与本次数据不匹配的试算调整。` : ''
      }`,
    );
    setAttempted(false);
    setActionError('');
    setReloaded(false);
    setEditError('');
  }

  function loadSample() {
    const result = parseAdImport(SAMPLE_AD_SOURCE);
    if (!result.ok) return;
    const windows = defaultWindows(result.rows);
    setDraft({
      ...draft,
      sourceText: SAMPLE_AD_SOURCE,
      sourceName: '示例数据',
      appliedSourceText: SAMPLE_AD_SOURCE,
      importedAt: new Date().toISOString(),
      rows: result.rows,
      current: windows.current,
      baseline: windows.baseline,
      edits: [],
      reviews: [],
    });
    setImportIssues([]);
    setImportNote(
      `已载入示例数据（合成，共 ${result.rows.length} 条）；当前窗口 ${windows.current.start} 至 ${windows.current.end}，对比窗口 ${windows.baseline.start} 至 ${windows.baseline.end}。`,
    );
    setAttempted(false);
    setActionError('');
    setReloaded(false);
  }

  function resetWindows() {
    const windows = defaultWindows(draft.rows);
    setDraft({ ...draft, current: windows.current, baseline: windows.baseline });
    setActionError('');
  }

  function setWindowValue(which: 'current' | 'baseline', side: 'start' | 'end', value: string) {
    const current = draft[which];
    const next =
      side === 'start' ? { start: value, end: current.end } : { start: current.start, end: value };
    if (which === 'current') {
      setDraft({ ...draft, current: next });
    } else {
      setDraft({ ...draft, baseline: next });
    }
    setActionError('');
  }

  function addEdit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setEditError('');
    if (!selectedCampaign) {
      setEditError('请选择试算计划。');
      return;
    }
    if (draft.edits.length >= MAX_EDITS) {
      setEditError(`试算调整最多 ${MAX_EDITS} 条。`);
      return;
    }
    if (draft.edits.some((edit) => edit.campaign === selectedCampaign)) {
      setEditError(`计划「${selectedCampaign}」已有试算调整，请先移除原条目。`);
      return;
    }
    const value = editValue.trim();
    if (!value) {
      setEditError('请输入调整数值。');
      return;
    }
    let amountCents = 0;
    let percentBasisPoints = 0;
    if (editMode === 'amount') {
      const parsed = parseSignedMoneyInput(value);
      if (parsed === null || parsed === 0) {
        setEditError('调整金额须为非零、最多两位小数，且不超过 1,000,000,000.00 元。');
        return;
      }
      amountCents = parsed;
    } else {
      const parsed = parsePercentInput(value);
      if (parsed === null || parsed === 0) {
        setEditError('调整比例须为非零，范围 -100% 至 +500%，最多两位小数。');
        return;
      }
      percentBasisPoints = parsed;
    }
    const spend = currentRows
      .filter((row) => row.campaign === selectedCampaign)
      .reduce((sum, row) => sum + row.spendCents, 0);
    if (spend <= 0) {
      setEditError(`计划「${selectedCampaign}」在当前窗口没有费用，无法试算。`);
      return;
    }
    const delta = plannedDeltaCents(editMode, amountCents, percentBasisPoints, spend);
    if (delta === 0) {
      setEditError('调整幅度在当前费用下取整后为 0，请调整数值。');
      return;
    }
    if (spend + delta < 0) {
      setEditError(
        `计划「${selectedCampaign}」当前费用 ${formatMoney(spend)}，调整后费用不能为负。`,
      );
      return;
    }
    const note = editNote.trim();
    if (note.length > MAX_NOTE) {
      setEditError(`调整说明不能超过 ${MAX_NOTE} 个字符。`);
      return;
    }
    setDraft({
      ...draft,
      edits: [
        ...draft.edits,
        {
          id: newId(),
          campaign: selectedCampaign,
          mode: editMode,
          value,
          note,
        },
      ],
    });
    setEditValue('');
    setEditNote('');
  }

  function removeEdit(id: string) {
    setDraft({ ...draft, edits: draft.edits.filter((edit) => edit.id !== id) });
    setEditError('');
  }

  function addSuggestion(suggestion: ReviewSuggestion) {
    if (draft.reviews.length >= MAX_REVIEWS) {
      setReviewError(`人工待办最多 ${MAX_REVIEWS} 条。`);
      return;
    }
    if (draft.reviews.some((item) => item.suggestionKey === suggestion.key)) return;
    setDraft({
      ...draft,
      reviews: [
        ...draft.reviews,
        {
          id: newId(),
          title: suggestion.title,
          detail: suggestion.detail,
          owner: '我',
          status: 'pending',
          origin: 'auto',
          suggestionKey: suggestion.key,
        },
      ],
    });
    setReviewError('');
  }

  function addManualReview(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setReviewError('');
    const title = reviewTitle.trim();
    const owner = reviewOwner.trim();
    const detail = reviewDetail.trim();
    if (!title) {
      setReviewError('请填写待办事项。');
      return;
    }
    if (title.length > MAX_REVIEW_TEXT) {
      setReviewError(`待办事项不能超过 ${MAX_REVIEW_TEXT} 个字符。`);
      return;
    }
    if (detail.length > MAX_REVIEW_TEXT) {
      setReviewError(`待办说明不能超过 ${MAX_REVIEW_TEXT} 个字符。`);
      return;
    }
    if (!owner) {
      setReviewError('请填写负责人。');
      return;
    }
    if (owner.length > MAX_OWNER) {
      setReviewError(`负责人不能超过 ${MAX_OWNER} 个字符。`);
      return;
    }
    if (draft.reviews.length >= MAX_REVIEWS) {
      setReviewError(`人工待办最多 ${MAX_REVIEWS} 条。`);
      return;
    }
    setDraft({
      ...draft,
      reviews: [
        ...draft.reviews,
        {
          id: newId(),
          title,
          detail,
          owner,
          status: 'pending',
          origin: 'manual',
          suggestionKey: '',
        },
      ],
    });
    setReviewTitle('');
    setReviewDetail('');
  }

  function patchReview(id: string, patch: Partial<Pick<ReviewItem, 'owner' | 'status'>>) {
    setDraft({
      ...draft,
      reviews: draft.reviews.map((item) => (item.id === id ? { ...item, ...patch } : item)),
    });
  }

  function removeReview(id: string) {
    setDraft({ ...draft, reviews: draft.reviews.filter((item) => item.id !== id) });
    setReviewError('');
  }

  const currentDatesInvalid = attempted && Boolean(reviewed.errors.current);
  const baselineDatesInvalid = attempted && Boolean(reviewed.errors.baseline);
  const titleInvalid = attempted && Boolean(reviewed.errors.title);
  const missingEdits = Math.max(0, reviewed.state.edits.length - appliedEditCount);

  return (
    <>
      <header className="adops-header">
        <div className="adops-brand">
          <span className="adops-mark">
            <Megaphone size={22} aria-hidden="true" />
          </span>
          <div>
            <h1>电商投流数字员工</h1>
            <p>本地复盘 · 不改广告账户 · 不对外发送</p>
          </div>
        </div>
        <div className="adops-header-side">
          <p role="status" className="adops-save-state">
            {saveStatus()}
          </p>
          <div className="adops-actions">
            <button
              type="button"
              onClick={exportReport}
              disabled={busy || needsReload || !draft.rows.length}
            >
              <Download size={15} aria-hidden="true" /> 导出 HTML 报告
            </button>
            <button
              type="button"
              className="adops-primary"
              onClick={submit}
              disabled={busy || needsReload || currentSaved}
            >
              <Save size={15} aria-hidden="true" /> 保存复盘
            </button>
          </div>
        </div>
      </header>

      {state.error && (
        <div role="alert" className="adops-alert adops-alert-global">
          <CircleAlert size={18} aria-hidden="true" />
          <div>
            <strong>{state.error.phase === 'save' ? '保存未完成' : '读取失败'}</strong>
            <p>{state.error.message}</p>
            {state.error.phase === 'save' && <p>当前编辑仍在此窗口中，可修正后重试。</p>}
            {needsReload && (
              <button type="button" onClick={() => void reloadVersion()}>
                <RotateCcw size={15} aria-hidden="true" /> 重新加载版本
              </button>
            )}
          </div>
        </div>
      )}

      {reloaded && (
        <div className="adops-notice adops-alert-global" role="status">
          <div>
            <p>已加载最新版本，当前编辑已保留。</p>
            <button type="button" onClick={adoptSaved}>
              采用已保存版本
            </button>
          </div>
        </div>
      )}

      <section
        className="adops-source adops-card"
        id="adops-source"
        aria-labelledby="adops-source-title"
      >
        <header className="adops-section-head">
          <div>
            <p className="adops-kicker">数据源</p>
            <h2 id="adops-source-title">导入投放明细</h2>
          </div>
          {draft.rows.length > 0 && (
            <p className="adops-meta">
              已应用 {formatCount(draft.rows.length)} 条
              {range ? ` · ${range.start} 至 ${range.end}` : ''}
              {draft.sourceName ? ` · 来源：${draft.sourceName}` : ''}
            </p>
          )}
        </header>
        <div className="adops-source-body">
          <div className="adops-source-main">
            <label className="adops-field">
              <span>投放数据（CSV 或 TSV）</span>
              <textarea
                aria-describedby={helpId}
                className="adops-raw"
                value={draft.sourceText}
                maxLength={MAX_SOURCE_CHARS}
                rows={6}
                onChange={(event) => changeSource(event.currentTarget.value)}
                placeholder={
                  '日期,计划,素材,费用,展示,点击,订单,收入\n2026-11-24,冬季外套,短视频A,1500.00,64000,1600,64,8960.00'
                }
              />
            </label>
            <p id={helpId} className="adops-hint">
              第一行表头需包含日期、计划、素材、费用、展示、点击、订单、收入。金额以元计。
            </p>
            {sourceUnapplied && (
              <p className="adops-warn" role="status">
                数据源有未应用的修改，请点击“应用导入”后再保存。
              </p>
            )}
            {importIssues.length > 0 && (
              <ul role="alert" className="adops-issues">
                {importIssues.slice(0, 6).map((issue, index) => (
                  <li key={`${issue.line}-${index}`}>
                    {issue.line > 0 ? `第 ${issue.line} 行：` : ''}
                    {issue.message}
                  </li>
                ))}
                {importIssues.length > 6 && (
                  <li>另有 {importIssues.length - 6} 个问题，请修正后重试。</li>
                )}
              </ul>
            )}
            {importNote && (
              <p className="adops-note" role="status">
                {importNote}
              </p>
            )}
            <details className="adops-help">
              <summary>格式与限制</summary>
              <p>
                支持逗号分隔 CSV、制表符分隔 TSV；表头也可使用 date、campaign、material、
                spend、impressions、clicks、orders、revenue。日期支持 YYYY-MM-DD、YYYY/M/D。
              </p>
              <p>
                单次最多 {formatCount(MAX_ROWS)} 行、
                {MAX_SOURCE_CHARS.toLocaleString('zh-CN')} 个字符；本地文件不超过 200 KiB。
                保存内容上限约 256 KiB，超出时请减少行数。
              </p>
            </details>
          </div>
          <div className="adops-source-side">
            <label className="adops-file">
              <FileUp size={16} aria-hidden="true" />
              <span>选择本地文件</span>
              <input
                type="file"
                accept=".csv,.tsv,.txt,text/csv,text/tab-separated-values,text/plain"
                onChange={(event) => void readFile(event)}
              />
            </label>
            <button type="button" className="adops-primary" onClick={applyImport}>
              <FileUp size={15} aria-hidden="true" /> 应用导入
            </button>
            {!draft.rows.length && (
              <button type="button" onClick={loadSample}>
                载入示例数据
              </button>
            )}
            <p className="adops-hint">
              导入会在本机解析并替换当前明细；原始文本会随复盘保存，供报告核对。
              {draft.importedAt && draft.rows.length > 0
                ? ` 导入时间：${new Date(draft.importedAt).toLocaleString('zh-CN')}。`
                : ''}
            </p>
          </div>
        </div>
      </section>

      {showValidation && (
        <div role="alert" className="adops-alert adops-alert-global">
          <CircleAlert size={18} aria-hidden="true" />
          <div>
            <strong>还不能保存或导出</strong>
            <ul id={validationId} className="adops-validation">
              {validationMessages.slice(0, 8).map((message, index) => (
                <li key={index}>{message}</li>
              ))}
            </ul>
            {validationMessages.length > 8 && (
              <p>另有 {validationMessages.length - 8} 项需要处理。</p>
            )}
          </div>
        </div>
      )}

      {actionError && (
        <div role="alert" className="adops-alert adops-alert-global">
          <CircleAlert size={18} aria-hidden="true" />
          <p>{actionError}</p>
        </div>
      )}

      {draft.rows.length === 0 ? (
        <EmptyState onSample={loadSample} />
      ) : (
        <>
          <div className="adops-layout">
            <main className="adops-main">
              <section className="adops-card" aria-labelledby="adops-overview-title">
                <header className="adops-section-head">
                  <div>
                    <p className="adops-kicker">复盘设置</p>
                    <h2 id="adops-overview-title">概览与对比窗口</h2>
                  </div>
                  <p className="adops-meta">
                    {formatCount(draft.rows.length)} 条明细
                    {range ? ` · ${range.start} 至 ${range.end}` : ''}
                  </p>
                </header>
                <div className="adops-fields">
                  <label className="adops-field adops-field-title">
                    <span>复盘名称</span>
                    <input
                      value={draft.title}
                      maxLength={MAX_TITLE}
                      aria-invalid={titleInvalid || undefined}
                      aria-describedby={titleInvalid ? validationId : undefined}
                      onChange={(event) => setDraft({ ...draft, title: event.currentTarget.value })}
                    />
                  </label>
                  <fieldset className="adops-window">
                    <legend>当前窗口</legend>
                    <label>
                      <span>开始</span>
                      <input
                        type="date"
                        aria-label="当前窗口开始"
                        value={draft.current.start}
                        aria-invalid={currentDatesInvalid || undefined}
                        onChange={(event) =>
                          setWindowValue('current', 'start', event.currentTarget.value)
                        }
                      />
                    </label>
                    <label>
                      <span>结束</span>
                      <input
                        type="date"
                        aria-label="当前窗口结束"
                        value={draft.current.end}
                        aria-invalid={currentDatesInvalid || undefined}
                        onChange={(event) =>
                          setWindowValue('current', 'end', event.currentTarget.value)
                        }
                      />
                    </label>
                  </fieldset>
                  <fieldset className="adops-window">
                    <legend>对比窗口</legend>
                    <label>
                      <span>开始</span>
                      <input
                        type="date"
                        aria-label="对比窗口开始"
                        value={draft.baseline.start}
                        aria-invalid={baselineDatesInvalid || undefined}
                        onChange={(event) =>
                          setWindowValue('baseline', 'start', event.currentTarget.value)
                        }
                      />
                    </label>
                    <label>
                      <span>结束</span>
                      <input
                        type="date"
                        aria-label="对比窗口结束"
                        value={draft.baseline.end}
                        aria-invalid={baselineDatesInvalid || undefined}
                        onChange={(event) =>
                          setWindowValue('baseline', 'end', event.currentTarget.value)
                        }
                      />
                    </label>
                  </fieldset>
                </div>
                <div className="adops-window-foot">
                  <button type="button" onClick={resetWindows}>
                    <RotateCcw size={15} aria-hidden="true" /> 按数据日期重设窗口
                  </button>
                  <p className="adops-hint">
                    当前：{windowLabel(draft.current)}；对比：{windowLabel(draft.baseline)}。
                  </p>
                </div>
                <dl className="adops-kpis" aria-label="关键指标">
                  <Kpi
                    label="费用"
                    value={formatMoney(comparison.current.spendCents)}
                    baseline={formatMoney(comparison.baseline.spendCents)}
                    change={metricChangeText(
                      'money',
                      comparison.current.spendCents,
                      comparison.baseline.spendCents,
                    )}
                    tone={
                      comparison.spendDelta > 0
                        ? 'cost'
                        : comparison.spendDelta < 0
                          ? 'good'
                          : 'neutral'
                    }
                  />
                  <Kpi
                    label="成交收入"
                    value={formatMoney(comparison.current.revenueCents)}
                    baseline={formatMoney(comparison.baseline.revenueCents)}
                    change={metricChangeText(
                      'money',
                      comparison.current.revenueCents,
                      comparison.baseline.revenueCents,
                    )}
                    tone={compareTone(
                      comparison.current.revenueCents,
                      comparison.baseline.revenueCents,
                    )}
                  />
                  <Kpi
                    label="订单"
                    value={formatCount(comparison.current.orders)}
                    baseline={formatCount(comparison.baseline.orders)}
                    change={metricChangeText(
                      'count',
                      comparison.current.orders,
                      comparison.baseline.orders,
                    )}
                    tone={compareTone(comparison.current.orders, comparison.baseline.orders)}
                  />
                  <Kpi
                    label="展示"
                    value={formatCount(comparison.current.impressions)}
                    baseline={formatCount(comparison.baseline.impressions)}
                    change={metricChangeText(
                      'count',
                      comparison.current.impressions,
                      comparison.baseline.impressions,
                    )}
                    tone="neutral"
                  />
                  <Kpi
                    label="点击"
                    value={formatCount(comparison.current.clicks)}
                    baseline={formatCount(comparison.baseline.clicks)}
                    change={metricChangeText(
                      'count',
                      comparison.current.clicks,
                      comparison.baseline.clicks,
                    )}
                    tone="neutral"
                  />
                  <Kpi
                    label="ROAS"
                    value={formatMetricValue('ratio', comparison.currentMetrics.roas)}
                    baseline={formatMetricValue('ratio', comparison.baselineMetrics.roas)}
                    change={metricChangeText(
                      'ratio',
                      comparison.currentMetrics.roas,
                      comparison.baselineMetrics.roas,
                    )}
                    tone={compareTone(
                      comparison.currentMetrics.roas,
                      comparison.baselineMetrics.roas,
                    )}
                  />
                  <Kpi
                    label="CTR（点击率）"
                    value={formatMetricValue('percent', comparison.currentMetrics.ctr)}
                    baseline={formatMetricValue('percent', comparison.baselineMetrics.ctr)}
                    change={metricChangeText(
                      'percent',
                      comparison.currentMetrics.ctr,
                      comparison.baselineMetrics.ctr,
                    )}
                    tone={compareTone(
                      comparison.currentMetrics.ctr,
                      comparison.baselineMetrics.ctr,
                    )}
                  />
                  <Kpi
                    label="CPA（成交成本）"
                    value={formatMetricValue('money', comparison.currentMetrics.cpaCents)}
                    baseline={formatMetricValue('money', comparison.baselineMetrics.cpaCents)}
                    change={metricChangeText(
                      'money',
                      comparison.currentMetrics.cpaCents,
                      comparison.baselineMetrics.cpaCents,
                    )}
                    tone={compareTone(
                      comparison.currentMetrics.cpaCents,
                      comparison.baselineMetrics.cpaCents,
                      false,
                    )}
                  />
                </dl>
              </section>

              <section className="adops-card" aria-labelledby="adops-explain-title">
                <header className="adops-section-head">
                  <div>
                    <p className="adops-kicker">归因</p>
                    <h2 id="adops-explain-title">变化解读</h2>
                  </div>
                  <p className="adops-meta">对比窗口：{windowLabel(draft.baseline)}</p>
                </header>
                <div className="adops-explain" role="group" aria-label="变化解读">
                  <p>{explanation.campaign}</p>
                  {explanation.material && <p>{explanation.material}</p>}
                </div>
              </section>
            </main>

            <aside className="adops-rail">
              <section className="adops-card" aria-labelledby="adops-whatif-title">
                <header className="adops-section-head">
                  <div>
                    <p className="adops-kicker">试算</p>
                    <h2 id="adops-whatif-title">调整预算试算</h2>
                  </div>
                  <Calculator size={18} aria-hidden="true" className="adops-section-icon" />
                </header>
                <p className="adops-hint">
                  按当前窗口各计划的实际效率等比例估算，金额取整到分；不会修改广告账户，也不代表平台承诺。
                </p>
                {campaignOptions.length > 0 ? (
                  <form className="adops-edit-form" onSubmit={addEdit}>
                    <label className="adops-field">
                      <span>试算计划</span>
                      <select
                        aria-label="试算计划"
                        value={selectedCampaign}
                        onChange={(event) => {
                          setEditCampaign(event.currentTarget.value);
                          setEditError('');
                        }}
                      >
                        {campaignOptions.map((campaign) => (
                          <option key={campaign} value={campaign}>
                            {campaign}
                          </option>
                        ))}
                      </select>
                    </label>
                    <div className="adops-edit-grid">
                      <label className="adops-field">
                        <span>调整方式</span>
                        <select
                          aria-label="调整方式"
                          value={editMode}
                          onChange={(event) => {
                            setEditMode(
                              event.currentTarget.value === 'percent' ? 'percent' : 'amount',
                            );
                            setEditError('');
                          }}
                        >
                          <option value="amount">按金额</option>
                          <option value="percent">按比例</option>
                        </select>
                      </label>
                      <label className="adops-field">
                        <span>{editMode === 'amount' ? '调整数值（元）' : '调整数值（%）'}</span>
                        <input
                          aria-label={editMode === 'amount' ? '调整数值（元）' : '调整数值（%）'}
                          inputMode="decimal"
                          value={editValue}
                          onChange={(event) => {
                            setEditValue(event.currentTarget.value);
                            setEditError('');
                          }}
                          placeholder={editMode === 'amount' ? '例如 -300' : '例如 10'}
                        />
                      </label>
                    </div>
                    <label className="adops-field">
                      <span>调整说明（选填）</span>
                      <input
                        aria-label="调整说明"
                        value={editNote}
                        maxLength={MAX_NOTE}
                        onChange={(event) => setEditNote(event.currentTarget.value)}
                      />
                    </label>
                    <button
                      type="submit"
                      className="adops-primary"
                      disabled={draft.edits.length >= MAX_EDITS}
                    >
                      <Plus size={15} aria-hidden="true" /> 添加试算
                    </button>
                    {draft.edits.length >= MAX_EDITS && (
                      <p className="adops-hint">试算调整最多 {MAX_EDITS} 条。</p>
                    )}
                    {editError && (
                      <p role="alert" className="adops-error">
                        {editError}
                      </p>
                    )}
                  </form>
                ) : (
                  <p className="adops-hint">当前窗口没有带费用的计划可供试算。</p>
                )}

                {draft.edits.length > 0 && (
                  <ul className="adops-edit-list" aria-label="已添加的试算调整">
                    {draft.edits.map((edit) => (
                      <li key={edit.id}>
                        <div>
                          <strong>{edit.campaign}</strong>
                          <span>
                            费用调整{' '}
                            {edit.mode === 'amount' ? `${edit.value} 元` : `${edit.value}%`}
                          </span>
                          {edit.note && <p>{edit.note}</p>}
                        </div>
                        <button
                          type="button"
                          className="adops-icon-button"
                          aria-label={`移除试算：${edit.campaign}`}
                          title="移除试算"
                          onClick={() => removeEdit(edit.id)}
                        >
                          <Trash2 size={15} aria-hidden="true" />
                        </button>
                      </li>
                    ))}
                  </ul>
                )}

                {draft.edits.length > 0 ? (
                  <div className="adops-projection" role="group" aria-label="试算结果">
                    <dl>
                      <div>
                        <dt>调整后费用</dt>
                        <dd>{formatMoney(projection.spendCents)}</dd>
                      </div>
                      <div>
                        <dt>预计成交收入</dt>
                        <dd>{formatMoney(projection.revenueCents)}</dd>
                      </div>
                      <div>
                        <dt>预计订单</dt>
                        <dd>{formatCount(projection.orders)}</dd>
                      </div>
                      <div>
                        <dt>预计 ROAS</dt>
                        <dd>{formatRoas(projection.roas)}</dd>
                      </div>
                    </dl>
                    <p className="adops-hint">
                      较当前：费用{' '}
                      {formatSignedMoney(projection.spendCents - comparison.current.spendCents)}，
                      收入{' '}
                      {formatSignedMoney(projection.revenueCents - comparison.current.revenueCents)}
                      ， 订单 {formatSignedCount(projection.orders - comparison.current.orders)}。
                    </p>
                    {editedForecasts.length > 0 ? (
                      <div className="adops-table-wrap adops-table-compact">
                        <table>
                          <caption className="adops-sr-only">调整计划预估</caption>
                          <thead>
                            <tr>
                              <th scope="col">计划</th>
                              <th scope="col">当前费用</th>
                              <th scope="col">调整后费用</th>
                              <th scope="col">预计收入</th>
                              <th scope="col">预计订单</th>
                            </tr>
                          </thead>
                          <tbody>
                            {editedForecasts.map((forecast) => (
                              <tr key={forecast.campaign}>
                                <th scope="row">{forecast.campaign}</th>
                                <td>{formatMoney(forecast.currentSpendCents)}</td>
                                <td>{formatMoney(forecast.plannedSpendCents)}</td>
                                <td>{formatMoney(forecast.plannedRevenueCents)}</td>
                                <td>{formatCount(forecast.plannedOrders)}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    ) : (
                      <p className="adops-warn">试算调整未匹配当前窗口的费用明细。</p>
                    )}
                    {missingEdits > 0 && (
                      <p className="adops-warn">
                        有 {missingEdits} 条试算调整未通过校验或未匹配当前窗口，未计入预估。
                      </p>
                    )}
                  </div>
                ) : (
                  <p className="adops-hint">添加调整后显示预估结果。</p>
                )}
              </section>

              <section className="adops-card" aria-labelledby="adops-review-title">
                <header className="adops-section-head">
                  <div>
                    <p className="adops-kicker">人工确认</p>
                    <h2 id="adops-review-title">待办清单</h2>
                  </div>
                  <ListChecks size={18} aria-hidden="true" className="adops-section-icon" />
                </header>
                <p className="adops-hint">
                  待处理 {pending} 项 · 已完成 {done} 项。待办随复盘保存，不会自动改动投放。
                </p>

                <div>
                  <h3 className="adops-subhead">数据建议</h3>
                  {suggestions.length > 0 ? (
                    <ul className="adops-suggestions">
                      {suggestions.map((suggestion) => {
                        const added = addedKeys.has(suggestion.key);
                        return (
                          <li key={suggestion.key}>
                            <div>
                              <strong>{suggestion.title}</strong>
                              <p>{suggestion.detail}</p>
                            </div>
                            <button
                              type="button"
                              className="adops-small"
                              disabled={added || draft.reviews.length >= MAX_REVIEWS}
                              aria-label={`加入待办：${suggestion.title}`}
                              onClick={() => addSuggestion(suggestion)}
                            >
                              {added ? (
                                '已加入待办'
                              ) : (
                                <>
                                  <Plus size={14} aria-hidden="true" /> 加入待办
                                </>
                              )}
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  ) : (
                    <p className="adops-hint">当前窗口没有需要自动提示的异常。</p>
                  )}
                </div>

                <div>
                  <h3 className="adops-subhead">待办清单</h3>
                  {draft.reviews.length > 0 ? (
                    <ul className="adops-review-list">
                      {[...draft.reviews]
                        .sort((left, right) =>
                          left.status === right.status ? 0 : left.status === 'pending' ? -1 : 1,
                        )
                        .map((item) => (
                          <li key={item.id} className="adops-review" data-status={item.status}>
                            <div className="adops-review-head">
                              <span className="adops-chip" data-status={item.status}>
                                {item.status === 'pending' ? '待处理' : '已完成'}
                              </span>
                              <strong>{item.title}</strong>
                            </div>
                            {item.detail && <p>{item.detail}</p>}
                            <div className="adops-review-foot">
                              <label className="adops-owner">
                                <span>负责人</span>
                                <input
                                  aria-label={`${item.title} 负责人`}
                                  value={item.owner}
                                  maxLength={MAX_OWNER}
                                  aria-invalid={attempted && !item.owner.trim() ? true : undefined}
                                  onChange={(event) =>
                                    patchReview(item.id, { owner: event.currentTarget.value })
                                  }
                                />
                              </label>
                              <button
                                type="button"
                                className="adops-small"
                                aria-label={`${
                                  item.status === 'pending' ? '标记完成' : '重新打开'
                                }：${item.title}`}
                                onClick={() =>
                                  patchReview(item.id, {
                                    status: item.status === 'pending' ? 'done' : 'pending',
                                  })
                                }
                              >
                                <Check size={14} aria-hidden="true" />
                                {item.status === 'pending' ? '标记完成' : '重新打开'}
                              </button>
                              <button
                                type="button"
                                className="adops-icon-button"
                                aria-label={`移除待办：${item.title}`}
                                title="移除待办"
                                onClick={() => removeReview(item.id)}
                              >
                                <Trash2 size={15} aria-hidden="true" />
                              </button>
                            </div>
                          </li>
                        ))}
                    </ul>
                  ) : (
                    <p className="adops-hint">还没有待办。可从建议加入或手动添加。</p>
                  )}
                </div>

                {reviewError && (
                  <p role="alert" className="adops-error">
                    {reviewError}
                  </p>
                )}

                <details className="adops-manual">
                  <summary>手动添加待办</summary>
                  <form onSubmit={addManualReview}>
                    <label className="adops-field">
                      <span>待办事项</span>
                      <input
                        value={reviewTitle}
                        maxLength={MAX_REVIEW_TEXT}
                        onChange={(event) => setReviewTitle(event.currentTarget.value)}
                      />
                    </label>
                    <label className="adops-field">
                      <span>待办说明（选填）</span>
                      <textarea
                        rows={2}
                        value={reviewDetail}
                        maxLength={MAX_REVIEW_TEXT}
                        onChange={(event) => setReviewDetail(event.currentTarget.value)}
                      />
                    </label>
                    <label className="adops-field">
                      <span>负责人</span>
                      <input
                        value={reviewOwner}
                        maxLength={MAX_OWNER}
                        onChange={(event) => setReviewOwner(event.currentTarget.value)}
                      />
                    </label>
                    <button type="submit" className="adops-primary">
                      <Plus size={15} aria-hidden="true" /> 添加待办
                    </button>
                  </form>
                </details>
              </section>
            </aside>
          </div>

          <section className="adops-wide adops-card" aria-labelledby="adops-breakdown-title">
            <header className="adops-section-head">
              <div>
                <p className="adops-kicker">归因明细</p>
                <h2 id="adops-breakdown-title">按计划与素材核对变化</h2>
              </div>
              <ClipboardList size={18} aria-hidden="true" className="adops-section-icon" />
            </header>
            <div className="adops-breakdown-grid">
              <div>
                <h3 className="adops-subhead">计划维度</h3>
                <BreakdownTable dimension="campaign" rows={campaignGroups} />
              </div>
              <div>
                <h3 className="adops-subhead">素材维度</h3>
                <BreakdownTable dimension="material" rows={materialGroups} />
              </div>
            </div>
          </section>

          <section
            className="adops-wide adops-wide-last adops-card"
            aria-labelledby="adops-detail-title"
          >
            <header className="adops-section-head">
              <div>
                <p className="adops-kicker">证据</p>
                <h2 id="adops-detail-title">投放明细</h2>
              </div>
              <p className="adops-meta">
                共 {formatCount(draft.rows.length)} 条；筛选后 {formatCount(filteredRows.length)} 条
                {filteredRows.length > DETAIL_LIMIT
                  ? `，仅显示前 ${formatCount(DETAIL_LIMIT)} 条`
                  : ''}
              </p>
            </header>
            <div className="adops-filter">
              <label className="adops-field">
                <span>筛选计划或素材</span>
                <input
                  value={detailQuery}
                  onChange={(event) => setDetailQuery(event.currentTarget.value)}
                  placeholder="输入名称片段"
                />
              </label>
              {detailQuery && (
                <button type="button" onClick={() => setDetailQuery('')}>
                  清除筛选
                </button>
              )}
            </div>
            <div className="adops-table-wrap adops-table-tall">
              <table>
                <caption className="adops-sr-only">投放明细</caption>
                <thead>
                  <tr>
                    <th scope="col">日期</th>
                    <th scope="col">计划</th>
                    <th scope="col">素材</th>
                    <th scope="col">费用</th>
                    <th scope="col">展示</th>
                    <th scope="col">点击</th>
                    <th scope="col">订单</th>
                    <th scope="col">收入</th>
                    <th scope="col">ROAS</th>
                  </tr>
                </thead>
                <tbody>
                  {shownRows.length > 0 ? (
                    shownRows.map((row) => (
                      <tr key={row.id}>
                        <td>{row.date}</td>
                        <th scope="row">{row.campaign}</th>
                        <td>{row.material}</td>
                        <td>{formatMoney(row.spendCents)}</td>
                        <td>{formatCount(row.impressions)}</td>
                        <td>{formatCount(row.clicks)}</td>
                        <td>{formatCount(row.orders)}</td>
                        <td>{formatMoney(row.revenueCents)}</td>
                        <td>
                          {formatRoas(
                            row.spendCents > 0 ? row.revenueCents / row.spendCents : null,
                          )}
                        </td>
                      </tr>
                    ))
                  ) : (
                    <tr>
                      <td colSpan={9}>没有匹配的明细。</td>
                    </tr>
                  )}
                </tbody>
                <tfoot>
                  <tr>
                    <th scope="row" colSpan={3}>
                      筛选中合计（{formatCount(filteredRows.length)} 条）
                    </th>
                    <td>{formatMoney(filteredTotals.spendCents)}</td>
                    <td>{formatCount(filteredTotals.impressions)}</td>
                    <td>{formatCount(filteredTotals.clicks)}</td>
                    <td>{formatCount(filteredTotals.orders)}</td>
                    <td>{formatMoney(filteredTotals.revenueCents)}</td>
                    <td>
                      {formatRoas(
                        filteredTotals.spendCents > 0
                          ? filteredTotals.revenueCents / filteredTotals.spendCents
                          : null,
                      )}
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>
            <p className="adops-hint">完整明细、原始数据和全部试算/待办会写入导出的 HTML 报告。</p>
          </section>
        </>
      )}
    </>
  );
}

function Kpi({
  label,
  value,
  baseline,
  change,
  tone,
}: {
  label: string;
  value: string;
  baseline: string;
  change: string;
  tone: KpiTone;
}) {
  return (
    <div className="adops-kpi" data-tone={tone}>
      <dt>{label}</dt>
      <dd>
        <strong>{value}</strong>
        <span>
          对比 {baseline} · {change}
        </span>
      </dd>
    </div>
  );
}

function compareTone(
  current: number | null,
  baseline: number | null,
  higherIsBetter = true,
): KpiTone {
  if (current === null || baseline === null || current === baseline) return 'neutral';
  return current > baseline === higherIsBetter ? 'good' : 'bad';
}

function BreakdownTable({
  dimension,
  rows,
}: {
  dimension: 'campaign' | 'material';
  rows: BreakdownRow[];
}) {
  const caption = dimension === 'campaign' ? '计划维度变化' : '素材维度变化';
  if (!rows.length) {
    return (
      <p className="adops-hint">
        两个窗口都没有可归因的{dimension === 'campaign' ? '计划' : '素材'}明细。
      </p>
    );
  }
  return (
    <div className="adops-table-wrap">
      <table>
        <caption className="adops-sr-only">{caption}</caption>
        <thead>
          <tr>
            <th scope="col">名称</th>
            <th scope="col">当前费用</th>
            <th scope="col">对比费用</th>
            <th scope="col">费用变化</th>
            <th scope="col">当前收入</th>
            <th scope="col">收入变化</th>
            <th scope="col">当前订单</th>
            <th scope="col">订单变化</th>
            <th scope="col">当前 ROAS</th>
            <th scope="col">对比 ROAS</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.name}>
              <th scope="row">{row.name}</th>
              <td>{formatMoney(row.current.spendCents)}</td>
              <td>{formatMoney(row.baseline.spendCents)}</td>
              <td
                className={
                  row.spendDelta > 0 ? 'adops-cost' : row.spendDelta < 0 ? 'adops-save' : ''
                }
              >
                {formatSignedMoney(row.spendDelta)}
              </td>
              <td>{formatMoney(row.current.revenueCents)}</td>
              <td
                className={
                  row.revenueDelta > 0 ? 'adops-gain' : row.revenueDelta < 0 ? 'adops-loss' : ''
                }
              >
                {formatSignedMoney(row.revenueDelta)}
              </td>
              <td>{formatCount(row.current.orders)}</td>
              <td
                className={
                  row.ordersDelta > 0 ? 'adops-gain' : row.ordersDelta < 0 ? 'adops-loss' : ''
                }
              >
                {formatSignedCount(row.ordersDelta)}
              </td>
              <td>{formatRoas(row.currentRoas)}</td>
              <td>{formatRoas(row.baselineRoas)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function EmptyState({ onSample }: { onSample: () => void }) {
  return (
    <section className="adops-empty adops-card" aria-labelledby="adops-empty-title">
      <Megaphone size={30} aria-hidden="true" />
      <p className="adops-kicker">开始</p>
      <h2 id="adops-empty-title">从一份投放明细开始</h2>
      <p>
        在上方粘贴 CSV/TSV
        或选择本地文件。第一行需包含日期、计划、素材、费用、展示、点击、订单、收入。
      </p>
      <p className="adops-hint">
        数据只在本机整理；不会连接广告平台、修改广告账户或对外发送。载入示例后可先走通对比、试算、待办与报告。
      </p>
      <div className="adops-empty-actions">
        <button type="button" className="adops-primary" onClick={onSample}>
          <FileUp size={15} aria-hidden="true" /> 用示例数据开始
        </button>
        <a href="#adops-source">去粘贴数据</a>
      </div>
    </section>
  );
}
