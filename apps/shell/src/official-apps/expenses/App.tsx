import { useId, useMemo, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  ClipboardCheck,
  Download,
  FileUp,
  Plus,
  ReceiptText,
  RotateCcw,
  Save,
  Trash2,
} from 'lucide-react';
import { useSessionStore } from '../../session/sessionStore';
import { saveBlobDownload } from '../../shell/documentPreview';
import { useOfficialAppState } from '../useOfficialAppState';
import {
  MAX_CLAIMS,
  MAX_CLAIM_TITLE,
  MAX_EVIDENCE,
  MAX_EVIDENCE_BODY,
  MAX_REFERENCE,
  actionLabels,
  buildExpenseCsv,
  claimLines,
  claimTotal,
  createClaim,
  decodeExpenseBook,
  deleteClaim,
  deleteLine,
  emptyBook,
  expenseFileName,
  findDuplicates,
  formatCents,
  formatTimestamp,
  importExpenseText,
  linePositions,
  prepareExpenseSave,
  removeLineFromClaim,
  sampleCsv,
  statusLabels,
  statusOrder,
  transitionClaim,
  unassignedLines,
  type DuplicateNote,
  type ExpenseActionName,
  type ExpenseBook,
  type ExpenseClaim,
} from './expenses';
import { expensesAppId } from './manifest';
import './expenses.css';

type ExpenseState = ReturnType<typeof useOfficialAppState<ExpenseBook>>;
type ImportFeedback = {
  kind: 'info' | 'success' | 'warning' | 'error';
  title: string;
  messages: string[];
};

export default function App() {
  const state = useOfficialAppState(expensesAppId, decodeExpenseBook);
  return (
    <div className="expenses-app">
      {state.data && state.scopeKey !== null ? (
        <ExpenseDesk key={state.scopeKey} initial={state.data} state={state} />
      ) : (
        <ExpenseStart state={state} />
      )}
    </div>
  );
}

function ExpenseStart({ state }: { state: ExpenseState }) {
  return (
    <section className="exp-start">
      <ReceiptText size={30} aria-hidden="true" />
      <h1>发票报销工具</h1>
      <p>导入本地票据 CSV 或文本，查重、分组并记录本地审批与报销状态。</p>
      {state.error ? (
        <div className="exp-start-status">
          <p role="alert">{state.error.message}</p>
          <button type="button" onClick={() => void state.reload()}>
            <RotateCcw size={15} aria-hidden="true" /> 重新加载
          </button>
        </div>
      ) : (
        <p role="status" className="exp-start-status">
          {state.status === 'unavailable' ? '当前账号无法访问报销记录。' : '正在加载报销记录…'}
        </p>
      )}
    </section>
  );
}

function ExpenseDesk({ initial, state }: { initial: ExpenseBook; state: ExpenseState }) {
  const [book, setBook] = useState<ExpenseBook>(initial);
  const [importText, setImportText] = useState('');
  const [importName, setImportName] = useState('粘贴文本');
  const [importFeedback, setImportFeedback] = useState<ImportFeedback | null>(null);
  const [intakeMessage, setIntakeMessage] = useState('');
  const [claimTitle, setClaimTitle] = useState('');
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set<string>());
  const [approvalChecks, setApprovalChecks] = useState<Record<string, boolean>>({});
  const [references, setReferences] = useState<Record<string, string>>({});
  const [claimAlerts, setClaimAlerts] = useState<Record<string, string>>({});
  const [saveAlert, setSaveAlert] = useState('');
  const [reloaded, setReloaded] = useState(false);
  const actor = useSessionStore((session) => session.user?.displayName?.trim() || '本机用户');
  const importHintId = useId();
  const poolId = useId();
  const claimsId = useId();

  const duplicates = useMemo(() => findDuplicates(book.lines), [book.lines]);
  const positions = useMemo(() => linePositions(book), [book]);
  const unassigned = useMemo(() => unassignedLines(book), [book]);
  const evidenceNames = useMemo(
    () => new Map(book.evidence.map((source) => [source.id, source.name] as const)),
    [book.evidence],
  );
  const dirty = !state.data || JSON.stringify(book) !== JSON.stringify(state.data);
  const busy = state.status === 'saving' || state.status === 'loading';
  const needsReload =
    state.status === 'conflict' || state.error?.phase === 'load' || state.error?.kind === 'decode';
  const unassignedTotal = unassigned.reduce((sum, line) => sum + line.amountCents, 0);
  const selectedTotal = unassigned.reduce(
    (sum, line) => (selected.has(line.id) ? sum + line.amountCents : sum),
    0,
  );
  const saveStatus =
    state.status === 'saving'
      ? '正在保存…'
      : state.status === 'loading'
        ? '正在加载…'
        : dirty
          ? '有未保存的改动'
          : state.revision !== null
            ? '报销记录已保存'
            : '尚未保存';

  function rememberIntakeMessage(message: string) {
    setIntakeMessage(message);
  }

  function updateBook(next: ExpenseBook) {
    setBook(next);
    setIntakeMessage('');
    setSaveAlert('');
    setReloaded(false);
  }

  function toggleSelected(id: string) {
    setSelected((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function forgetSelected(id: string) {
    setSelected((previous) => {
      if (!previous.has(id)) return previous;
      const next = new Set(previous);
      next.delete(id);
      return next;
    });
  }

  function pickSample() {
    setImportText(sampleCsv);
    setImportName('示例票据（合成）');
    setImportFeedback({
      kind: 'info',
      title: '已填入合成示例',
      messages: ['示例数据仅用于试用，不代表真实发票。核对后可导入。'],
    });
  }

  async function pickFile(event: ChangeEvent<HTMLInputElement>) {
    const input = event.currentTarget;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    if (file.size > 128 * 1024) {
      setImportFeedback({
        kind: 'error',
        title: '文件过大',
        messages: ['请选择不超过 128 KiB 的 CSV 或文本文件。'],
      });
      return;
    }
    if (!/\.(csv|tsv|txt)$/i.test(file.name)) {
      setImportFeedback({
        kind: 'error',
        title: '文件类型不支持',
        messages: ['请选择 .csv、.tsv 或 .txt 文件。'],
      });
      return;
    }
    try {
      const text = await file.text();
      if (text.length > MAX_EVIDENCE_BODY) {
        setImportFeedback({
          kind: 'error',
          title: '文件内容过长',
          messages: [`单次导入原文不得超过 ${MAX_EVIDENCE_BODY} 字符，请拆分后导入。`],
        });
        return;
      }
      setImportText(text);
      setImportName(file.name);
      setImportFeedback({
        kind: 'info',
        title: `已读取 ${file.name}`,
        messages: ['请核对内容后点击「导入票据」。'],
      });
    } catch {
      setImportFeedback({
        kind: 'error',
        title: '无法读取文件',
        messages: ['请重新选择文件，或把内容粘贴到下方文本框。'],
      });
    }
  }

  function runImport(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!importText.trim()) {
      setImportFeedback({
        kind: 'error',
        title: '没有可导入的内容',
        messages: ['请选择 CSV 文件，或粘贴票据文本。'],
      });
      return;
    }
    const result = importExpenseText(book, importText, importName, new Date().toISOString());
    if (!result.ok) {
      setImportFeedback({ kind: 'error', title: '未能导入票据', messages: result.errors });
      return;
    }
    setBook(result.book);
    setImportText('');
    setSelected(new Set<string>());
    setIntakeMessage('');
    setReloaded(false);
    const messages = [...result.warnings];
    if (result.duplicateCount) {
      messages.push(
        `有 ${result.duplicateCount} 条票据被标记为疑似重复，请在票据池中核对后再提交。`,
      );
    }
    setImportFeedback({
      kind: messages.length ? 'warning' : 'success',
      title: `已导入 ${result.imported} 条票据，原文已保留`,
      messages,
    });
  }

  function makeClaim(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const result = createClaim(book, claimTitle, [...selected], new Date().toISOString());
    if (!result.ok) {
      rememberIntakeMessage(result.reason);
      return;
    }
    updateBook(result.book);
    setClaimTitle('');
    setSelected(new Set<string>());
  }

  function removePoolLine(lineId: string) {
    const result = deleteLine(book, lineId);
    if (!result.ok) {
      rememberIntakeMessage(result.reason);
      return;
    }
    updateBook(result.book);
    forgetSelected(lineId);
  }

  function removeClaimLine(claimId: string, lineId: string) {
    const result = removeLineFromClaim(book, claimId, lineId);
    if (!result.ok) {
      rememberIntakeMessage(result.reason);
      return;
    }
    updateBook(result.book);
  }

  function removeClaim(claimId: string) {
    const result = deleteClaim(book, claimId);
    if (!result.ok) {
      rememberIntakeMessage(result.reason);
      return;
    }
    updateBook(result.book);
  }

  function act(claimId: string, action: ExpenseActionName) {
    const result = transitionClaim(book, {
      claimId,
      action,
      actor,
      at: new Date().toISOString(),
      confirmChecked: approvalChecks[claimId] === true,
      reference: references[claimId] ?? '',
    });
    if (!result.ok) {
      setClaimAlerts((previous) => ({ ...previous, [claimId]: result.reason }));
      return;
    }
    setBook(result.book);
    setClaimAlerts((previous) => {
      if (!(claimId in previous)) return previous;
      const next = { ...previous };
      delete next[claimId];
      return next;
    });
    setReloaded(false);
  }

  async function saveBook() {
    setSaveAlert('');
    let payload: ExpenseBook;
    try {
      payload = prepareExpenseSave(book);
    } catch (error) {
      setSaveAlert(error instanceof Error ? error.message : '保存前校验失败，请重试。');
      return;
    }
    const saved = await state.save(payload);
    if (saved) setReloaded(false);
  }

  async function reloadVersion() {
    const latest = await state.reload();
    setReloaded(latest !== null);
  }

  function adoptSaved() {
    if (!state.data) return;
    setBook(state.data);
    setSelected(new Set<string>());
    setClaimTitle('');
    setClaimAlerts({});
    setApprovalChecks({});
    setReferences({});
    setIntakeMessage('');
    setReloaded(false);
  }

  function clearRecord() {
    if (
      !window.confirm('清空全部票据、分组、导入原文和本地操作记录？此操作不可撤销，请先导出记录。')
    ) {
      return;
    }
    setBook(emptyBook());
    setImportText('');
    setImportName('粘贴文本');
    setImportFeedback(null);
    setIntakeMessage('');
    setClaimTitle('');
    setSelected(new Set<string>());
    setApprovalChecks({});
    setReferences({});
    setClaimAlerts({});
    setSaveAlert('');
    setReloaded(false);
  }

  function exportRecord() {
    const csv = buildExpenseCsv(book);
    saveBlobDownload(
      new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' }),
      expenseFileName(new Date()),
    );
  }

  return (
    <>
      <header className="exp-toolbar">
        <div className="exp-brand">
          <ReceiptText size={25} aria-hidden="true" />
          <div>
            <h1>发票报销工具</h1>
            <p role="status">{saveStatus}</p>
          </div>
        </div>
        <div className="exp-toolbar-actions">
          <button
            type="button"
            className="exp-export"
            disabled={!book.lines.length}
            onClick={exportRecord}
          >
            <Download size={15} aria-hidden="true" /> 导出记录
          </button>
          <button
            type="button"
            className="exp-primary"
            disabled={busy || needsReload || !dirty}
            onClick={() => void saveBook()}
          >
            <Save size={15} aria-hidden="true" /> 保存记录
          </button>
        </div>
      </header>

      <div className="exp-notices">
        {state.error && (
          <div className="exp-alert" role="alert">
            <p>{state.error.message}</p>
            {needsReload && (
              <button type="button" onClick={() => void reloadVersion()}>
                <RotateCcw size={15} aria-hidden="true" /> 重新加载版本
              </button>
            )}
          </div>
        )}
        {saveAlert && (
          <div className="exp-alert" role="alert">
            <p>{saveAlert}</p>
          </div>
        )}
        {reloaded && (
          <div className="exp-reloaded">
            <p role="status">已加载最新版本，当前编辑仍保留。</p>
            <button type="button" onClick={adoptSaved}>
              采用已保存记录
            </button>
          </div>
        )}
      </div>

      <div className="exp-layout">
        <div className="exp-intake">
          <section className="exp-panel exp-import-panel" aria-labelledby="exp-import-title">
            <div className="exp-section-head">
              <h2 id="exp-import-title">导入票据</h2>
              <span className="exp-count">
                {book.evidence.length}/{MAX_EVIDENCE} 份原文
              </span>
            </div>
            <form className="exp-import" onSubmit={runImport}>
              <div className="exp-import-actions">
                <label className="exp-file-picker">
                  <FileUp size={15} aria-hidden="true" />
                  <span>选择票据文件</span>
                  <input
                    type="file"
                    accept=".csv,.tsv,.txt,text/csv,text/plain"
                    aria-label="选择票据文件"
                    onChange={(event) => void pickFile(event)}
                  />
                </label>
                <button type="button" className="exp-secondary" onClick={pickSample}>
                  载入示例 CSV
                </button>
              </div>
              <label className="exp-field">
                <span>粘贴票据 CSV 或文本</span>
                <textarea
                  value={importText}
                  maxLength={MAX_EVIDENCE_BODY}
                  rows={6}
                  spellCheck={false}
                  aria-describedby={importHintId}
                  placeholder={'日期,商户,金额,发票号\n2026-11-02,示例宾馆,680.00,DEMO-001'}
                  onChange={(event) => setImportText(event.currentTarget.value)}
                />
              </label>
              <p className="exp-hint" id={importHintId}>
                必需列：日期、商户、金额；可选：发票号、类别、事由。支持逗号或制表符分隔，原文会随记录保存。
              </p>
              <div className="exp-import-submit">
                <button type="submit" className="exp-primary" disabled={busy}>
                  <FileUp size={15} aria-hidden="true" /> 导入票据
                </button>
                <span className="exp-source">当前来源：{importName}</span>
              </div>
              {importFeedback && (
                <div
                  className={`exp-feedback exp-feedback-${importFeedback.kind}`}
                  role={
                    importFeedback.kind === 'warning' || importFeedback.kind === 'error'
                      ? 'alert'
                      : 'status'
                  }
                >
                  <p>
                    <strong>{importFeedback.title}</strong>
                  </p>
                  {importFeedback.messages.length > 0 && (
                    <ul>
                      {importFeedback.messages.map((message, index) => (
                        <li key={index}>{message}</li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </form>
          </section>

          <section className="exp-panel exp-pool-panel" aria-labelledby={poolId}>
            <div className="exp-section-head">
              <h2 id={poolId}>未归类票据</h2>
              <span className="exp-count">
                {unassigned.length} 张 · {formatCents(unassignedTotal)}
              </span>
            </div>
            {unassigned.length ? (
              <ul className="exp-pool">
                {unassigned.map((line) => {
                  const position = positions.get(line.id) ?? 0;
                  const duplicate = duplicates.get(line.id);
                  return (
                    <li className="exp-pool-line" key={line.id}>
                      <label className="exp-pool-check">
                        <input
                          type="checkbox"
                          checked={selected.has(line.id)}
                          aria-label={`选择票据 ${position}`}
                          onChange={() => toggleSelected(line.id)}
                        />
                      </label>
                      <div className="exp-line-main">
                        <p className="exp-line-title">
                          <span className="exp-line-no">票据 {position}</span>
                          <span>{line.vendor}</span>
                          <strong className="exp-money">{formatCents(line.amountCents)}</strong>
                        </p>
                        <p className="exp-line-meta">
                          {line.date} · {line.category} · {line.invoiceNo || '无发票号'}
                          {line.detail ? ` · ${line.detail}` : ''}
                        </p>
                        <p className="exp-line-source">
                          来源：{evidenceNames.get(line.sourceId) ?? '未知'} 第 {line.sourceRow} 行
                        </p>
                        {duplicate && (
                          <p className="exp-dup" role="note">
                            疑似重复：{duplicate.reason}。
                          </p>
                        )}
                      </div>
                      <button
                        type="button"
                        className="exp-icon-button"
                        aria-label={`删除票据 ${position}`}
                        title="删除票据"
                        onClick={() => removePoolLine(line.id)}
                      >
                        <Trash2 size={15} aria-hidden="true" />
                      </button>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <div className="exp-empty">
                <ReceiptText size={22} aria-hidden="true" />
                <p>
                  {book.lines.length
                    ? '所有票据都已归入分组。'
                    : '还没有票据。导入 CSV 或粘贴文本后，在这里勾选并建立报销分组。'}
                </p>
              </div>
            )}

            <form className="exp-create" onSubmit={makeClaim}>
              <h3>建立报销分组</h3>
              <label className="exp-field">
                <span>分组名称</span>
                <input
                  value={claimTitle}
                  maxLength={MAX_CLAIM_TITLE}
                  placeholder="例如：十一月上海出差"
                  onChange={(event) => setClaimTitle(event.currentTarget.value)}
                />
              </label>
              <p className="exp-hint">
                已选 {selected.size} 张，合计{' '}
                <strong className="exp-money">{formatCents(selectedTotal)}</strong>
              </p>
              {intakeMessage && (
                <p className="exp-inline-alert" role="alert">
                  {intakeMessage}
                </p>
              )}
              <button type="submit" className="exp-secondary" disabled={busy || !unassigned.length}>
                <Plus size={15} aria-hidden="true" /> 建立报销分组
              </button>
            </form>

            <details className="exp-evidence">
              <summary>导入原文（{book.evidence.length}）</summary>
              {book.evidence.length ? (
                <ul>
                  {book.evidence.map((source) => (
                    <li key={source.id}>
                      <div className="exp-evidence-head">
                        <strong>{source.name}</strong>
                        <span>{formatTimestamp(source.importedAt)}</span>
                      </div>
                      <pre tabIndex={0} aria-label={`导入原文 ${source.name}`}>
                        {source.body}
                      </pre>
                    </li>
                  ))}
                </ul>
              ) : (
                <p>导入后，原始 CSV 文本会随记录保存在当前账号。</p>
              )}
              <div className="exp-reset">
                <p>清空只影响当前账号的本地记录，不会删除已导出的文件。</p>
                <button
                  type="button"
                  className="exp-danger"
                  disabled={
                    busy || (!book.lines.length && !book.claims.length && !book.evidence.length)
                  }
                  onClick={clearRecord}
                >
                  清空当前记录
                </button>
              </div>
            </details>
          </section>
        </div>

        <section className="exp-panel exp-claims-panel" aria-labelledby={claimsId}>
          <div className="exp-section-head exp-claims-head">
            <div>
              <h2 id={claimsId}>报销分组</h2>
              <p className="exp-local-note">
                <strong>本地审批</strong>
                审批与报销状态仅写入当前账号的应用数据，不连接财务或支付系统，也不会发起付款。
              </p>
            </div>
            <span className="exp-count">
              {book.claims.length}/{MAX_CLAIMS}
            </span>
          </div>

          {book.claims.length ? (
            <div className="exp-claim-list">
              {book.claims.map((claim) => (
                <ClaimCard
                  key={claim.id}
                  book={book}
                  claim={claim}
                  actor={actor}
                  busy={busy}
                  duplicates={duplicates}
                  positions={positions}
                  evidenceNames={evidenceNames}
                  alert={claimAlerts[claim.id]}
                  confirmChecked={approvalChecks[claim.id] === true}
                  reference={references[claim.id] ?? ''}
                  onConfirm={(checked) =>
                    setApprovalChecks((previous) => ({ ...previous, [claim.id]: checked }))
                  }
                  onReference={(value) =>
                    setReferences((previous) => ({ ...previous, [claim.id]: value }))
                  }
                  onAction={(action) => act(claim.id, action)}
                  onRemoveLine={(lineId) => removeClaimLine(claim.id, lineId)}
                  onDelete={() => removeClaim(claim.id)}
                />
              ))}
            </div>
          ) : (
            <div className="exp-empty exp-empty-large">
              <ReceiptText size={26} aria-hidden="true" />
              <p>还没有报销分组。导入票据后，勾选未归类票据并建立分组。</p>
            </div>
          )}
        </section>
      </div>
    </>
  );
}

type ClaimCardProps = {
  book: ExpenseBook;
  claim: ExpenseClaim;
  actor: string;
  busy: boolean;
  duplicates: Map<string, DuplicateNote>;
  positions: Map<string, number>;
  evidenceNames: Map<string, string>;
  alert?: string;
  confirmChecked: boolean;
  reference: string;
  onConfirm: (checked: boolean) => void;
  onReference: (value: string) => void;
  onAction: (action: ExpenseActionName) => void;
  onRemoveLine: (lineId: string) => void;
  onDelete: () => void;
};

function ClaimCard({
  book,
  claim,
  actor,
  busy,
  duplicates,
  positions,
  evidenceNames,
  alert,
  confirmChecked,
  reference,
  onConfirm,
  onReference,
  onAction,
  onRemoveLine,
  onDelete,
}: ClaimCardProps) {
  const headingId = useId();
  const lines = claimLines(book, claim);
  const total = claimTotal(book, claim);
  const relatedActions = book.actions.filter((action) => action.claimId === claim.id);
  const currentIndex = statusOrder.indexOf(claim.status);

  return (
    <section className="exp-claim" aria-labelledby={headingId}>
      <header className="exp-claim-head">
        <div className="exp-claim-title">
          <h3 id={headingId}>{claim.title}</h3>
          <span className="exp-status" data-status={claim.status}>
            {statusLabels[claim.status]}
          </span>
        </div>
        <p className="exp-claim-total">
          {lines.length} 张 · <strong>{formatCents(total)}</strong>
        </p>
      </header>

      <ol className="exp-timeline" aria-label="分组状态">
        {statusOrder.map((status, index) => (
          <li
            key={status}
            aria-current={status === claim.status ? 'step' : undefined}
            data-done={index <= currentIndex || undefined}
          >
            {statusLabels[status]}
          </li>
        ))}
      </ol>

      <ul className="exp-claim-lines">
        {lines.map((line) => {
          const position = positions.get(line.id) ?? 0;
          const duplicate = duplicates.get(line.id);
          return (
            <li key={line.id}>
              <div className="exp-claim-line-main">
                <p className="exp-line-title">
                  <span className="exp-line-no">票据 {position}</span>
                  <span>{line.vendor}</span>
                  <strong className="exp-money">{formatCents(line.amountCents)}</strong>
                </p>
                <p className="exp-line-meta">
                  {line.date} · {line.category} · {line.invoiceNo || '无发票号'}
                  {line.detail ? ` · ${line.detail}` : ''}
                </p>
                <p className="exp-line-source">
                  来源：{evidenceNames.get(line.sourceId) ?? '未知'} 第 {line.sourceRow} 行
                </p>
                {duplicate && (
                  <p className="exp-dup" role="note">
                    疑似重复：{duplicate.reason}。
                  </p>
                )}
              </div>
              {claim.status === 'draft' && (
                <button
                  type="button"
                  className="exp-link-button"
                  aria-label={`移出票据 ${position}`}
                  onClick={() => onRemoveLine(line.id)}
                >
                  移出
                </button>
              )}
            </li>
          );
        })}
      </ul>

      {relatedActions.length > 0 && (
        <ol className="exp-log" aria-label="本地操作记录">
          {relatedActions.map((action) => (
            <li key={action.id}>
              <strong>{actionLabels[action.action]}</strong>
              <span>{action.actor}</span>
              <time dateTime={action.at}>{formatTimestamp(action.at)}</time>
            </li>
          ))}
        </ol>
      )}

      <div className="exp-claim-action">
        {claim.status === 'draft' && (
          <>
            <p>提交前会检查分组内是否有疑似重复票据。</p>
            <div className="exp-action-row">
              <button
                type="button"
                className="exp-primary"
                disabled={busy}
                onClick={() => onAction('submit')}
              >
                <ClipboardCheck size={15} aria-hidden="true" /> 提交审批
              </button>
              <button type="button" className="exp-danger" disabled={busy} onClick={onDelete}>
                删除草稿分组
              </button>
            </div>
          </>
        )}

        {claim.status === 'submitted' && (
          <>
            <label className="exp-check">
              <input
                type="checkbox"
                checked={confirmChecked}
                onChange={(event) => onConfirm(event.currentTarget.checked)}
              />
              <span>我已核对票据原文与金额</span>
            </label>
            <p className="exp-hint">本地审批操作人：{actor}。审批动作会写入本地操作记录。</p>
            <button
              type="button"
              className="exp-primary"
              disabled={busy}
              onClick={() => onAction('approve')}
            >
              <ClipboardCheck size={15} aria-hidden="true" /> 本地审批通过
            </button>
          </>
        )}

        {claim.status === 'approved' && (
          <>
            <label className="exp-field exp-reference">
              <span>本地报销凭证号（仅登记）</span>
              <input
                value={reference}
                maxLength={MAX_REFERENCE}
                placeholder="例如：BX-2026-011"
                onChange={(event) => onReference(event.currentTarget.value)}
              />
            </label>
            <p className="exp-hint">只登记本地报销状态和凭证号，不会发起付款。</p>
            <button
              type="button"
              className="exp-primary"
              disabled={busy}
              onClick={() => onAction('reimburse')}
            >
              <ClipboardCheck size={15} aria-hidden="true" /> 登记本地报销
            </button>
          </>
        )}

        {claim.status === 'reimbursed' && (
          <p className="exp-done" role="status">
            本地报销已登记：{claim.reimbursementRef} ·{' '}
            {claim.reimbursedAt ? formatTimestamp(claim.reimbursedAt) : ''}
          </p>
        )}

        {alert && (
          <p className="exp-inline-alert" role="alert">
            {alert}
          </p>
        )}
      </div>
    </section>
  );
}
