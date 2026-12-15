import { describe, expect, it } from 'vitest';
import {
  PERSONAL_RECORD_FIELD_LIMIT,
  PersonalAppDefinitionError,
  parsePersonalRecordsDefinition,
  validatePersonalRecordsDefinition,
  type PersonalAppDefinitionIssue,
} from './definition';

function baseDefinition(): Record<string, unknown> {
  return {
    version: 1,
    kind: 'personal-records',
    title: '借阅记录',
    summary: '记录借出的书与归还日期。',
    emptyText: '还没有借阅记录。',
    fields: [
      {
        key: 'title',
        label: '书名',
        type: 'text',
        required: true,
        placeholder: '输入书名',
      },
      { key: 'notes', label: '备注', type: 'multiline' },
      { key: 'pages', label: '页数', type: 'integer' },
      { key: 'returned', label: '已归还', type: 'checkbox' },
      { key: 'borrowed_on', label: '借出日期', type: 'date' },
      {
        key: 'shelf',
        label: '书架',
        type: 'select',
        options: [
          { value: 'a', label: 'A 区' },
          { value: 'b', label: 'B 区' },
        ],
      },
    ],
  };
}

function issuesOf(input: unknown): readonly PersonalAppDefinitionIssue[] {
  const result = parsePersonalRecordsDefinition(input);
  expect(result.ok).toBe(false);
  return result.ok ? [] : result.issues;
}

describe('personal records definition v1', () => {
  it('normalizes a valid definition without changing the input', () => {
    const input = baseDefinition();
    input.title = '  借阅记录  ';
    input.summary = '  记录借出的书与归还日期。  ';
    input.emptyText = '  还没有借阅记录。  ';
    const snapshot = JSON.stringify(input);

    const result = parsePersonalRecordsDefinition(input);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      throw new Error('expected a valid definition');
    }

    expect(result.definition.title).toBe('借阅记录');
    expect(result.definition.summary).toBe('记录借出的书与归还日期。');
    expect(result.definition.emptyText).toBe('还没有借阅记录。');
    expect(result.definition.fields).toHaveLength(6);
    expect(result.definition.fields[0]).toMatchObject({
      key: 'title',
      label: '书名',
      type: 'text',
      required: true,
      placeholder: '输入书名',
    });
    expect(result.definition.fields[1]).toMatchObject({
      key: 'notes',
      required: false,
    });
    expect(result.definition.fields[5]?.options).toEqual([
      { value: 'a', label: 'A 区' },
      { value: 'b', label: 'B 区' },
    ]);
    expect(JSON.stringify(input)).toBe(snapshot);
  });

  it('accepts the maximum field count and an omitted emptyText', () => {
    const input = baseDefinition();
    delete input.emptyText;
    input.fields = Array.from({ length: PERSONAL_RECORD_FIELD_LIMIT }, (_, index) => ({
      key: `f${index}`,
      label: `字段 ${index}`,
      type: 'text',
    }));

    const result = parsePersonalRecordsDefinition(input);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.definition.emptyText).toBeUndefined();
      expect(result.definition.fields).toHaveLength(PERSONAL_RECORD_FIELD_LIMIT);
    }
  });

  it('rejects more than the maximum field count', () => {
    const input = baseDefinition();
    input.fields = Array.from({ length: PERSONAL_RECORD_FIELD_LIMIT + 1 }, (_, index) => ({
      key: `f${index}`,
      label: `字段 ${index}`,
      type: 'text',
    }));

    expect(issuesOf(input).some((issue) => issue.path === '$.fields')).toBe(true);
  });

  it.each(['constructor', 'prototype', '__proto__'])(
    'rejects the prototype-sensitive field key %s',
    (key) => {
      const input = baseDefinition();
      input.fields = [{ key, label: '字段', type: 'text' }];

      expect(issuesOf(input).some((issue) => issue.path === '$.fields[0].key')).toBe(true);
    },
  );

  it.each(['Title', '1title', 'title-name', 'title ', ''])(
    'rejects the invalid field key %j',
    (key) => {
      const input = baseDefinition();
      input.fields = [{ key, label: '字段', type: 'text' }];

      expect(issuesOf(input).some((issue) => issue.path === '$.fields[0].key')).toBe(true);
    },
  );

  it('rejects duplicate field keys', () => {
    const input = baseDefinition();
    input.fields = [
      { key: 'title', label: '标题', type: 'text' },
      { key: 'title', label: '另一个标题', type: 'text' },
    ];

    const issues = issuesOf(input);
    expect(
      issues.some((issue) => issue.path === '$.fields[1].key' && issue.message.includes('重复')),
    ).toBe(true);
  });

  it('rejects unknown properties at every level', () => {
    const topLevel = baseDefinition();
    topLevel.render = 'html';
    expect(issuesOf(topLevel).some((issue) => issue.path === '$.render')).toBe(true);

    const fieldLevel = baseDefinition();
    fieldLevel.fields = [{ key: 'title', label: '标题', type: 'text', href: 'javascript:void(0)' }];
    expect(issuesOf(fieldLevel).some((issue) => issue.path === '$.fields[0].href')).toBe(true);

    const optionLevel = baseDefinition();
    optionLevel.fields = [
      {
        key: 'shelf',
        label: '书架',
        type: 'select',
        options: [{ value: 'a', label: 'A 区', url: 'https://example.test' }],
      },
    ];
    expect(issuesOf(optionLevel).some((issue) => issue.path === '$.fields[0].options[0].url')).toBe(
      true,
    );
  });

  it('rejects unsupported field types and non-boolean required values', () => {
    const type = baseDefinition();
    type.fields = [{ key: 'title', label: '标题', type: 'html' }];
    expect(issuesOf(type).some((issue) => issue.path === '$.fields[0].type')).toBe(true);

    const required = baseDefinition();
    required.fields = [{ key: 'title', label: '标题', type: 'text', required: 'yes' }];
    expect(issuesOf(required).some((issue) => issue.path === '$.fields[0].required')).toBe(true);
  });

  it('requires valid finite select options only on select fields', () => {
    const missing = baseDefinition();
    missing.fields = [{ key: 'shelf', label: '书架', type: 'select' }];
    expect(issuesOf(missing).some((issue) => issue.path === '$.fields[0].options')).toBe(true);

    const empty = baseDefinition();
    empty.fields = [{ key: 'shelf', label: '书架', type: 'select', options: [] }];
    expect(issuesOf(empty).some((issue) => issue.path === '$.fields[0].options')).toBe(true);

    const duplicate = baseDefinition();
    duplicate.fields = [
      {
        key: 'shelf',
        label: '书架',
        type: 'select',
        options: [
          { value: 'a', label: 'A 区' },
          { value: 'a', label: '另一个 A 区' },
        ],
      },
    ];
    expect(issuesOf(duplicate).some((issue) => issue.path.includes('options[1].value'))).toBe(true);

    const extra = baseDefinition();
    extra.fields = [
      {
        key: 'title',
        label: '标题',
        type: 'text',
        options: [{ value: 'a', label: 'A' }],
      },
    ];
    expect(issuesOf(extra).some((issue) => issue.path === '$.fields[0].options')).toBe(true);
  });

  it('allows placeholders only for free-text fields', () => {
    const input = baseDefinition();
    input.fields = [
      {
        key: 'shelf',
        label: '书架',
        type: 'select',
        placeholder: '选择书架',
        options: [{ value: 'a', label: 'A 区' }],
      },
    ];
    expect(issuesOf(input).some((issue) => issue.path === '$.fields[0].placeholder')).toBe(true);
  });

  it('rejects missing or oversized required text', () => {
    const missingTitle = baseDefinition();
    delete missingTitle.title;
    expect(issuesOf(missingTitle).some((issue) => issue.path === '$.title')).toBe(true);

    const missingSummary = baseDefinition();
    delete missingSummary.summary;
    expect(issuesOf(missingSummary).some((issue) => issue.path === '$.summary')).toBe(true);

    const longTitle = baseDefinition();
    longTitle.title = 'x'.repeat(81);
    expect(issuesOf(longTitle).some((issue) => issue.path === '$.title')).toBe(true);

    const control = baseDefinition();
    control.summary = '第一行\n第二行';
    expect(issuesOf(control).some((issue) => issue.path === '$.summary')).toBe(true);
  });

  it('rejects non-plain input and never invokes accessors', () => {
    expect(parsePersonalRecordsDefinition(null).ok).toBe(false);
    expect(parsePersonalRecordsDefinition([]).ok).toBe(false);
    expect(parsePersonalRecordsDefinition('{"version":1}').ok).toBe(false);

    class Definition {
      version = 1;
      kind = 'personal-records';
      title = '借阅记录';
      summary = '记录借出的书与归还日期。';
      fields = [{ key: 'title', label: '标题', type: 'text' }];
    }
    expect(parsePersonalRecordsDefinition(new Definition()).ok).toBe(false);

    let reads = 0;
    const input = baseDefinition();
    Object.defineProperty(input, 'title', {
      enumerable: true,
      configurable: true,
      get() {
        reads += 1;
        return '借阅记录';
      },
    });
    const result = parsePersonalRecordsDefinition(input);
    expect(result.ok).toBe(false);
    expect(reads).toBe(0);
  });

  it('throws a typed error when a validated definition is required', () => {
    const input = baseDefinition();
    input.fields = [];

    let thrown: unknown;
    try {
      validatePersonalRecordsDefinition(input);
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(PersonalAppDefinitionError);
    expect((thrown as PersonalAppDefinitionError).issues[0]?.path).toBe('$.fields');
  });
});
