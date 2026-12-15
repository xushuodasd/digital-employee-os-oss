import { describe, expect, it } from 'vitest';
import { validatePersonalRecordsDefinition } from './definition';
import {
  PERSONAL_RECORD_MULTILINE_LIMIT,
  PERSONAL_RECORD_TEXT_LIMIT,
  PersonalRecordVersionConflictError,
  buildPersonalRecordData,
  displayPersonalRecordValue,
  emptyPersonalRecordDraft,
  isPersonalRecordVersionConflict,
  personalRecordDraftFromRecord,
  type PersonalRecord,
} from './records';

const definition = validatePersonalRecordsDefinition({
  version: 1,
  kind: 'personal-records',
  title: '借阅记录',
  summary: '记录借出的书与归还日期。',
  fields: [
    { key: 'title', label: '书名', type: 'text', required: true },
    { key: 'notes', label: '备注', type: 'multiline' },
    { key: 'pages', label: '页数', type: 'integer', required: true },
    { key: 'finished', label: '已归还', type: 'checkbox', required: true },
    { key: 'borrowed_on', label: '借出日期', type: 'date' },
    {
      key: 'shelf',
      label: '书架',
      type: 'select',
      required: true,
      options: [
        { value: 'a', label: 'A 区' },
        { value: 'b', label: 'B 区' },
      ],
    },
  ],
});

function validDraft() {
  return {
    title: '  三体  ',
    notes: '  第一册\n请勿折页  ',
    pages: '320',
    finished: true,
    borrowed_on: '2026-12-01',
    shelf: 'b',
  };
}

describe('personal record data', () => {
  it('normalizes free text and parses typed values', () => {
    const result = buildPersonalRecordData(definition, validDraft());
    expect(result).toEqual({
      ok: true,
      data: {
        title: '三体',
        notes: '第一册\n请勿折页',
        pages: 320,
        finished: true,
        borrowed_on: '2026-12-01',
        shelf: 'b',
      },
    });
  });

  it('omits optional empty values and always stores checkbox state', () => {
    const result = buildPersonalRecordData(definition, {
      ...validDraft(),
      notes: '   ',
      borrowed_on: '',
      finished: false,
    });
    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    expect(result.errors.finished).toBe('请勾选「已归还」。');

    const optionalDefinition = validatePersonalRecordsDefinition({
      version: 1,
      kind: 'personal-records',
      title: '借阅记录',
      summary: '记录借出的书与归还日期。',
      fields: [
        { key: 'title', label: '书名', type: 'text', required: true },
        { key: 'notes', label: '备注', type: 'multiline' },
        { key: 'finished', label: '已归还', type: 'checkbox' },
        { key: 'borrowed_on', label: '借出日期', type: 'date' },
      ],
    });
    const optional = buildPersonalRecordData(optionalDefinition, {
      title: '三体',
      notes: '   ',
      finished: false,
      borrowed_on: '',
    });
    expect(optional).toEqual({
      ok: true,
      data: { title: '三体', finished: false },
    });
  });

  it('reports required, integer, date and option errors', () => {
    const result = buildPersonalRecordData(definition, {
      title: '   ',
      notes: '',
      pages: '3.5',
      finished: false,
      borrowed_on: '2026-02-30',
      shelf: 'z',
    });
    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    expect(result.errors).toEqual({
      title: '请填写「书名」。',
      pages: '「页数」必须是整数。',
      finished: '请勾选「已归还」。',
      borrowed_on: '请输入有效的「借出日期」日期。',
      shelf: '「书架」不是有效选项。',
    });
  });

  it('rejects integers outside the safe range and non-integer syntax', () => {
    for (const value of ['1e3', '3.0', '+3', 'abc']) {
      const result = buildPersonalRecordData(definition, {
        ...validDraft(),
        pages: value,
      });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.errors.pages).toBe('「页数」必须是整数。');
      }
    }

    const overflow = buildPersonalRecordData(definition, {
      ...validDraft(),
      pages: '9007199254740992',
    });
    expect(overflow.ok).toBe(false);
    if (!overflow.ok) {
      expect(overflow.errors.pages).toBe('「页数」超出安全整数范围。');
    }
  });

  it('rejects invalid calendar dates', () => {
    for (const value of ['2026-13-01', '2026-00-10', '2026-04-31', '0001-01-01']) {
      const result = buildPersonalRecordData(definition, {
        ...validDraft(),
        borrowed_on: value,
      });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.errors.borrowed_on).toBe('请输入有效的「借出日期」日期。');
      }
    }
  });

  it('bounds text fields and ignores unknown draft keys', () => {
    const longText = buildPersonalRecordData(definition, {
      ...validDraft(),
      title: 'x'.repeat(PERSONAL_RECORD_TEXT_LIMIT + 1),
    });
    expect(longText.ok).toBe(false);
    if (!longText.ok) {
      expect(longText.errors.title).toBe(`「书名」最多 ${PERSONAL_RECORD_TEXT_LIMIT} 个字符。`);
    }

    const longNotes = buildPersonalRecordData(definition, {
      ...validDraft(),
      notes: 'x'.repeat(PERSONAL_RECORD_MULTILINE_LIMIT + 1),
    });
    expect(longNotes.ok).toBe(false);
    if (!longNotes.ok) {
      expect(longNotes.errors.notes).toBe(
        `「备注」最多 ${PERSONAL_RECORD_MULTILINE_LIMIT} 个字符。`,
      );
    }

    const extra = buildPersonalRecordData(definition, {
      ...validDraft(),
      unexpected: 'not part of the schema',
    });
    expect(extra.ok).toBe(true);
    if (extra.ok) {
      expect(extra.data).not.toHaveProperty('unexpected');
    }
  });
});

describe('record drafts and display values', () => {
  const record: PersonalRecord = {
    id: 'r1',
    version: 3,
    data: {
      title: '三体',
      notes: '第一册',
      pages: 320,
      finished: true,
      borrowed_on: '2026-12-01',
      shelf: 'b',
    },
  };

  it('builds an empty draft for every configured field', () => {
    expect(emptyPersonalRecordDraft(definition)).toEqual({
      title: '',
      notes: '',
      pages: '',
      finished: false,
      borrowed_on: '',
      shelf: '',
    });
  });

  it('converts stored values into string draft values', () => {
    expect(personalRecordDraftFromRecord(definition, record)).toEqual({
      title: '三体',
      notes: '第一册',
      pages: '320',
      finished: true,
      borrowed_on: '2026-12-01',
      shelf: 'b',
    });

    const odd = personalRecordDraftFromRecord(definition, {
      ...record,
      data: {
        title: 42,
        notes: null as unknown as string,
        pages: 3.5,
        finished: 'yes' as unknown as boolean,
        borrowed_on: 1,
        shelf: false,
      },
    });
    expect(odd).toEqual({
      title: '',
      notes: '',
      pages: '',
      finished: false,
      borrowed_on: '',
      shelf: '',
    });
  });

  it('renders labels for select values and text for typed values', () => {
    const shelf = definition.fields.find((field) => field.key === 'shelf');
    const finished = definition.fields.find((field) => field.key === 'finished');
    const pages = definition.fields.find((field) => field.key === 'pages');
    const notes = definition.fields.find((field) => field.key === 'notes');
    const title = definition.fields.find((field) => field.key === 'title');
    if (!shelf || !finished || !pages || !notes || !title) {
      throw new Error('missing test fields');
    }

    expect(displayPersonalRecordValue(shelf, record.data)).toEqual({
      text: 'B 区',
      empty: false,
    });
    expect(displayPersonalRecordValue(finished, record.data)).toEqual({
      text: '是',
      empty: false,
    });
    expect(displayPersonalRecordValue(pages, record.data)).toEqual({
      text: '320',
      empty: false,
    });
    expect(displayPersonalRecordValue(title, record.data)).toEqual({
      text: '三体',
      empty: false,
    });
    expect(displayPersonalRecordValue(notes, record.data)).toEqual({
      text: '第一册',
      empty: false,
    });
    expect(displayPersonalRecordValue(title, {})).toEqual({
      text: '',
      empty: true,
    });
  });
});

describe('version conflicts', () => {
  it('recognizes the typed error and the serialized code', () => {
    expect(isPersonalRecordVersionConflict(new PersonalRecordVersionConflictError())).toBe(true);
    expect(
      isPersonalRecordVersionConflict({
        code: 'PERSONAL_RECORD_VERSION_CONFLICT',
      }),
    ).toBe(true);
    expect(isPersonalRecordVersionConflict({ code: 'VERSION_CONFLICT' })).toBe(true);
    expect(isPersonalRecordVersionConflict(new Error('other'))).toBe(false);
    expect(isPersonalRecordVersionConflict(null)).toBe(false);
  });
});
