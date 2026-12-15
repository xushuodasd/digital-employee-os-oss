import { Armchair, Trash2 } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import {
  csvFileName,
  employeeName,
  employeeNo,
  filterSeats,
  MAX_SEAT_CODE,
  MAX_SEATS,
  MAX_ZONE,
  newSeat,
  seatErrors,
  seatsCsv,
  zonesOf,
  type Seat,
  type SeatFilter,
} from './hr';
import { CsvButton, ViewHeader, type DeskViewProps } from './parts';

const emptyFilter: SeatFilter = { zone: '', occupancy: '' };

export default function SeatView({ desk, onChange }: DeskViewProps) {
  const [filter, setFilter] = useState(emptyFilter);
  const [form, setForm] = useState<Seat>(newSeat);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const editing = desk.seats.some((seat) => seat.id === form.id);
  const rows = filterSeats(desk, filter);
  const zones = zonesOf(desk);
  const occupied = desk.seats.filter((seat) => seat.employeeId).length;
  const unseatedActive = desk.employees.filter(
    (employee) =>
      employee.status === 'active' && !desk.seats.some((seat) => seat.employeeId === employee.id),
  ).length;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const candidate: Seat = {
      ...form,
      code: form.code.trim(),
      zone: form.zone.trim(),
    };
    const issue = Object.values(seatErrors(desk, candidate))[0];
    if (issue) {
      setError(issue);
      return;
    }
    if (!editing && desk.seats.length >= MAX_SEATS) {
      setError(`工位记录最多保存 ${MAX_SEATS} 条。`);
      return;
    }
    onChange({
      ...desk,
      seats: editing
        ? desk.seats.map((seat) => (seat.id === candidate.id ? candidate : seat))
        : [...desk.seats, candidate],
    });
    setForm(newSeat());
    setError('');
    setNotice(editing ? '工位记录已更新。' : '工位记录已添加。');
  }

  function remove(seat: Seat) {
    onChange({ ...desk, seats: desk.seats.filter((item) => item.id !== seat.id) });
    if (form.id === seat.id) setForm(newSeat());
    setError('');
    setNotice('工位记录已删除。');
  }

  return (
    <section className="hr-view" aria-label="工位分配">
      <ViewHeader
        icon={<Armchair size={19} aria-hidden="true" />}
        title="工位分配"
        description="每个工位最多一名员工，每名员工最多一个工位。"
      >
        <CsvButton
          label="导出工位 CSV"
          disabled={!rows.length}
          build={() => ({ content: seatsCsv(desk, rows), fileName: csvFileName('工位') })}
        />
      </ViewHeader>

      <div className="hr-summary-line">
        <span>
          已分配 {occupied} / 共 {desk.seats.length} 个工位
        </span>
        <span>在职未分配工位 {unseatedActive} 人</span>
      </div>

      <div className="hr-filters" aria-label="工位筛选">
        <label>
          按区域筛选
          <select
            value={filter.zone}
            onChange={(event) => setFilter({ ...filter, zone: event.currentTarget.value })}
          >
            <option value="">全部区域</option>
            {zones.map((zone) => (
              <option key={zone} value={zone}>
                {zone}
              </option>
            ))}
          </select>
        </label>
        <label>
          按占用筛选
          <select
            value={filter.occupancy}
            onChange={(event) =>
              setFilter({
                ...filter,
                occupancy: event.currentTarget.value as SeatFilter['occupancy'],
              })
            }
          >
            <option value="">全部工位</option>
            <option value="occupied">已分配</option>
            <option value="vacant">空闲</option>
          </select>
        </label>
        <p role="status" className="hr-count">
          {rows.length} / {desk.seats.length} 个工位
        </p>
      </div>

      <form className="hr-form" onSubmit={submit}>
        <h3>{editing ? '编辑工位' : '新增工位'}</h3>
        <div className="hr-form-grid">
          <label>
            工位编号
            <input
              value={form.code}
              maxLength={MAX_SEAT_CODE}
              onChange={(event) => setForm({ ...form, code: event.currentTarget.value })}
              placeholder="例如 A-03"
            />
          </label>
          <label>
            区域（选填）
            <input
              value={form.zone}
              maxLength={MAX_ZONE}
              onChange={(event) => setForm({ ...form, zone: event.currentTarget.value })}
              placeholder="例如 3F 东区"
            />
          </label>
          <label className="hr-span">
            分配员工
            <select
              value={form.employeeId}
              onChange={(event) => setForm({ ...form, employeeId: event.currentTarget.value })}
            >
              <option value="">暂不分配</option>
              {[...desk.employees]
                .sort((left, right) => left.employeeNo.localeCompare(right.employeeNo, 'zh-CN'))
                .map((employee) => {
                  const seat = desk.seats.find((item) => item.employeeId === employee.id);
                  return (
                    <option key={employee.id} value={employee.id}>
                      {employee.name}（{employee.employeeNo}）
                      {seat && seat.id !== form.id ? ` · 已分配 ${seat.code}` : ''}
                    </option>
                  );
                })}
            </select>
          </label>
        </div>
        {error && <p role="alert">{error}</p>}
        {notice && <p role="status">{notice}</p>}
        <div className="hr-form-actions">
          <button type="submit">{editing ? '更新工位' : '添加工位'}</button>
          {editing && (
            <button
              type="button"
              onClick={() => {
                setForm(newSeat());
                setError('');
              }}
            >
              取消编辑
            </button>
          )}
        </div>
      </form>

      {rows.length ? (
        <ul className="hr-records" aria-label="工位列表">
          {rows.map((seat) => (
            <li key={seat.id}>
              <div className="hr-record-body">
                <div className="hr-record-main">
                  <strong className="hr-mono">{seat.code}</strong>
                  <span className="hr-state" data-tone={seat.employeeId ? 'occupied' : 'vacant'}>
                    {seat.employeeId ? '已分配' : '空闲'}
                  </span>
                </div>
                <div className="hr-record-meta">
                  <span>{seat.zone || '未标注区域'}</span>
                  <span>
                    {seat.employeeId
                      ? `${employeeName(desk, seat.employeeId)} · ${employeeNo(desk, seat.employeeId)}`
                      : '未分配员工'}
                  </span>
                </div>
              </div>
              <div className="hr-record-actions">
                <button
                  type="button"
                  aria-label={`编辑工位 ${seat.code}`}
                  onClick={() => {
                    setForm(seat);
                    setError('');
                    setNotice('');
                  }}
                >
                  编辑
                </button>
                <button
                  type="button"
                  className="hr-icon-button"
                  aria-label={`删除工位 ${seat.code}`}
                  title="删除工位"
                  onClick={() => remove(seat)}
                >
                  <Trash2 size={15} aria-hidden="true" />
                </button>
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <p className="hr-none">
          {desk.seats.length ? '当前筛选下没有工位。' : '还没有工位记录，请先新增工位。'}
        </p>
      )}
    </section>
  );
}
