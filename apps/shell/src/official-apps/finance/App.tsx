import { Download, FileSpreadsheet, Save } from 'lucide-react';
import { useMemo, useState } from 'react';
import CsvIntake from '../tabular-import/CsvIntake';
import { checkAppStateSize, downloadCsv } from '../tabular-import/csv';
import { useOfficialAppState } from '../useOfficialAppState';
import {
  decodeLedger,
  expectedHeader,
  readExpected,
  readReceived,
  receivedHeader,
  reconcile,
  renderAmount,
  report,
  resolutionOf,
  resolutionOptions,
  sampleExpected,
  sampleReceived,
  type Ledger,
  type Resolution,
} from './ledger';
import { financeId } from './manifest';
import './finance.css';

type FinanceState = ReturnType<typeof useOfficialAppState<Ledger>>;

export default function App() {
  const state = useOfficialAppState(financeId, decodeLedger);
  return (
    <div className="finance-ledger">
      {state.data && state.scopeKey !== null ? (
        <Desk key={state.scopeKey} state={state} initial={state.data} />
      ) : (
        <div className="finance-loading">
          <h1>财务 AI 数字员工</h1>
          <p role={state.error ? 'alert' : 'status'}>
            {state.error?.message ??
              (state.status === 'unavailable' ? '当前账号无法打开应用。' : '正在读取对账工作台。')}
          </p>
          {state.error && <button onClick={() => void state.reload()}>重新读取</button>}
        </div>
      )}
    </div>
  );
}

function Desk({ state, initial }: { state: FinanceState; initial: Ledger }) {
  const [draft, setDraft] = useState(initial);
  const [showIntake, setShowIntake] = useState(!initial.expectedCsv || !initial.receivedCsv);
  const [reviewKey, setReviewKey] = useState('');
  const [show, setShow] = useState('all');
  const [error, setError] = useState('');
  const expected = useMemo(() => readExpected(draft.expectedCsv), [draft.expectedCsv]);
  const received = useMemo(() => readReceived(draft.receivedCsv), [draft.receivedCsv]);
  const ready = Boolean(draft.expectedCsv && draft.receivedCsv);
  const rows = useMemo(
    () => (ready ? reconcile(expected, received) : []),
    [expected, received, ready],
  );
  const open = rows.filter(
    ({ status, key }) =>
      status !== '已对齐' && resolutionOf(draft.resolutions, key).status !== '已确认',
  );
  const visible =
    show === 'all' ? rows : show === 'open' ? open : rows.filter(({ status }) => status === show);
  const review = visible.find(({ key }) => key === reviewKey) ?? visible[0];
  const note = review ? resolutionOf(draft.resolutions, review.key) : undefined;
  const totalExpected = expected.reduce((sum, row) => sum + row.amount, 0);
  const totalReceived = received.reduce((sum, row) => sum + row.amount, 0);
  const unavailable = state.status === 'loading' || state.status === 'saving';
  const stale =
    state.status === 'conflict' || state.error?.phase === 'load' || state.error?.kind === 'decode';
  const dirty = JSON.stringify(draft) !== JSON.stringify(state.data);

  function accept(field: 'expectedCsv' | 'receivedCsv', text: string) {
    const count = (field === 'expectedCsv' ? readExpected(text) : readReceived(text)).length;
    setDraft((current) =>
      text === current[field] ? current : { ...current, [field]: text, resolutions: {} },
    );
    setReviewKey('');
    return count;
  }

  async function save() {
    setError('');
    try {
      const data = decodeLedger(draft);
      checkAppStateSize(data);
      if (await state.save(data)) setDraft((current) => (current === draft ? data : current));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '请检查资料后重试。');
    }
  }

  function revise(key: string, edit: Partial<Resolution>) {
    setDraft((current) => ({
      ...current,
      resolutions: {
        ...current.resolutions,
        [key]: { ...resolutionOf(current.resolutions, key), ...edit },
      },
    }));
  }

  async function reload() {
    const data = await state.reload();
    if (data) {
      setDraft(data);
      setReviewKey('');
      setError('');
    }
  }

  return (
    <div className="finance-sheet">
      <header className="finance-title">
        <div>
          <FileSpreadsheet size={29} aria-hidden="true" />
          <h1>财务 AI 数字员工</h1>
        </div>
        <div className="finance-actions">
          <button
            onClick={() => downloadCsv('回款差异报告.csv', report(rows, draft.resolutions))}
            disabled={!ready}
          >
            <Download size={15} aria-hidden="true" /> 导出差异报告
          </button>
          <button onClick={() => void save()} disabled={unavailable || stale || !dirty}>
            <Save size={15} aria-hidden="true" /> 保存对账
          </button>
        </div>
      </header>

      <dl className="finance-totals">
        <div>
          <dt>应收表合计</dt>
          <dd>{expected.length ? renderAmount(totalExpected) : '—'}</dd>
        </div>
        <div>
          <dt>回款表合计</dt>
          <dd>{received.length ? renderAmount(totalReceived) : '—'}</dd>
        </div>
        <div>
          <dt>待复核差异</dt>
          <dd>{ready ? open.length : '—'}</dd>
        </div>
      </dl>

      <div className="finance-toolbar">
        <button aria-expanded={showIntake} onClick={() => setShowIntake(!showIntake)}>
          {showIntake ? '收起账单导入' : '导入账单'}
        </button>
        <span role="status">
          {unavailable
            ? '正在保存或读取…'
            : dirty
              ? '有未保存的更改'
              : state.revision
                ? '对账已保存'
                : ''}
        </span>
      </div>
      {(error || state.error) && <p role="alert">{error || state.error?.message}</p>}
      {stale && <button onClick={() => void reload()}>载入已保存版本</button>}

      {showIntake && (
        <div className="finance-intake">
          <div className="finance-intake-note">
            <button
              disabled={Boolean(draft.expectedCsv || draft.receivedCsv)}
              onClick={() => {
                setDraft({ ...draft, expectedCsv: sampleExpected, receivedCsv: sampleReceived });
              }}
            >
              载入样例账单
            </button>
            <span>金额统一用元。负数回款按冲销处理。换账单后请重新复核。</span>
          </div>
          <CsvIntake
            title="应收账单"
            columns={expectedHeader}
            onImport={(data) => accept('expectedCsv', data)}
          />
          <CsvIntake
            title="回款流水"
            columns={receivedHeader}
            onImport={(data) => accept('receivedCsv', data)}
          />
        </div>
      )}

      {ready ? (
        <section aria-label="差异分组" className="finance-results">
          <div className="finance-results-title">
            <h2>分笔对账</h2>
            <label>
              显示{' '}
              <select value={show} onChange={(event) => setShow(event.target.value)}>
                <option value="all">全部记录</option>
                <option value="open">待复核差异</option>
                <option>已对齐</option>
                <option>少收</option>
                <option>多收</option>
                <option>未收</option>
                <option>未关联</option>
              </select>
            </label>
          </div>
          <div className="finance-table-wrap">
            <table>
              <thead>
                <tr>
                  <th scope="col">订单或回款号</th>
                  <th scope="col">应收</th>
                  <th scope="col">实收</th>
                  <th scope="col">差额</th>
                  <th scope="col">核对结果</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((row) => (
                  <tr key={row.key} data-current={row.key === review?.key ? '' : undefined}>
                    <th scope="row">
                      <button
                        aria-pressed={row.key === review?.key}
                        onClick={() => setReviewKey(row.key)}
                      >
                        {row.order || row.receipts[0]?.id}
                      </button>
                    </th>
                    <td>{row.expected === null ? '—' : renderAmount(row.expected)}</td>
                    <td>{renderAmount(row.received)}</td>
                    <td className={row.difference && row.difference < 0 ? 'finance-short' : ''}>
                      {row.difference === null ? '—' : renderAmount(row.difference)}
                    </td>
                    <td>{row.status}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {!visible.length && <p>没有符合筛选条件的对账记录。</p>}

          {review && note && (
            <div className="finance-evidence">
              <section aria-label="分笔来源">
                <h3>分笔来源</h3>
                <p>
                  {review.expectedLine
                    ? '应收账单第 ' + review.expectedLine + ' 行'
                    : '未找到匹配的应收记录'}
                </p>
                <ul>
                  {review.receipts.map((receipt) => (
                    <li key={receipt.id}>
                      <strong>{receipt.id}</strong>
                      <span>{renderAmount(receipt.amount)}</span>
                      <small>回款流水第 {receipt.line} 行</small>
                    </li>
                  ))}
                </ul>
                {!review.receipts.length && <p>暂无关联回款。</p>}
              </section>
              <fieldset>
                <legend>人工复核</legend>
                <label>
                  复核状态{' '}
                  <select
                    value={note.status}
                    onChange={(event) => {
                      const status = resolutionOptions.find((item) => item === event.target.value);
                      if (status) revise(review.key, { status });
                    }}
                  >
                    {resolutionOptions.map((status) => (
                      <option key={status}>{status}</option>
                    ))}
                  </select>
                </label>
                <label>
                  复核记录{' '}
                  <textarea
                    rows={3}
                    maxLength={300}
                    value={note.note}
                    onChange={(event) => revise(review.key, { note: event.target.value })}
                  />
                </label>
              </fieldset>
            </div>
          )}
        </section>
      ) : (
        <p className="finance-empty">导入应收账单与回款流水后查看差额及分笔来源。</p>
      )}
    </div>
  );
}
