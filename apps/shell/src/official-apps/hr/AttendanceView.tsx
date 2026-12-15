import { CalendarCheck, Trash2 } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import {
  attendanceCsv,
  attendanceErrors,
  attendanceStatusLabels,
  attendanceStatuses,
  csvFileName,
  employeeName,
  employeeNo,
  filterAttendance,
  MAX_ATTENDANCE,
  MAX_ATTENDANCE_NOTE,
  newAttendance,
  type AttendanceFilter,
  type AttendanceRecord,
} from './hr';
import { CsvButton, ViewHeader, type DeskViewProps } from './parts';

const emptyFilter: AttendanceFilter = { from: '', to: '', employeeId: '', status: '' };

export default function AttendanceView({ desk, onChange }: DeskViewProps) {
  const [filter, setFilter] = useState(emptyFilter);
  const [form, setForm] = useState<AttendanceRecord>(newAttendance);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const editing = desk.attendance.some((record) => record.id === form.id);
  const rows = filterAttendance(desk, filter);
  const employees = [...desk.employees].sort((left, right) =>
    left.employeeNo.localeCompare(right.employeeNo, 'zh-CN'),
  );

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const candidate: AttendanceRecord = { ...form, note: form.note.trim() };
    const issue = Object.values(attendanceErrors(desk, candidate))[0];
    if (issue) {
      setError(issue);
      return;
    }
    if (!editing && desk.attendance.length >= MAX_ATTENDANCE) {
      setError(`考勤记录最多保存 ${MAX_ATTENDANCE} 条。`);
      return;
    }
    onChange({
      ...desk,
      attendance: editing
        ? desk.attendance.map((record) => (record.id === candidate.id ? candidate : record))
        : [...desk.attendance, candidate],
    });
    setForm(newAttendance());
    setError('');
    setNotice(editing ? '考勤记录已更新。' : '考勤记录已添加。');
  }

  function remove(record: AttendanceRecord) {
    onChange({ ...desk, attendance: desk.attendance.filter((item) => item.id !== record.id) });
    if (form.id === record.id) setForm(newAttendance());
    setError('');
    setNotice('考勤记录已删除。');
  }

  return (
    <section className="hr-view" aria-label="考勤记录">
      <ViewHeader
        icon={<CalendarCheck size={19} aria-hidden="true" />}
        title="考勤记录"
        description="按员工和日期登记考勤；同一员工同一天只能有一条记录。"
      >
        <CsvButton
          label="导出考勤 CSV"
          disabled={!rows.length}
          build={() => ({ content: attendanceCsv(desk, rows), fileName: csvFileName('考勤') })}
        />
      </ViewHeader>

      <div className="hr-filters" aria-label="考勤筛选">
        <label>
          考勤开始日期
          <input
            type="date"
            value={filter.from}
            onChange={(event) => setFilter({ ...filter, from: event.currentTarget.value })}
          />
        </label>
        <label>
          考勤结束日期
          <input
            type="date"
            value={filter.to}
            onChange={(event) => setFilter({ ...filter, to: event.currentTarget.value })}
          />
        </label>
        <label>
          按员工筛选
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
        <label>
          按考勤状态筛选
          <select
            value={filter.status}
            onChange={(event) =>
              setFilter({
                ...filter,
                status: event.currentTarget.value as AttendanceFilter['status'],
              })
            }
          >
            <option value="">全部状态</option>
            {attendanceStatuses.map((status) => (
              <option key={status} value={status}>
                {attendanceStatusLabels[status]}
              </option>
            ))}
          </select>
        </label>
        <p role="status" className="hr-count">
          {rows.length} / {desk.attendance.length} 条记录
        </p>
      </div>

      <form className="hr-form" onSubmit={submit}>
        <h3>{editing ? '编辑考勤' : '新增考勤'}</h3>
        <div className="hr-form-grid">
          <label>
            考勤员工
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
            考勤日期
            <input
              type="date"
              value={form.date}
              onChange={(event) => setForm({ ...form, date: event.currentTarget.value })}
            />
          </label>
          <label>
            考勤状态
            <select
              value={form.status}
              onChange={(event) =>
                setForm({
                  ...form,
                  status: event.currentTarget.value as AttendanceRecord['status'],
                })
              }
            >
              {attendanceStatuses.map((status) => (
                <option key={status} value={status}>
                  {attendanceStatusLabels[status]}
                </option>
              ))}
            </select>
          </label>
          <label className="hr-span">
            考勤备注（选填）
            <input
              value={form.note}
              maxLength={MAX_ATTENDANCE_NOTE}
              onChange={(event) => setForm({ ...form, note: event.currentTarget.value })}
            />
          </label>
        </div>
        {error && <p role="alert">{error}</p>}
        {notice && <p role="status">{notice}</p>}
        <div className="hr-form-actions">
          <button type="submit">{editing ? '更新考勤' : '添加考勤'}</button>
          {editing && (
            <button
              type="button"
              onClick={() => {
                setForm(newAttendance());
                setError('');
              }}
            >
              取消编辑
            </button>
          )}
        </div>
      </form>

      {rows.length ? (
        <ul className="hr-records" aria-label="考勤列表">
          {rows.map((record) => (
            <li key={record.id}>
              <div className="hr-record-body">
                <div className="hr-record-main">
                  <strong>{record.date}</strong>
                  <span>{employeeName(desk, record.employeeId)}</span>
                  <span className="hr-mono">{employeeNo(desk, record.employeeId)}</span>
                  <span className="hr-state" data-tone={record.status}>
                    {attendanceStatusLabels[record.status]}
                  </span>
                </div>
                <div className="hr-record-meta">{record.note && <span>{record.note}</span>}</div>
              </div>
              <div className="hr-record-actions">
                <button
                  type="button"
                  aria-label={`编辑考勤 ${record.date} ${employeeName(desk, record.employeeId)}`}
                  onClick={() => {
                    setForm(record);
                    setError('');
                    setNotice('');
                  }}
                >
                  编辑
                </button>
                <button
                  type="button"
                  className="hr-icon-button"
                  aria-label={`删除考勤 ${record.date} ${employeeName(desk, record.employeeId)}`}
                  title="删除考勤"
                  onClick={() => remove(record)}
                >
                  <Trash2 size={15} aria-hidden="true" />
                </button>
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <p className="hr-none">
          {desk.attendance.length ? '当前筛选下没有考勤记录。' : '还没有考勤记录。'}
        </p>
      )}
    </section>
  );
}
