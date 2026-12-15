import { describe, expect, it } from 'vitest';
import { csvFileName, csvField, tableCsv } from './csv';
import { evaluateTable, formulaStructuralError, parseFormula } from './formula';
import {
  decodeTable,
  emptyTable,
  filterRows,
  groupRows,
  normalizeTable,
  tableSaveProblems,
  type Table,
  type TableField,
  type TableView,
} from './table';

function field(
  id: string,
  name: string,
  type: TableField['type'],
  extra: Partial<TableField> = {},
): TableField {
  return { id, name, type, options: [], formula: '', ...extra };
}

function makeTable(): Table {
  return {
    version: 1,
    name: '测试表',
    fields: [
      field('f-item', '事项', 'text'),
      field('f-status', '状态', 'select', {
        options: ['待开始', '进行中', '已完成'],
      }),
      field('f-qty', '数量', 'number'),
      field('f-price', '单价', 'number'),
      field('f-total', '小计', 'formula', { formula: '{数量} * {单价}' }),
    ],
    rows: [
      {
        id: 'r1',
        values: {
          'f-item': '=SUM(A1)',
          'f-status': '进行中',
          'f-qty': '2',
          'f-price': '350',
        },
      },
      {
        id: 'r2',
        values: {
          'f-item': '设备,租赁',
          'f-status': '待开始',
          'f-qty': '1',
          'f-price': '0',
        },
      },
    ],
    views: [
      { id: 'v-all', name: '全部记录', filter: null, groupBy: null },
      {
        id: 'v-progress',
        name: '进行中',
        filter: { fieldId: 'f-status', operator: 'equals', value: '进行中' },
        groupBy: null,
      },
      { id: 'v-group', name: '按状态分组', filter: null, groupBy: 'f-status' },
    ],
    activeViewId: 'v-all',
  };
}

function withTotalFormula(table: Table, formula: string): Table {
  return {
    ...table,
    fields: table.fields.map((candidate) =>
      candidate.id === 'f-total' ? { ...candidate, formula } : candidate,
    ),
  };
}

describe('formula engine', () => {
  it('evaluates arithmetic, references, unary signs and parentheses without eval', () => {
    const parsed = parseFormula('{数量} * (2 + 1) / 2 - -{单价}');
    expect(parsed.ok).toBe(true);

    const evaluation = evaluateTable(makeTable());
    expect(evaluation.formulas['f-total']?.r1).toEqual({ ok: true, value: 700 });
    expect(evaluation.formulas['f-total']?.r2).toEqual({ ok: true, value: 0 });
    expect(evaluation.structural['f-total']).toBeUndefined();
  });

  it('rejects functions, unknown references, wrong reference types and circular references', () => {
    const table = makeTable();

    expect(parseFormula('alert(1)')).toMatchObject({ ok: false });
    expect(parseFormula('1 +')).toMatchObject({ ok: false });
    expect(parseFormula('2 ** 3')).toMatchObject({ ok: false });

    const unknown = withTotalFormula(table, '{不存在} + 1');
    expect(
      formulaStructuralError(
        unknown,
        unknown.fields.find((item) => item.id === 'f-total')!,
      ),
    ).toContain('不存在的字段');

    const wrongType = withTotalFormula(table, '{事项} + 1');
    expect(
      formulaStructuralError(
        wrongType,
        wrongType.fields.find((item) => item.id === 'f-total')!,
      ),
    ).toContain('只能引用数字或公式字段');

    const circular = withTotalFormula(table, '{小计} + 1');
    expect(
      formulaStructuralError(
        circular,
        circular.fields.find((item) => item.id === 'f-total')!,
      ),
    ).toContain('循环引用');
    expect(evaluateTable(circular).formulas['f-total']?.r1).toMatchObject({ ok: false });
  });

  it('reports division by zero and malformed source numbers per cell', () => {
    const divided = withTotalFormula(makeTable(), '{数量} / {单价}');
    const evaluation = evaluateTable(divided);
    expect(evaluation.formulas['f-total']?.r1).toMatchObject({ ok: true });
    expect(evaluation.formulas['f-total']?.r2).toMatchObject({
      ok: false,
      message: expect.stringContaining('除数为零'),
    });

    const malformed = normalizeTable(makeTable());
    malformed.rows[0]!.values['f-qty'] = 'abc';
    const malformedEvaluation = evaluateTable(malformed);
    expect(malformedEvaluation.invalidNumbers['r1:f-qty']).toContain('不是有效数字');
    expect(malformedEvaluation.formulas['f-total']?.r1).toMatchObject({
      ok: false,
      message: expect.stringContaining('不是有效数字'),
    });
  });
});

describe('table persistence', () => {
  it('round-trips a complete payload and synthesises the empty document', () => {
    const table = normalizeTable(makeTable());
    expect(decodeTable(table)).toEqual(table);

    const empty = decodeTable({});
    expect(empty.name).toBe('未命名多维表格');
    expect(empty.fields).toHaveLength(5);
    expect(empty.rows).toHaveLength(0);
    expect(empty.views).toHaveLength(3);
  });

  it('rejects unsupported versions, invalid cells, duplicate names and broken formulas', () => {
    expect(() => decodeTable({ ...normalizeTable(makeTable()), version: 2 })).toThrow(
      '无法读取此版本',
    );

    const badNumber = normalizeTable(makeTable());
    badNumber.rows[0]!.values['f-qty'] = 'abc';
    expect(() => decodeTable(badNumber)).toThrow('不是有效数字');

    const duplicate = normalizeTable(makeTable());
    duplicate.fields[1]!.name = duplicate.fields[0]!.name;
    expect(() => decodeTable(duplicate)).toThrow('字段名称必须唯一');

    const circular = normalizeTable(withTotalFormula(makeTable(), '{小计} + 1'));
    expect(() => decodeTable(circular)).toThrow('循环引用');

    const badSyntax = normalizeTable(withTotalFormula(makeTable(), '{数量} +'));
    expect(() => decodeTable(badSyntax)).toThrow('公式不完整');
  });

  it('reports save-blocking problems from the same evaluation', () => {
    const table = normalizeTable(makeTable());
    expect(tableSaveProblems(table, evaluateTable(table))).toEqual([]);

    const invalid = normalizeTable(makeTable());
    invalid.name = '';
    invalid.rows[0]!.values['f-qty'] = 'abc';
    const problems = tableSaveProblems(invalid, evaluateTable(invalid));
    expect(problems).toContain('请填写表格名称。');
    expect(problems).toContain('第 1 条记录的「数量」不是有效数字。');

    const circular = normalizeTable(withTotalFormula(makeTable(), '{小计} + 1'));
    expect(tableSaveProblems(circular, evaluateTable(circular))).toEqual(
      expect.arrayContaining([expect.stringContaining('循环引用')]),
    );

    const blankField = emptyTable();
    blankField.fields[0]!.name = '';
    blankField.views[0]!.name = '';
    const blankProblems = tableSaveProblems(blankField, evaluateTable(blankField));
    expect(blankProblems).toHaveLength(2);
  });
});

describe('views and CSV', () => {
  it('filters by select, text and formula columns and groups rows with counts', () => {
    const table = makeTable();
    const evaluation = evaluateTable(table);
    const [all, progress, grouped] = table.views;

    expect(filterRows(table, all!, evaluation).map((row) => row.id)).toEqual(['r1', 'r2']);
    expect(filterRows(table, progress!, evaluation).map((row) => row.id)).toEqual(['r1']);

    const byText: TableView = {
      ...progress!,
      filter: { fieldId: 'f-item', operator: 'contains', value: 'sum' },
    };
    expect(filterRows(table, byText, evaluation).map((row) => row.id)).toEqual(['r1']);

    const byFormula: TableView = {
      ...progress!,
      filter: { fieldId: 'f-total', operator: 'greater', value: '100' },
    };
    expect(filterRows(table, byFormula, evaluation).map((row) => row.id)).toEqual(['r1']);

    expect(
      groupRows(table, grouped!, evaluation, table.rows)?.map((group) => [
        group.label,
        group.rows.length,
      ]),
    ).toEqual([
      ['进行中', 1],
      ['待开始', 1],
    ]);
  });

  it('writes real CSV with CRLF, quoting and spreadsheet formula protection', () => {
    const table = makeTable();
    const csv = tableCsv(table, table.rows, evaluateTable(table));
    expect(csv.endsWith('\r\n')).toBe(true);

    const lines = csv.split('\r\n');
    expect(lines[0]).toBe('事项,状态,数量,单价,小计');
    expect(lines[1]).toBe("'=SUM(A1),进行中,2,350,700");
    expect(lines[2]).toBe('"设备,租赁",待开始,1,0,0');

    expect(csvField('他说"好"\n第二行')).toBe('"他说""好""\n第二行"');
    expect(csvField('  =cmd')).toBe("'  =cmd");
    expect(csvField('-1+1')).toBe("'-1+1");
    expect(csvField('普通文本')).toBe('普通文本');

    const divided = withTotalFormula(makeTable(), '{数量} / {单价}');
    const dividedCsv = tableCsv(divided, divided.rows, evaluateTable(divided));
    const brokenRow = dividedCsv.split('\r\n').find((line) => line.startsWith('"设备,租赁"'));
    expect(brokenRow?.endsWith(',')).toBe(true);
  });

  it('builds a safe file name', () => {
    expect(csvFileName('a/b: c', '全部')).toBe('多维表格-a_b_ c-全部.csv');
    expect(csvFileName('   ', '')).toBe('多维表格-   -未命名.csv');
  });
});
