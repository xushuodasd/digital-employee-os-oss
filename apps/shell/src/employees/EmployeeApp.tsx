import { useEffect, useRef, useState, type ReactElement } from 'react';
import type { ApiEmployee, ApiEmployeeInput } from '../api/client';
import { useSessionStore } from '../session/sessionStore';
import EmployeeEditor from './EmployeeEditor';
import EmployeeList from './EmployeeList';
import EmployeeRuns from './EmployeeRuns';
import { canManageEmployees } from './employeeModel';
import { useEmployeeRuns } from './useEmployeeRuns';
import { useEmployeeWorkbench } from './useEmployeeWorkbench';
import './employees.css';

export type EmployeeAppProps = {
  active?: boolean;
};

type EmployeeView =
  | { kind: 'list' }
  | { kind: 'create' }
  | { kind: 'edit'; employeeId: string }
  | { kind: 'runs'; employeeId: string };

const RUN_NOTICE = '已提交运行，状态会自动刷新。';
const RUN_NOTICE_MS = 3_000;
const SESSION_EXPIRED = '登录已过期，请重新登录。';

export default function EmployeeApp({ active }: EmployeeAppProps): ReactElement {
  const token = useSessionStore((state) => state.token);
  const user = useSessionStore((state) => state.user);
  const orgId = user?.orgId ?? null;
  const userId = user?.id ?? null;
  const canManage = canManageEmployees(user);

  const [view, setView] = useState<EmployeeView>({ kind: 'list' });
  const [notice, setNotice] = useState<string | null>(null);
  const noticeTimer = useRef<number | null>(null);

  const workbench = useEmployeeWorkbench({
    token,
    orgId,
    userId,
    active: active !== false,
  });
  const runs = useEmployeeRuns({
    token,
    orgId,
    userId,
    employeeId: view.kind === 'runs' ? view.employeeId : null,
    active: active !== false,
  });

  const runsEmployee =
    view.kind === 'runs'
      ? (workbench.employees.find((employee) => employee.id === view.employeeId) ?? null)
      : null;
  const editorEmployee =
    view.kind === 'edit'
      ? (workbench.employees.find((employee) => employee.id === view.employeeId) ?? null)
      : null;

  // 正在查看的员工被删除或刷新掉后，回到列表。
  useEffect(() => {
    if (workbench.state !== 'ready') {
      return;
    }
    if (view.kind === 'runs' && runsEmployee === null) {
      setView({ kind: 'list' });
      return;
    }
    if (view.kind === 'edit' && editorEmployee === null) {
      setView({ kind: 'list' });
    }
  }, [view, workbench.state, runsEmployee, editorEmployee]);

  useEffect(
    () => () => {
      if (noticeTimer.current !== null) {
        window.clearTimeout(noticeTimer.current);
      }
    },
    [],
  );

  function showRunNotice() {
    setNotice(RUN_NOTICE);
    if (noticeTimer.current !== null) {
      window.clearTimeout(noticeTimer.current);
    }
    noticeTimer.current = window.setTimeout(() => {
      setNotice(null);
      noticeTimer.current = null;
    }, RUN_NOTICE_MS);
  }

  function openList() {
    workbench.clearActionError();
    setView({ kind: 'list' });
  }

  function openCreate() {
    workbench.clearActionError();
    setView({ kind: 'create' });
  }

  function openEdit(employee: ApiEmployee) {
    workbench.clearActionError();
    setView({ kind: 'edit', employeeId: employee.id });
  }

  function openRuns(employee: ApiEmployee) {
    workbench.clearActionError();
    setView({ kind: 'runs', employeeId: employee.id });
  }

  function runNow(employee: ApiEmployee, input: string) {
    void workbench.run(employee.id, input).then((result) => {
      if (result) {
        showRunNotice();
      }
    });
  }

  async function saveEmployee(input: ApiEmployeeInput) {
    const saved =
      view.kind === 'edit'
        ? await workbench.update(view.employeeId, input)
        : await workbench.create(input);
    if (saved) {
      setView({ kind: 'list' });
    }
  }

  const title = (
    <header className="employees-app-header">
      <h1 className="employees-app-title">数字员工</h1>
      {canManage && token && user && workbench.state === 'ready' && view.kind === 'list' ? (
        <button
          type="button"
          className="employees-app-action employees-app-action--primary"
          onClick={openCreate}
        >
          新建员工
        </button>
      ) : null}
    </header>
  );

  if (!token || !user) {
    return (
      <section className="employees-app" aria-label="数字员工">
        {title}
        <p className="employees-app-state" role="alert">
          {SESSION_EXPIRED}
        </p>
      </section>
    );
  }

  if (workbench.state === 'error') {
    const expired = workbench.loadError === 'expired';
    const unauthorized = workbench.loadError === 'unauthorized';
    const message = expired
      ? SESSION_EXPIRED
      : unauthorized
        ? '没有查看数字员工的权限。'
        : '数字员工加载失败，请稍后重试。';
    return (
      <section className="employees-app" aria-label="数字员工">
        {title}
        <div className="employees-app-state employees-app-state--error" role="alert">
          <p>{message}</p>
          {expired || unauthorized ? null : (
            <button type="button" className="employees-app-action" onClick={workbench.reload}>
              重试
            </button>
          )}
        </div>
      </section>
    );
  }

  if (workbench.state !== 'ready') {
    return (
      <section className="employees-app" aria-label="数字员工">
        {title}
        <p className="employees-app-state" role="status">
          正在加载数字员工…
        </p>
      </section>
    );
  }

  const listView = (
    <EmployeeList
      employees={workbench.employees}
      summary={workbench.summary}
      canManage={canManage}
      busy={workbench.busy}
      runningEmployeeId={workbench.runningEmployeeId}
      actionError={workbench.actionError}
      onCreate={openCreate}
      onEdit={openEdit}
      onOpenRuns={openRuns}
      onRun={runNow}
      onToggle={(employee, enabled) => {
        void workbench.toggle(employee, enabled);
      }}
      onDelete={(employee) => {
        void workbench.remove(employee.id);
      }}
    />
  );

  const editorView = (
    <EmployeeEditor
      key={editorEmployee?.id ?? 'new'}
      employee={editorEmployee}
      modelOptions={workbench.modelOptions}
      saving={workbench.busy}
      error={workbench.actionError}
      onSubmit={(input) => {
        void saveEmployee(input);
      }}
      onCancel={openList}
    />
  );

  const runsView = runsEmployee ? (
    <EmployeeRuns
      employee={runsEmployee}
      items={runs.items}
      state={runs.state}
      loadError={runs.loadError}
      actionError={workbench.actionError}
      canManage={canManage}
      running={workbench.runningEmployeeId === runsEmployee.id}
      onBack={openList}
      onRefresh={runs.refresh}
      onRetry={(retriedRun) => {
        void workbench.run(retriedRun.employeeId, retriedRun.input).then((result) => {
          if (result) {
            showRunNotice();
          }
          runs.refresh();
        });
      }}
    />
  ) : (
    listView
  );

  const body =
    view.kind === 'create'
      ? editorView
      : view.kind === 'edit'
        ? editorView
        : view.kind === 'runs'
          ? runsView
          : listView;

  const editing = view.kind === 'create' || view.kind === 'edit';

  return (
    <section
      className={editing ? 'employees-app employees-app--editor' : 'employees-app'}
      aria-label="数字员工"
    >
      {editing ? null : title}
      {notice ? (
        <p className="employees-app-notice" role="status">
          {notice}
        </p>
      ) : null}
      {body}
    </section>
  );
}
