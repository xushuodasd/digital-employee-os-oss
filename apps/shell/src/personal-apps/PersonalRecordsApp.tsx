import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from 'react';
import { Button } from '@deos/ui';
import { CircleAlert, Inbox, LoaderCircle, Plus, RefreshCw } from 'lucide-react';
import type { PersonalRecordField, PersonalRecordsDefinition } from './definition';
import {
  buildPersonalRecordData,
  displayPersonalRecordValue,
  emptyPersonalRecordDraft,
  isPersonalRecordVersionConflict,
  personalRecordDraftFromRecord,
  type PersonalRecord,
  type PersonalRecordDraft,
  type PersonalRecordFieldErrors,
  type PersonalRecordsCapability,
} from './records';
import './personal-records.css';

export type PersonalRecordsAppProps = Readonly<{
  /** A definition that passed validatePersonalRecordsDefinition. */
  definition: PersonalRecordsDefinition;
  /** Host-authorized, account-scoped record capability. No credentials. */
  records: PersonalRecordsCapability;
}>;

type LoadState = 'loading' | 'ready' | 'error';

type EditorTarget =
  Readonly<{ mode: 'create' }> | Readonly<{ mode: 'edit'; id: string; version: number }>;

type ConflictState = Readonly<{
  intent: 'save' | 'delete';
  recordId: string;
}>;

function describeError(error: unknown, fallback: string): string {
  if (error instanceof Error) {
    const message = error.message.trim();
    if (message && message.length <= 240 && !/[\u0000-\u001f\u007f]/.test(message)) {
      return message;
    }
  }
  return fallback;
}

function ownFieldValue<T>(values: Readonly<Record<string, T>>, key: string): T | undefined {
  return Object.hasOwn(values, key) ? values[key] : undefined;
}

export function PersonalRecordsApp({ definition, records }: PersonalRecordsAppProps) {
  const [scope, setScope] = useState(() => ({ records, revision: 0 }));
  if (scope.records !== records) {
    setScope({ records, revision: scope.revision + 1 });
  }

  return <PersonalRecordsScope key={scope.revision} definition={definition} records={records} />;
}

function PersonalRecordsScope({ definition, records: recordsCapability }: PersonalRecordsAppProps) {
  const titleId = useId();
  const formRef = useRef<HTMLFormElement>(null);
  const confirmRef = useRef<HTMLDivElement>(null);
  const loadSequence = useRef(0);

  const [items, setItems] = useState<readonly PersonalRecord[]>([]);
  const [loadState, setLoadState] = useState<LoadState>('loading');
  const [loadError, setLoadError] = useState('');
  const [editor, setEditor] = useState<EditorTarget | null>(null);
  const [draft, setDraft] = useState<PersonalRecordDraft>({});
  const [fieldErrors, setFieldErrors] = useState<PersonalRecordFieldErrors>({});
  const [saving, setSaving] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [conflict, setConflict] = useState<ConflictState | null>(null);
  const [resolving, setResolving] = useState(false);
  const [actionError, setActionError] = useState('');
  const [notice, setNotice] = useState('');

  const reload = useCallback(async (): Promise<readonly PersonalRecord[] | null> => {
    const sequence = ++loadSequence.current;
    setLoadState('loading');
    setLoadError('');
    try {
      const next = await recordsCapability.list();
      if (sequence !== loadSequence.current) {
        return null;
      }
      setItems(next);
      setLoadState('ready');
      return next;
    } catch (error) {
      if (sequence !== loadSequence.current) {
        return null;
      }
      setLoadState('error');
      setLoadError(describeError(error, '无法读取记录，请稍后重试。'));
      return null;
    }
  }, [recordsCapability]);

  useEffect(() => {
    void reload();
    return () => {
      loadSequence.current += 1;
    };
  }, [reload]);

  useEffect(() => {
    if (!confirmId) {
      return;
    }
    const timer = window.setTimeout(() => {
      confirmRef.current?.querySelector<HTMLButtonElement>('button')?.focus();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [confirmId]);

  const busy = saving || deletingId !== null || resolving;
  const actionsEnabled = loadState === 'ready' && editor === null && !busy;
  const emptyText = definition.emptyText ?? '还没有记录，先新建一条吧。';

  function clearTransient(): void {
    setActionError('');
    setNotice('');
    setConflict(null);
  }

  function startCreate(): void {
    if (loadState !== 'ready' || editor !== null || busy) {
      return;
    }
    clearTransient();
    setFieldErrors({});
    setConfirmId(null);
    setDraft(emptyPersonalRecordDraft(definition));
    setEditor({ mode: 'create' });
  }

  function startEdit(record: PersonalRecord): void {
    if (loadState !== 'ready' || editor !== null || busy) {
      return;
    }
    clearTransient();
    setFieldErrors({});
    setConfirmId(null);
    setDraft(personalRecordDraftFromRecord(definition, record));
    setEditor({ mode: 'edit', id: record.id, version: record.version });
  }

  function closeEditor(): void {
    if (saving || resolving) {
      return;
    }
    setEditor(null);
    setDraft({});
    setFieldErrors({});
    setConflict(null);
    setActionError('');
    setNotice('');
  }

  function updateDraft(key: string, value: string | boolean): void {
    setDraft((current) => ({ ...current, [key]: value }));
    setFieldErrors((current) => {
      if (!Object.hasOwn(current, key)) {
        return current;
      }
      const next = { ...current };
      delete next[key];
      return next;
    });
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (!editor || saving || resolving) {
      return;
    }

    const result = buildPersonalRecordData(definition, draft);
    if (!result.ok) {
      setFieldErrors(result.errors);
      setActionError('');
      const firstKey = definition.fields.find((field) =>
        Object.hasOwn(result.errors, field.key),
      )?.key;
      if (firstKey) {
        window.setTimeout(() => {
          formRef.current?.querySelector<HTMLElement>(`[name="${firstKey}"]`)?.focus();
        }, 0);
      }
      return;
    }

    const target = editor;
    setFieldErrors({});
    setSaving(true);
    setActionError('');
    setNotice('');
    setConflict(null);

    try {
      if (target.mode === 'create') {
        const created = await recordsCapability.create(result.data);
        setItems((current) => [created, ...current.filter((item) => item.id !== created.id)]);
        setEditor(null);
        setDraft({});
        setNotice('记录已保存。');
      } else {
        const data = { ...items.find((item) => item.id === target.id)?.data };
        for (const field of definition.fields) {
          delete data[field.key];
        }
        const updated = await recordsCapability.update(
          target.id,
          { ...data, ...result.data },
          target.version,
        );
        setItems((current) => current.map((item) => (item.id === target.id ? updated : item)));
        setEditor(null);
        setDraft({});
        setNotice('修改已保存。');
      }
    } catch (error) {
      if (target.mode === 'edit' && isPersonalRecordVersionConflict(error)) {
        // Keep the editor and draft: the user must review the reloaded version
        // before deciding whether to overwrite it.
        setConflict({ intent: 'save', recordId: target.id });
      } else {
        setActionError(describeError(error, '保存失败，请稍后重试。'));
      }
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete(record: PersonalRecord): Promise<void> {
    if (deletingId !== null || saving || resolving) {
      return;
    }
    setDeletingId(record.id);
    setActionError('');
    setNotice('');
    setConflict(null);

    try {
      await recordsCapability.remove(record.id, record.version);
      setItems((current) => current.filter((item) => item.id !== record.id));
      setConfirmId(null);
      setNotice('记录已删除。');
      if (editor?.mode === 'edit' && editor.id === record.id) {
        setEditor(null);
        setDraft({});
        setFieldErrors({});
      }
    } catch (error) {
      if (isPersonalRecordVersionConflict(error)) {
        setConfirmId(null);
        setConflict({ intent: 'delete', recordId: record.id });
      } else {
        setActionError(describeError(error, '删除失败，请稍后重试。'));
      }
    } finally {
      setDeletingId(null);
    }
  }

  async function resolveConflict(): Promise<void> {
    if (!conflict || resolving) {
      return;
    }
    const activeConflict = conflict;
    const sequence = ++loadSequence.current;
    setResolving(true);
    setActionError('');

    try {
      const next = await recordsCapability.list();
      if (sequence !== loadSequence.current) {
        return;
      }
      setItems(next);
      setLoadState('ready');
      setLoadError('');
      const latest = next.find((item) => item.id === activeConflict.recordId) ?? null;

      if (activeConflict.intent === 'save') {
        if (latest) {
          setEditor((current) =>
            current?.mode === 'edit' && current.id === activeConflict.recordId
              ? { ...current, version: latest.version }
              : current,
          );
          setNotice('已载入最新版本。你的输入仍保留，请核对后再次保存。');
        } else {
          setEditor((current) =>
            current?.mode === 'edit' ? { mode: 'create' as const } : current,
          );
          setNotice('原记录已被删除，你的输入仍保留，可保存为新记录。');
        }
      } else {
        setNotice(latest ? '已载入最新版本，请再次确认删除。' : '记录已被删除。');
      }
      setConflict(null);
    } catch (error) {
      if (sequence !== loadSequence.current) {
        return;
      }
      setActionError(describeError(error, '重新载入失败，请稍后重试。'));
    } finally {
      setResolving(false);
    }
  }

  function retryLoad(): void {
    clearTransient();
    void reload();
  }

  return (
    <section
      className="personal-records"
      aria-labelledby={titleId}
      aria-busy={busy || loadState === 'loading' ? true : undefined}
    >
      <div className="personal-records__inner">
        <header className="personal-records__header">
          <div className="personal-records__heading">
            <h2 id={titleId}>{definition.title}</h2>
            <p>{definition.summary}</p>
          </div>
          <Button type="button" onClick={startCreate} disabled={!actionsEnabled}>
            <Plus size={15} aria-hidden="true" />
            新建记录
          </Button>
        </header>

        {notice ? (
          <p className="personal-records__notice" data-tone="notice" role="status">
            {notice}
          </p>
        ) : null}

        {actionError ? (
          <p className="personal-records__notice" data-tone="error" role="alert">
            {actionError}
          </p>
        ) : null}

        {conflict ? (
          <div className="personal-records__notice" data-tone="conflict" role="alert">
            <span>
              {conflict.intent === 'delete'
                ? '这条记录已在别处更新，请重新载入后再确认删除。'
                : '这条记录已在别处更新。你的输入仍保留，重新载入后可再次保存。'}
            </span>
            <Button
              type="button"
              variant="ghost"
              onClick={() => void resolveConflict()}
              disabled={resolving}
            >
              {resolving ? (
                <LoaderCircle size={14} className="spin" aria-hidden="true" />
              ) : (
                <RefreshCw size={14} aria-hidden="true" />
              )}
              {resolving ? '正在载入…' : '重新载入'}
            </Button>
          </div>
        ) : null}

        {editor ? (
          <form
            ref={formRef}
            className="personal-records__editor"
            aria-label={editor.mode === 'create' ? '新建记录' : '编辑记录'}
            noValidate
            onSubmit={(event) => void handleSubmit(event)}
          >
            <header className="personal-records__editor-head">
              <h3>{editor.mode === 'create' ? '新建记录' : '编辑记录'}</h3>
              <Button
                variant="ghost"
                type="button"
                onClick={closeEditor}
                disabled={saving || resolving}
              >
                取消
              </Button>
            </header>
            <div className="personal-records__fields">
              {definition.fields.map((field, index) => (
                <FieldControl
                  key={field.key}
                  field={field}
                  value={ownFieldValue(draft, field.key)}
                  error={ownFieldValue(fieldErrors, field.key)}
                  disabled={saving}
                  autoFocus={index === 0}
                  onChange={(value) => updateDraft(field.key, value)}
                />
              ))}
            </div>
            <footer className="personal-records__editor-actions">
              <Button type="submit" disabled={saving || resolving}>
                {saving ? <LoaderCircle size={14} className="spin" aria-hidden="true" /> : null}
                {saving ? '保存中…' : '保存'}
              </Button>
            </footer>
          </form>
        ) : null}

        <section className="personal-records__list" aria-label="记录列表">
          <div className="personal-records__list-head">
            <h3>记录</h3>
            <span>{loadState === 'ready' ? `${items.length} 条` : '—'}</span>
          </div>

          {loadState === 'loading' ? (
            <div className="personal-records__state" role="status">
              <LoaderCircle size={22} className="spin" aria-hidden="true" />
              <span>正在读取记录…</span>
            </div>
          ) : loadState === 'error' ? (
            <div className="personal-records__state" data-tone="error" role="alert">
              <CircleAlert size={22} strokeWidth={1.5} aria-hidden="true" />
              <strong>记录暂时无法读取</strong>
              <p>{loadError}</p>
              <Button type="button" variant="ghost" onClick={retryLoad} disabled={busy}>
                重试
              </Button>
            </div>
          ) : items.length === 0 ? (
            <div className="personal-records__empty">
              <Inbox size={24} strokeWidth={1.5} aria-hidden="true" />
              <strong>还没有记录</strong>
              <p>{emptyText}</p>
              <Button type="button" onClick={startCreate} disabled={!actionsEnabled}>
                <Plus size={15} aria-hidden="true" />
                新建第一条记录
              </Button>
            </div>
          ) : (
            <ul className="personal-records__records" aria-label="全部记录">
              {items.map((record) => {
                const confirming = confirmId === record.id;
                const deleting = deletingId === record.id;
                return (
                  <li key={record.id} className="personal-records__record">
                    <dl className="personal-records__record-fields">
                      {definition.fields.map((field) => {
                        const display = displayPersonalRecordValue(field, record.data);
                        return (
                          <div
                            className="personal-records__record-field"
                            data-type={field.type}
                            key={field.key}
                          >
                            <dt>{field.label}</dt>
                            <dd data-empty={display.empty ? 'true' : undefined}>
                              {display.empty ? '—' : display.text}
                            </dd>
                          </div>
                        );
                      })}
                    </dl>

                    <div className="personal-records__record-actions">
                      <Button
                        variant="ghost"
                        type="button"
                        className="personal-records__row-button"
                        onClick={() => startEdit(record)}
                        disabled={!actionsEnabled || deleting}
                      >
                        编辑
                      </Button>
                      <Button
                        variant="ghost"
                        type="button"
                        className="personal-records__row-button personal-records__row-button--danger"
                        onClick={() => {
                          clearTransient();
                          setConfirmId(record.id);
                        }}
                        disabled={!actionsEnabled || deleting}
                      >
                        删除
                      </Button>
                    </div>

                    {confirming ? (
                      <div
                        ref={confirmRef}
                        className="personal-records__confirm"
                        role="alertdialog"
                        aria-label="确认删除记录"
                        onKeyDown={(event) => {
                          if (event.key === 'Escape' && !deleting) {
                            event.preventDefault();
                            setConfirmId(null);
                          }
                        }}
                      >
                        <p>确定删除这条记录？删除后无法恢复。</p>
                        <div className="personal-records__confirm-actions">
                          <Button
                            variant="ghost"
                            type="button"
                            onClick={() => setConfirmId(null)}
                            disabled={deleting}
                          >
                            取消
                          </Button>
                          <Button
                            variant="ghost"
                            type="button"
                            className="personal-records__danger-button"
                            onClick={() => void handleDelete(record)}
                            disabled={deleting}
                          >
                            {deleting ? (
                              <LoaderCircle size={14} className="spin" aria-hidden="true" />
                            ) : null}
                            {deleting ? '删除中…' : '确认删除'}
                          </Button>
                        </div>
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </div>
    </section>
  );
}

type FieldControlProps = Readonly<{
  field: PersonalRecordField;
  value: string | boolean | undefined;
  error: string | undefined;
  disabled: boolean;
  autoFocus: boolean;
  onChange: (value: string | boolean) => void;
}>;

function FieldControl({ field, value, error, disabled, autoFocus, onChange }: FieldControlProps) {
  const generatedId = useId();
  const inputId = `personal-records-field-${generatedId}`;
  const errorId = `${inputId}-error`;
  const describedBy = error ? errorId : undefined;
  const required = field.required;
  const label = (
    <>
      {field.label}
      {required ? (
        <span className="personal-records__required" aria-hidden="true">
          {' '}
          *
        </span>
      ) : null}
    </>
  );

  if (field.type === 'checkbox') {
    return (
      <div className="personal-records__field" data-type="checkbox">
        <label className="personal-records__checkbox" htmlFor={inputId}>
          <input
            id={inputId}
            name={field.key}
            type="checkbox"
            checked={value === true}
            disabled={disabled}
            autoFocus={autoFocus}
            aria-required={required || undefined}
            aria-invalid={error ? true : undefined}
            aria-describedby={describedBy}
            onChange={(event) => onChange(event.target.checked)}
          />
          <span>{label}</span>
        </label>
        {error ? (
          <p id={errorId} className="personal-records__field-error">
            {error}
          </p>
        ) : null}
      </div>
    );
  }

  const common = {
    id: inputId,
    name: field.key,
    disabled,
    autoFocus,
    'aria-required': required || undefined,
    'aria-invalid': error ? true : undefined,
    'aria-describedby': describedBy,
  } as const;

  let control: ReactNode;
  switch (field.type) {
    case 'multiline':
      control = (
        <textarea
          {...common}
          rows={3}
          value={typeof value === 'string' ? value : ''}
          placeholder={field.placeholder}
          onChange={(event) => onChange(event.target.value)}
        />
      );
      break;
    case 'integer':
      control = (
        <input
          {...common}
          type="number"
          step="1"
          inputMode="numeric"
          value={typeof value === 'string' ? value : ''}
          placeholder={field.placeholder}
          onChange={(event) => onChange(event.target.value)}
        />
      );
      break;
    case 'date':
      control = (
        <input
          {...common}
          type="date"
          value={typeof value === 'string' ? value : ''}
          onChange={(event) => onChange(event.target.value)}
        />
      );
      break;
    case 'select':
      control = (
        <select
          {...common}
          value={typeof value === 'string' ? value : ''}
          onChange={(event) => onChange(event.target.value)}
        >
          <option value="">{required ? '请选择' : '未选择'}</option>
          {field.options?.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      );
      break;
    case 'text':
    default:
      control = (
        <input
          {...common}
          type="text"
          value={typeof value === 'string' ? value : ''}
          placeholder={field.placeholder}
          onChange={(event) => onChange(event.target.value)}
        />
      );
      break;
  }

  return (
    <div className="personal-records__field" data-type={field.type}>
      <label htmlFor={inputId}>{label}</label>
      {control}
      {error ? (
        <p id={errorId} className="personal-records__field-error">
          {error}
        </p>
      ) : null}
    </div>
  );
}
