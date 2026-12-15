import { useEffect, useId, useState, type FormEvent } from 'react';
import { type ApiEmployee, type ApiEmployeeInput } from '../api/client';
import { EMPLOYEE_TOOL_OPTIONS, SCHEDULE_PRESETS, validateEmployeeDraft } from './employeeModel';

export type EmployeeEditorProps = {
  employee: ApiEmployee | null;
  modelOptions: { id: string; label: string }[];
  saving: boolean;
  error: string | null;
  onSubmit: (input: ApiEmployeeInput) => void;
  onCancel: () => void;
};

function employeeDraft(employee: ApiEmployee): ApiEmployeeInput {
  return {
    name: employee.name,
    roleTitle: employee.roleTitle,
    description: employee.description,
    model: employee.model,
    systemPrompt: employee.systemPrompt,
    instruction: employee.instruction,
    tools: [...employee.tools],
    schedule: employee.schedule,
    timezone: employee.timezone,
    enabled: employee.enabled,
  };
}

function newEmployeeDraft(modelOptions: EmployeeEditorProps['modelOptions']): ApiEmployeeInput {
  return {
    name: '',
    roleTitle: '',
    description: '',
    // 优先选中目录中的第一个模型；目录不可用时仍可手动输入模型 ID。
    model: modelOptions[0]?.id ?? '',
    systemPrompt: '',
    instruction: '',
    tools: [],
    schedule: '',
    timezone: 'Asia/Shanghai',
    enabled: true,
  };
}

function countRunes(value: string): number {
  return Array.from(value).length;
}

function scheduleLabel(schedule: string): string {
  const trimmed = schedule.trim();
  if (!trimmed) return '仅手动';
  return SCHEDULE_PRESETS.find((preset) => preset.cron === trimmed)?.label ?? trimmed;
}

function toolLabels(tools: string[]): string {
  const labels = EMPLOYEE_TOOL_OPTIONS.filter((option) => tools.includes(option.name)).map(
    (option) => option.label,
  );
  return labels.join('、') || '未选择';
}

function IconBack() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      aria-hidden="true"
    >
      <path d="M10 3.5 5.5 8l4.5 4.5" />
    </svg>
  );
}

function IconPerson() {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.2"
      aria-hidden="true"
    >
      <circle cx="8" cy="5.2" r="2.5" />
      <path d="M3.2 13.4c0-2.5 2.2-4 4.8-4s4.8 1.5 4.8 4" />
    </svg>
  );
}

function IconText() {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.2"
      aria-hidden="true"
    >
      <path d="M3 4.2h10M3 8h10M3 11.8h6" />
    </svg>
  );
}

function IconClock() {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.2"
      aria-hidden="true"
    >
      <circle cx="8" cy="8" r="5.2" />
      <path d="M8 4.8v3.4l2.3 1.4" />
    </svg>
  );
}

function IconCheck() {
  return (
    <svg
      width="11"
      height="11"
      viewBox="0 0 12 12"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      aria-hidden="true"
    >
      <path d="m2.5 6.2 2.2 2.3 4.8-5" />
    </svg>
  );
}

export default function EmployeeEditor({
  employee,
  modelOptions,
  saving,
  error,
  onSubmit,
  onCancel,
}: EmployeeEditorProps) {
  const baseId = useId();
  const descriptionHintId = `${baseId}-description-hint`;
  const scheduleHintId = `${baseId}-schedule-hint`;
  const toolsLabelId = `${baseId}-tools`;
  const employeeId = employee?.id ?? null;
  const [draft, setDraft] = useState<ApiEmployeeInput>(() =>
    employee ? employeeDraft(employee) : newEmployeeDraft(modelOptions),
  );
  const [draftSourceId, setDraftSourceId] = useState<string | null>(employeeId);
  const [localError, setLocalError] = useState<string | null>(null);

  // 切换正在编辑的员工时重建草稿；同一员工的重新渲染保留未提交的修改。
  if (draftSourceId !== employeeId) {
    setDraftSourceId(employeeId);
    setDraft(employee ? employeeDraft(employee) : newEmployeeDraft(modelOptions));
    setLocalError(null);
  }

  // 模型目录晚于编辑器到达时补上默认模型；已输入或已选择的模型保持原样。
  const firstModelId = modelOptions[0]?.id ?? '';
  useEffect(() => {
    if (!firstModelId) return;
    setDraft((current) => (current.model === '' ? { ...current, model: firstModelId } : current));
  }, [employeeId, firstModelId]);

  function update<K extends keyof ApiEmployeeInput>(key: K, value: ApiEmployeeInput[K]) {
    setDraft((current) => ({ ...current, [key]: value }));
    setLocalError(null);
  }

  function toggleTool(name: string, checked: boolean) {
    setDraft((current) => ({
      ...current,
      tools: checked
        ? [...current.tools.filter((tool) => tool !== name), name]
        : current.tools.filter((tool) => tool !== name),
    }));
    setLocalError(null);
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    const input: ApiEmployeeInput = { ...draft, tools: [...draft.tools] };
    const message = validateEmployeeDraft(input);
    if (message) {
      setLocalError(message);
      return;
    }
    setLocalError(null);
    onSubmit(input);
  }

  const message = localError ?? error;
  const previewName = draft.name.trim() || '未命名员工';
  const previewInitial = Array.from(draft.name.trim())[0] ?? '新';

  return (
    <form className="employee-editor-form" aria-label="员工表单" onSubmit={submit}>
      <header className="employee-editor-bar">
        <button
          type="button"
          className="employee-editor-back"
          onClick={onCancel}
          aria-label="返回员工列表"
        >
          <IconBack />
        </button>
        <h2 className="employee-editor-title">{employee ? '编辑员工' : '新建员工'}</h2>
        <div className="employee-editor-bar-actions">
          <button
            type="button"
            className="employee-editor-button employee-editor-button--ghost"
            onClick={onCancel}
          >
            取消
          </button>
          <button
            type="submit"
            className="employee-editor-button employee-editor-button--primary"
            disabled={saving}
          >
            {saving ? '正在保存…' : '保存'}
          </button>
        </div>
      </header>

      <div className="employee-editor-body">
        <div className="employee-editor-fields">
          <section className="employee-editor-section" aria-labelledby={`${baseId}-basic`}>
            <h3 className="employee-editor-section-title" id={`${baseId}-basic`}>
              <IconPerson />
              基本信息
            </h3>
            <div className="employee-editor-grid">
              <label className="employee-editor-field">
                <span className="employee-editor-field-label">名称</span>
                <input
                  className="employee-editor-input"
                  maxLength={40}
                  value={draft.name}
                  onChange={(event) => update('name', event.target.value)}
                />
              </label>
              <label className="employee-editor-field">
                <span className="employee-editor-field-label">岗位</span>
                <input
                  className="employee-editor-input"
                  maxLength={40}
                  value={draft.roleTitle}
                  onChange={(event) => update('roleTitle', event.target.value)}
                />
              </label>
              <div className="employee-editor-field employee-editor-field--wide">
                <div className="employee-editor-field-head">
                  <label className="employee-editor-field-label" htmlFor={`${baseId}-description`}>
                    描述
                  </label>
                  <span className="employee-editor-counter" id={descriptionHintId}>
                    {countRunes(draft.description)} / 500
                  </span>
                </div>
                <textarea
                  id={`${baseId}-description`}
                  className="employee-editor-textarea"
                  maxLength={500}
                  rows={2}
                  value={draft.description}
                  aria-describedby={descriptionHintId}
                  onChange={(event) => update('description', event.target.value)}
                />
              </div>
            </div>
          </section>

          <section className="employee-editor-section" aria-labelledby={`${baseId}-prompts`}>
            <h3 className="employee-editor-section-title" id={`${baseId}-prompts`}>
              <IconText />
              提示词
            </h3>
            <div className="employee-editor-grid">
              <div className="employee-editor-field">
                <div className="employee-editor-field-head">
                  <label className="employee-editor-field-label" htmlFor={`${baseId}-prompt`}>
                    系统提示词
                  </label>
                  <span className="employee-editor-counter">
                    {countRunes(draft.systemPrompt)} / 4000
                  </span>
                </div>
                <textarea
                  id={`${baseId}-prompt`}
                  className="employee-editor-textarea"
                  maxLength={4000}
                  rows={4}
                  value={draft.systemPrompt}
                  onChange={(event) => update('systemPrompt', event.target.value)}
                />
              </div>
              <div className="employee-editor-field">
                <div className="employee-editor-field-head">
                  <label className="employee-editor-field-label" htmlFor={`${baseId}-instruction`}>
                    任务指令
                  </label>
                  <span className="employee-editor-counter">
                    {countRunes(draft.instruction)} / 4000
                  </span>
                </div>
                <textarea
                  id={`${baseId}-instruction`}
                  className="employee-editor-textarea"
                  maxLength={4000}
                  rows={4}
                  value={draft.instruction}
                  onChange={(event) => update('instruction', event.target.value)}
                />
              </div>
            </div>
          </section>

          <section className="employee-editor-section" aria-labelledby={`${baseId}-run`}>
            <h3 className="employee-editor-section-title" id={`${baseId}-run`}>
              <IconClock />
              运行
            </h3>
            <div className="employee-editor-grid">
              <label className="employee-editor-field">
                <span className="employee-editor-field-label">模型</span>
                <input
                  className="employee-editor-input"
                  list={`${baseId}-model-options`}
                  placeholder="选择或输入模型 ID"
                  value={draft.model}
                  onChange={(event) => update('model', event.target.value)}
                />
              </label>
              <datalist id={`${baseId}-model-options`}>
                {modelOptions.map((option) => (
                  <option key={option.id} value={option.id}>
                    {option.label}
                  </option>
                ))}
              </datalist>
              <label className="employee-editor-field">
                <span className="employee-editor-field-label">时区</span>
                <input
                  className="employee-editor-input"
                  value={draft.timezone}
                  onChange={(event) => update('timezone', event.target.value)}
                />
              </label>
              <div className="employee-editor-field employee-editor-field--wide">
                <div className="employee-editor-field-head">
                  <label className="employee-editor-field-label" htmlFor={`${baseId}-schedule`}>
                    班次
                  </label>
                  <span className="employee-editor-hint" id={scheduleHintId}>
                    留空表示仅手动运行
                  </span>
                </div>
                <div className="employee-editor-schedule">
                  <input
                    id={`${baseId}-schedule`}
                    className="employee-editor-input"
                    placeholder="如 0 9 * * 1-5"
                    value={draft.schedule}
                    aria-describedby={scheduleHintId}
                    onChange={(event) => update('schedule', event.target.value)}
                  />
                  <div className="employee-editor-segmented" role="group" aria-label="班次预设">
                    {SCHEDULE_PRESETS.map((preset) => (
                      <button
                        key={preset.id}
                        type="button"
                        className="employee-editor-segment"
                        aria-pressed={draft.schedule === preset.cron}
                        onClick={() => update('schedule', preset.cron)}
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
              <div className="employee-editor-field employee-editor-field--wide">
                <span className="employee-editor-field-label" id={toolsLabelId}>
                  工具
                </span>
                <div className="employee-editor-chips" role="group" aria-labelledby={toolsLabelId}>
                  {EMPLOYEE_TOOL_OPTIONS.map((tool) => {
                    const checked = draft.tools.includes(tool.name);
                    return (
                      <label
                        key={tool.name}
                        className={`employee-editor-chip${checked ? ' is-on' : ''}`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(event) => toggleTool(tool.name, event.target.checked)}
                        />
                        {checked ? (
                          <span className="employee-editor-chip-mark" aria-hidden="true">
                            <IconCheck />
                          </span>
                        ) : null}
                        {tool.label}
                      </label>
                    );
                  })}
                </div>
              </div>
              <div className="employee-editor-switch-row employee-editor-field--wide">
                <div>
                  <label className="employee-editor-field-label" htmlFor={`${baseId}-enabled`}>
                    启用
                  </label>
                  <p className="employee-editor-switch-sub">保存后按班次自动运行</p>
                </div>
                <label className="employee-editor-switch">
                  <input
                    id={`${baseId}-enabled`}
                    type="checkbox"
                    checked={draft.enabled}
                    onChange={(event) => update('enabled', event.target.checked)}
                  />
                  <span className="employee-editor-switch-track" aria-hidden="true">
                    <span className="employee-editor-switch-thumb" />
                  </span>
                </label>
              </div>
            </div>
          </section>

          {message ? (
            <p className="settings-inline-error" role="alert">
              {message}
            </p>
          ) : null}
        </div>

        <aside className="employee-editor-preview" aria-hidden="true">
          <p className="employee-editor-preview-caption">预览</p>
          <article className="employee-editor-preview-card">
            <div className="employee-editor-preview-head">
              <span className="employee-editor-avatar">{previewInitial}</span>
              <div>
                <p className="employee-editor-preview-name">
                  {previewName}
                  <span className={`employee-editor-status-dot${draft.enabled ? ' is-on' : ''}`} />
                </p>
                <p className="employee-editor-preview-role">
                  {draft.roleTitle.trim() || '未设置岗位'}
                </p>
              </div>
            </div>
            {draft.description.trim() ? (
              <p className="employee-editor-preview-desc">{draft.description.trim()}</p>
            ) : null}
            <dl className="employee-editor-preview-meta">
              <div>
                <dt>模型</dt>
                <dd>{draft.model.trim() || '未选择'}</dd>
              </div>
              <div>
                <dt>班次</dt>
                <dd>{scheduleLabel(draft.schedule)}</dd>
              </div>
              <div>
                <dt>工具</dt>
                <dd>{toolLabels(draft.tools)}</dd>
              </div>
              <div>
                <dt>状态</dt>
                <dd>{draft.enabled ? '已启用' : '已停用'}</dd>
              </div>
            </dl>
          </article>
        </aside>
      </div>
    </form>
  );
}
