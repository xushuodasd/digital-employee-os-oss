import { Plus, Trash2 } from 'lucide-react';
import { useMemo } from 'react';
import { formatFormulaNumber, type FormulaCellResult, type TableEvaluation } from './formula';
import {
  FIELD_TYPE_LABELS,
  MAX_NUMBER_TEXT,
  MAX_ROWS,
  MAX_TEXT,
  filterRows,
  groupRows,
  type Table,
  type TableField,
  type TableRow,
  type TableView,
} from './table';

type TableGridProps = {
  table: Table;
  view: TableView;
  evaluation: TableEvaluation;
  onAddRow: () => void;
  onDeleteRow: (rowId: string) => void;
  onCellChange: (rowId: string, fieldId: string, value: string) => void;
  onClearFilter: () => void;
  onLoadSample: () => void;
};

export function TableGrid({
  table,
  view,
  evaluation,
  onAddRow,
  onDeleteRow,
  onCellChange,
  onClearFilter,
  onLoadSample,
}: TableGridProps) {
  const visibleRows = useMemo(() => filterRows(table, view, evaluation), [table, view, evaluation]);
  const groups = useMemo(
    () => groupRows(table, view, evaluation, visibleRows),
    [table, view, evaluation, visibleRows],
  );
  const rowNumbers = useMemo(() => {
    const numbers = new Map<string, number>();
    table.rows.forEach((row, index) => numbers.set(row.id, index + 1));
    return numbers;
  }, [table.rows]);

  const invalidNumberCount = Object.keys(evaluation.invalidNumbers).length;
  const formulaErrorCount = Object.values(evaluation.formulas).reduce(
    (total, results) => total + Object.values(results).filter((result) => !result.ok).length,
    0,
  );

  if (!table.fields.length) {
    return (
      <section className="mt-grid" aria-label="表格数据">
        <div className="mt-empty">
          <h2>还没有字段</h2>
          <p>先在字段面板添加一个有名称和类型的字段，再录入记录。</p>
        </div>
      </section>
    );
  }

  if (!table.rows.length) {
    return (
      <section className="mt-grid" aria-label="表格数据">
        <div className="mt-empty">
          <h2>还没有记录</h2>
          <p>
            当前表格有 {table.fields.length} 个字段。添加一条记录，或载入三条可修改的示例记录开始。
          </p>
          <div className="mt-empty-actions">
            <button type="button" className="mt-primary" onClick={onAddRow}>
              <Plus size={15} aria-hidden="true" /> 添加第一条记录
            </button>
            <button type="button" onClick={onLoadSample}>
              载入示例记录
            </button>
          </div>
        </div>
      </section>
    );
  }

  if (!visibleRows.length) {
    return (
      <section className="mt-grid" aria-label="表格数据">
        <div className="mt-empty">
          <h2>当前视图没有匹配的记录</h2>
          <p>共有 {table.rows.length} 条源记录，但都不符合当前的筛选条件。</p>
          <div className="mt-empty-actions">
            <button type="button" onClick={onClearFilter}>
              清除筛选
            </button>
            <button type="button" onClick={onAddRow} disabled={table.rows.length >= MAX_ROWS}>
              <Plus size={15} aria-hidden="true" /> 添加记录
            </button>
          </div>
        </div>
      </section>
    );
  }

  return (
    <section className="mt-grid" aria-label="表格数据">
      <div className="mt-grid-summary">
        <p role="status" aria-label="记录统计">
          显示 <strong>{visibleRows.length}</strong> / {table.rows.length} 条记录
          {groups ? ` · ${groups.length} 个分组` : ''}
        </p>
        <button
          type="button"
          className="mt-primary"
          onClick={onAddRow}
          disabled={table.rows.length >= MAX_ROWS}
        >
          <Plus size={15} aria-hidden="true" /> 添加记录
        </button>
      </div>

      {invalidNumberCount > 0 && (
        <p className="mt-grid-note mt-warn" role="status">
          有 {invalidNumberCount} 个数字单元格格式有误，保存前请修正。
        </p>
      )}
      {formulaErrorCount > 0 && (
        <p className="mt-grid-note" role="status">
          有 {formulaErrorCount} 个公式结果计算失败；修正源数据或公式后会立即重新计算。
        </p>
      )}

      {groups ? (
        groups.map((group) => (
          <section key={group.key} className="mt-group" aria-label={`分组：${group.label}`}>
            <header>
              <h2>{group.label}</h2>
              <span>{group.rows.length} 条</span>
            </header>
            <DataTable
              table={table}
              rows={group.rows}
              rowNumbers={rowNumbers}
              evaluation={evaluation}
              viewName={`${view.name} · ${group.label}`}
              onDeleteRow={onDeleteRow}
              onCellChange={onCellChange}
            />
          </section>
        ))
      ) : (
        <DataTable
          table={table}
          rows={visibleRows}
          rowNumbers={rowNumbers}
          evaluation={evaluation}
          viewName={view.name}
          onDeleteRow={onDeleteRow}
          onCellChange={onCellChange}
        />
      )}
    </section>
  );
}

type DataTableProps = {
  table: Table;
  rows: TableRow[];
  rowNumbers: Map<string, number>;
  evaluation: TableEvaluation;
  viewName: string;
  onDeleteRow: (rowId: string) => void;
  onCellChange: (rowId: string, fieldId: string, value: string) => void;
};

function DataTable({
  table,
  rows,
  rowNumbers,
  evaluation,
  viewName,
  onDeleteRow,
  onCellChange,
}: DataTableProps) {
  return (
    <div className="mt-table-scroll">
      <table className="mt-table">
        <caption className="mt-visually-hidden">
          {viewName}，共 {rows.length} 条记录
        </caption>
        <thead>
          <tr>
            <th scope="col" className="mt-number-column">
              序号
            </th>
            {table.fields.map((field) => (
              <th
                key={field.id}
                scope="col"
                className={field.type === 'formula' ? 'mt-derived-heading' : undefined}
              >
                <span className="mt-column-name">{field.name}</span>
                <span className="mt-column-type">{FIELD_TYPE_LABELS[field.type]}</span>
              </th>
            ))}
            <th scope="col" className="mt-actions-column">
              <span className="mt-visually-hidden">操作</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const rowNumber = rowNumbers.get(row.id) ?? 0;
            return (
              <tr key={row.id}>
                <th scope="row" className="mt-number-column">
                  {rowNumber}
                </th>
                {table.fields.map((field) => (
                  <td
                    key={field.id}
                    className={field.type === 'formula' ? 'mt-derived-cell' : undefined}
                  >
                    <GridCell
                      field={field}
                      row={row}
                      rowNumber={rowNumber}
                      evaluation={evaluation}
                      onCellChange={onCellChange}
                    />
                  </td>
                ))}
                <td className="mt-actions-column">
                  <button
                    type="button"
                    aria-label={`删除第 ${rowNumber} 条记录`}
                    title="删除记录"
                    onClick={() => onDeleteRow(row.id)}
                  >
                    <Trash2 size={14} aria-hidden="true" />
                  </button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

type GridCellProps = {
  field: TableField;
  row: TableRow;
  rowNumber: number;
  evaluation: TableEvaluation;
  onCellChange: (rowId: string, fieldId: string, value: string) => void;
};

function GridCell({ field, row, rowNumber, evaluation, onCellChange }: GridCellProps) {
  const label = `${field.name} 第 ${rowNumber} 条记录`;

  if (field.type === 'formula') {
    const result: FormulaCellResult | undefined = evaluation.formulas[field.id]?.[row.id];
    if (!result) {
      return (
        <span className="mt-formula-value" aria-label={`${label}的计算结果`}>
          —
        </span>
      );
    }
    if (!result.ok) {
      return (
        <span
          className="mt-formula-error"
          title={result.message}
          aria-label={`${label}的计算结果：${result.message}`}
        >
          {shortFormulaError(result.message)}
        </span>
      );
    }
    return (
      <span className="mt-formula-value" aria-label={`${label}的计算结果`}>
        {formatFormulaNumber(result.value, true)}
      </span>
    );
  }

  if (field.type === 'select') {
    return (
      <select
        aria-label={label}
        value={row.values[field.id] ?? ''}
        onChange={(event) => onCellChange(row.id, field.id, event.currentTarget.value)}
      >
        <option value="">未选择</option>
        {field.options.map((option) => (
          <option key={option} value={option}>
            {option}
          </option>
        ))}
      </select>
    );
  }

  const invalid = evaluation.invalidNumbers[`${row.id}:${field.id}`];
  return (
    <input
      aria-label={label}
      value={row.values[field.id] ?? ''}
      maxLength={field.type === 'number' ? MAX_NUMBER_TEXT : MAX_TEXT}
      inputMode={field.type === 'number' ? 'decimal' : undefined}
      aria-invalid={invalid ? true : undefined}
      title={invalid}
      onChange={(event) => onCellChange(row.id, field.id, event.currentTarget.value)}
    />
  );
}

function shortFormulaError(message: string): string {
  if (message.includes('循环引用')) return '循环引用';
  if (message.includes('除数为零')) return '除数为零';
  if (message.includes('不存在的字段')) return '字段不存在';
  if (message.includes('不是有效数字')) return '源数据非数字';
  if (message.includes('只能引用')) return '引用类型不支持';
  if (message.includes('尚未填写')) return '未填写公式';
  if (message.includes('超出')) return '结果超限';
  return '公式错误';
}
