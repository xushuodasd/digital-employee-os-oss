import { BriefcaseBusiness, FileUp, Trash2, UserPlus } from 'lucide-react';
import { useState, type ChangeEvent, type FormEvent } from 'react';
import {
  applicantErrors,
  applicantStageLabels,
  applicantStages,
  applicantsCsv,
  csvFileName,
  filterApplicants,
  MAX_APPLICANTS,
  MAX_APPLICANT_SOURCE,
  MAX_DEPARTMENT,
  MAX_NAME,
  MAX_POSITION_TITLE,
  MAX_POSITIONS,
  MAX_RESUME,
  MAX_RESUME_FILE_BYTES,
  newApplicant,
  newPosition,
  positionErrors,
  positionStatusLabels,
  positionStatuses,
  positionsCsv,
  type Applicant,
  type ApplicantFilter,
  type Position,
} from './hr';
import { CsvButton, ViewHeader, type DeskViewProps } from './parts';

const emptyFilter: ApplicantFilter = { positionId: '', stage: '', query: '' };

export default function RecruitingView({ desk, onChange }: DeskViewProps) {
  const [positionForm, setPositionForm] = useState<Position>(newPosition);
  const [positionError, setPositionError] = useState('');
  const [applicantForm, setApplicantForm] = useState<Applicant>(newApplicant);
  const [applicantError, setApplicantError] = useState('');
  const [filter, setFilter] = useState(emptyFilter);
  const [notice, setNotice] = useState('');

  const editingPosition = desk.positions.some((position) => position.id === positionForm.id);
  const editingApplicant = desk.applicants.some((applicant) => applicant.id === applicantForm.id);
  const applicants = filterApplicants(desk, filter);

  function submitPosition(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const candidate: Position = {
      ...positionForm,
      title: positionForm.title.trim(),
      department: positionForm.department.trim(),
    };
    const issue = Object.values(positionErrors(desk, candidate))[0];
    if (issue) {
      setPositionError(issue);
      return;
    }
    if (!editingPosition && desk.positions.length >= MAX_POSITIONS) {
      setPositionError(`职位记录最多保存 ${MAX_POSITIONS} 条。`);
      return;
    }
    onChange({
      ...desk,
      positions: editingPosition
        ? desk.positions.map((position) => (position.id === candidate.id ? candidate : position))
        : [...desk.positions, candidate],
    });
    setPositionForm(newPosition());
    setPositionError('');
    setNotice(editingPosition ? '职位记录已更新。' : '职位记录已添加。');
  }

  function removePosition(position: Position) {
    if (desk.applicants.some((applicant) => applicant.positionId === position.id)) {
      setPositionError(`「${position.title}」仍有应聘记录，请先处理应聘记录。`);
      return;
    }
    onChange({
      ...desk,
      positions: desk.positions.filter((item) => item.id !== position.id),
    });
    if (positionForm.id === position.id) setPositionForm(newPosition());
    setPositionError('');
    setNotice('职位记录已删除。');
  }

  function resetApplicant() {
    setApplicantForm(newApplicant());
    setApplicantError('');
  }

  function importResume(event: ChangeEvent<HTMLInputElement>) {
    // Capture the input and file synchronously; the React event is not retained
    // for the asynchronous FileReader callbacks.
    const input = event.currentTarget;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    if (file.size > MAX_RESUME_FILE_BYTES) {
      setApplicantError(`文件超过 ${MAX_RESUME_FILE_BYTES / 1024} KiB，未导入，当前摘录保持不变。`);
      return;
    }
    const reader = new FileReader();
    reader.onerror = () => setApplicantError('无法读取该文件，请改用粘贴方式。');
    reader.onload = () => {
      const text = typeof reader.result === 'string' ? reader.result : '';
      if (!text.trim()) {
        setApplicantError('文件没有可用的文本内容，当前摘录保持不变。');
        return;
      }
      if (text.length > MAX_RESUME) {
        setApplicantError(
          `文件内容超过 ${MAX_RESUME} 字，未写入，当前摘录保持不变。请精简后再导入。`,
        );
        return;
      }
      setApplicantForm((current) => ({
        ...current,
        resume: text,
        source: file.name.slice(0, MAX_APPLICANT_SOURCE) || current.source,
      }));
      setApplicantError('');
    };
    reader.readAsText(file);
  }

  function submitApplicant(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const candidate: Applicant = {
      ...applicantForm,
      name: applicantForm.name.trim(),
      source: applicantForm.source.trim() || '手工录入',
    };
    const issue = Object.values(applicantErrors(desk, candidate))[0];
    if (issue) {
      setApplicantError(issue);
      return;
    }
    if (!editingApplicant && desk.applicants.length >= MAX_APPLICANTS) {
      setApplicantError(`应聘记录最多保存 ${MAX_APPLICANTS} 条。`);
      return;
    }
    onChange({
      ...desk,
      applicants: editingApplicant
        ? desk.applicants.map((applicant) =>
            applicant.id === candidate.id ? candidate : applicant,
          )
        : [...desk.applicants, candidate],
    });
    setApplicantForm(newApplicant());
    setApplicantError('');
    setNotice(editingApplicant ? '应聘记录已更新。' : '应聘记录已添加。');
  }

  function removeApplicant(applicant: Applicant) {
    onChange({
      ...desk,
      applicants: desk.applicants.filter((item) => item.id !== applicant.id),
    });
    if (applicantForm.id === applicant.id) setApplicantForm(newApplicant());
    setApplicantError('');
    setNotice('应聘记录已删除。');
  }

  return (
    <section className="hr-view" aria-label="招聘与应聘">
      <ViewHeader
        icon={<BriefcaseBusiness size={19} aria-hidden="true" />}
        title="招聘与应聘"
        description="职位与简历原文分别保存；招聘阶段由人工选择，系统不生成筛选结论。"
      >
        <CsvButton
          label="导出职位 CSV"
          disabled={!desk.positions.length}
          build={() => ({
            content: positionsCsv(desk.positions),
            fileName: csvFileName('职位'),
          })}
        />
        <CsvButton
          label="导出应聘记录 CSV"
          disabled={!applicants.length}
          build={() => ({
            content: applicantsCsv(desk, applicants),
            fileName: csvFileName('应聘记录'),
          })}
        />
      </ViewHeader>

      <section className="hr-block" aria-label="职位管理">
        <div className="hr-block-head">
          <h3>职位</h3>
          <p>{desk.positions.length} 条记录</p>
        </div>
        <form className="hr-form" onSubmit={submitPosition}>
          <div className="hr-form-grid">
            <label>
              职位名称
              <input
                value={positionForm.title}
                maxLength={MAX_POSITION_TITLE}
                onChange={(event) =>
                  setPositionForm({ ...positionForm, title: event.currentTarget.value })
                }
              />
            </label>
            <label>
              所属部门
              <input
                value={positionForm.department}
                maxLength={MAX_DEPARTMENT}
                onChange={(event) =>
                  setPositionForm({ ...positionForm, department: event.currentTarget.value })
                }
              />
            </label>
            <label>
              招聘人数
              <input
                type="number"
                min={1}
                max={99}
                step={1}
                value={positionForm.headcount}
                onChange={(event) =>
                  setPositionForm({
                    ...positionForm,
                    headcount: Number(event.currentTarget.value),
                  })
                }
              />
            </label>
            <label>
              职位状态
              <select
                value={positionForm.status}
                onChange={(event) =>
                  setPositionForm({
                    ...positionForm,
                    status: event.currentTarget.value as Position['status'],
                  })
                }
              >
                {positionStatuses.map((status) => (
                  <option key={status} value={status}>
                    {positionStatusLabels[status]}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {positionError && <p role="alert">{positionError}</p>}
          <div className="hr-form-actions">
            <button type="submit">{editingPosition ? '更新职位' : '添加职位'}</button>
            {editingPosition && (
              <button
                type="button"
                onClick={() => {
                  setPositionForm(newPosition());
                  setPositionError('');
                }}
              >
                取消编辑
              </button>
            )}
          </div>
        </form>
        {desk.positions.length ? (
          <ul className="hr-records" aria-label="职位列表">
            {desk.positions.map((position) => {
              const applicantCount = desk.applicants.filter(
                (applicant) => applicant.positionId === position.id,
              ).length;
              return (
                <li key={position.id}>
                  <div className="hr-record-body">
                    <div className="hr-record-main">
                      <strong>{position.title}</strong>
                      <span className="hr-state" data-tone={position.status}>
                        {positionStatusLabels[position.status]}
                      </span>
                    </div>
                    <div className="hr-record-meta">
                      <span>{position.department}</span>
                      <span>计划招聘 {position.headcount} 人</span>
                      <span>{applicantCount} 条应聘记录</span>
                    </div>
                  </div>
                  <div className="hr-record-actions">
                    <button
                      type="button"
                      aria-label={`编辑职位 ${position.title}`}
                      onClick={() => {
                        setPositionForm(position);
                        setPositionError('');
                      }}
                    >
                      编辑
                    </button>
                    <button
                      type="button"
                      className="hr-icon-button"
                      aria-label={`删除职位 ${position.title}`}
                      title="删除职位"
                      onClick={() => removePosition(position)}
                    >
                      <Trash2 size={15} aria-hidden="true" />
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="hr-none">还没有职位记录。</p>
        )}
      </section>

      <section className="hr-block" aria-label="应聘记录">
        <div className="hr-block-head">
          <h3>应聘记录</h3>
          <p>{applicants.length} 条筛选结果</p>
        </div>
        <div className="hr-filters" aria-label="应聘记录筛选">
          <label>
            按职位筛选
            <select
              value={filter.positionId}
              onChange={(event) => setFilter({ ...filter, positionId: event.currentTarget.value })}
            >
              <option value="">全部职位</option>
              {desk.positions.map((position) => (
                <option key={position.id} value={position.id}>
                  {position.title}
                </option>
              ))}
            </select>
          </label>
          <label>
            按阶段筛选
            <select
              value={filter.stage}
              onChange={(event) =>
                setFilter({
                  ...filter,
                  stage: event.currentTarget.value as ApplicantFilter['stage'],
                })
              }
            >
              <option value="">全部阶段</option>
              {applicantStages.map((stage) => (
                <option key={stage} value={stage}>
                  {applicantStageLabels[stage]}
                </option>
              ))}
            </select>
          </label>
          <label>
            搜索应聘者
            <input
              value={filter.query}
              maxLength={60}
              placeholder="姓名、来源或职位"
              onChange={(event) => setFilter({ ...filter, query: event.currentTarget.value })}
            />
          </label>
        </div>
        <form className="hr-form" onSubmit={submitApplicant}>
          <h4>{editingApplicant ? '编辑应聘记录' : '新增应聘记录'}</h4>
          <div className="hr-form-grid">
            <label>
              应聘者姓名
              <input
                value={applicantForm.name}
                maxLength={MAX_NAME}
                onChange={(event) =>
                  setApplicantForm({ ...applicantForm, name: event.currentTarget.value })
                }
              />
            </label>
            <label>
              应聘职位
              <select
                value={applicantForm.positionId}
                onChange={(event) =>
                  setApplicantForm({ ...applicantForm, positionId: event.currentTarget.value })
                }
              >
                <option value="">请选择职位</option>
                {desk.positions.map((position) => (
                  <option key={position.id} value={position.id}>
                    {position.title}
                  </option>
                ))}
              </select>
            </label>
            <label>
              来源
              <input
                value={applicantForm.source}
                maxLength={MAX_APPLICANT_SOURCE}
                onChange={(event) =>
                  setApplicantForm({ ...applicantForm, source: event.currentTarget.value })
                }
              />
            </label>
            <label>
              阶段（人工选择）
              <select
                value={applicantForm.stage}
                onChange={(event) =>
                  setApplicantForm({
                    ...applicantForm,
                    stage: event.currentTarget.value as Applicant['stage'],
                  })
                }
              >
                {applicantStages.map((stage) => (
                  <option key={stage} value={stage}>
                    {applicantStageLabels[stage]}
                  </option>
                ))}
              </select>
            </label>
            <label>
              收到日期
              <input
                type="date"
                value={applicantForm.receivedOn}
                onChange={(event) =>
                  setApplicantForm({ ...applicantForm, receivedOn: event.currentTarget.value })
                }
              />
            </label>
            <label className="hr-file">
              导入 .txt / .md 简历
              <input
                type="file"
                accept=".txt,.md,text/plain,text/markdown"
                onChange={importResume}
              />
            </label>
            <label className="hr-span">
              简历原文摘录（选填，最多 {MAX_RESUME} 字）
              <textarea
                rows={5}
                value={applicantForm.resume}
                maxLength={MAX_RESUME}
                onChange={(event) =>
                  setApplicantForm({ ...applicantForm, resume: event.currentTarget.value })
                }
                placeholder="粘贴简历原文或来源摘录；内容按原样保存，不做自动评价。"
              />
            </label>
          </div>
          {applicantError && <p role="alert">{applicantError}</p>}
          <div className="hr-form-actions">
            <button type="submit">{editingApplicant ? '更新应聘记录' : '添加应聘记录'}</button>
            {editingApplicant && (
              <button type="button" onClick={resetApplicant}>
                取消编辑
              </button>
            )}
            <span className="hr-hint">
              <FileUp size={14} aria-hidden="true" /> 导入仅读取本地文本，超过 {MAX_RESUME}{' '}
              字会拒绝并保留原摘录。
            </span>
          </div>
        </form>
        {applicants.length ? (
          <ul className="hr-records" aria-label="应聘列表">
            {applicants.map((applicant) => (
              <li key={applicant.id}>
                <div className="hr-record-body">
                  <div className="hr-record-main">
                    <strong>{applicant.name}</strong>
                    <span className="hr-state" data-tone={applicant.stage}>
                      {applicantStageLabels[applicant.stage]}
                    </span>
                  </div>
                  <div className="hr-record-meta">
                    <span>
                      {desk.positions.find((position) => position.id === applicant.positionId)
                        ?.title ?? '未知职位'}
                    </span>
                    <span>来源：{applicant.source || '未填写'}</span>
                    <span>收到 {applicant.receivedOn}</span>
                  </div>
                  <details className="hr-resume">
                    <summary>查看简历 / 来源摘录</summary>
                    <pre>{applicant.resume || '未提供摘录。'}</pre>
                  </details>
                </div>
                <div className="hr-record-actions">
                  <button
                    type="button"
                    aria-label={`编辑应聘者 ${applicant.name}`}
                    onClick={() => {
                      setApplicantForm(applicant);
                      setApplicantError('');
                    }}
                  >
                    编辑
                  </button>
                  <button
                    type="button"
                    className="hr-icon-button"
                    aria-label={`删除应聘者 ${applicant.name}`}
                    title="删除应聘记录"
                    onClick={() => removeApplicant(applicant)}
                  >
                    <Trash2 size={15} aria-hidden="true" />
                  </button>
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <p className="hr-none">
            {desk.applicants.length ? '当前筛选下没有应聘记录。' : '还没有应聘记录。'}
          </p>
        )}
      </section>
      {notice && <p role="status">{notice}</p>}
      <p className="hr-hint">
        <UserPlus size={14} aria-hidden="true" />{' '}
        应聘记录只保存录入内容与人工阶段，不包含自动判断或评分。
      </p>
    </section>
  );
}
