import {
  Armchair,
  BriefcaseBusiness,
  CalendarCheck,
  CreditCard,
  LayoutDashboard,
  RotateCcw,
  Send,
  Users,
  UserRound,
  Save,
} from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useOfficialAppState } from '../useOfficialAppState';
import {
  badgeState,
  badgeStateLabels,
  decodeDesk,
  deskTabLabels,
  employeeName,
  filterBadges,
  filterRequests,
  isDeskEmpty,
  requestKindLabels,
  sampleDesk,
  sameDesk,
  todayIso,
  validateDesk,
  type Desk,
  type DeskTab,
  type DeskIssue,
} from './hr';
import { hrAppId } from './manifest';
import AttendanceView from './AttendanceView';
import BadgeView from './BadgeView';
import EmployeeView from './EmployeeView';
import RecruitingView from './RecruitingView';
import RequestView from './RequestView';
import SeatView from './SeatView';
import './hr.css';

type HrState = ReturnType<typeof useOfficialAppState<Desk>>;

export default function App() {
  const state = useOfficialAppState(hrAppId, decodeDesk);
  return (
    <div className="hr-app">
      {state.data && state.scopeKey !== null ? (
        <HrDesk key={state.scopeKey} initial={state.data} state={state} />
      ) : (
        <div className="hr-start">
          <Users size={28} aria-hidden="true" />
          <h1>人事管理系统</h1>
          {state.error ? (
            <>
              <p role="alert">{state.error.message}</p>
              <button type="button" onClick={() => void state.reload()}>
                <RotateCcw size={15} aria-hidden="true" /> 重新加载
              </button>
            </>
          ) : (
            <p role="status">
              {state.status === 'unavailable'
                ? '当前账号无法访问人事记录。'
                : '正在加载已保存的人事记录…'}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

function HrDesk({ initial, state }: { initial: Desk; state: HrState }) {
  const [draft, setDraft] = useState<Desk>(initial);
  const [tab, setTab] = useState<DeskTab>('overview');
  const [attempted, setAttempted] = useState(false);
  const [reloaded, setReloaded] = useState(false);
  const [payloadError, setPayloadError] = useState('');
  const [notice, setNotice] = useState('');
  const [deskReset, setDeskReset] = useState(0);

  const issues = validateDesk(draft);
  const firstIssue = issues[0];
  const dirty = !sameDesk(draft, state.data);
  const busy = state.status === 'loading' || state.status === 'saving';
  const needsReload =
    state.status === 'conflict' || state.error?.phase === 'load' || state.error?.kind === 'decode';
  const empty = isDeskEmpty(draft);
  const statusText =
    state.status === 'saving'
      ? '正在保存…'
      : state.status === 'loading'
        ? '正在加载…'
        : dirty
          ? '有未保存的编辑'
          : empty
            ? '还没有人事记录'
            : '人事记录已保存';

  function changeDesk(next: Desk) {
    setDraft(next);
    setPayloadError('');
    setNotice('');
  }

  async function save() {
    setAttempted(true);
    setPayloadError('');
    if (issues.length) return;
    let checked: Desk;
    try {
      // Re-run the persisted-payload decoder before sending anything to the server.
      const snapshot: unknown = JSON.parse(JSON.stringify(draft));
      checked = decodeDesk(snapshot as Record<string, unknown>);
    } catch (error) {
      setPayloadError(error instanceof Error ? error.message : '记录未通过本地校验，尚未保存。');
      return;
    }
    setDraft(checked);
    const saved = await state.save(checked);
    if (saved) {
      setAttempted(false);
      setReloaded(false);
      setNotice('人事记录已保存。');
    }
  }

  async function reloadVersion() {
    setReloaded((await state.reload()) !== null);
  }

  function adoptSaved() {
    if (!state.data) return;
    setDraft(state.data);
    setAttempted(false);
    setReloaded(false);
    setPayloadError('');
    setNotice('已采用服务器上的最新记录。');
    setDeskReset((value) => value + 1);
  }

  function loadSample() {
    setDraft(sampleDesk());
    setAttempted(false);
    setPayloadError('');
    setReloaded(false);
    setNotice('已载入本地示例，保存后写入当前账号。');
    setDeskReset((value) => value + 1);
  }

  const navItems: { tab: DeskTab; label: string; icon: ReactNode; count?: number }[] = [
    { tab: 'overview', label: '总览', icon: <LayoutDashboard size={17} aria-hidden="true" /> },
    {
      tab: 'employees',
      label: '员工',
      icon: <UserRound size={17} aria-hidden="true" />,
      count: draft.employees.length,
    },
    {
      tab: 'recruiting',
      label: '招聘',
      icon: <BriefcaseBusiness size={17} aria-hidden="true" />,
      count: draft.positions.length + draft.applicants.length,
    },
    {
      tab: 'seats',
      label: '工位',
      icon: <Armchair size={17} aria-hidden="true" />,
      count: draft.seats.length,
    },
    {
      tab: 'attendance',
      label: '考勤',
      icon: <CalendarCheck size={17} aria-hidden="true" />,
      count: draft.attendance.length,
    },
    {
      tab: 'badges',
      label: '工卡',
      icon: <CreditCard size={17} aria-hidden="true" />,
      count: draft.badges.length,
    },
    {
      tab: 'requests',
      label: '申请',
      icon: <Send size={17} aria-hidden="true" />,
      count: draft.requests.length,
    },
  ];

  return (
    <>
      <header className="hr-header">
        <div className="hr-brand">
          <span className="hr-brand-mark" aria-hidden="true">
            <Users size={22} />
          </span>
          <div>
            <h1>人事管理系统</h1>
            <p role="status">{statusText}</p>
          </div>
        </div>
        <div className="hr-header-actions">
          <button
            type="button"
            className="hr-primary"
            disabled={busy || needsReload || !dirty}
            onClick={() => void save()}
          >
            <Save size={16} aria-hidden="true" /> 保存人事记录
          </button>
        </div>
      </header>

      <div className="hr-body">
        <nav className="hr-rail" aria-label="人事模块">
          {navItems.map((item) => (
            <button
              key={item.tab}
              type="button"
              aria-current={tab === item.tab ? 'page' : undefined}
              onClick={() => {
                setTab(item.tab);
                setAttempted(false);
              }}
            >
              {item.icon}
              <span>{item.label}</span>
              {item.count ? <span className="hr-nav-count">{item.count}</span> : null}
            </button>
          ))}
        </nav>

        <main className="hr-main">
          {state.error && (
            <div className="hr-alert" role="alert">
              <p>{state.error.message}</p>
              {needsReload && (
                <div className="hr-alert-actions">
                  <button type="button" onClick={() => void reloadVersion()}>
                    <RotateCcw size={15} aria-hidden="true" /> 重新加载版本
                  </button>
                </div>
              )}
            </div>
          )}
          {reloaded && (
            <div className="hr-reloaded">
              <p role="status">已加载最新版本，当前编辑已保留。</p>
              <button type="button" onClick={adoptSaved}>
                采用已保存数据
              </button>
            </div>
          )}
          {attempted && firstIssue && (
            <div className="hr-alert" role="alert">
              <p>有 {issues.length} 项记录需要修正，尚未保存。</p>
              <ul>
                {issues.slice(0, 8).map((issue: DeskIssue) => (
                  <li key={issue.key}>{issue.message}</li>
                ))}
              </ul>
              <div className="hr-alert-actions">
                <button
                  type="button"
                  onClick={() => {
                    setTab(firstIssue.tab);
                    setAttempted(false);
                  }}
                >
                  前往「{deskTabLabels[firstIssue.tab]}」处理
                </button>
                {issues.length > 8 && <span>另有 {issues.length - 8} 项，请逐项检查。</span>}
              </div>
            </div>
          )}
          {payloadError && (
            <div className="hr-alert" role="alert">
              <p>{payloadError}</p>
            </div>
          )}
          {notice && (
            <p className="hr-notice" role="status">
              {notice}
            </p>
          )}

          <div key={`${tab}:${deskReset}`}>
            {tab === 'overview' && (
              <Overview
                desk={draft}
                onNavigate={(next) => {
                  setTab(next);
                  setAttempted(false);
                }}
                onLoadSample={loadSample}
              />
            )}
            {tab === 'employees' && <EmployeeView desk={draft} onChange={changeDesk} />}
            {tab === 'recruiting' && <RecruitingView desk={draft} onChange={changeDesk} />}
            {tab === 'seats' && <SeatView desk={draft} onChange={changeDesk} />}
            {tab === 'attendance' && <AttendanceView desk={draft} onChange={changeDesk} />}
            {tab === 'badges' && <BadgeView desk={draft} onChange={changeDesk} />}
            {tab === 'requests' && <RequestView desk={draft} onChange={changeDesk} />}
          </div>
        </main>
      </div>
    </>
  );
}

function Overview({
  desk,
  onNavigate,
  onLoadSample,
}: {
  desk: Desk;
  onNavigate: (tab: DeskTab) => void;
  onLoadSample: () => void;
}) {
  const today = todayIso();
  const employees = desk.employees.length;
  const active = desk.employees.filter((employee) => employee.status === 'active').length;
  const openPositions = desk.positions.filter((position) => position.status === 'open');
  const planned = openPositions.reduce((sum, position) => sum + position.headcount, 0);
  const occupied = desk.seats.filter((seat) => seat.employeeId).length;
  const pending = filterRequests(desk, { kind: '', status: 'pending', employeeId: '' });
  const expiring = filterBadges(desk, { query: '', state: '' }, today)
    .filter((badge) => badgeState(badge.expiresOn, today) !== 'valid')
    .sort((left, right) => left.expiresOn.localeCompare(right.expiresOn));
  const unseated = desk.employees.filter(
    (employee) =>
      employee.status === 'active' && !desk.seats.some((seat) => seat.employeeId === employee.id),
  );
  const month = today.slice(0, 7);
  const monthAttendance = desk.attendance.filter((record) => record.date.startsWith(month)).length;

  if (isDeskEmpty(desk)) {
    return (
      <section className="hr-view hr-welcome" aria-label="人事总览">
        <div>
          <h2>还没有人事记录</h2>
          <p>从员工档案开始维护，或载入一份完全虚构的本地示例，熟悉工位、考勤、工卡与申请流程。</p>
          <p className="hr-hint">
            记录保存在当前账号的应用状态中；示例不含真实个人信息，也不会联系外部服务。
          </p>
          <div className="hr-welcome-actions">
            <button type="button" className="hr-primary" onClick={onLoadSample}>
              载入本地示例数据
            </button>
            <button type="button" onClick={() => onNavigate('employees')}>
              先新增员工
            </button>
          </div>
        </div>
      </section>
    );
  }

  return (
    <section className="hr-view" aria-label="人事总览">
      <div className="hr-tiles">
        <article>
          <span className="hr-tile-value">{active}</span>
          <h2>在职员工</h2>
          <p>共 {employees} 条员工记录</p>
        </article>
        <article>
          <span className="hr-tile-value">{openPositions.length}</span>
          <h2>开放职位</h2>
          <p>计划招聘 {planned} 人</p>
        </article>
        <article>
          <span className="hr-tile-value">
            {occupied}/{desk.seats.length}
          </span>
          <h2>工位占用</h2>
          <p>{unseated.length} 名在职员工未分配工位</p>
        </article>
        <article>
          <span className="hr-tile-value">{pending.length}</span>
          <h2>待处理申请</h2>
          <p>本月考勤 {monthAttendance} 条</p>
        </article>
      </div>

      <p className="hr-hint">数据仅保存在当前账号的应用状态中。请只录入完成工作所需的个人信息。</p>

      <div className="hr-overview-grid">
        <article className="hr-panel">
          <div className="hr-block-head">
            <h3>待处理申请</h3>
            <p>{pending.length} 条</p>
          </div>
          {pending.length ? (
            <ul className="hr-compact">
              {pending.slice(0, 5).map((request) => (
                <li key={request.id}>
                  <strong>{request.title}</strong>
                  <span>
                    {requestKindLabels[request.kind]} · {employeeName(desk, request.employeeId)}
                  </span>
                  <span>
                    {request.startOn} 至 {request.endOn}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="hr-none">没有待审批的行政或出差申请。</p>
          )}
          <button type="button" onClick={() => onNavigate('requests')}>
            查看申请
          </button>
        </article>

        <article className="hr-panel">
          <div className="hr-block-head">
            <h3>工卡到期</h3>
            <p>{expiring.length} 张</p>
          </div>
          {expiring.length ? (
            <ul className="hr-compact">
              {expiring.slice(0, 5).map((badge) => (
                <li key={badge.id}>
                  <strong className="hr-mono">{badge.number}</strong>
                  <span>{employeeName(desk, badge.employeeId)}</span>
                  <span>
                    到期 {badge.expiresOn} · {badgeStateLabels[badgeState(badge.expiresOn, today)]}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="hr-none">没有已过期或 30 天内到期的工卡。</p>
          )}
          <button type="button" onClick={() => onNavigate('badges')}>
            查看工卡
          </button>
        </article>

        <article className="hr-panel">
          <div className="hr-block-head">
            <h3>未分配工位</h3>
            <p>{unseated.length} 人</p>
          </div>
          {unseated.length ? (
            <ul className="hr-compact">
              {unseated.slice(0, 5).map((employee) => (
                <li key={employee.id}>
                  <strong>{employee.name}</strong>
                  <span className="hr-mono">{employee.employeeNo}</span>
                  <span>
                    {employee.department} · {employee.position}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="hr-none">所有在职员工都已分配工位。</p>
          )}
          <button type="button" onClick={() => onNavigate('seats')}>
            分配工位
          </button>
        </article>
      </div>
    </section>
  );
}
