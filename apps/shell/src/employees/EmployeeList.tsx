import { useState, type FormEvent } from 'react';
import type { ApiEmployee, ApiEmployeeSummary } from '../api/client';
import {
  RUN_STATUS_LABELS,
  formatCostMicros,
  formatDateTime,
  formatPercent,
  formatSchedule,
} from './employeeModel';

export type EmployeeListProps = {
  employees: ApiEmployee[];
  summary: ApiEmployeeSummary | null;
  canManage: boolean;
  busy: boolean;
  runningEmployeeId: string | null;
  actionError: string | null;
  onCreate: () => void;
  onEdit: (employee: ApiEmployee) => void;
  onOpenRuns: (employee: ApiEmployee) => void;
  onRun: (employee: ApiEmployee, input: string) => void;
  onToggle: (employee: ApiEmployee, enabled: boolean) => void;
  onDelete: (employee: ApiEmployee) => void;
};

function lastRunLabel(status?: string): string {
  if (!status) return '暂无运行';
  return RUN_STATUS_LABELS[status as keyof typeof RUN_STATUS_LABELS] ?? status;
}

export default function EmployeeList({
  employees,
  summary,
  canManage,
  busy,
  runningEmployeeId,
  actionError,
  onCreate,
  onEdit,
  onOpenRuns,
  onRun,
  onToggle,
  onDelete,
}: EmployeeListProps) {
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [runFormId, setRunFormId] = useState<string | null>(null);
  const [runInput, setRunInput] = useState('');

  function openRunForm(employee: ApiEmployee) {
    setRunFormId(employee.id);
    setRunInput('');
  }

  function closeRunForm() {
    setRunFormId(null);
    setRunInput('');
  }

  function submitRun(event: FormEvent<HTMLFormElement>, employee: ApiEmployee) {
    event.preventDefault();
    if (busy) return;
    onRun(employee, runInput.trim());
    closeRunForm();
  }

  return (
    <section className="employee-list" aria-label="数字员工列表">
      {actionError ? (
        <p className="employee-banner" role="alert">
          {actionError}
        </p>
      ) : null}

      {summary ? (
        <dl className="employee-summary" aria-label="员工汇总">
          <div className="employee-summary-card">
            <dt>今日运行</dt>
            <dd>{summary.todayRuns}</dd>
          </div>
          <div className="employee-summary-card">
            <dt>成功率</dt>
            <dd>{formatPercent(summary.successRate)}</dd>
          </div>
          <div className="employee-summary-card">
            <dt>成本</dt>
            <dd>{formatCostMicros(summary.todayCostMicros)}</dd>
          </div>
          <div className="employee-summary-card">
            <dt>启用</dt>
            <dd>
              {summary.activeEmployees}/{summary.totalEmployees}
            </dd>
          </div>
        </dl>
      ) : null}

      {employees.length === 0 ? (
        <div className="employee-empty">
          <h3>还没有数字员工</h3>
          <p>创建第一个数字员工，让它按班次自动运行。</p>
          {canManage ? (
            <button
              type="button"
              className="employee-action employee-action--primary"
              disabled={busy}
              onClick={onCreate}
            >
              创建第一个数字员工
            </button>
          ) : null}
        </div>
      ) : (
        <div className="employee-cards">
          {employees.map((employee) => {
            const running = runningEmployeeId === employee.id;
            const confirmingDelete = deletingId === employee.id;
            const runFormOpen = runFormId === employee.id;
            return (
              <article className="employee-card" key={employee.id} aria-label={employee.name}>
                <header className="employee-card-head">
                  <span
                    className={`employee-card-dot ${employee.enabled ? 'is-on' : 'is-off'}`}
                    aria-hidden="true"
                  />
                  <h3 className="employee-card-name">{employee.name}</h3>
                </header>

                <dl className="employee-card-meta">
                  <div>
                    <dt>岗位</dt>
                    <dd>{employee.roleTitle || '—'}</dd>
                  </div>
                  <div>
                    <dt>班次</dt>
                    <dd>{formatSchedule(employee.schedule)}</dd>
                  </div>
                  <div>
                    <dt>下次运行</dt>
                    <dd>{formatDateTime(employee.nextRunAt)}</dd>
                  </div>
                  <div>
                    <dt>最近状态</dt>
                    <dd>{lastRunLabel(employee.lastRunStatus)}</dd>
                  </div>
                </dl>

                {runFormOpen ? (
                  <form
                    className="employee-run-form"
                    aria-label={`运行 ${employee.name}`}
                    onSubmit={(event) => submitRun(event, employee)}
                  >
                    <textarea
                      className="employee-run-textarea"
                      maxLength={4000}
                      aria-label="本次输入"
                      placeholder={employee.instruction}
                      value={runInput}
                      onChange={(event) => setRunInput(event.target.value)}
                    />
                    <div className="employee-card-actions">
                      <button
                        type="submit"
                        className="employee-action employee-action--primary"
                        disabled={busy}
                      >
                        开始运行
                      </button>
                      <button type="button" className="employee-action" onClick={closeRunForm}>
                        取消
                      </button>
                    </div>
                  </form>
                ) : null}

                <div
                  className="employee-card-actions"
                  role="group"
                  aria-label={`${employee.name} 操作`}
                >
                  {canManage ? (
                    <>
                      <button
                        type="button"
                        className="employee-action"
                        disabled={busy}
                        onClick={() => onEdit(employee)}
                      >
                        编辑
                      </button>
                      {confirmingDelete ? (
                        <>
                          <button
                            type="button"
                            className="employee-action is-danger"
                            disabled={busy}
                            onClick={() => {
                              onDelete(employee);
                              setDeletingId(null);
                            }}
                          >
                            确认删除
                          </button>
                          <button
                            type="button"
                            className="employee-action"
                            onClick={() => setDeletingId(null)}
                          >
                            取消
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          className="employee-action is-danger"
                          disabled={busy}
                          onClick={() => setDeletingId(employee.id)}
                        >
                          删除
                        </button>
                      )}
                      <button
                        type="button"
                        className={`employee-toggle ${employee.enabled ? 'is-on' : ''}`}
                        aria-label="启用"
                        aria-pressed={employee.enabled}
                        disabled={busy}
                        onClick={() => onToggle(employee, !employee.enabled)}
                      >
                        <span className="employee-toggle-thumb" aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className="employee-action employee-action--primary"
                        disabled={busy || running}
                        onClick={() => openRunForm(employee)}
                      >
                        {running ? '正在提交…' : '立即运行'}
                      </button>
                    </>
                  ) : null}
                  <button
                    type="button"
                    className="employee-action"
                    onClick={() => onOpenRuns(employee)}
                  >
                    运行记录
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
