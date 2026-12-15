import { Pencil, Trash2 } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { newId } from '../../shell/id';
import { formulaStructuralError, type TableEvaluation } from './formula';
import {
  FIELD_TYPE_LABELS,
  MAX_FIELD_NAME,
  MAX_FIELDS,
  MAX_FORMULA,
  MAX_OPTION,
  MAX_OPTIONS,
  addField,
  removeField,
  updateField,
  type FieldType,
  type Table,
  type TableField,
} from './table';

type FieldPanelProps = {
  table: Table;
  evaluation: TableEvaluation;
  onChange: (table: Table) => void;
  onNotice: (message: string) => void;
};

type FieldForm = {
  id: string | null;
  name: string;
  type: FieldType;
  options: string;
  formula: string;
};

const typeOptions: { value: FieldType; label: string }[] = [
  { value: 'text', label: '文本' },
  { value: 'number', label: '数字' },
  { value: 'select', label: '单选' },
  { value: 'formula', label: '公式' },
];

function blankForm(): FieldForm {
  return { id: null, name: '', type: 'text', options: '', formula: '' };
}

function parseOptions(input: string): string[] {
  return input
    .split(/[,，\n]/)
    .map((option) => option.trim())
    .filter(Boolean);
}

function optionProblem(options: string[]): string {
  if (!options.length) return '单选字段至少需要一个选项。';
  if (options.length > MAX_OPTIONS) return `最多支持 ${MAX_OPTIONS} 个选项。`;
  if (options.some((option) => option.length > MAX_OPTION)) {
    return `每个选项最多 ${MAX_OPTION} 个字符。`;
  }
  if (new Set(options).size !== options.length) return '选项不能重复。';
  return '';
}

export function FieldPanel({ table, evaluation, onChange, onNotice }: FieldPanelProps) {
  const [form, setForm] = useState<FieldForm>(blankForm);
  const [formError, setFormError] = useState('');
  const showForm = form.id !== null || table.fields.length < MAX_FIELDS;

  function edit(field: TableField) {
    setForm({
      id: field.id,
      name: field.name,
      type: field.type,
      options: field.options.join('，'),
      formula: field.formula,
    });
    setFormError('');
  }

  function reset() {
    setForm(blankForm());
    setFormError('');
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = form.name.trim();
    if (!name) {
      setFormError('请填写字段名称。');
      return;
    }
    if (name.length > MAX_FIELD_NAME) {
      setFormError(`字段名称最多 ${MAX_FIELD_NAME} 个字符。`);
      return;
    }
    if (/[\u0000-\u001f\u007f{}]/.test(name)) {
      setFormError('字段名称不能包含花括号或控制字符。');
      return;
    }
    if (table.fields.some((field) => field.name === name && field.id !== form.id)) {
      setFormError(`已有名为「${name}」的字段。`);
      return;
    }

    let options: string[] = [];
    let formula = '';
    if (form.type === 'select') {
      options = parseOptions(form.options);
      const problem = optionProblem(options);
      if (problem) {
        setFormError(problem);
        return;
      }
    } else if (form.type === 'formula') {
      formula = form.formula.trim();
      if (!formula) {
        setFormError('请填写公式。');
        return;
      }
      if (formula.length > MAX_FORMULA) {
        setFormError(`公式最多 ${MAX_FORMULA} 个字符。`);
        return;
      }
    }

    const field: TableField = {
      id: form.id ?? newId(),
      name,
      type: form.type,
      options,
      formula,
    };
    const candidate = form.id ? updateField(table, field) : addField(table, field);
    const savedField = candidate.fields.find((candidateField) => candidateField.id === field.id);
    if (!savedField) {
      setFormError('无法更新此字段，请重新打开。');
      return;
    }

    if (savedField.type === 'formula') {
      const issue = formulaStructuralError(candidate, savedField);
      if (issue) {
        setFormError(issue);
        return;
      }
    }

    onChange(candidate);
    onNotice(form.id ? `已更新字段「${name}」。` : `已添加字段「${name}」。`);
    reset();
  }

  function remove(field: TableField) {
    const referenced = table.fields.some(
      (candidate) =>
        candidate.type === 'formula' &&
        candidate.id !== field.id &&
        candidate.formula.includes(`{${field.name}}`),
    );
    onChange(removeField(table, field.id));
    onNotice(
      referenced
        ? `已删除字段「${field.name}」，引用它的公式需要修正。`
        : `已删除字段「${field.name}」。`,
    );
    if (form.id === field.id) reset();
  }

  return (
    <aside className="mt-fields" aria-label="字段管理">
      <div className="mt-aside-heading">
        <h2>字段</h2>
        <span>
          {table.fields.length} / {MAX_FIELDS}
        </span>
      </div>

      {table.fields.length ? (
        <ul className="mt-field-list">
          {table.fields.map((field) => {
            const issue = evaluation.structural[field.id];
            return (
              <li key={field.id}>
                <div className="mt-field-info">
                  <div className="mt-field-name">
                    <strong>{field.name}</strong>
                    <span>{FIELD_TYPE_LABELS[field.type]}</span>
                  </div>
                  {field.type === 'select' && <p>选项：{field.options.join(' / ')}</p>}
                  {field.type === 'formula' && <code>{field.formula}</code>}
                  {issue && (
                    <p className="mt-field-error" role="alert">
                      {issue}
                    </p>
                  )}
                </div>
                <div className="mt-field-actions">
                  <button
                    type="button"
                    aria-label={`编辑字段 ${field.name}`}
                    title="编辑字段"
                    onClick={() => edit(field)}
                  >
                    <Pencil size={14} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    aria-label={`删除字段 ${field.name}`}
                    title="删除字段"
                    onClick={() => remove(field)}
                  >
                    <Trash2 size={14} aria-hidden="true" />
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="mt-muted">还没有字段。添加文本、数字、单选或公式字段后即可录入记录。</p>
      )}

      {showForm ? (
        <form className="mt-field-form" onSubmit={submit}>
          <h3>{form.id ? '编辑字段' : '添加字段'}</h3>
          <label>
            <span>字段名称</span>
            <input
              aria-label="字段名称"
              value={form.name}
              maxLength={MAX_FIELD_NAME}
              onChange={(event) => setForm({ ...form, name: event.currentTarget.value })}
            />
          </label>

          {form.id ? (
            <p className="mt-muted">类型：{FIELD_TYPE_LABELS[form.type]}（创建后不可更改）</p>
          ) : (
            <label>
              <span>字段类型</span>
              <select
                aria-label="字段类型"
                value={form.type}
                onChange={(event) =>
                  setForm({ ...form, type: event.currentTarget.value as FieldType })
                }
              >
                {typeOptions.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
          )}

          {form.type === 'select' && (
            <label>
              <span>选项</span>
              <input
                aria-label="字段选项"
                value={form.options}
                maxLength={MAX_OPTIONS * (MAX_OPTION + 1)}
                placeholder="用逗号分隔，例如：待开始，进行中，已完成"
                onChange={(event) => setForm({ ...form, options: event.currentTarget.value })}
              />
            </label>
          )}

          {form.type === 'formula' && (
            <label>
              <span>公式</span>
              <input
                aria-label="字段公式"
                value={form.formula}
                maxLength={MAX_FORMULA}
                placeholder="{数量} * {单价}"
                onChange={(event) => setForm({ ...form, formula: event.currentTarget.value })}
              />
              <small>{'仅支持数字、{字段}、+ - * / 和括号；循环引用会被拒绝。'}</small>
            </label>
          )}

          {formError && <p role="alert">{formError}</p>}

          <div className="mt-form-actions">
            <button type="submit">{form.id ? '保存字段' : '添加字段'}</button>
            {form.id && (
              <button type="button" onClick={reset}>
                取消
              </button>
            )}
          </div>
        </form>
      ) : (
        <p className="mt-muted">已达到 {MAX_FIELDS} 个字段上限。</p>
      )}
    </aside>
  );
}
