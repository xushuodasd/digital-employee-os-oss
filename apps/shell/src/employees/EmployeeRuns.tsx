import { useState } from 'react';
import type { ApiEmployee, ApiEmployeeRun, ApiEmployeeRunStep } from '../api/client';
import {
  RUN_STATUS_LABELS,
  TRIGGER_LABELS,
  formatCostMicros,
  formatDateTime,
  formatDuration,
  stepStatusLabel,
} from './employeeModel';

export type EmployeeRunsProps = {
  employee: ApiEmployee;
  items: ApiEmployeeRun[];
  state: 'idle' | 'loading' | 'ready' | 'error';
  loadError: 'expired' | 'unauthorized' | 'failed' | null;
  actionError: string | null;
  canManage: boolean;
  running: boolean;
  onBack: () => void;
  onRefresh: () => void;
  onRetry: (run: ApiEmployeeRun) => void;
};

function stepLabel(step: ApiEmployeeRunStep): string {
  if (step.kind === 'note') return '说明';
  return step.tool ?? step.kind;
}

export default function EmployeeRuns({
  employee,
  items,
  state,
  loadError,
  actionError,
  canManage,
  running,
  onBack,
  onRefresh,
  onRetry,
}: EmployeeRunsProps) {
  const [expandedId, setExpandedId] = useState<string | null>(null);

  return (
    <section className="employee-runs" aria-label="运行记录">
      <header className="employee-runs-head">
        <button type="button" className="employee-action" onClick={onBack}>
          返回
        </button>
        <h2 className="employee-runs-title">{employee.name}</h2>
        <button type="button" className="employee-action" onClick={onRefresh}>
          刷新
        </button>
      </header>

      {actionError ? (
        <p className="employee-banner" role="alert">
          {actionError}
        </p>
      ) : null}

      {state === 'loading' ? <p className="employee-runs-status">正在加载运行记录…</p> : null}
      {state === 'error' ? (
        <p className="employee-runs-status is-error" role="alert">
          {loadError === 'expired' ? '登录已过期，请重新登录。' : '运行记录加载失败，请稍后重试。'}
        </p>
      ) : null}
      {state === 'ready' && items.length === 0 ? (
        <p className="employee-runs-status">暂无运行记录</p>
      ) : null}

      {items.length > 0 ? (
        <div className="employee-run-list">
          {items.map((run) => {
            const expanded = expandedId === run.id;
            return (
              <article className="employee-run-card" key={run.id} aria-label={`运行 ${run.id}`}>
                <dl className="employee-run-meta">
                  <div>
                    <dt>状态</dt>
                    <dd className={`employee-run-status is-${run.status}`}>
                      {RUN_STATUS_LABELS[run.status] ?? run.status}
                    </dd>
                  </div>
                  <div>
                    <dt>触发</dt>
                    <dd className="employee-run-trigger">{TRIGGER_LABELS[run.trigger]}</dd>
                  </div>
                  <div>
                    <dt>开始</dt>
                    <dd className="employee-run-time">{formatDateTime(run.startedAt)}</dd>
                  </div>
                  <div>
                    <dt>耗时</dt>
                    <dd className="employee-run-duration">
                      {formatDuration(run.startedAt, run.finishedAt)}
                    </dd>
                  </div>
                  <div>
                    <dt>Token</dt>
                    <dd className="employee-run-tokens">
                      {run.promptTokens} / {run.completionTokens}
                    </dd>
                  </div>
                  <div>
                    <dt>成本</dt>
                    <dd className="employee-run-cost">{formatCostMicros(run.costMicros)}</dd>
                  </div>
                </dl>

                <button
                  type="button"
                  className="employee-action employee-run-toggle"
                  aria-expanded={expanded}
                  onClick={() => setExpandedId(expanded ? null : run.id)}
                >
                  {expanded ? '收起' : '详情'}
                </button>

                {expanded ? (
                  <div className="employee-run-detail">
                    <div className="employee-run-input">
                      <span>输入</span>
                      <pre className="employee-run-pre">{run.input || '—'}</pre>
                    </div>
                    <div className="employee-run-output">
                      <span>输出</span>
                      <pre className="employee-run-pre">{run.output || '—'}</pre>
                    </div>
                    {run.errorMessage ? (
                      <div className="employee-run-error-block">
                        <span>错误</span>
                        <p className="employee-run-error">{run.errorMessage}</p>
                      </div>
                    ) : null}
                    <div className="employee-run-steps-block">
                      <span>工具步骤</span>
                      <ol className="employee-run-steps">
                        {run.steps.map((step, index) => (
                          <li className="employee-run-step" key={`${step.at}-${index}`}>
                            <span className={`is-${step.status}`}>{stepLabel(step)}</span>
                            <span className={`is-${step.status}`}>
                              {stepStatusLabel(step.status)}
                            </span>
                            {step.detail ? <small>{step.detail}</small> : null}
                          </li>
                        ))}
                      </ol>
                    </div>
                    {run.status === 'failed' && canManage ? (
                      <button
                        type="button"
                        className="employee-action employee-run-retry"
                        disabled={running}
                        onClick={() => onRetry(run)}
                      >
                        重试
                      </button>
                    ) : null}
                  </div>
                ) : null}
              </article>
            );
          })}
        </div>
      ) : null}
    </section>
  );
}
