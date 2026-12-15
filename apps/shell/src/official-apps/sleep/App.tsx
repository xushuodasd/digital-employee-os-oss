import { FileUp, Moon, RotateCcw, Save, Trash2 } from 'lucide-react';
import { useId, useRef, useState, type RefObject } from 'react';
import { useOfficialAppState } from '../useOfficialAppState';
import { sleepAppId } from './manifest';
import {
  ALL_SOURCES,
  MAX_SESSIONS,
  MAX_STATE_BYTES,
  RANGE_OPTIONS,
  SIMULATOR_SOURCE,
  dateLabel,
  decodeSleep,
  distinctSources,
  formatDuration,
  formatPercent,
  mergeImportedSessions,
  scopedSessions,
  sessionDuration,
  sleepDataKey,
  sleepStateBytes,
  summarizeSessions,
  timeRange,
  weekdayLabel,
  type SleepData,
  type SleepRange,
  type SleepSession,
  type SleepSettings,
  type SleepStats,
} from './sleep';
import { MAX_CSV_BYTES, parseSleepCsv, readSleepCsvFile, type SleepCsvIssue } from './sleepCsv';
import { SIMULATOR_NIGHTS, mergeSimulatorSessions } from './sleepSimulator';
import './sleep.css';

type SleepState = ReturnType<typeof useOfficialAppState<SleepData>>;

type Notice =
  | {
      kind: 'import';
      fileName: string;
      rowCount: number;
      added: number;
      updated: number;
      ignoredColumns: string[];
    }
  | { kind: 'simulator'; count: number }
  | { kind: 'info'; text: string }
  | { kind: 'error'; title: string; issues: SleepCsvIssue[]; issueCount: number };

export default function App() {
  const state = useOfficialAppState(sleepAppId, decodeSleep);
  return (
    <div className="sleep-app">
      {state.data && state.scopeKey !== null ? (
        <SleepDesk key={state.scopeKey} initial={state.data} state={state} />
      ) : (
        <SleepGate state={state} />
      )}
    </div>
  );
}

function SleepGate({ state }: { state: SleepState }) {
  return (
    <div className="sleep-gate">
      <Moon size={30} strokeWidth={1.5} aria-hidden="true" />
      <h1>睡眠监测器</h1>
      {state.error ? (
        <>
          <p role="alert">{state.error.message}</p>
          <button type="button" onClick={() => void state.reload()}>
            <RotateCcw size={15} aria-hidden="true" /> 重新加载
          </button>
        </>
      ) : (
        <p role="status">
          {state.status === 'unavailable' ? '当前账号无法访问睡眠记录。' : '正在加载睡眠记录…'}
        </p>
      )}
    </div>
  );
}

function SleepDesk({ initial, state }: { initial: SleepData; state: SleepState }) {
  const [draft, setDraft] = useState<SleepData>(initial);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [localError, setLocalError] = useState('');
  const [reloaded, setReloaded] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [reading, setReading] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const draftRef = useRef(draft);
  const rangeName = useId();
  draftRef.current = draft;

  const sources = distinctSources(draft.sessions);
  const visible = scopedSessions(draft.sessions, draft.settings);
  const stats = summarizeSessions(visible);
  const dirty = !state.data || sleepDataKey(draft) !== sleepDataKey(state.data);
  const busy = reading || state.status === 'loading' || state.status === 'saving';
  const needsReload =
    state.status === 'conflict' || state.error?.phase === 'load' || state.error?.kind === 'decode';
  const hasSimulator = draft.sessions.some((session) => session.source === SIMULATOR_SOURCE);
  const sourceLabel =
    draft.settings.sourceFilter === ALL_SOURCES ? '全部来源' : draft.settings.sourceFilter;
  const statusText = reading
    ? '正在读取 CSV…'
    : state.status === 'saving'
      ? '正在保存…'
      : state.status === 'loading'
        ? '正在加载…'
        : state.status === 'conflict'
          ? '其他窗口已保存新版本'
          : state.status === 'error'
            ? state.error?.phase === 'save'
              ? '保存失败，编辑已保留'
              : '读取失败'
            : dirty
              ? '有未保存的更改'
              : draft.sessions.length
                ? '记录与设置已保存'
                : '尚未导入记录';

  function prepare(next: SleepData): { data: SleepData } | { error: string } {
    try {
      const data = decodeSleep(next as unknown as Record<string, unknown>);
      const bytes = sleepStateBytes(data);
      if (bytes > MAX_STATE_BYTES) {
        return {
          error: `记录与设置约 ${Math.ceil(bytes / 1024)} KiB，超过 ${MAX_STATE_BYTES / 1024} KiB 存档上限，请删除部分记录。`,
        };
      }
      return { data };
    } catch (error) {
      return {
        error: error instanceof Error ? error.message : '当前记录未通过校验，请检查后重试。',
      };
    }
  }

  function saveDraft() {
    setLocalError('');
    setReloaded(false);
    const prepared = prepare(draftRef.current);
    if ('error' in prepared) {
      setLocalError(prepared.error);
      return;
    }
    setDraft(prepared.data);
    void state.save(prepared.data);
  }

  async function reloadVersion() {
    setLocalError('');
    const loaded = await state.reload();
    setReloaded(loaded !== null);
  }

  function adoptSaved() {
    if (state.data) setDraft(state.data);
    setReloaded(false);
    setNotice(null);
    setLocalError('');
    setConfirmClear(false);
  }

  async function importFile(file: File) {
    if (!/\.csv$/i.test(file.name)) {
      setNotice({
        kind: 'error',
        title: '请选择 .csv 文件。',
        issues: [],
        issueCount: 0,
      });
      return;
    }

    setNotice(null);
    setLocalError('');
    setConfirmClear(false);
    setReading(true);
    try {
      const text = await readSleepCsvFile(file);
      const result = parseSleepCsv(text);
      if (!result.ok) {
        setNotice({
          kind: 'error',
          title: `${file.name} 有 ${result.issueCount} 个问题，未导入任何记录，当前记录未改变。`,
          issues: result.issues,
          issueCount: result.issueCount,
        });
        return;
      }

      const current = draftRef.current;
      const merged = mergeImportedSessions(current.sessions, result.sessions);
      if (merged.sessions.length > MAX_SESSIONS) {
        setNotice({
          kind: 'error',
          title: `合并后将有 ${merged.sessions.length} 晚记录，超过 ${MAX_SESSIONS} 晚上限，未导入。请先删除部分记录。`,
          issues: [],
          issueCount: 0,
        });
        return;
      }

      const prepared = prepare({ ...current, sessions: merged.sessions });
      if ('error' in prepared) {
        setNotice({
          kind: 'error',
          title: `导入结果未通过校验，未应用。${prepared.error}`,
          issues: [],
          issueCount: 0,
        });
        return;
      }

      setDraft(prepared.data);
      setNotice({
        kind: 'import',
        fileName: file.name,
        rowCount: result.rowCount,
        added: merged.added,
        updated: merged.updated,
        ignoredColumns: result.ignoredColumns,
      });
    } catch (error) {
      setNotice({
        kind: 'error',
        title: error instanceof Error ? error.message : '无法读取文件，请重试。',
        issues: [],
        issueCount: 0,
      });
    } finally {
      setReading(false);
    }
  }

  function loadSimulator() {
    setLocalError('');
    setConfirmClear(false);
    const current = draftRef.current;
    const sessions = mergeSimulatorSessions(current.sessions, new Date());
    if (sessions.length > MAX_SESSIONS) {
      setNotice({
        kind: 'error',
        title: `载入后将超过 ${MAX_SESSIONS} 晚上限，请先删除部分记录。`,
        issues: [],
        issueCount: 0,
      });
      return;
    }
    const prepared = prepare({
      ...current,
      sessions,
      settings: { ...current.settings, sourceFilter: SIMULATOR_SOURCE },
    });
    if ('error' in prepared) {
      setNotice({
        kind: 'error',
        title: `模拟记录未通过校验。${prepared.error}`,
        issues: [],
        issueCount: 0,
      });
      return;
    }
    setDraft(prepared.data);
    setNotice({ kind: 'simulator', count: SIMULATOR_NIGHTS });
  }

  function removeSimulator() {
    const current = draftRef.current;
    const removed = current.sessions.filter(
      (session) => session.source === SIMULATOR_SOURCE,
    ).length;
    const sessions = current.sessions.filter((session) => session.source !== SIMULATOR_SOURCE);
    const settings =
      current.settings.sourceFilter === SIMULATOR_SOURCE
        ? { ...current.settings, sourceFilter: ALL_SOURCES }
        : current.settings;
    setDraft({ ...current, sessions, settings });
    setNotice({
      kind: 'info',
      text: `已移除 ${removed} 晚模拟记录${
        settings !== current.settings ? '，显示来源已切回全部来源' : ''
      }。`,
    });
    setConfirmClear(false);
  }

  function updateSettings(patch: Partial<SleepSettings>) {
    setDraft((current) => ({ ...current, settings: { ...current.settings, ...patch } }));
    setConfirmClear(false);
  }

  function removeSession(session: SleepSession) {
    const current = draftRef.current;
    const sessions = current.sessions.filter((entry) => entry.id !== session.id);
    const sourceGone =
      current.settings.sourceFilter !== ALL_SOURCES &&
      !sessions.some((entry) => entry.source === current.settings.sourceFilter);
    const settings = sourceGone
      ? { ...current.settings, sourceFilter: ALL_SOURCES }
      : current.settings;
    setDraft({ ...current, sessions, settings });
    setNotice({
      kind: 'info',
      text: `已从当前编辑中移除「${session.source}」${dateLabel(session.date)}的记录${
        sourceGone ? '；该来源已无记录，已切回全部来源' : ''
      }。`,
    });
    setConfirmClear(false);
  }

  function clearAll() {
    if (!confirmClear) {
      setConfirmClear(true);
      setNotice(null);
      return;
    }
    setDraft({
      version: 1,
      settings: { rangeDays: draftRef.current.settings.rangeDays, sourceFilter: ALL_SOURCES },
      sessions: [],
    });
    setNotice({ kind: 'info', text: '已清空当前编辑中的全部记录，保存后生效。' });
    setConfirmClear(false);
    setReloaded(false);
  }

  const errorText = localError || state.error?.message || '';

  return (
    <>
      <header className="sleep-header">
        <div className="sleep-header-inner">
          <div className="sleep-brand">
            <span className="sleep-brand-icon">
              <Moon size={22} strokeWidth={1.6} aria-hidden="true" />
            </span>
            <div>
              <h1>睡眠监测器</h1>
              <p role="status">{statusText}</p>
            </div>
          </div>
          <button
            type="button"
            className="sleep-save"
            disabled={busy || needsReload || !dirty}
            onClick={saveDraft}
          >
            <Save size={16} aria-hidden="true" /> 保存记录与设置
          </button>
        </div>
      </header>

      <div className="sleep-shell">
        {errorText && (
          <div className="sleep-alert" role="alert">
            <div>
              <strong>
                {state.error?.kind === 'conflict'
                  ? '版本冲突'
                  : state.error?.phase === 'save'
                    ? '保存失败'
                    : state.error
                      ? '读取失败'
                      : '无法保存'}
              </strong>
              <p>{errorText}</p>
            </div>
            <div className="sleep-alert-actions">
              {state.error?.phase === 'save' && !needsReload && (
                <button type="button" onClick={saveDraft} disabled={busy}>
                  <RotateCcw size={15} aria-hidden="true" /> 重试保存
                </button>
              )}
              {needsReload && (
                <button type="button" onClick={() => void reloadVersion()} disabled={busy}>
                  <RotateCcw size={15} aria-hidden="true" /> 重新加载版本
                </button>
              )}
            </div>
          </div>
        )}

        {reloaded && (
          <div className="sleep-reload-note" role="status">
            <p>已加载最新版本，当前编辑已保留。</p>
            <button type="button" onClick={adoptSaved} disabled={busy}>
              采用已保存的记录
            </button>
          </div>
        )}

        <div className="sleep-layout">
          <main className="sleep-main">
            {draft.sessions.length === 0 ? (
              <EmptyState
                reading={reading}
                onPick={() => fileInput.current?.click()}
                onSimulator={loadSimulator}
              />
            ) : visible.length === 0 ? (
              <FilteredEmpty
                sourceLabel={sourceLabel}
                rangeDays={draft.settings.rangeDays}
                onReset={() => updateSettings({ sourceFilter: ALL_SOURCES })}
              />
            ) : (
              <>
                <Summary
                  stats={stats}
                  rangeDays={draft.settings.rangeDays}
                  sourceLabel={sourceLabel}
                />
                <Timeline sessions={visible} rangeDays={draft.settings.rangeDays} />
                <RecordList sessions={[...visible].reverse()} onRemove={removeSession} />
              </>
            )}

            {draft.sessions.length > 0 && (
              <footer className="sleep-history">
                <div>
                  <h2>历史管理</h2>
                  <p>删除与清空先修改当前编辑，保存后写入历史。</p>
                </div>
                <div className="sleep-history-actions">
                  {confirmClear ? (
                    <>
                      <button
                        type="button"
                        className="sleep-danger"
                        disabled={busy}
                        onClick={clearAll}
                      >
                        确认清空全部记录
                      </button>
                      <button type="button" onClick={() => setConfirmClear(false)}>
                        取消
                      </button>
                    </>
                  ) : (
                    <button type="button" disabled={busy} onClick={clearAll}>
                      <Trash2 size={15} aria-hidden="true" /> 清空全部记录
                    </button>
                  )}
                </div>
              </footer>
            )}
          </main>

          <aside className="sleep-side">
            <ImportPanel
              inputRef={fileInput}
              reading={reading}
              notice={notice}
              dirty={dirty}
              hasSimulator={hasSimulator}
              onFile={importFile}
              onSimulator={loadSimulator}
              onRemoveSimulator={removeSimulator}
            />
            <SettingsPanel
              settings={draft.settings}
              sources={sources}
              rangeName={rangeName}
              onRange={(rangeDays) => updateSettings({ rangeDays })}
              onSource={(sourceFilter) => updateSettings({ sourceFilter })}
            />
          </aside>
        </div>
      </div>
    </>
  );
}

function EmptyState({
  reading,
  onPick,
  onSimulator,
}: {
  reading: boolean;
  onPick: () => void;
  onSimulator: () => void;
}) {
  return (
    <section className="sleep-empty" aria-label="开始使用">
      <Moon size={38} strokeWidth={1.4} aria-hidden="true" />
      <h2>还没有睡眠记录</h2>
      <p>从本地导入设备导出的 CSV，或载入明确标注的模拟数据，再查看时间线与统计。</p>
      <div className="sleep-empty-actions">
        <button type="button" className="sleep-primary" onClick={onPick} disabled={reading}>
          <FileUp size={16} aria-hidden="true" /> {reading ? '正在读取…' : '从 CSV 导入'}
        </button>
        <button type="button" onClick={onSimulator} disabled={reading}>
          载入模拟数据
        </button>
      </div>
      <p className="sleep-hint">CSV 只在本机解析；模拟记录来源固定为“{SIMULATOR_SOURCE}”。</p>
    </section>
  );
}

function FilteredEmpty({
  sourceLabel,
  rangeDays,
  onReset,
}: {
  sourceLabel: string;
  rangeDays: SleepRange;
  onReset: () => void;
}) {
  return (
    <section className="sleep-empty" aria-label="筛选结果">
      <h2>当前筛选下没有记录</h2>
      <p>
        “{sourceLabel}”在近 {rangeDays} 晚没有记录。统计不会改用其他来源的数据。
      </p>
      <button type="button" onClick={onReset}>
        查看全部来源
      </button>
    </section>
  );
}

function Summary({
  stats,
  rangeDays,
  sourceLabel,
}: {
  stats: SleepStats;
  rangeDays: SleepRange;
  sourceLabel: string;
}) {
  return (
    <section className="sleep-panel" aria-label="趋势统计">
      <div className="sleep-section-head">
        <div>
          <h2>趋势统计</h2>
          <p>
            近 {rangeDays} 晚 · {sourceLabel} · 共 {stats.sessionCount} 晚
          </p>
        </div>
      </div>
      <dl className="sleep-stats">
        <Stat
          label="平均卧床"
          value={formatDuration(stats.averageDurationMinutes)}
          detail={`${stats.sessionCount} 晚有时段`}
        />
        <Stat
          label="平均记录睡眠"
          value={formatDuration(stats.averageAsleepMinutes)}
          detail={`${stats.asleepRecorded}/${stats.sessionCount} 晚有记录`}
        />
        <Stat
          label="平均深睡"
          value={formatDuration(stats.averageDeepMinutes)}
          detail={`${stats.deepRecorded}/${stats.sessionCount} 晚有记录`}
        />
        <Stat
          label="平均睡眠效率"
          value={formatPercent(stats.averageEfficiencyPercent)}
          detail={`${stats.efficiencyRecorded}/${stats.sessionCount} 晚有记录`}
        />
      </dl>
      <p className="sleep-note">
        仅汇总记录中存在的数值；缺失指标显示为“未记录”，不按零计算。只呈现追踪值，不作健康判断。
      </p>
    </section>
  );
}

function Stat({ label, value, detail }: { label: string; value: string; detail: string }) {
  return (
    <div className="sleep-stat">
      <dt>{label}</dt>
      <dd>
        <strong>{value}</strong>
        <span>{detail}</span>
      </dd>
    </div>
  );
}

type BarPart = { key: string; className: string; minutes: number };

function barParts(session: SleepSession): BarPart[] {
  const duration = sessionDuration(session);
  const stages: BarPart[] = [
    { key: 'awake', className: 'is-awake', minutes: session.awakeMinutes ?? 0 },
    { key: 'light', className: 'is-light', minutes: session.lightMinutes ?? 0 },
    { key: 'rem', className: 'is-rem', minutes: session.remMinutes ?? 0 },
    { key: 'deep', className: 'is-deep', minutes: session.deepMinutes ?? 0 },
  ];
  const recorded = stages.filter((part) => part.minutes > 0);
  if (!recorded.length) {
    return [{ key: 'unclassified', className: 'is-unclassified', minutes: Math.max(1, duration) }];
  }
  const recordedMinutes = recorded.reduce((total, part) => total + part.minutes, 0);
  const remainder = Math.max(0, duration - recordedMinutes);
  return remainder > 0
    ? [...recorded, { key: 'unclassified', className: 'is-unclassified', minutes: remainder }]
    : recorded;
}

function barTitle(session: SleepSession): string {
  return [
    `${dateLabel(session.date)} ${weekdayLabel(session.date)} ${timeRange(session)}`,
    `来源：${session.source}`,
    `卧床 ${formatDuration(sessionDuration(session))}`,
    `记录睡眠 ${formatDuration(session.asleepMinutes)}`,
    `深睡 ${formatDuration(session.deepMinutes)}`,
    `REM ${formatDuration(session.remMinutes)}`,
    `浅睡 ${formatDuration(session.lightMinutes)}`,
    `清醒 ${formatDuration(session.awakeMinutes)}`,
    `效率 ${formatPercent(session.efficiencyPercent)}`,
  ].join('；');
}

function SleepChart({ sessions }: { sessions: SleepSession[] }) {
  const durations = sessions.map(sessionDuration);
  const longest = durations.length ? Math.max(...durations) : 0;
  const axisMax =
    longest > 720
      ? Math.max(960, Math.ceil(longest / 240) * 240)
      : Math.max(480, Math.ceil(longest / 120) * 120);
  const step = axisMax > 720 ? 240 : 120;
  const ticks: number[] = [];
  for (let tick = 0; tick <= axisMax; tick += step) ticks.push(tick);
  const labelEvery =
    sessions.length > 20 ? 5 : sessions.length > 12 ? 3 : sessions.length > 8 ? 2 : 1;

  return (
    <div className="sleep-chart" aria-hidden="true">
      <div className="sleep-y-axis">
        {ticks.map((tick) => (
          <span key={tick}>{tick === 0 ? '0' : `${Math.round((tick / 60) * 10) / 10}h`}</span>
        ))}
      </div>
      <div className="sleep-plot-wrap">
        <div
          className="sleep-plot"
          style={{ backgroundSize: `100% ${100 / Math.max(1, ticks.length - 1)}%` }}
        >
          {sessions.map((session) => {
            const duration = sessionDuration(session);
            const parts = barParts(session);
            return (
              <div key={session.id} className="sleep-bar-slot" title={barTitle(session)}>
                <div
                  className="sleep-bar"
                  style={{ height: `${Math.max(1, (duration / axisMax) * 100)}%` }}
                >
                  {parts.map((part) => (
                    <span
                      key={part.key}
                      className={`sleep-segment ${part.className}`}
                      style={{ flexGrow: part.minutes, flexBasis: 0 }}
                    />
                  ))}
                </div>
              </div>
            );
          })}
        </div>
        <div className="sleep-x-axis">
          {sessions.map((session, index) => (
            <span key={session.id}>
              {index % labelEvery === 0 ? session.date.slice(5).replace('-', '/') : ''}
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}

function Legend() {
  return (
    <ul className="sleep-legend" aria-label="分期图例">
      <li>
        <i className="sleep-swatch is-deep" aria-hidden="true" /> 深睡
      </li>
      <li>
        <i className="sleep-swatch is-rem" aria-hidden="true" /> REM
      </li>
      <li>
        <i className="sleep-swatch is-light" aria-hidden="true" /> 浅睡
      </li>
      <li>
        <i className="sleep-swatch is-awake" aria-hidden="true" /> 清醒
      </li>
      <li>
        <i className="sleep-swatch is-unclassified" aria-hidden="true" /> 未分期
      </li>
    </ul>
  );
}

function Timeline({ sessions, rangeDays }: { sessions: SleepSession[]; rangeDays: SleepRange }) {
  return (
    <section className="sleep-panel" aria-label="睡眠时间线">
      <div className="sleep-section-head">
        <div>
          <h2>睡眠时间线</h2>
          <p>
            近 {rangeDays} 晚 · {sessions.length} 条记录
          </p>
        </div>
        <Legend />
      </div>
      <SleepChart sessions={sessions} />
      <p className="sleep-note">
        柱高表示卧床时长；柱内只显示设备提供的分期，缺失部分标为“未分期”，不会补算。
      </p>
    </section>
  );
}

function RecordMetric({
  label,
  value,
  unknown,
}: {
  label: string;
  value: string;
  unknown?: boolean;
}) {
  return (
    <div>
      <dt>{label}</dt>
      <dd className={unknown ? 'is-unknown' : undefined}>{value}</dd>
    </div>
  );
}

function RecordList({
  sessions,
  onRemove,
}: {
  sessions: SleepSession[];
  onRemove: (session: SleepSession) => void;
}) {
  return (
    <section className="sleep-panel" aria-label="记录明细">
      <div className="sleep-section-head">
        <div>
          <h2>记录明细</h2>
          <p>当前筛选内按时间倒序</p>
        </div>
      </div>
      <ul className="sleep-records">
        {sessions.map((session) => (
          <li key={session.id} className="sleep-record">
            <div className="sleep-record-when">
              <strong>{dateLabel(session.date)}</strong>
              <span>
                {weekdayLabel(session.date)} · {timeRange(session)}
              </span>
            </div>
            <dl className="sleep-record-metrics">
              <RecordMetric label="卧床" value={formatDuration(sessionDuration(session))} />
              <RecordMetric
                label="记录睡眠"
                value={formatDuration(session.asleepMinutes)}
                unknown={session.asleepMinutes === null}
              />
              <RecordMetric
                label="深睡"
                value={formatDuration(session.deepMinutes)}
                unknown={session.deepMinutes === null}
              />
              <RecordMetric
                label="REM"
                value={formatDuration(session.remMinutes)}
                unknown={session.remMinutes === null}
              />
              <RecordMetric
                label="浅睡"
                value={formatDuration(session.lightMinutes)}
                unknown={session.lightMinutes === null}
              />
              <RecordMetric
                label="清醒"
                value={formatDuration(session.awakeMinutes)}
                unknown={session.awakeMinutes === null}
              />
              <RecordMetric
                label="效率"
                value={formatPercent(session.efficiencyPercent)}
                unknown={session.efficiencyPercent === null}
              />
            </dl>
            <p className="sleep-record-source">
              <span>来源</span>
              <strong>{session.source}</strong>
            </p>
            <button
              type="button"
              className="sleep-remove"
              title="删除记录（保存后生效）"
              aria-label={`删除 ${dateLabel(session.date)} 来自 ${session.source} 的记录`}
              onClick={() => onRemove(session)}
            >
              <Trash2 size={15} aria-hidden="true" />
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

function NoticeView({ notice, dirty }: { notice: Notice; dirty: boolean }) {
  if (notice.kind === 'error') {
    return (
      <div className="sleep-notice is-error" role="alert">
        <p>{notice.title}</p>
        {notice.issues.length > 0 && (
          <ul>
            {notice.issues.slice(0, 8).map((issue, index) => (
              <li key={index}>
                第 {issue.line} 行：{issue.message}
              </li>
            ))}
          </ul>
        )}
        {notice.issueCount > 8 && (
          <p className="sleep-hint">
            另有 {notice.issueCount - 8} 个问题未显示，请修正后重新导入。
          </p>
        )}
      </div>
    );
  }

  const text =
    notice.kind === 'import'
      ? `已读入 ${notice.rowCount} 行：新增 ${notice.added} 晚，更新 ${notice.updated} 晚。`
      : notice.kind === 'simulator'
        ? `已载入 ${notice.count} 晚模拟记录（来源：${SIMULATOR_SOURCE}）。`
        : notice.text;

  return (
    <div className="sleep-notice" role="status">
      <p>{text}</p>
      {notice.kind === 'import' && notice.ignoredColumns.length > 0 && (
        <p className="sleep-hint">忽略未识别列：{notice.ignoredColumns.join('、')}。</p>
      )}
      {notice.kind === 'simulator' && (
        <p className="sleep-hint">这些是合成值，不是设备测量；显示已切到模拟来源。</p>
      )}
      <p className="sleep-hint">{dirty ? '当前更改尚未保存。' : '已保存到当前账号。'}</p>
    </div>
  );
}

function ImportPanel({
  inputRef,
  reading,
  notice,
  dirty,
  hasSimulator,
  onFile,
  onSimulator,
  onRemoveSimulator,
}: {
  inputRef: RefObject<HTMLInputElement | null>;
  reading: boolean;
  notice: Notice | null;
  dirty: boolean;
  hasSimulator: boolean;
  onFile: (file: File) => Promise<void>;
  onSimulator: () => void;
  onRemoveSimulator: () => void;
}) {
  return (
    <section className="sleep-side-card" aria-label="导入本地记录">
      <h2>导入本地记录</h2>
      <p>读取设备导出的 CSV，在本机解析。导入后先核对，再保存。</p>
      <label className="sleep-file-button">
        <FileUp size={16} aria-hidden="true" />
        {reading ? '正在读取…' : '选择 CSV 文件'}
        <input
          ref={inputRef}
          type="file"
          accept=".csv,text/csv"
          disabled={reading}
          onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = '';
            if (file) void onFile(file);
          }}
        />
      </label>
      <p className="sleep-hint">
        UTF-8 · 最多 {MAX_CSV_BYTES / 1024} KiB / {MAX_SESSIONS} 行。时分时间需要按起床日填写 date。
      </p>

      {notice && <NoticeView notice={notice} dirty={dirty} />}

      <details className="sleep-schema">
        <summary>CSV 列与示例</summary>
        <p>
          必需列：<code>start</code>、<code>end</code>、<code>source</code>。时间可写{' '}
          <code>HH:mm</code>（需 <code>date</code>）或 <code>YYYY-MM-DDTHH:mm</code>
          。时间精确到分钟。
        </p>
        <pre>
          {
            'date,start,end,source,asleep_minutes,deep_minutes,rem_minutes,light_minutes,awake_minutes,efficiency_percent\n2026-12-04,23:10,07:05,腕带 A,430,95,80,225,30,93'
          }
        </pre>
        <p>
          缺失或未知指标写空、<code>-</code> 或 <code>unknown</code>
          ，会保留为“未记录”，不会补算。同一来源同一天再次导入会更新该晚。
        </p>
      </details>

      <div className="sleep-simulator">
        <h3>没有设备文件？</h3>
        <p>
          载入最近 {SIMULATOR_NIGHTS} 晚合成记录，来源固定标为“{SIMULATOR_SOURCE}
          ”。它不会覆盖其他来源。
        </p>
        <div className="sleep-side-actions">
          <button type="button" onClick={onSimulator} disabled={reading}>
            载入模拟数据
          </button>
          {hasSimulator && (
            <button
              type="button"
              className="sleep-quiet"
              onClick={onRemoveSimulator}
              disabled={reading}
            >
              移除模拟记录
            </button>
          )}
        </div>
      </div>
    </section>
  );
}

function SettingsPanel({
  settings,
  sources,
  rangeName,
  onRange,
  onSource,
}: {
  settings: SleepSettings;
  sources: string[];
  rangeName: string;
  onRange: (range: SleepRange) => void;
  onSource: (source: string) => void;
}) {
  const missingSource =
    settings.sourceFilter !== ALL_SOURCES && !sources.includes(settings.sourceFilter);
  return (
    <section className="sleep-side-card" aria-label="显示设置">
      <h2>显示设置</h2>
      <fieldset className="sleep-range">
        <legend>显示范围</legend>
        <div className="sleep-range-options">
          {RANGE_OPTIONS.map((days) => (
            <label key={days} className="sleep-range-option">
              <input
                type="radio"
                name={rangeName}
                checked={settings.rangeDays === days}
                onChange={() => onRange(days)}
              />
              <span>近 {days} 晚</span>
            </label>
          ))}
        </div>
      </fieldset>
      <label className="sleep-field">
        <span>数据来源</span>
        <select value={settings.sourceFilter} onChange={(event) => onSource(event.target.value)}>
          <option value={ALL_SOURCES}>全部来源</option>
          {sources.map((source) => (
            <option key={source} value={source}>
              {source}
            </option>
          ))}
          {missingSource && (
            <option value={settings.sourceFilter}>已移除：{settings.sourceFilter}</option>
          )}
        </select>
      </label>
      <p className="sleep-hint">
        筛选只改变统计与时间线，不合并不同来源，也不会用其他来源补齐指标。
      </p>
    </section>
  );
}
