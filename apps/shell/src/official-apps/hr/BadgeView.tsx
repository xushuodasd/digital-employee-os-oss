import { CreditCard, Trash2 } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import {
  badgeErrors,
  badgeState,
  badgeStateLabels,
  badgesCsv,
  csvFileName,
  employeeName,
  employeeNo,
  filterBadges,
  MAX_BADGE_NUMBER,
  MAX_BADGES,
  newBadge,
  todayIso,
  type Badge,
  type BadgeFilter,
  type BadgeState,
} from './hr';
import { CsvButton, ViewHeader, type DeskViewProps } from './parts';

const emptyFilter: BadgeFilter = { query: '', state: '' };
const stateOptions: BadgeState[] = ['valid', 'expiring', 'expired'];

export default function BadgeView({ desk, onChange }: DeskViewProps) {
  const [filter, setFilter] = useState(emptyFilter);
  const [form, setForm] = useState<Badge>(newBadge);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const editing = desk.badges.some((badge) => badge.id === form.id);
  const today = todayIso();
  const rows = filterBadges(desk, filter, today);
  const employees = [...desk.employees].sort((left, right) =>
    left.employeeNo.localeCompare(right.employeeNo, 'zh-CN'),
  );

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const candidate: Badge = { ...form, number: form.number.trim() };
    const issue = Object.values(badgeErrors(desk, candidate))[0];
    if (issue) {
      setError(issue);
      return;
    }
    if (!editing && desk.badges.length >= MAX_BADGES) {
      setError(`工卡记录最多保存 ${MAX_BADGES} 条。`);
      return;
    }
    onChange({
      ...desk,
      badges: editing
        ? desk.badges.map((badge) => (badge.id === candidate.id ? candidate : badge))
        : [...desk.badges, candidate],
    });
    setForm(newBadge());
    setError('');
    setNotice(editing ? '工卡记录已更新。' : '工卡记录已添加。');
  }

  function remove(badge: Badge) {
    onChange({ ...desk, badges: desk.badges.filter((item) => item.id !== badge.id) });
    if (form.id === badge.id) setForm(newBadge());
    setError('');
    setNotice('工卡记录已删除。');
  }

  return (
    <section className="hr-view" aria-label="工卡管理">
      <ViewHeader
        icon={<CreditCard size={19} aria-hidden="true" />}
        title="工卡管理"
        description="工卡编号唯一；到期日期不得早于签发日期。"
      >
        <CsvButton
          label="导出工卡 CSV"
          disabled={!rows.length}
          build={() => ({ content: badgesCsv(desk, rows, today), fileName: csvFileName('工卡') })}
        />
      </ViewHeader>

      <div className="hr-filters" aria-label="工卡筛选">
        <label>
          搜索工卡
          <input
            value={filter.query}
            maxLength={40}
            placeholder="工卡编号、员工姓名或工号"
            onChange={(event) => setFilter({ ...filter, query: event.currentTarget.value })}
          />
        </label>
        <label>
          按工卡状态筛选
          <select
            value={filter.state}
            onChange={(event) =>
              setFilter({ ...filter, state: event.currentTarget.value as BadgeFilter['state'] })
            }
          >
            <option value="">全部状态</option>
            {stateOptions.map((state) => (
              <option key={state} value={state}>
                {badgeStateLabels[state]}
              </option>
            ))}
          </select>
        </label>
        <p role="status" className="hr-count">
          {rows.length} / {desk.badges.length} 张工卡
        </p>
      </div>

      <form className="hr-form" onSubmit={submit}>
        <h3>{editing ? '编辑工卡' : '新增工卡'}</h3>
        <div className="hr-form-grid">
          <label>
            工卡员工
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
            工卡编号
            <input
              value={form.number}
              maxLength={MAX_BADGE_NUMBER}
              onChange={(event) => setForm({ ...form, number: event.currentTarget.value })}
              placeholder="例如 DEMO-B1003"
            />
          </label>
          <label>
            签发日期
            <input
              type="date"
              value={form.issuedOn}
              onChange={(event) => setForm({ ...form, issuedOn: event.currentTarget.value })}
            />
          </label>
          <label>
            到期日期
            <input
              type="date"
              value={form.expiresOn}
              onChange={(event) => setForm({ ...form, expiresOn: event.currentTarget.value })}
            />
          </label>
        </div>
        {error && <p role="alert">{error}</p>}
        {notice && <p role="status">{notice}</p>}
        <div className="hr-form-actions">
          <button type="submit">{editing ? '更新工卡' : '添加工卡'}</button>
          {editing && (
            <button
              type="button"
              onClick={() => {
                setForm(newBadge());
                setError('');
              }}
            >
              取消编辑
            </button>
          )}
        </div>
      </form>

      {rows.length ? (
        <ul className="hr-records" aria-label="工卡列表">
          {rows.map((badge) => {
            const state = badgeState(badge.expiresOn, today);
            return (
              <li key={badge.id}>
                <div className="hr-record-body">
                  <div className="hr-record-main">
                    <strong className="hr-mono">{badge.number}</strong>
                    <span>{employeeName(desk, badge.employeeId)}</span>
                    <span className="hr-mono">{employeeNo(desk, badge.employeeId)}</span>
                    <span className="hr-state" data-tone={state}>
                      {badgeStateLabels[state]}
                    </span>
                  </div>
                  <div className="hr-record-meta">
                    <span>签发 {badge.issuedOn}</span>
                    <span>到期 {badge.expiresOn}</span>
                  </div>
                </div>
                <div className="hr-record-actions">
                  <button
                    type="button"
                    aria-label={`编辑工卡 ${badge.number}`}
                    onClick={() => {
                      setForm(badge);
                      setError('');
                      setNotice('');
                    }}
                  >
                    编辑
                  </button>
                  <button
                    type="button"
                    className="hr-icon-button"
                    aria-label={`删除工卡 ${badge.number}`}
                    title="删除工卡"
                    onClick={() => remove(badge)}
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
          {desk.badges.length ? '当前筛选下没有工卡。' : '还没有工卡记录。'}
        </p>
      )}
    </section>
  );
}
