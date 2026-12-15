import { Trash2, UserRound } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import {
  csvFileName,
  departmentsOf,
  employeeErrors,
  employeeSeat,
  employeesCsv,
  employmentStatusLabels,
  employmentStatuses,
  filterEmployees,
  MAX_DEPARTMENT,
  MAX_EMPLOYEE_NO,
  MAX_EMPLOYEE_NOTE,
  MAX_EMPLOYEES,
  MAX_NAME,
  MAX_POSITION_TITLE,
  newEmployee,
  type Employee,
  type EmployeeFilter,
} from './hr';
import { CsvButton, ViewHeader, type DeskViewProps } from './parts';

const emptyFilter: EmployeeFilter = { query: '', department: '', status: '' };

export default function EmployeeView({ desk, onChange }: DeskViewProps) {
  const [filter, setFilter] = useState(emptyFilter);
  const [form, setForm] = useState<Employee>(newEmployee);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const editing = desk.employees.some((employee) => employee.id === form.id);
  const rows = filterEmployees(desk, filter);
  const departments = departmentsOf(desk);

  function edit(employee: Employee) {
    setForm(employee);
    setError('');
    setNotice('');
  }

  function reset() {
    setForm(newEmployee());
    setError('');
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const candidate: Employee = {
      ...form,
      employeeNo: form.employeeNo.trim(),
      name: form.name.trim(),
      department: form.department.trim(),
      position: form.position.trim(),
      note: form.note.trim(),
    };
    const issue = Object.values(employeeErrors(desk, candidate))[0];
    if (issue) {
      setError(issue);
      return;
    }
    if (!editing && desk.employees.length >= MAX_EMPLOYEES) {
      setError(`员工记录最多保存 ${MAX_EMPLOYEES} 条。`);
      return;
    }
    onChange({
      ...desk,
      employees: editing
        ? desk.employees.map((employee) => (employee.id === candidate.id ? candidate : employee))
        : [...desk.employees, candidate],
    });
    setForm(newEmployee());
    setError('');
    setNotice(editing ? '员工记录已更新。' : '员工记录已添加。');
  }

  function remove(employee: Employee) {
    const linked =
      desk.seats.some((seat) => seat.employeeId === employee.id) ||
      desk.attendance.some((record) => record.employeeId === employee.id) ||
      desk.badges.some((badge) => badge.employeeId === employee.id) ||
      desk.requests.some((request) => request.employeeId === employee.id);
    if (linked) {
      setNotice('');
      setError(`「${employee.name}」仍有工位、考勤、工卡或申请记录，请先解除关联。`);
      return;
    }
    onChange({
      ...desk,
      employees: desk.employees.filter((item) => item.id !== employee.id),
    });
    if (form.id === employee.id) setForm(newEmployee());
    setError('');
    setNotice('员工记录已删除。');
  }

  return (
    <section className="hr-view" aria-label="员工档案">
      <ViewHeader
        icon={<UserRound size={19} aria-hidden="true" />}
        title="员工档案"
        description="维护工号、部门、职位与在职状态；工号在同一记录内唯一。"
      >
        <CsvButton
          label="导出筛选员工 CSV"
          disabled={!rows.length}
          build={() => ({
            content: employeesCsv(desk, rows),
            fileName: csvFileName('员工'),
          })}
        />
      </ViewHeader>

      <div className="hr-filters" aria-label="员工筛选">
        <label>
          搜索员工
          <input
            value={filter.query}
            maxLength={60}
            placeholder="姓名、工号、部门或职位"
            onChange={(event) => setFilter({ ...filter, query: event.currentTarget.value })}
          />
        </label>
        <label>
          按部门筛选
          <select
            value={filter.department}
            onChange={(event) => setFilter({ ...filter, department: event.currentTarget.value })}
          >
            <option value="">全部部门</option>
            {departments.map((department) => (
              <option key={department} value={department}>
                {department}
              </option>
            ))}
          </select>
        </label>
        <label>
          按状态筛选
          <select
            value={filter.status}
            onChange={(event) =>
              setFilter({
                ...filter,
                status: event.currentTarget.value as EmployeeFilter['status'],
              })
            }
          >
            <option value="">全部状态</option>
            {employmentStatuses.map((status) => (
              <option key={status} value={status}>
                {employmentStatusLabels[status]}
              </option>
            ))}
          </select>
        </label>
        <p role="status" className="hr-count">
          {rows.length} / {desk.employees.length} 人
        </p>
      </div>

      <form className="hr-form" onSubmit={submit}>
        <h3>{editing ? '编辑员工' : '新增员工'}</h3>
        <div className="hr-form-grid">
          <label>
            工号
            <input
              value={form.employeeNo}
              maxLength={MAX_EMPLOYEE_NO}
              onChange={(event) => setForm({ ...form, employeeNo: event.currentTarget.value })}
              placeholder="例如 DEMO-004"
            />
          </label>
          <label>
            姓名
            <input
              value={form.name}
              maxLength={MAX_NAME}
              onChange={(event) => setForm({ ...form, name: event.currentTarget.value })}
            />
          </label>
          <label>
            部门
            <input
              value={form.department}
              maxLength={MAX_DEPARTMENT}
              list="hr-department-options"
              onChange={(event) => setForm({ ...form, department: event.currentTarget.value })}
            />
          </label>
          <label>
            职位
            <input
              value={form.position}
              maxLength={MAX_POSITION_TITLE}
              onChange={(event) => setForm({ ...form, position: event.currentTarget.value })}
            />
          </label>
          <label>
            在职状态
            <select
              value={form.status}
              onChange={(event) =>
                setForm({ ...form, status: event.currentTarget.value as Employee['status'] })
              }
            >
              {employmentStatuses.map((status) => (
                <option key={status} value={status}>
                  {employmentStatusLabels[status]}
                </option>
              ))}
            </select>
          </label>
          <label>
            入职日期
            <input
              type="date"
              value={form.hiredOn}
              onChange={(event) => setForm({ ...form, hiredOn: event.currentTarget.value })}
            />
          </label>
          <label className="hr-span">
            备注（选填）
            <input
              value={form.note}
              maxLength={MAX_EMPLOYEE_NOTE}
              onChange={(event) => setForm({ ...form, note: event.currentTarget.value })}
            />
          </label>
        </div>
        <datalist id="hr-department-options">
          {departments.map((department) => (
            <option key={department} value={department} />
          ))}
        </datalist>
        {error && <p role="alert">{error}</p>}
        {notice && <p role="status">{notice}</p>}
        <div className="hr-form-actions">
          <button type="submit">{editing ? '更新员工' : '添加员工'}</button>
          {editing && (
            <button type="button" onClick={reset}>
              取消编辑
            </button>
          )}
        </div>
      </form>

      {rows.length ? (
        <ul className="hr-records" aria-label="员工列表">
          {rows.map((employee) => {
            const seat = employeeSeat(desk, employee.id);
            return (
              <li key={employee.id}>
                <div className="hr-record-body">
                  <div className="hr-record-main">
                    <strong>{employee.name}</strong>
                    <span className="hr-mono">{employee.employeeNo}</span>
                    <span className="hr-state" data-tone={employee.status}>
                      {employmentStatusLabels[employee.status]}
                    </span>
                  </div>
                  <div className="hr-record-meta">
                    <span>
                      {employee.department} · {employee.position}
                    </span>
                    <span>入职 {employee.hiredOn}</span>
                    <span>{seat ? `工位 ${seat.code}` : '未分配工位'}</span>
                    {employee.note && <span>{employee.note}</span>}
                  </div>
                </div>
                <div className="hr-record-actions">
                  <button
                    type="button"
                    aria-label={`编辑员工 ${employee.name}`}
                    onClick={() => edit(employee)}
                  >
                    编辑
                  </button>
                  <button
                    type="button"
                    className="hr-icon-button"
                    aria-label={`删除员工 ${employee.name}`}
                    title="删除员工"
                    onClick={() => remove(employee)}
                  >
                    <Trash2 size={15} aria-hidden="true" />
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="hr-none">
          {desk.employees.length ? '当前筛选下没有员工。' : '还没有员工记录，请在上方新增。'}
        </p>
      )}
    </section>
  );
}
