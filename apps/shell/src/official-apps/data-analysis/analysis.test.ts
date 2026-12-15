import { expect, it } from 'vitest';
import { readCsv } from '../tabular-import/csv';
import { analyze, buildReport, decodeAnalysis } from './analysis';

const table = readCsv(
  '区域,销售额,门店\n华北,60,A\n华北,82,B\n华北,未录,C\n华南,20,D\n华南,,E\n华西,?,F',
);

it('calculates a real grouped average, flags anomalies and reports omitted source rows separately', () => {
  const result = analyze(table, {
    operation: 'average',
    valueColumn: '销售额',
    groupColumn: '区域',
    direction: 'below',
    threshold: '50',
  });
  expect(result.groups.map(({ label, value, anomaly }) => [label, value, anomaly])).toEqual([
    ['华北', 71, false],
    ['华南', 20, true],
    ['华西', null, null],
  ]);
  expect(result.groups[1]?.rows.map(({ line }) => line)).toEqual([5, 6]);
  expect(result.omitted.map(({ line }) => line)).toEqual([4, 6, 7]);
});

it('counts rows without inventing numeric values, and exports the original row behind a flagged group', () => {
  const result = analyze(table, {
    operation: 'count',
    valueColumn: '',
    groupColumn: '区域',
    direction: 'below',
    threshold: '2',
  });
  expect(result.groups.map(({ label, value, anomaly }) => [label, value, anomaly])).toEqual([
    ['华北', 3, false],
    ['华南', 2, false],
    ['华西', 1, true],
  ]);
  expect(result.omitted).toEqual([]);
  expect(buildReport(table, result, '复核上报周期').flat()).toContain('复核上报周期');
  expect(
    buildReport(table, result, '复核上报周期').some((row) => row.includes('F') && row.includes(7)),
  ).toBe(true);
});

it('rejects a saved metric referencing a nonexistent column rather than silently analysing a different one', () => {
  expect(() =>
    decodeAnalysis({
      version: 1,
      source: '门店,收入\n北区,300',
      note: '',
      definition: {
        operation: 'sum',
        valueColumn: '不存在',
        groupColumn: '',
        direction: 'above',
        threshold: '2',
      },
    }),
  ).toThrow(/字段/);
});

it('compares decimal sums and averages strictly at the supplied threshold', () => {
  const source = readCsv(
    '组,金额\n等值,0.1\n等值,2e-1\n大于,0.300000000001\n抵消,9e11\n抵消,1e-10\n抵消,-9e11',
  );
  const summed = analyze(source, {
    operation: 'sum',
    groupColumn: '组',
    valueColumn: '金额',
    direction: 'above',
    threshold: '0.30',
  });
  expect(summed.groups.map(({ value, anomaly }) => [value, anomaly])).toEqual([
    [0.3, false],
    [0.300000000001, true],
    [1e-10, false],
  ]);
  const averaged = analyze(source, {
    ...summed.definition,
    operation: 'average',
    direction: 'below',
    threshold: '0.15',
  });
  expect(averaged.groups.map(({ anomaly }) => anomaly)).toEqual([false, false, true]);
});

it('exports unevaluated thresholds without claiming those groups are normal', () => {
  const base = {
    operation: 'sum',
    groupColumn: '区域',
    valueColumn: '销售额',
    direction: 'above',
  } as const;
  const withThreshold = buildReport(table, analyze(table, { ...base, threshold: '100' }), '');
  expect(withThreshold).toContainEqual(['华西', '', 0, 1, '未判定']);
  const withoutThreshold = buildReport(table, analyze(table, { ...base, threshold: '' }), '');
  expect(withoutThreshold).toContainEqual(['华北', 142, 2, 3, '未判定']);
});
