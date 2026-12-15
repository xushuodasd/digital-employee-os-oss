/**
 * Declarative personal-app definitions are data, never code.
 *
 * The first version only understands a personal records tool. The validator
 * below is deliberately strict: unknown properties, non-data accessors,
 * duplicate field keys and prototype-sensitive keys are all rejected before a
 * renderer can observe the definition. Chat output must be JSON-parsed by the
 * host first; nothing in this module evaluates source text.
 */

export const PERSONAL_RECORDS_DEFINITION_VERSION = 1 as const;
export const PERSONAL_RECORD_FIELD_LIMIT = 12;
export const PERSONAL_RECORD_OPTION_LIMIT = 50;

const FIELD_KEY_PATTERN = /^[a-z][a-z0-9_]{0,31}$/;
const RESERVED_FIELD_KEYS: ReadonlySet<string> = new Set(['constructor', 'prototype', '__proto__']);
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;

const FIELD_TYPES = ['text', 'multiline', 'integer', 'checkbox', 'date', 'select'] as const;
export type PersonalRecordFieldType = (typeof FIELD_TYPES)[number];
const FIELD_TYPE_SET: ReadonlySet<string> = new Set(FIELD_TYPES);

const TOP_LEVEL_KEYS: ReadonlySet<string> = new Set([
  'version',
  'kind',
  'title',
  'summary',
  'emptyText',
  'fields',
]);
const FIELD_KEYS: ReadonlySet<string> = new Set([
  'key',
  'label',
  'type',
  'required',
  'placeholder',
  'options',
]);
const OPTION_KEYS: ReadonlySet<string> = new Set(['value', 'label']);

export type PersonalRecordSelectOption = Readonly<{
  value: string;
  label: string;
}>;

export type PersonalRecordField = Readonly<{
  key: string;
  label: string;
  type: PersonalRecordFieldType;
  required: boolean;
  placeholder?: string;
  options?: readonly PersonalRecordSelectOption[];
}>;

declare const personalRecordsDefinitionBrand: unique symbol;

/**
 * A definition that has passed {@link validatePersonalRecordsDefinition}. The
 * brand is compile-time only; hosts must call the validator instead of casting
 * chat output into this type.
 */
export type PersonalRecordsDefinition = Readonly<{
  version: typeof PERSONAL_RECORDS_DEFINITION_VERSION;
  kind: 'personal-records';
  title: string;
  summary: string;
  emptyText?: string;
  fields: readonly PersonalRecordField[];
}> & { readonly [personalRecordsDefinitionBrand]: true };

export type PersonalAppDefinitionIssue = Readonly<{
  path: string;
  message: string;
}>;

export type PersonalRecordsDefinitionParseResult =
  | Readonly<{ ok: true; definition: PersonalRecordsDefinition }>
  | Readonly<{ ok: false; issues: readonly PersonalAppDefinitionIssue[] }>;

export class PersonalAppDefinitionError extends Error {
  readonly issues: readonly PersonalAppDefinitionIssue[];

  constructor(issues: readonly PersonalAppDefinitionIssue[]) {
    const first = issues[0];
    super(first ? `个人应用定义无效：${first.path} ${first.message}` : '个人应用定义无效。');
    this.name = 'PersonalAppDefinitionError';
    this.issues = issues;
  }
}

type TextRule = Readonly<{
  min: number;
  max: number;
  optional?: boolean;
}>;

function childPath(path: string, key: string): string {
  return path === '$' ? `$.${key}` : `${path}.${key}`;
}

function issue(issues: PersonalAppDefinitionIssue[], path: string, message: string): void {
  issues.push({ path, message });
}

function readObject(
  value: unknown,
  path: string,
  allowedKeys: ReadonlySet<string>,
  issues: PersonalAppDefinitionIssue[],
): Map<string, unknown> | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    issue(issues, path, '必须是对象。');
    return null;
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    issue(issues, path, '必须是普通 JSON 对象。');
    return null;
  }

  const entries = new Map<string, unknown>();
  for (const key of Object.keys(value)) {
    if (!allowedKeys.has(key)) {
      issue(issues, childPath(path, key), `不支持的属性「${key}」。`);
      continue;
    }
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !('value' in descriptor)) {
      // Never invoke a getter: accessor properties are not JSON data.
      issue(issues, childPath(path, key), '必须是普通数据属性。');
      continue;
    }
    entries.set(key, descriptor.value);
  }
  return entries;
}

function readText(
  entries: ReadonlyMap<string, unknown>,
  key: string,
  path: string,
  rule: TextRule,
  issues: PersonalAppDefinitionIssue[],
): string | null | undefined {
  if (!entries.has(key)) {
    if (!rule.optional) {
      issue(issues, path, '必填。');
    }
    return rule.optional ? undefined : null;
  }

  const value = entries.get(key);
  if (typeof value !== 'string') {
    issue(issues, path, '必须是字符串。');
    return null;
  }
  const text = value.trim();
  const length = Array.from(text).length;
  if (length < rule.min) {
    issue(issues, path, '不能为空。');
    return null;
  }
  if (length > rule.max) {
    issue(issues, path, `最多 ${rule.max} 个字符。`);
    return null;
  }
  if (CONTROL_CHARACTERS.test(text)) {
    issue(issues, path, '不能包含控制字符。');
    return null;
  }
  return text;
}

function readFieldType(
  entries: ReadonlyMap<string, unknown>,
  path: string,
  issues: PersonalAppDefinitionIssue[],
): PersonalRecordFieldType | null {
  if (!entries.has('type')) {
    issue(issues, path, '必填。');
    return null;
  }
  const value = entries.get('type');
  if (typeof value !== 'string' || !FIELD_TYPE_SET.has(value)) {
    issue(issues, path, `必须是以下之一：${FIELD_TYPES.join('、')}。`);
    return null;
  }
  return value as PersonalRecordFieldType;
}

function readOptions(
  value: unknown,
  path: string,
  issues: PersonalAppDefinitionIssue[],
): PersonalRecordSelectOption[] | null {
  if (!Array.isArray(value)) {
    issue(issues, path, '必须是数组。');
    return null;
  }
  if (value.length < 1 || value.length > PERSONAL_RECORD_OPTION_LIMIT) {
    issue(issues, path, `必须包含 1 到 ${PERSONAL_RECORD_OPTION_LIMIT} 个选项。`);
    return null;
  }

  const options: PersonalRecordSelectOption[] = [];
  const seenValues = new Set<string>();
  let valid = true;
  const optionValues = value as unknown[];

  optionValues.forEach((item, index) => {
    const itemPath = `${path}[${index}]`;
    const entries = readObject(item, itemPath, OPTION_KEYS, issues);
    if (!entries) {
      valid = false;
      return;
    }
    const optionValue = readText(
      entries,
      'value',
      childPath(itemPath, 'value'),
      { min: 1, max: 64 },
      issues,
    );
    const label = readText(
      entries,
      'label',
      childPath(itemPath, 'label'),
      { min: 1, max: 80 },
      issues,
    );
    if (
      optionValue === null ||
      optionValue === undefined ||
      label === null ||
      label === undefined
    ) {
      valid = false;
      return;
    }
    if (seenValues.has(optionValue)) {
      issue(issues, childPath(itemPath, 'value'), `选项值「${optionValue}」重复。`);
      valid = false;
      return;
    }
    seenValues.add(optionValue);
    options.push({ value: optionValue, label });
  });

  return valid ? options : null;
}

function readField(
  value: unknown,
  index: number,
  seenKeys: Set<string>,
  issues: PersonalAppDefinitionIssue[],
): PersonalRecordField | null {
  const path = `$.fields[${index}]`;
  const entries = readObject(value, path, FIELD_KEYS, issues);
  if (!entries) {
    return null;
  }

  let valid = true;
  let key: string | null = null;
  if (!entries.has('key')) {
    issue(issues, childPath(path, 'key'), '必填。');
    valid = false;
  } else {
    const rawKey = entries.get('key');
    if (typeof rawKey !== 'string' || !FIELD_KEY_PATTERN.test(rawKey)) {
      issue(issues, childPath(path, 'key'), '必须匹配 [a-z][a-z0-9_]{0,31}。');
      valid = false;
    } else if (RESERVED_FIELD_KEYS.has(rawKey)) {
      issue(issues, childPath(path, 'key'), '不能使用保留名称。');
      valid = false;
    } else if (seenKeys.has(rawKey)) {
      issue(issues, childPath(path, 'key'), `字段 key「${rawKey}」重复。`);
      valid = false;
    } else {
      key = rawKey;
      seenKeys.add(rawKey);
    }
  }

  const label = readText(entries, 'label', childPath(path, 'label'), { min: 1, max: 60 }, issues);
  if (label === null) {
    valid = false;
  }

  const type = readFieldType(entries, childPath(path, 'type'), issues);
  if (type === null) {
    valid = false;
  }

  let required = false;
  if (entries.has('required')) {
    const rawRequired = entries.get('required');
    if (typeof rawRequired !== 'boolean') {
      issue(issues, childPath(path, 'required'), '必须是布尔值。');
      valid = false;
    } else {
      required = rawRequired;
    }
  }

  let placeholder: string | undefined;
  if (entries.has('placeholder')) {
    const rawPlaceholder = readText(
      entries,
      'placeholder',
      childPath(path, 'placeholder'),
      { min: 1, max: 120 },
      issues,
    );
    if (rawPlaceholder === null) {
      valid = false;
    } else if (rawPlaceholder !== undefined && type !== null) {
      if (type === 'text' || type === 'multiline' || type === 'integer') {
        placeholder = rawPlaceholder;
      } else {
        issue(
          issues,
          childPath(path, 'placeholder'),
          '仅 text、multiline 和 integer 字段支持 placeholder。',
        );
        valid = false;
      }
    }
  }

  let options: PersonalRecordSelectOption[] | undefined;
  if (type === 'select') {
    if (!entries.has('options')) {
      issue(issues, childPath(path, 'options'), 'select 字段必须提供 options。');
      valid = false;
    } else {
      const parsedOptions = readOptions(entries.get('options'), childPath(path, 'options'), issues);
      if (parsedOptions) {
        options = parsedOptions;
      } else {
        valid = false;
      }
    }
  } else if (type !== null && entries.has('options')) {
    issue(issues, childPath(path, 'options'), '仅 select 字段支持 options。');
    valid = false;
  }

  if (!valid || key === null || typeof label !== 'string' || type === null) {
    return null;
  }

  return {
    key,
    label,
    type,
    required,
    ...(placeholder !== undefined ? { placeholder } : {}),
    ...(options !== undefined ? { options } : {}),
  };
}

export function parsePersonalRecordsDefinition(
  input: unknown,
): PersonalRecordsDefinitionParseResult {
  const issues: PersonalAppDefinitionIssue[] = [];
  const entries = readObject(input, '$', TOP_LEVEL_KEYS, issues);
  if (!entries) {
    return { ok: false, issues };
  }

  if (entries.get('version') !== PERSONAL_RECORDS_DEFINITION_VERSION) {
    issue(issues, '$.version', `必须为 ${PERSONAL_RECORDS_DEFINITION_VERSION}。`);
  }
  if (entries.get('kind') !== 'personal-records') {
    issue(issues, '$.kind', '必须为 personal-records。');
  }

  const title = readText(entries, 'title', '$.title', { min: 1, max: 80 }, issues);
  const summary = readText(entries, 'summary', '$.summary', { min: 1, max: 280 }, issues);
  const emptyText = readText(
    entries,
    'emptyText',
    '$.emptyText',
    { min: 1, max: 200, optional: true },
    issues,
  );

  let fields: PersonalRecordField[] | null = null;
  if (!entries.has('fields')) {
    issue(issues, '$.fields', '必填。');
  } else {
    const rawFields = entries.get('fields');
    if (!Array.isArray(rawFields)) {
      issue(issues, '$.fields', '必须是数组。');
    } else if (rawFields.length < 1 || rawFields.length > PERSONAL_RECORD_FIELD_LIMIT) {
      issue(issues, '$.fields', `必须包含 1 到 ${PERSONAL_RECORD_FIELD_LIMIT} 个字段。`);
    } else {
      const seenKeys = new Set<string>();
      const fieldValues = rawFields as unknown[];
      const parsedFields = fieldValues.map((field, index) =>
        readField(field, index, seenKeys, issues),
      );
      if (parsedFields.every((field): field is PersonalRecordField => field !== null)) {
        fields = parsedFields;
      }
    }
  }

  if (
    issues.length > 0 ||
    typeof title !== 'string' ||
    typeof summary !== 'string' ||
    (emptyText !== undefined && typeof emptyText !== 'string') ||
    fields === null
  ) {
    return { ok: false, issues };
  }

  return {
    ok: true,
    definition: {
      version: PERSONAL_RECORDS_DEFINITION_VERSION,
      kind: 'personal-records',
      title,
      summary,
      ...(emptyText !== undefined ? { emptyText } : {}),
      fields,
    } as unknown as PersonalRecordsDefinition,
  };
}

/**
 * Strict variant for hosts that treat an invalid definition as a programming
 * error they must surface, not a recoverable form state.
 */
export function validatePersonalRecordsDefinition(input: unknown): PersonalRecordsDefinition {
  const result = parsePersonalRecordsDefinition(input);
  if (!result.ok) {
    throw new PersonalAppDefinitionError(result.issues);
  }
  return result.definition;
}
