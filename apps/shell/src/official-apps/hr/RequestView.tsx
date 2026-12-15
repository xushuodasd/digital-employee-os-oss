import { Send, Trash2 } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import {
  csvFileName,
  employeeName,
  employeeNo,
  filterRequests,
  MAX_PLACE,
  MAX_REQUEST_NOTE,
  MAX_REQUEST_TITLE,
  MAX_REQUESTS,
  newRequest,
  requestErrors,
  requestKindLabels,
  requestKinds,
  requestStatusLabels,
  requestStatuses,
  requestsCsv,
  type HrRequest,
  type RequestFilter,
} from './hr';
import { CsvButton, ViewHeader, type DeskViewProps } from './parts';

const emptyFilter: RequestFilter = { kind: '', status: '', employeeId: '' };

export default function RequestView({ desk, onChange }: DeskViewProps) {
  const [filter, setFilter] = useState(emptyFilter);
  const [form, setForm] = useState<HrRequest>(newRequest);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const editing = desk.requests.some((request) => request.id === form.id);
  const rows = filterRequests(desk, filter);
  const employees = [...desk.employees].sort((left, right) =>
    left.employeeNo.localeCompare(right.employeeNo, 'zh-CN'),
  );

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const candidate: HrRequest = {
      ...form,
      title: form.title.trim(),
      destination: form.destination.trim(),
      note: form.note.trim(),
    };
    const issue = Object.values(requestErrors(desk, candidate))[0];
    if (issue) {
      setError(issue);
      return;
    }
    if (!editing && desk.requests.length >= MAX_REQUESTS) {
      setError(`申请记录最多保存 ${MAX_REQUESTS} 条。`);
      return;
    }
    onChange({
      ...desk,
      requests: editing
        ? desk.requests.map((request) => (request.id === candidate.id ? candidate : request))
        : [...desk.requests, candidate],
    });
    setForm(newRequest());
    setError('');
    setNotice(editing ? '申请记录已更新。' : '申请记录已添加。');
  }

  function remove(request: HrRequest) {
    onChange({ ...desk, requests: desk.requests.filter((item) => item.id !== request.id) });
    if (form.id === request.id) setForm(newRequest());
    setError('');
    setNotice('申请记录已删除。');
  }

  return (
    <section className="hr-view" aria-label="行政与出差申请">
      <ViewHeader
        icon={<Send size={19} aria-hidden="true" />}
        title="行政与出差申请"
        description="同一员工的未驳回申请不能出现日期重叠；出差申请须填写目的地。"
      >
        <CsvButton
          label="导出申请 CSV"
          disabled={!rows.length}
          build={() => ({ content: requestsCsv(desk, rows), fileName: csvFileName('申请') })}
        />
      </ViewHeader>

      <div className="hr-filters" aria-label="申请筛选">
        <label>
          按申请类型筛选
          <select
            value={filter.kind}
            onChange={(event) =>
              setFilter({ ...filter, kind: event.currentTarget.value as RequestFilter['kind'] })
            }
          >
            <option value="">全部类型</option>
            {requestKinds.map((kind) => (
              <option key={kind} value={kind}>
                {requestKindLabels[kind]}
              </option>
            ))}
          </select>
        </label>
        <label>
          按申请状态筛选
          <select
            value={filter.status}
            onChange={(event) =>
              setFilter({ ...filter, status: event.currentTarget.value as RequestFilter['status'] })
            }
          >
            <option value="">全部状态</option>
            {requestStatuses.map((status) => (
              <option key={status} value={status}>
                {requestStatusLabels[status]}
              </option>
            ))}
          </select>
        </label>
        <label>
          按申请员工筛选
          <select
            value={filter.employeeId}
            onChange={(event) => setFilter({ ...filter, employeeId: event.currentTarget.value })}
          >
            <option value="">全部员工</option>
            {employees.map((employee) => (
              <option key={employee.id} value={employee.id}>
                {employee.name}（{employee.employeeNo}）
              </option>
            ))}
          </select>
        </label>
        <p role="status" className="hr-count">
          {rows.length} / {desk.requests.length} 条申请
        </p>
      </div>

      <form className="hr-form" onSubmit={submit}>
        <h3>{editing ? '编辑申请' : '新增申请'}</h3>
        <div className="hr-form-grid">
          <label>
            申请员工
            <select
              value={form.employeeId}
              onChange={(event) => setForm({ ...form, employeeId: event.currentTarget.value })}
            >
              <option value="">请选择员工</option>
              {employees.map((employee) => (
                <option key={employee.id} value={employee.id}>
                  {employee.name}（{employee.employeeNo}）
                </option>
              ))}
            </select>
          </label>
          <label>
            申请类型
            <select
              value={form.kind}
              onChange={(event) =>
                setForm({ ...form, kind: event.currentTarget.value as HrRequest['kind'] })
              }
            >
              {requestKinds.map((kind) => (
                <option key={kind} value={kind}>
                  {requestKindLabels[kind]}
                </option>
              ))}
            </select>
          </label>
          <label className="hr-span">
            申请事由
            <input
              value={form.title}
              maxLength={MAX_REQUEST_TITLE}
              onChange={(event) => setForm({ ...form, title: event.currentTarget.value })}
              placeholder="例如 客户现场支持"
            />
          </label>
          <label>
            开始日期
            <input
              type="date"
              value={form.startOn}
              onChange={(event) => setForm({ ...form, startOn: event.currentTarget.value })}
            />
          </label>
          <label>
            结束日期
            <input
              type="date"
              value={form.endOn}
              onChange={(event) => setForm({ ...form, endOn: event.currentTarget.value })}
            />
          </label>
          <label>
            {form.kind === 'travel' ? '目的地' : '地点 / 事项（选填）'}
            <input
              value={form.destination}
              maxLength={MAX_PLACE}
              onChange={(event) => setForm({ ...form, destination: event.currentTarget.value })}
            />
          </label>
          <label>
            申请状态
            <select
              value={form.status}
              onChange={(event) =>
                setForm({ ...form, status: event.currentTarget.value as HrRequest['status'] })
              }
            >
              {requestStatuses.map((status) => (
                <option key={status} value={status}>
                  {requestStatusLabels[status]}
                </option>
              ))}
            </select>
          </label>
          <label className="hr-span">
            申请备注（选填）
            <input
              value={form.note}
              maxLength={MAX_REQUEST_NOTE}
              onChange={(event) => setForm({ ...form, note: event.currentTarget.value })}
            />
          </label>
        </div>
        {error && <p role="alert">{error}</p>}
        {notice && <p role="status">{notice}</p>}
        <div className="hr-form-actions">
          <button type="submit">{editing ? '更新申请' : '添加申请'}</button>
          {editing && (
            <button
              type="button"
              onClick={() => {
                setForm(newRequest());
                setError('');
              }}
            >
              取消编辑
            </button>
          )}
        </div>
      </form>

      {rows.length ? (
        <ul className="hr-records" aria-label="申请列表">
          {rows.map((request) => (
            <li key={request.id}>
              <div className="hr-record-body">
                <div className="hr-record-main">
                  <strong>{request.title}</strong>
                  <span>{requestKindLabels[request.kind]}</span>
                  <span>{employeeName(desk, request.employeeId)}</span>
                  <span className="hr-state" data-tone={request.status}>
                    {requestStatusLabels[request.status]}
                  </span>
                </div>
                <div className="hr-record-meta">
                  <span>
                    {request.startOn} 至 {request.endOn}
                  </span>
                  <span className="hr-mono">{employeeNo(desk, request.employeeId)}</span>
                  {request.destination && <span>{request.destination}</span>}
                  {request.note && <span>{request.note}</span>}
                </div>
              </div>
              <div className="hr-record-actions">
                <button
                  type="button"
                  aria-label={`编辑申请 ${request.title}`}
                  onClick={() => {
                    setForm(request);
                    setError('');
                    setNotice('');
                  }}
                >
                  编辑
                </button>
                <button
                  type="button"
                  className="hr-icon-button"
                  aria-label={`删除申请 ${request.title}`}
                  title="删除申请"
                  onClick={() => remove(request)}
                >
                  <Trash2 size={15} aria-hidden="true" />
                </button>
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <p className="hr-none">
          {desk.requests.length ? '当前筛选下没有申请记录。' : '还没有申请记录。'}
        </p>
      )}
    </section>
  );
}
