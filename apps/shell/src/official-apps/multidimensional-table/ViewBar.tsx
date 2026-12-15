import { ChevronDown, Plus, Trash2 } from 'lucide-react';
import { useId, useState } from 'react';
import {
  FILTER_OPERATOR_LABELS,
  MAX_FILTER_VALUE,
  MAX_VIEW_NAME,
  MAX_VIEWS,
  defaultFilterOperator,
  filterOperators,
  parseNumberText,
  type FilterOperator,
  type Table,
  type TableView,
} from './table';

type ViewBarProps = {
  table: Table;
  view: TableView;
  onSelect: (viewId: string) => void;
  onAdd: () => void;
  onChange: (view: TableView) => void;
  onDelete: () => void;
};

export function ViewBar({ table, view, onSelect, onAdd, onChange, onDelete }: ViewBarProps) {
  const settingsId = useId();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const filter = view.filter;
  const filterField = filter
    ? table.fields.find((field) => field.id === filter.fieldId)
    : undefined;
  const invalidFilterValue =
    !!filter &&
    !!filterField &&
    filter.operator !== 'notEmpty' &&
    filterField.type !== 'text' &&
    filterField.type !== 'select' &&
    filter.value.trim() !== '' &&
    parseNumberText(filter.value) === null;

  function chooseField(fieldId: string) {
    if (!fieldId) {
      onChange({ ...view, filter: null });
      return;
    }
    const field = table.fields.find((candidate) => candidate.id === fieldId);
    if (!field) return;
    const operator = defaultFilterOperator(field.type);
    const value = field.type === 'select' ? (field.options[0] ?? '') : '';
    onChange({ ...view, filter: { fieldId, operator, value } });
  }

  function chooseOperator(operator: FilterOperator) {
    if (!filter || !filterField) return;
    const value =
      operator === 'notEmpty'
        ? ''
        : filterField.type === 'select' && !filter.value
          ? (filterField.options[0] ?? '')
          : filter.value;
    onChange({ ...view, filter: { ...filter, operator, value } });
  }

  return (
    <section className="mt-views" aria-label="视图与筛选">
      <div className="mt-view-tabs" aria-label="选择视图">
        {table.views.map((item) => (
          <button
            key={item.id}
            type="button"
            aria-pressed={item.id === view.id}
            onClick={() => onSelect(item.id)}
          >
            {item.name || '未命名视图'}
          </button>
        ))}
        <button
          type="button"
          className="mt-add-view"
          onClick={onAdd}
          disabled={table.views.length >= MAX_VIEWS}
        >
          <Plus size={14} aria-hidden="true" /> 新建视图
        </button>
      </div>

      <button
        type="button"
        className="mt-view-settings-toggle"
        aria-expanded={settingsOpen}
        aria-controls={settingsId}
        onClick={() => setSettingsOpen((open) => !open)}
      >
        视图设置
        <ChevronDown size={14} aria-hidden="true" className="mt-view-settings-chevron" />
      </button>

      <div
        id={settingsId}
        className="mt-view-settings"
        data-compact-collapsed={settingsOpen ? undefined : 'true'}
      >
        <label>
          <span>视图名称</span>
          <input
            aria-label="视图名称"
            value={view.name}
            maxLength={MAX_VIEW_NAME}
            onChange={(event) => onChange({ ...view, name: event.currentTarget.value })}
          />
        </label>

        <label>
          <span>筛选字段</span>
          <select
            aria-label="筛选字段"
            value={filter?.fieldId ?? ''}
            onChange={(event) => chooseField(event.currentTarget.value)}
          >
            <option value="">不筛选</option>
            {table.fields.map((field) => (
              <option key={field.id} value={field.id}>
                {field.name}
              </option>
            ))}
          </select>
        </label>

        {filter && filterField && (
          <>
            <label>
              <span>筛选条件</span>
              <select
                aria-label="筛选条件"
                value={filter.operator}
                onChange={(event) => chooseOperator(event.currentTarget.value as FilterOperator)}
              >
                {filterOperators(filterField.type).map((operator) => (
                  <option key={operator} value={operator}>
                    {FILTER_OPERATOR_LABELS[operator]}
                  </option>
                ))}
              </select>
            </label>

            {filter.operator !== 'notEmpty' &&
              (filterField.type === 'select' ? (
                <label>
                  <span>筛选值</span>
                  <select
                    aria-label="筛选值"
                    value={filter.value}
                    onChange={(event) =>
                      onChange({
                        ...view,
                        filter: { ...filter, value: event.currentTarget.value },
                      })
                    }
                  >
                    <option value="">全部</option>
                    {filterField.options.map((option) => (
                      <option key={option} value={option}>
                        {option}
                      </option>
                    ))}
                  </select>
                </label>
              ) : (
                <label>
                  <span>筛选值</span>
                  <input
                    aria-label="筛选值"
                    value={filter.value}
                    maxLength={MAX_FILTER_VALUE}
                    inputMode={filterField.type === 'text' ? undefined : 'decimal'}
                    aria-invalid={invalidFilterValue || undefined}
                    onChange={(event) =>
                      onChange({
                        ...view,
                        filter: { ...filter, value: event.currentTarget.value },
                      })
                    }
                  />
                </label>
              ))}
          </>
        )}

        <label>
          <span>分组字段</span>
          <select
            aria-label="分组字段"
            value={view.groupBy ?? ''}
            onChange={(event) => onChange({ ...view, groupBy: event.currentTarget.value || null })}
          >
            <option value="">不分组</option>
            {table.fields.map((field) => (
              <option key={field.id} value={field.id}>
                {field.name}
              </option>
            ))}
          </select>
        </label>

        <button
          type="button"
          className="mt-delete-view"
          onClick={onDelete}
          disabled={table.views.length <= 1}
        >
          <Trash2 size={14} aria-hidden="true" /> 删除当前视图
        </button>
      </div>

      {invalidFilterValue && (
        <p className="mt-view-warning" role="status">
          筛选值需为数字，当前视图不会匹配任何记录。
        </p>
      )}
      <p className="mt-view-hint">
        筛选与分组立即作用于当前视图，保存表格后一并保存。公式列由源数据自动计算，不可直接编辑；
        导出 CSV 只包含当前视图的记录，并写入公式结果。
      </p>
    </section>
  );
}
