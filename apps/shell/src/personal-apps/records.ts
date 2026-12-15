/**
 * Authorized record access for a declarative personal app.
 *
 * The renderer never receives an account token, tenant id, origin or network
 * path. The host injects a capability already scoped to the signed-in user's
 * app data, and the renderer only calls list/create/update/remove.
 */

import type { PersonalRecordField, PersonalRecordsDefinition } from './definition';

export const PERSONAL_RECORD_TEXT_LIMIT = 2_000;
export const PERSONAL_RECORD_MULTILINE_LIMIT = 10_000;
export const PERSONAL_RECORD_VERSION_CONFLICT_CODE = 'PERSONAL_RECORD_VERSION_CONFLICT' as const;

export type PersonalRecordValue = string | number | boolean;
export type PersonalRecordData = Readonly<Record<string, PersonalRecordValue>>;

export type PersonalRecord = Readonly<{
  id: string;
  data: PersonalRecordData;
  version: number;
}>;

/** Form values are kept as strings (or a boolean for checkboxes). */
export type PersonalRecordDraft = Readonly<Record<string, string | boolean>>;
export type PersonalRecordFieldErrors = Readonly<Record<string, string>>;

export type PersonalRecordDataResult =
  | Readonly<{ ok: true; data: PersonalRecordData }>
  | Readonly<{ ok: false; errors: PersonalRecordFieldErrors }>;

export type PersonalRecordsCapability = Readonly<{
  list(): Promise<readonly PersonalRecord[]>;
  create(data: PersonalRecordData): Promise<PersonalRecord>;
  update(id: string, data: PersonalRecordData, expectedVersion: number): Promise<PersonalRecord>;
  remove(id: string, expectedVersion: number): Promise<void>;
}>;

export class PersonalRecordVersionConflictError extends Error {
  readonly code = PERSONAL_RECORD_VERSION_CONFLICT_CODE;

  constructor(message = '记录已在别处更新。') {
    super(message);
    this.name = 'PersonalRecordVersionConflictError';
  }
}

/**
 * Accepts both an Error instance and a plain error object with the stable code,
 * which covers capabilities that serialize failures across a boundary.
 */
export function isPersonalRecordVersionConflict(error: unknown): boolean {
  if (error instanceof PersonalRecordVersionConflictError) {
    return true;
  }
  if (typeof error !== 'object' || error === null) {
    return false;
  }
  const { code } = error as { code?: unknown };
  return code === PERSONAL_RECORD_VERSION_CONFLICT_CODE || code === 'VERSION_CONFLICT';
}

export type PersonalRecordDisplayValue = Readonly<{
  text: string;
  empty: boolean;
}>;

function ownValue(data: PersonalRecordData, key: string): unknown {
  if (!data || typeof data !== 'object') {
    return undefined;
  }
  const descriptor = Object.getOwnPropertyDescriptor(data, key);
  return descriptor && 'value' in descriptor ? descriptor.value : undefined;
}

function ownDraftValue(draft: PersonalRecordDraft, key: string): string | boolean | undefined {
  return Object.hasOwn(draft, key) ? draft[key] : undefined;
}

function requiredMessage(field: PersonalRecordField): string {
  if (field.type === 'checkbox') {
    return `请勾选「${field.label}」。`;
  }
  if (field.type === 'select') {
    return `请选择「${field.label}」。`;
  }
  return `请填写「${field.label}」。`;
}

function isIsoCalendarDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) {
    return false;
  }
  const yearText = match[1];
  const monthText = match[2];
  const dayText = match[3];
  if (!yearText || !monthText || !dayText) {
    return false;
  }
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  if (year < 1000 || year > 9999 || month < 1 || month > 12) {
    return false;
  }
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  );
}

/**
 * Converts the form draft into the record data sent to the host. Optional
 * empty values are omitted; a checkbox is always a boolean.
 */
export function buildPersonalRecordData(
  definition: PersonalRecordsDefinition,
  draft: PersonalRecordDraft,
): PersonalRecordDataResult {
  const data: Record<string, PersonalRecordValue> = {};
  const errors: Record<string, string> = {};

  for (const field of definition.fields) {
    const raw = ownDraftValue(draft, field.key);

    if (field.type === 'checkbox') {
      const checked = raw === true;
      if (field.required && !checked) {
        errors[field.key] = requiredMessage(field);
        continue;
      }
      data[field.key] = checked;
      continue;
    }

    const text = typeof raw === 'string' ? raw.trim() : '';
    if (!text) {
      if (field.required) {
        errors[field.key] = requiredMessage(field);
      }
      continue;
    }

    switch (field.type) {
      case 'text': {
        if (Array.from(text).length > PERSONAL_RECORD_TEXT_LIMIT) {
          errors[field.key] = `「${field.label}」最多 ${PERSONAL_RECORD_TEXT_LIMIT} 个字符。`;
        } else {
          data[field.key] = text;
        }
        break;
      }
      case 'multiline': {
        if (Array.from(text).length > PERSONAL_RECORD_MULTILINE_LIMIT) {
          errors[field.key] = `「${field.label}」最多 ${PERSONAL_RECORD_MULTILINE_LIMIT} 个字符。`;
        } else {
          data[field.key] = text;
        }
        break;
      }
      case 'integer': {
        if (!/^-?\d+$/.test(text)) {
          errors[field.key] = `「${field.label}」必须是整数。`;
          break;
        }
        const numeric = Number(text);
        if (!Number.isSafeInteger(numeric)) {
          errors[field.key] = `「${field.label}」超出安全整数范围。`;
          break;
        }
        data[field.key] = Object.is(numeric, -0) ? 0 : numeric;
        break;
      }
      case 'date': {
        if (!isIsoCalendarDate(text)) {
          errors[field.key] = `请输入有效的「${field.label}」日期。`;
          break;
        }
        data[field.key] = text;
        break;
      }
      case 'select': {
        const options = field.options ?? [];
        if (!options.some((option) => option.value === text)) {
          errors[field.key] = `「${field.label}」不是有效选项。`;
          break;
        }
        data[field.key] = text;
        break;
      }
    }
  }

  if (Object.keys(errors).length > 0) {
    return { ok: false, errors };
  }
  return { ok: true, data };
}

export function emptyPersonalRecordDraft(
  definition: PersonalRecordsDefinition,
): PersonalRecordDraft {
  const draft: Record<string, string | boolean> = {};
  for (const field of definition.fields) {
    draft[field.key] = field.type === 'checkbox' ? false : '';
  }
  return draft;
}

export function personalRecordDraftFromRecord(
  definition: PersonalRecordsDefinition,
  record: PersonalRecord,
): PersonalRecordDraft {
  const draft: Record<string, string | boolean> = {};
  for (const field of definition.fields) {
    const value = ownValue(record.data, field.key);
    switch (field.type) {
      case 'checkbox':
        draft[field.key] = value === true;
        break;
      case 'integer':
        if (typeof value === 'number' && Number.isSafeInteger(value)) {
          draft[field.key] = String(value);
        } else if (typeof value === 'string' && /^-?\d+$/.test(value)) {
          draft[field.key] = value;
        } else {
          draft[field.key] = '';
        }
        break;
      case 'select':
        draft[field.key] =
          typeof value === 'string' && field.options?.some((option) => option.value === value)
            ? value
            : '';
        break;
      default:
        draft[field.key] = typeof value === 'string' ? value : '';
        break;
    }
  }
  return draft;
}

export function displayPersonalRecordValue(
  field: PersonalRecordField,
  data: PersonalRecordData,
): PersonalRecordDisplayValue {
  const value = ownValue(data, field.key);

  if (field.type === 'checkbox') {
    return { text: value === true ? '是' : '否', empty: false };
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return { text: String(value), empty: false };
  }
  if (typeof value !== 'string' || value.trim().length === 0) {
    return { text: '', empty: true };
  }
  if (field.type === 'select') {
    const label = field.options?.find((option) => option.value === value)?.label;
    return { text: label ?? value, empty: false };
  }
  return { text: value, empty: false };
}
