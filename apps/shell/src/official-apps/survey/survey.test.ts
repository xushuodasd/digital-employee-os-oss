import { describe, expect, it } from 'vitest';
import {
  choiceDistribution,
  decodeSurvey,
  reviewSurvey,
  sampleSurvey,
  surveyCsv,
  type SurveyAnswer,
} from './survey';

describe('问卷数据', () => {
  it('rejects a payload that does not match the current schema version', () => {
    const payload = structuredClone(sampleSurvey());
    expect(() =>
      decodeSurvey({ ...payload, version: 2 } as unknown as Record<string, unknown>),
    ).toThrow('无法读取此版本的问卷');
  });

  it('keeps answers to removed options in the distribution with their saved label', () => {
    const sample = sampleSurvey();
    const question = sample.questions.find((item) => item.id === 'sample-question-device');
    expect(question).toBeDefined();
    if (!question) return;
    const withoutLaptop = {
      ...question,
      options: question.options.filter((option) => option.id !== 'sample-device-laptop'),
    };

    const distribution = choiceDistribution(withoutLaptop, sample.responses);
    expect(distribution.answered).toBe(3);
    expect(distribution.rows.find((row) => row.optionId === 'sample-device-laptop')).toMatchObject({
      label: '笔记本电脑',
      count: 1,
      removed: true,
    });
  });

  it('normalizes the draft and neutralizes spreadsheet formulas in CSV cells', () => {
    const sample = sampleSurvey();
    const first = sample.responses[0];
    expect(first).toBeDefined();
    if (!first) return;
    const answer: SurveyAnswer = {
      kind: 'text',
      value: '=HYPERLINK("https://example.test","点击")',
    };
    first.answers['sample-question-need'] = answer;

    const { survey, issues } = reviewSurvey(sample);
    expect(issues).toEqual([]);
    const decoded = decodeSurvey(survey as unknown as Record<string, unknown>);
    const csv = surveyCsv(decoded);
    expect(csv.charCodeAt(0)).toBe(0xfeff);
    expect(csv).toContain('"\'=HYPERLINK(""https://example.test"",""点击"")"');
  });
});
