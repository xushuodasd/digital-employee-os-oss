import { ChartNoAxesCombined, Download, Save } from 'lucide-react';
import { useMemo, useState } from 'react';
import CsvIntake from '../tabular-import/CsvIntake';
import { checkAppStateSize, downloadCsv, readCsv } from '../tabular-import/csv';
import { useOfficialAppState } from '../useOfficialAppState';
import {
  analyze,
  buildReport,
  decodeAnalysis,
  defaultDefinition,
  operations,
  parseMetricNumber,
  sampleData,
  type Analysis,
  type Definition,
} from './analysis';
import { dataAnalysisId } from './manifest';
import './analytics.css';

type AnalysisState = ReturnType<typeof useOfficialAppState<Analysis>>;
const numberFormat = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 4 });

export default function App() {
  const state = useOfficialAppState(dataAnalysisId, decodeAnalysis);
  return (
    <div className="operations-analysis">
      {state.data && state.scopeKey !== null ? (
        <Workbench key={state.scopeKey} state={state} initial={state.data} />
      ) : (
        <section className="analysis-entry">
          <h1>企业数据分析数字员工</h1>
          <p role={state.error ? 'alert' : 'status'}>
            {state.error?.message ??
              (state.status === 'unavailable'
                ? '当前账号无法打开应用。'
                : '正在读取已保存的分析。')}
          </p>
          {state.error && <button onClick={() => void state.reload()}>重新读取</button>}
        </section>
      )}
    </div>
  );
}

function Workbench({ state, initial }: { state: AnalysisState; initial: Analysis }) {
  const [draft, setDraft] = useState(initial);
  const [openImport, setOpenImport] = useState(!initial.source);
  const [drill, setDrill] = useState<string>();
  const [error, setError] = useState('');
  const table = useMemo(() => (draft.source ? readCsv(draft.source) : null), [draft.source]);
  const report = useMemo(
    () => (table ? analyze(table, draft.definition) : null),
    [table, draft.definition],
  );
  const active = report?.groups.find(({ key }) => key === drill) ?? report?.groups[0];
  const invalid = new Set(report?.omitted.map(({ line }) => line));
  const numeric = report?.groups.flatMap(({ value }) => (value === null ? [] : [value])) ?? [];
  const minimum = Math.min(0, ...numeric);
  const maximum = Math.max(0, ...numeric);
  const span = maximum - minimum || 1;
  const zero = (-minimum / span) * 100;
  const dirty = JSON.stringify(draft) !== JSON.stringify(state.data);
  const busy = state.status === 'loading' || state.status === 'saving';
  const stale =
    state.status === 'conflict' || state.error?.phase === 'load' || state.error?.kind === 'decode';
  const threshold = parseMetricNumber(draft.definition.threshold);
  const invalidThreshold = Boolean(draft.definition.threshold.trim()) && threshold === null;
  const missingValue = draft.definition.operation !== 'count' && !draft.definition.valueColumn;
  const thresholdMarker =
    threshold !== null && threshold >= minimum && threshold <= maximum
      ? ((threshold - minimum) / span) * 100
      : null;

  function define(edit: Partial<Definition>) {
    setDraft((current) => ({ ...current, definition: { ...current.definition, ...edit } }));
  }

  function accept(text: string, sample = false) {
    const source = readCsv(text);
    setDrill(undefined);
    setDraft((current) => ({
      ...current,
      source: text,
      definition: {
        ...defaultDefinition(source),
        ...(sample ? { direction: 'below' as const, threshold: '50' } : {}),
      },
    }));
    return source.rows.length;
  }

  async function save() {
    setError('');
    try {
      const normalized = decodeAnalysis(draft);
      checkAppStateSize(normalized);
      if (await state.save(normalized))
        setDraft((current) => (current === draft ? normalized : current));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '请检查指标定义后重新保存。');
    }
  }

  async function reload() {
    const loaded = await state.reload();
    if (loaded) {
      setDraft(loaded);
      setDrill(undefined);
      setError('');
    }
  }

  return (
    <>
      <header className="analysis-title">
        <div>
          <ChartNoAxesCombined aria-hidden="true" size={25} />
          <h1>企业数据分析数字员工</h1>
        </div>
        <div className="analysis-actions">
          <button
            disabled={!table || !report || invalidThreshold || missingValue}
            onClick={() => {
              if (table && report)
                downloadCsv('经营分析.csv', buildReport(table, report, draft.note));
            }}
          >
            <Download aria-hidden="true" size={15} /> 导出分析 CSV
          </button>
          <button
            disabled={!dirty || busy || stale || invalidThreshold || missingValue}
            onClick={() => void save()}
          >
            <Save aria-hidden="true" size={15} /> 保存分析
          </button>
        </div>
      </header>
      <div className="analysis-source">
        <button aria-expanded={openImport} onClick={() => setOpenImport(!openImport)}>
          {openImport ? '收起导入' : '导入表格'}
        </button>
        {table && <span>{table.rows.length} 行数据</span>}
        <span role="status">
          {busy ? '正在保存或读取…' : dirty ? '有未保存的更改' : state.revision ? '分析已保存' : ''}
        </span>
      </div>
      {(error || state.error) && <p role="alert">{error || state.error?.message}</p>}
      {stale && <button onClick={() => void reload()}>载入已保存版本</button>}
      {openImport && (
        <div className="analysis-import">
          <button disabled={Boolean(table)} onClick={() => accept(sampleData, true)}>
            载入样例数据
          </button>
          <CsvIntake
            title="数据表 CSV"
            columns="使用第一行列名，每行分隔字段与表头一致"
            onImport={accept}
          />
        </div>
      )}
      {table && report ? (
        <div className="analysis-grid">
          <aside className="analysis-config" aria-label="指标配置">
            <h2>定义指标</h2>
            <label>
              计算方式{' '}
              <select
                value={draft.definition.operation}
                onChange={(event) => {
                  const selected = operations.find(({ id }) => id === event.target.value);
                  if (selected) define({ operation: selected.id });
                }}
              >
                {operations.map(({ id, name }) => (
                  <option key={id} value={id}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
            {draft.definition.operation !== 'count' && (
              <label>
                计算字段{' '}
                <select
                  value={draft.definition.valueColumn}
                  onChange={(event) => define({ valueColumn: event.target.value })}
                >
                  <option value="">选择字段</option>
                  {table.headers.map((header) => (
                    <option key={header}>{header}</option>
                  ))}
                </select>
              </label>
            )}
            <label>
              分组字段{' '}
              <select
                value={draft.definition.groupColumn}
                onChange={(event) => {
                  define({ groupColumn: event.target.value });
                  setDrill(undefined);
                }}
              >
                <option value="">不分组</option>
                {table.headers.map((header) => (
                  <option key={header}>{header}</option>
                ))}
              </select>
            </label>
            <fieldset>
              <legend>异常参考</legend>
              <label>
                异常条件{' '}
                <select
                  value={draft.definition.direction}
                  onChange={(event) =>
                    define({ direction: event.target.value === 'below' ? 'below' : 'above' })
                  }
                >
                  <option value="above">高于阈值</option>
                  <option value="below">低于阈值</option>
                </select>
              </label>
              <label>
                阈值{' '}
                <input
                  value={draft.definition.threshold}
                  maxLength={48}
                  onChange={(event) => define({ threshold: event.target.value })}
                  placeholder="留空时仅显示指标"
                  inputMode="decimal"
                />
              </label>
              {invalidThreshold && <p role="alert">阈值须为有效数值。</p>}
            </fieldset>
            <label>
              分析记录{' '}
              <textarea
                rows={3}
                value={draft.note}
                maxLength={2000}
                onChange={(event) =>
                  setDraft((current) => ({ ...current, note: event.target.value }))
                }
              />
            </label>
          </aside>

          <div className="analysis-results">
            <section aria-label="分组指标">
              <div className="analysis-results-heading">
                <h2>分组指标</h2>
                <p>
                  {threshold === null
                    ? '未设置有效阈值'
                    : `${report.groups.filter(({ anomaly }) => anomaly).length} 个异常分组`}
                </p>
              </div>
              {missingValue ? (
                <p>选择计算字段后查看指标。</p>
              ) : (
                <>
                  {invalid.size > 0 && (
                    <p role="status">{invalid.size} 行空白或无效数值未参与计算。</p>
                  )}
                  <div className="analysis-meter-head">
                    <span>分组</span>
                    <span>{thresholdMarker !== null ? '竖线标出阈值' : '分组比较'}</span>
                    <span>指标</span>
                  </div>
                  <ul className="analysis-meters">
                    {report.groups.map((group) => {
                      const value = group.value;
                      const position = value === null ? zero : ((value - minimum) / span) * 100;
                      return (
                        <li key={group.key}>
                          <button
                            type="button"
                            aria-label={'查看' + group.label + '明细'}
                            aria-pressed={active?.key === group.key}
                            data-anomaly={group.anomaly ? '' : undefined}
                            onClick={() => setDrill(group.key)}
                          >
                            <span className="analysis-group">
                              {group.label}
                              <small>
                                {group.valid} / {group.rows.length} 行
                              </small>
                            </span>
                            <span aria-hidden="true" className="analysis-meter">
                              <span className="analysis-meter-zero" style={{ left: zero + '%' }} />
                              <span
                                className="analysis-meter-value"
                                style={{
                                  left: Math.min(position, zero) + '%',
                                  width: Math.abs(position - zero) + '%',
                                }}
                              />
                              {thresholdMarker !== null && (
                                <span
                                  className="analysis-meter-threshold"
                                  style={{ left: thresholdMarker + '%' }}
                                />
                              )}
                            </span>
                            <strong>
                              {value === null ? '—' : numberFormat.format(value)}
                              {group.anomaly && <small>异常</small>}
                              {value === null && threshold !== null && <small>未判定</small>}
                            </strong>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </>
              )}
            </section>
            {active && !missingValue && (
              <section aria-label="来源明细" className="analysis-sources">
                <h2>
                  来源明细 <small>{active.label}</small>
                </h2>
                <div className="analysis-table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th scope="col">原文件行</th>
                        {table.headers.map((name) => (
                          <th key={name} scope="col">
                            {name}
                          </th>
                        ))}
                        <th scope="col">计算状态</th>
                      </tr>
                    </thead>
                    <tbody>
                      {active.rows.map((row) => (
                        <tr key={row.line}>
                          <th scope="row">{row.line}</th>
                          {row.cells.map((value, index) => (
                            <td key={table.headers[index] ?? index}>{value || '—'}</td>
                          ))}
                          <td>{invalid.has(row.line) ? '未参与' : '已计入'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            )}
          </div>
        </div>
      ) : (
        <p className="analysis-empty">导入数据表后，选择计算字段与分组，查看异常及对应原始记录。</p>
      )}
    </>
  );
}
