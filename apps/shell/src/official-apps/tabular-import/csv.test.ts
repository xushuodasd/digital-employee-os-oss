import { expect, it } from 'vitest';
import { csvText, readCsv } from './csv';

it('keeps literal cells and original line numbers through BOM, quoted delimiters and line breaks', () => {
  expect(
    readCsv('\ufeff编号,说明\r\nA,"退回, 原因""缺项"""\r\nB,"前一行\n后一行"\n\nC,正常'),
  ).toEqual({
    headers: ['编号', '说明'],
    rows: [
      { line: 2, cells: ['A', '退回, 原因"缺项"'] },
      { line: 3, cells: ['B', '前一行\n后一行'] },
      { line: 6, cells: ['C', '正常'] },
    ],
  });
});

it('reports misplaced quotes and short records rather than shifting column values', () => {
  expect(() => readCsv('甲,乙\nx"oops,y')).toThrow(/第 2 行/);
  expect(() => readCsv('甲,乙\nx')).toThrow(/第 2 行/);
  expect(() => readCsv('甲,甲\nx,y')).toThrow(/重复/);
});

it('quotes report fields and prevents spreadsheet execution of imported formulas', () => {
  expect(csvText([['=CMD()', 'a,b', 'x"y', -2, ' \t+3']])).toBe(
    '\ufeff"\'=CMD()","a,b","x""y","-2","\' \t+3"\r\n',
  );
});
