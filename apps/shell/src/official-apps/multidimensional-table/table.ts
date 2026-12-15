import { newId } from '../../shell/id';
import { formatFormulaNumber, formulaStructuralError, type TableEvaluation } from './formula';

export const TABLE_VERSION = 1;
export const MAX_FIELDS = 24;
export const MAX_ROWS = 300;
export const MAX_VIEWS = 20;
export const MAX_DOC_NAME = 80;
export const MAX_FIELD_NAME = 40;
export const MAX_VIEW_NAME = 40;
export const MAX_TEXT = 1000;
export const MAX_NUMBER_TEXT = 40;
export const MAX_FORMULA = 240;
export const MAX_OPTIONS = 12;
export const MAX_OPTION = 40;
export const MAX_FILTER_VALUE = 120;
export const MAX_SAVE_BYTES = 180 * 1024;

const NUMBER_PATTERN = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/;
const CONTROL_OR_BRACE = /[\u0000-\u001f\u007f{}]/;
const CONTROL = /[\u0000-\u001f\u007f]/;

export type FieldType = 'text' | 'number' | 'select' | 'formula';
export type FilterOperator = 'contains' | 'equals' | 'greater' | 'less' | 'notEmpty';

export type TableField = {
  id: string;
  name: string;
  type: FieldType;
  /** Only populated for select fields. */
  options: string[];
  /** Only populated for formula fields. */
  formula: string;
};

export type TableRow = {
  id: string;
  /** Only source (non-formula) field values are stored here. */
  values: Record<string, string>;
};

export type TableFilter = {
  fieldId: string;
  operator: FilterOperator;
  value: string;
};

export type TableView = {
  id: string;
  name: string;
  filter: TableFilter | null;
  groupBy: string | null;
};

export type Table = {
  version: 1;
  name: string;
  fields: TableField[];
  rows: TableRow[];
  views: TableView[];
  activeViewId: string;
};

export type TableGroup = {
  key: string;
  label: string;
  rows: TableRow[];
};

export const FIELD_TYPE_LABELS: Record<FieldType, string> = {
  text: '文本',
  number: '数字',
  select: '单选',
  formula: '公式',
};

export const FILTER_OPERATOR_LABELS: Record<FilterOperator, string> = {
  contains: '包含',
  equals: '等于',
  greater: '大于',
  less: '小于',
  notEmpty: '不为空',
};

export function parseNumberText(value: string): number | null {
  const text = value.trim();
  if (!text || text.length > MAX_NUMBER_TEXT || !NUMBER_PATTERN.test(text)) return null;
  const parsed = Number(text);
  return Number.isFinite(parsed) ? parsed : null;
}

export function validFieldName(value: string): boolean {
  return (
    value.length > 0 &&
    value.length <= MAX_FIELD_NAME &&
    value.trim() === value &&
    !CONTROL_OR_BRACE.test(value)
  );
}

export function validDocName(value: string): boolean {
  return (
    value.length > 0 &&
    value.length <= MAX_DOC_NAME &&
    value.trim() === value &&
    !CONTROL.test(value)
  );
}

export function validViewName(value: string): boolean {
  return (
    value.length > 0 &&
    value.length <= MAX_VIEW_NAME &&
    value.trim() === value &&
    !CONTROL.test(value)
  );
}

function validOption(value: string): boolean {
  return (
    value.length > 0 && value.length <= MAX_OPTION && value.trim() === value && !CONTROL.test(value)
  );
}

export function validId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(value);
}

export function filterOperators(type: FieldType): FilterOperator[] {
  switch (type) {
    case 'text':
      return ['contains', 'equals', 'notEmpty'];
    case 'select':
      return ['equals', 'notEmpty'];
    default:
      return ['equals', 'greater', 'less', 'notEmpty'];
  }
}

export function defaultFilterOperator(type: FieldType): FilterOperator {
  return type === 'text' ? 'contains' : 'equals';
}

function isFilterOperator(value: unknown): value is FilterOperator {
  return (
    value === 'contains' ||
    value === 'equals' ||
    value === 'greater' ||
    value === 'less' ||
    value === 'notEmpty'
  );
}

export function emptyTable(): Table {
  const item: TableField = { id: newId(), name: '事项', type: 'text', options: [], formula: '' };
  const status: TableField = {
    id: newId(),
    name: '状态',
    type: 'select',
    options: ['待开始', '进行中', '已完成'],
    formula: '',
  };
  const quantity: TableField = {
    id: newId(),
    name: '数量',
    type: 'number',
    options: [],
    formula: '',
  };
  const price: TableField = { id: newId(), name: '单价', type: 'number', options: [], formula: '' };
  const total: TableField = {
    id: newId(),
    name: '小计',
    type: 'formula',
    options: [],
    formula: '{数量} * {单价}',
  };
  const all: TableView = { id: newId(), name: '全部记录', filter: null, groupBy: null };
  const progress: TableView = {
    id: newId(),
    name: '进行中',
    filter: { fieldId: status.id, operator: 'equals', value: '进行中' },
    groupBy: null,
  };
  const grouped: TableView = {
    id: newId(),
    name: '按状态分组',
    filter: null,
    groupBy: status.id,
  };
  return {
    version: TABLE_VERSION,
    name: '未命名多维表格',
    fields: [item, status, quantity, price, total],
    rows: [],
    views: [all, progress, grouped],
    activeViewId: all.id,
  };
}

export function viewOf(table: Table): TableView {
  return table.views.find((view) => view.id === table.activeViewId) ?? table.views[0]!;
}

export function createRow(table: Table): TableRow {
  const values: Record<string, string> = {};
  for (const field of table.fields) {
    if (field.type !== 'formula') values[field.id] = '';
  }
  return { id: newId(), values };
}

const SAMPLE_NAMES = ['场地布置', '设备租赁', '现场支持'];
const SAMPLE_QUANTITIES = ['2', '1', '3'];
const SAMPLE_PRICES = ['350', '1200', '80'];

/** Local synthetic records for a quick first-run demonstration. */
export function sampleRows(table: Table): TableRow[] {
  return SAMPLE_NAMES.map((name, index) => {
    const values: Record<string, string> = {};
    for (const field of table.fields) {
      if (field.type === 'formula') continue;
      if (field.type === 'select') {
        values[field.id] = field.options[index % field.options.length] ?? '';
      } else if (field.type === 'number') {
        values[field.id] = field.name.includes('价')
          ? (SAMPLE_PRICES[index] ?? '10')
          : field.name.includes('量')
            ? (SAMPLE_QUANTITIES[index] ?? '1')
            : '10';
      } else {
        values[field.id] = name;
      }
    }
    return { id: newId(), values };
  });
}

export function addField(table: Table, field: TableField): Table {
  return {
    ...table,
    fields: [...table.fields, field],
    rows:
      field.type === 'formula'
        ? table.rows
        : table.rows.map((row) => ({
            ...row,
            values: { ...row.values, [field.id]: '' },
          })),
  };
}

export function replaceFieldReference(
  expression: string,
  oldName: string,
  newName: string,
): string {
  const escaped = oldName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const reference = new RegExp(`\\{\\s*${escaped}\\s*\\}`, 'g');
  return expression.replace(reference, () => `{${newName}}`);
}

export function updateField(table: Table, next: TableField): Table {
  const original = table.fields.find((field) => field.id === next.id);
  if (!original || original.type !== next.type) return table;

  const renamed = original.name !== next.name;
  const fields = table.fields.map((field) => {
    if (field.id === next.id) return next;
    if (renamed && field.type === 'formula') {
      return {
        ...field,
        formula: replaceFieldReference(field.formula, original.name, next.name),
      };
    }
    return field;
  });

  const rows = table.rows.map((row) => {
    const value = row.values[next.id];
    if (
      next.type === 'select' &&
      value !== undefined &&
      value !== '' &&
      !next.options.includes(value)
    ) {
      return { ...row, values: { ...row.values, [next.id]: '' } };
    }
    return row;
  });

  return { ...table, fields, rows };
}

export function removeField(table: Table, fieldId: string): Table {
  const rows = table.rows.map((row) => {
    const values = { ...row.values };
    delete values[fieldId];
    return { ...row, values };
  });
  return {
    ...table,
    fields: table.fields.filter((field) => field.id !== fieldId),
    rows,
    views: table.views.map((view) => ({
      ...view,
      filter: view.filter?.fieldId === fieldId ? null : view.filter,
      groupBy: view.groupBy === fieldId ? null : view.groupBy,
    })),
  };
}

export function updateCell(table: Table, rowId: string, fieldId: string, value: string): Table {
  return {
    ...table,
    rows: table.rows.map((row) =>
      row.id === rowId ? { ...row, values: { ...row.values, [fieldId]: value } } : row,
    ),
  };
}

export function removeRow(table: Table, rowId: string): Table {
  return { ...table, rows: table.rows.filter((row) => row.id !== rowId) };
}

export function newView(table: Table): TableView {
  const names = new Set(table.views.map((view) => view.name));
  let number = table.views.length + 1;
  while (names.has(`视图 ${number}`)) number += 1;
  return { id: newId(), name: `视图 ${number}`, filter: null, groupBy: null };
}

export function normalizeTable(table: Table): Table {
  return {
    version: TABLE_VERSION,
    name: table.name.trim(),
    fields: table.fields.map((field) => ({
      id: field.id,
      name: field.name.trim(),
      type: field.type,
      options: field.type === 'select' ? field.options.map((option) => option.trim()) : [],
      formula: field.type === 'formula' ? field.formula.trim() : '',
    })),
    rows: table.rows.map((row) => {
      const values: Record<string, string> = {};
      for (const field of table.fields) {
        if (field.type === 'formula') continue;
        const value = row.values[field.id] ?? '';
        values[field.id] = field.type === 'number' ? value.trim() : value;
      }
      return { id: row.id, values };
    }),
    views: table.views.map((view) => ({
      id: view.id,
      name: view.name.trim(),
      filter: view.filter
        ? {
            fieldId: view.filter.fieldId,
            operator: view.filter.operator,
            value: view.filter.operator === 'notEmpty' ? '' : view.filter.value.trim(),
          }
        : null,
      groupBy: view.groupBy,
    })),
    activeViewId: table.activeViewId,
  };
}

export function tableSignature(table: Table): string {
  return JSON.stringify(normalizeTable(table));
}

function decodeField(value: unknown, index: number): TableField {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`第 ${index + 1} 个字段格式有误。`);
  }
  const field = value as Record<string, unknown>;
  if (!validId(field.id)) throw new Error(`第 ${index + 1} 个字段标识无效。`);
  if (typeof field.name !== 'string' || !validFieldName(field.name)) {
    throw new Error(`第 ${index + 1} 个字段名称无效。`);
  }
  const type = field.type;
  if (type !== 'text' && type !== 'number' && type !== 'select' && type !== 'formula') {
    throw new Error(`字段「${field.name}」的类型无效。`);
  }
  if (!Array.isArray(field.options)) {
    throw new Error(`字段「${field.name}」的选项格式有误。`);
  }
  const options = Array.from(field.options);
  if (
    options.length > MAX_OPTIONS ||
    !options.every((option) => typeof option === 'string' && validOption(option)) ||
    new Set(options).size !== options.length
  ) {
    throw new Error(`字段「${field.name}」的选项无效。`);
  }
  if (typeof field.formula !== 'string' || field.formula.length > MAX_FORMULA) {
    throw new Error(`字段「${field.name}」的公式格式有误。`);
  }
  const formula = field.formula;

  if (type === 'select') {
    if (!options.length) throw new Error(`单选字段「${field.name}」至少需要一个选项。`);
    if (formula !== '') throw new Error(`字段「${field.name}」不应包含公式。`);
  } else if (type === 'formula') {
    if (options.length) throw new Error(`公式字段「${field.name}」不应包含选项。`);
    if (!formula || formula.trim() !== formula) {
      throw new Error(`公式字段「${field.name}」缺少有效公式。`);
    }
  } else if (options.length || formula !== '') {
    throw new Error(`字段「${field.name}」包含多余的类型配置。`);
  }

  return {
    id: field.id,
    name: field.name,
    type,
    options: type === 'select' ? options : [],
    formula: type === 'formula' ? formula : '',
  };
}

function decodeRow(value: unknown, index: number, fields: TableField[]): TableRow {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`第 ${index + 1} 条记录格式有误。`);
  }
  const row = value as Record<string, unknown>;
  if (!validId(row.id)) throw new Error(`第 ${index + 1} 条记录的标识无效。`);
  if (!row.values || typeof row.values !== 'object' || Array.isArray(row.values)) {
    throw new Error(`第 ${index + 1} 条记录缺少字段值。`);
  }

  const sourceFields = fields.filter((field) => field.type !== 'formula');
  const expected = new Set(sourceFields.map((field) => field.id));
  const stored = row.values as Record<string, unknown>;
  const keys = Object.keys(stored);
  if (keys.length !== expected.size || keys.some((key) => !expected.has(key))) {
    throw new Error(`第 ${index + 1} 条记录的字段值不完整。`);
  }

  const values: Record<string, string> = {};
  for (const field of sourceFields) {
    const cell = stored[field.id];
    if (typeof cell !== 'string') {
      throw new Error(`第 ${index + 1} 条记录的「${field.name}」格式有误。`);
    }
    if (field.type === 'number') {
      if (cell !== cell.trim() || (cell !== '' && parseNumberText(cell) === null)) {
        throw new Error(`第 ${index + 1} 条记录的「${field.name}」不是有效数字。`);
      }
    } else if (field.type === 'select') {
      if (cell !== '' && !field.options.includes(cell)) {
        throw new Error(`第 ${index + 1} 条记录的「${field.name}」不是有效选项。`);
      }
    } else if (cell.length > MAX_TEXT) {
      throw new Error(`第 ${index + 1} 条记录的「${field.name}」内容过长。`);
    }
    values[field.id] = cell;
  }

  return { id: row.id, values };
}

function decodeView(value: unknown, index: number, fields: TableField[]): TableView {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`第 ${index + 1} 个视图格式有误。`);
  }
  const view = value as Record<string, unknown>;
  if (!validId(view.id)) throw new Error(`第 ${index + 1} 个视图标识无效。`);
  if (typeof view.name !== 'string' || !validViewName(view.name)) {
    throw new Error(`第 ${index + 1} 个视图名称无效。`);
  }
  if (view.filter !== null) {
    if (!view.filter || typeof view.filter !== 'object' || Array.isArray(view.filter)) {
      throw new Error(`视图「${view.name}」的筛选格式有误。`);
    }
  }

  let filter: TableFilter | null = null;
  if (view.filter !== null) {
    const stored = view.filter as Record<string, unknown>;
    if (!validId(stored.fieldId)) throw new Error(`视图「${view.name}」的筛选字段无效。`);
    const field = fields.find((candidate) => candidate.id === stored.fieldId);
    if (!field) throw new Error(`视图「${view.name}」引用了不存在的筛选字段。`);
    if (!isFilterOperator(stored.operator)) {
      throw new Error(`视图「${view.name}」的筛选条件无效。`);
    }
    const operator = stored.operator;
    if (!filterOperators(field.type).includes(operator)) {
      throw new Error(`视图「${view.name}」的筛选条件不适用于「${field.name}」。`);
    }
    if (typeof stored.value !== 'string' || stored.value.length > MAX_FILTER_VALUE) {
      throw new Error(`视图「${view.name}」的筛选值无效。`);
    }
    if (operator === 'notEmpty' && stored.value !== '') {
      throw new Error(`视图「${view.name}」的「不为空」筛选不应包含筛选值。`);
    }
    const value = operator === 'notEmpty' ? '' : stored.value.trim();
    if (value !== '' && (field.type === 'number' || field.type === 'formula')) {
      if (parseNumberText(value) === null) {
        throw new Error(`视图「${view.name}」的筛选值需为数字。`);
      }
    }
    if (value !== '' && field.type === 'select' && !field.options.includes(value)) {
      throw new Error(`视图「${view.name}」的筛选值不是有效选项。`);
    }
    filter = { fieldId: field.id, operator, value };
  }

  let groupBy: string | null = null;
  if (view.groupBy !== null) {
    const grouping = view.groupBy;
    if (!validId(grouping)) throw new Error(`视图「${view.name}」的分组字段无效。`);
    if (!fields.some((field) => field.id === grouping)) {
      throw new Error(`视图「${view.name}」引用了不存在的分组字段。`);
    }
    groupBy = grouping;
  }

  return { id: view.id, name: view.name, filter, groupBy };
}

/**
 * Validates a complete persisted payload. This same decoder runs when a record
 * is loaded and before the editor sends a save request.
 */
export function decodeTable(data: Record<string, unknown>): Table {
  if (!Object.keys(data).length) return emptyTable();
  if (data.version !== TABLE_VERSION) {
    throw new Error('无法读取此版本的多维表格，请重新加载。');
  }
  if (typeof data.name !== 'string' || !validDocName(data.name)) {
    throw new Error('表格名称无效。');
  }
  if (!Array.isArray(data.fields) || !data.fields.length || data.fields.length > MAX_FIELDS) {
    throw new Error(`表格须包含 1 至 ${MAX_FIELDS} 个字段。`);
  }
  if (!Array.isArray(data.rows) || data.rows.length > MAX_ROWS) {
    throw new Error(`表格最多包含 ${MAX_ROWS} 条记录。`);
  }
  if (!Array.isArray(data.views) || !data.views.length || data.views.length > MAX_VIEWS) {
    throw new Error(`表格须包含 1 至 ${MAX_VIEWS} 个视图。`);
  }

  const fields = Array.from(data.fields).map((value, index) => decodeField(value, index));
  if (new Set(fields.map((field) => field.id)).size !== fields.length) {
    throw new Error('字段标识重复。');
  }
  if (new Set(fields.map((field) => field.name)).size !== fields.length) {
    throw new Error('字段名称必须唯一。');
  }

  const rows = Array.from(data.rows).map((value, index) => decodeRow(value, index, fields));
  if (new Set(rows.map((row) => row.id)).size !== rows.length) {
    throw new Error('记录标识重复。');
  }

  const views = Array.from(data.views).map((value, index) => decodeView(value, index, fields));
  if (new Set(views.map((view) => view.id)).size !== views.length) {
    throw new Error('视图标识重复。');
  }
  if (new Set(views.map((view) => view.name)).size !== views.length) {
    throw new Error('视图名称必须唯一。');
  }
  const activeViewId = data.activeViewId;
  if (!validId(activeViewId) || !views.some((view) => view.id === activeViewId)) {
    throw new Error('当前视图不存在。');
  }

  const table: Table = {
    version: TABLE_VERSION,
    name: data.name,
    fields,
    rows,
    views,
    activeViewId,
  };

  for (const field of fields) {
    if (field.type !== 'formula') continue;
    const issue = formulaStructuralError(table, field);
    if (issue) throw new Error(`公式字段「${field.name}」${issue}`);
  }

  return table;
}

export function tableSaveProblems(table: Table, evaluation: TableEvaluation): string[] {
  const problems: string[] = [];
  if (!table.name.trim()) problems.push('请填写表格名称。');
  if (!table.fields.length) problems.push('请至少保留一个字段。');
  if (table.fields.length > MAX_FIELDS) problems.push(`最多支持 ${MAX_FIELDS} 个字段。`);
  if (table.rows.length > MAX_ROWS) problems.push(`最多支持 ${MAX_ROWS} 条记录。`);
  if (!table.views.length) problems.push('请至少保留一个视图。');
  if (table.views.length > MAX_VIEWS) problems.push(`最多支持 ${MAX_VIEWS} 个视图。`);

  const fieldNames = new Set<string>();
  for (const field of table.fields) {
    if (!validFieldName(field.name)) {
      problems.push(
        `字段名称「${field.name || '未命名'}」需为 1 至 ${MAX_FIELD_NAME} 个字符且不含花括号。`,
      );
    } else if (fieldNames.has(field.name)) {
      problems.push(`字段名称「${field.name}」重复。`);
    }
    fieldNames.add(field.name);

    if (field.type === 'select') {
      if (!field.options.length) {
        problems.push(`单选字段「${field.name}」至少需要一个选项。`);
      } else if (field.options.length > MAX_OPTIONS) {
        problems.push(`单选字段「${field.name}」最多支持 ${MAX_OPTIONS} 个选项。`);
      } else if (!field.options.every(validOption)) {
        problems.push(`单选字段「${field.name}」的选项需为 1 至 ${MAX_OPTION} 个字符。`);
      } else if (new Set(field.options).size !== field.options.length) {
        problems.push(`单选字段「${field.name}」的选项不能重复。`);
      }
    }

    const structural = evaluation.structural[field.id];
    if (structural) problems.push(`公式字段「${field.name}」${structural}`);
  }

  for (const [rowIndex, row] of table.rows.entries()) {
    for (const field of table.fields) {
      if (field.type !== 'select') continue;
      const value = row.values[field.id] ?? '';
      if (value !== '' && !field.options.includes(value)) {
        problems.push(`第 ${rowIndex + 1} 条记录的「${field.name}」不是有效选项。`);
      }
    }
  }

  for (const [key, message] of Object.entries(evaluation.invalidNumbers)) {
    const [rowId, fieldId] = key.split(':');
    const rowIndex = table.rows.findIndex((row) => row.id === rowId);
    const field = table.fields.find((candidate) => candidate.id === fieldId);
    problems.push(
      `第 ${rowIndex + 1} 条记录${field ? `的「${field.name}」` : ''}${message.replace(
        /^字段「[^」]*」/,
        '',
      )}`,
    );
  }

  const viewNames = new Set<string>();
  for (const view of table.views) {
    if (!validViewName(view.name)) {
      problems.push(`视图名称「${view.name || '未命名'}」需为 1 至 ${MAX_VIEW_NAME} 个字符。`);
    } else if (viewNames.has(view.name)) {
      problems.push(`视图名称「${view.name}」重复。`);
    }
    viewNames.add(view.name);

    const filter = view.filter;
    if (filter) {
      const field = table.fields.find((candidate) => candidate.id === filter.fieldId);
      if (!field) {
        problems.push(`视图「${view.name}」的筛选字段已不存在。`);
      } else if (!filterOperators(field.type).includes(filter.operator)) {
        problems.push(`视图「${view.name}」的筛选条件不适用于「${field.name}」。`);
      } else if (
        filter.operator !== 'notEmpty' &&
        filter.value !== '' &&
        (field.type === 'number' || field.type === 'formula') &&
        parseNumberText(filter.value) === null
      ) {
        problems.push(`视图「${view.name}」的筛选值需为数字。`);
      } else if (
        field.type === 'select' &&
        filter.value !== '' &&
        !field.options.includes(filter.value)
      ) {
        problems.push(`视图「${view.name}」的筛选值不是有效选项。`);
      }
    }

    if (view.groupBy && !table.fields.some((field) => field.id === view.groupBy)) {
      problems.push(`视图「${view.name}」的分组字段已不存在。`);
    }
  }

  if (!table.views.some((view) => view.id === table.activeViewId)) {
    problems.push('当前视图已不存在，请重新选择视图。');
  }

  if (new TextEncoder().encode(tableSignature(table)).length > MAX_SAVE_BYTES) {
    problems.push('表格内容超过约 180 KB，请减少记录或缩短文本后再保存。');
  }

  return problems;
}

function compareNumber(value: number, operator: FilterOperator, rawTarget: string): boolean {
  const target = parseNumberText(rawTarget);
  if (target === null) return false;
  switch (operator) {
    case 'equals':
      return value === target;
    case 'greater':
      return value > target;
    case 'less':
      return value < target;
    default:
      return false;
  }
}

function matchesFilter(
  field: TableField,
  row: TableRow,
  filter: TableFilter,
  evaluation: TableEvaluation,
): boolean {
  if (field.type === 'formula') {
    const result = evaluation.formulas[field.id]?.[row.id];
    if (!result?.ok) return false;
    if (filter.operator === 'notEmpty') return true;
    return compareNumber(result.value, filter.operator, filter.value);
  }

  const raw = row.values[field.id] ?? '';
  if (filter.operator === 'notEmpty') {
    if (field.type === 'text' || field.type === 'select') return raw.trim() !== '';
    return parseNumberText(raw) !== null;
  }

  if (field.type === 'text') {
    const cell = raw.toLocaleLowerCase();
    const target = filter.value.toLocaleLowerCase();
    return filter.operator === 'contains' ? cell.includes(target) : cell === target;
  }
  if (field.type === 'select') {
    return filter.operator === 'equals' && raw === filter.value;
  }

  const number = parseNumberText(raw);
  return number !== null && compareNumber(number, filter.operator, filter.value);
}

export function filterRows(
  table: Table,
  view: TableView,
  evaluation: TableEvaluation,
  rows: TableRow[] = table.rows,
): TableRow[] {
  const filter = view.filter;
  if (!filter) return rows;
  const field = table.fields.find((candidate) => candidate.id === filter.fieldId);
  if (!field) return [];
  if (filter.operator !== 'notEmpty' && filter.value.trim() === '') return rows;
  return rows.filter((row) => matchesFilter(field, row, filter, evaluation));
}

function groupLabel(field: TableField, row: TableRow, evaluation: TableEvaluation): string {
  if (field.type === 'formula') {
    const result = evaluation.formulas[field.id]?.[row.id];
    return result?.ok ? formatFormulaNumber(result.value, true) : '公式错误';
  }
  const value = (row.values[field.id] ?? '').trim();
  return value || '（空）';
}

export function groupRows(
  table: Table,
  view: TableView,
  evaluation: TableEvaluation,
  rows: TableRow[],
): TableGroup[] | null {
  if (!view.groupBy) return null;
  const field = table.fields.find((candidate) => candidate.id === view.groupBy);
  if (!field) return null;

  const groups = new Map<string, TableGroup>();
  for (const row of rows) {
    const label = groupLabel(field, row, evaluation);
    const existing = groups.get(label);
    if (existing) {
      existing.rows.push(row);
    } else {
      groups.set(label, { key: label, label, rows: [row] });
    }
  }
  return [...groups.values()];
}
