import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { validatePersonalRecordsDefinition } from './definition';
import { PersonalRecordsApp } from './PersonalRecordsApp';
import {
  PersonalRecordVersionConflictError,
  type PersonalRecord,
  type PersonalRecordData,
  type PersonalRecordsCapability,
} from './records';

const definition = validatePersonalRecordsDefinition({
  version: 1,
  kind: 'personal-records',
  title: '借阅记录',
  summary: '记录借出的书与归还日期。',
  emptyText: '还没有借阅记录。',
  fields: [
    { key: 'title', label: '书名', type: 'text', required: true },
    { key: 'notes', label: '备注', type: 'multiline' },
    { key: 'pages', label: '页数', type: 'integer', required: true },
    { key: 'finished', label: '已归还', type: 'checkbox' },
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

function capability(initial: readonly PersonalRecord[] = []) {
  const list = vi.fn(async (): Promise<readonly PersonalRecord[]> => initial);
  const create = vi.fn(async (data: PersonalRecordData): Promise<PersonalRecord> => ({
    id: 'created',
    data,
    version: 1,
  }));
  const update = vi.fn(
    async (
      id: string,
      data: PersonalRecordData,
      expectedVersion: number,
    ): Promise<PersonalRecord> => ({
      id,
      data,
      version: expectedVersion + 1,
    }),
  );
  const remove = vi.fn(async (_id: string, _expectedVersion: number): Promise<void> => undefined);
  const source: PersonalRecordsCapability = { list, create, update, remove };
  return { source, list, create, update, remove };
}

function renderApp(
  source: PersonalRecordsCapability,
  value = definition,
): ReturnType<typeof render> {
  return render(<PersonalRecordsApp definition={value} records={source} />);
}

afterEach(() => {
  vi.restoreAllMocks();
  delete (window as unknown as { __personalAppXss?: number }).__personalAppXss;
});

describe('PersonalRecordsApp', () => {
  it('renders the validated title, summary and empty state', async () => {
    const mocks = capability();
    renderApp(mocks.source);

    expect(screen.getByRole('heading', { name: '借阅记录' })).toBeVisible();
    expect(screen.getByText('记录借出的书与归还日期。')).toBeVisible();
    expect(await screen.findByText('还没有借阅记录。')).toBeVisible();
    expect(screen.getByRole('button', { name: /新建第一条记录/ })).toBeEnabled();
  });

  it('shows a loading state while authorized records load', async () => {
    const mocks = capability();
    let resolveList: (items: readonly PersonalRecord[]) => void = () => undefined;
    mocks.list.mockImplementation(
      () =>
        new Promise<readonly PersonalRecord[]>((resolve) => {
          resolveList = resolve;
        }),
    );

    renderApp(mocks.source);
    expect(screen.getByRole('status')).toHaveTextContent('正在读取记录…');

    await act(async () => {
      resolveList([]);
    });
    expect(await screen.findByText('还没有借阅记录。')).toBeVisible();
  });

  it('does not show records from a pending load after the account scope changes', async () => {
    const previous = capability();
    const current = capability();
    let resolveList: (items: readonly PersonalRecord[]) => void = () => undefined;
    previous.list.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveList = resolve;
        }),
    );

    const { rerender } = renderApp(previous.source);
    rerender(<PersonalRecordsApp definition={definition} records={current.source} />);
    expect(await screen.findByText('还没有借阅记录。')).toBeVisible();

    await act(async () => {
      resolveList([record]);
    });
    expect(screen.queryByText('三体')).not.toBeInTheDocument();
    expect(screen.getByText('还没有借阅记录。')).toBeVisible();
  });

  it('keeps the new account draft and ignores an earlier account save result', async () => {
    const previous = capability();
    const current = capability();
    let resolveCreate: (item: PersonalRecord) => void = () => undefined;
    previous.create.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveCreate = resolve;
        }),
    );

    const { rerender } = renderApp(previous.source);
    await screen.findByText('还没有借阅记录。');
    fireEvent.click(screen.getByRole('button', { name: /新建记录/ }));
    fireEvent.change(screen.getByRole('textbox', { name: /书名/ }), {
      target: { value: '三体' },
    });
    fireEvent.change(screen.getByRole('spinbutton', { name: /页数/ }), {
      target: { value: '320' },
    });
    fireEvent.change(screen.getByRole('combobox', { name: /书架/ }), {
      target: { value: 'b' },
    });
    fireEvent.click(screen.getByRole('button', { name: '保存' }));
    expect(previous.create).toHaveBeenCalledTimes(1);

    rerender(<PersonalRecordsApp definition={definition} records={current.source} />);
    await screen.findByText('还没有借阅记录。');
    fireEvent.click(screen.getByRole('button', { name: /新建记录/ }));
    fireEvent.change(screen.getByRole('textbox', { name: /书名/ }), {
      target: { value: '新账号草稿' },
    });

    await act(async () => {
      resolveCreate(record);
    });
    expect(screen.getByRole('textbox', { name: /书名/ })).toHaveValue('新账号草稿');
    expect(screen.queryByText('三体')).not.toBeInTheDocument();
    expect(screen.queryByText('记录已保存。')).not.toBeInTheDocument();
  });

  it('creates a record from the normal form and renders it in the list', async () => {
    const mocks = capability();
    renderApp(mocks.source);
    await screen.findByText('还没有借阅记录。');

    fireEvent.click(screen.getByRole('button', { name: /新建记录/ }));
    fireEvent.change(screen.getByRole('textbox', { name: /书名/ }), {
      target: { value: '三体' },
    });
    fireEvent.change(screen.getByRole('textbox', { name: /备注/ }), {
      target: { value: '第一册\n请勿折页' },
    });
    fireEvent.change(screen.getByRole('spinbutton', { name: /页数/ }), {
      target: { value: '320' },
    });
    fireEvent.click(screen.getByRole('checkbox', { name: /已归还/ }));
    fireEvent.change(screen.getByLabelText(/借出日期/), {
      target: { value: '2026-12-01' },
    });
    fireEvent.change(screen.getByRole('combobox', { name: /书架/ }), {
      target: { value: 'b' },
    });
    fireEvent.click(screen.getByRole('button', { name: '保存' }));

    await waitFor(() => expect(mocks.create).toHaveBeenCalledTimes(1));
    expect(mocks.create).toHaveBeenCalledWith({
      title: '三体',
      notes: '第一册\n请勿折页',
      pages: 320,
      finished: true,
      borrowed_on: '2026-12-01',
      shelf: 'b',
    });
    await waitFor(() =>
      expect(screen.queryByRole('heading', { name: '新建记录' })).not.toBeInTheDocument(),
    );
    expect(await screen.findByText('三体')).toBeVisible();
    expect(screen.getByText('1 条')).toBeVisible();
    expect(screen.getByRole('status')).toHaveTextContent('记录已保存。');
  });

  it('keeps the draft and reports field errors instead of creating', async () => {
    const mocks = capability();
    renderApp(mocks.source);
    await screen.findByText('还没有借阅记录。');

    fireEvent.click(screen.getByRole('button', { name: /新建记录/ }));
    fireEvent.click(screen.getByRole('button', { name: '保存' }));

    expect(await screen.findByText('请填写「书名」。')).toBeVisible();
    expect(screen.getByText('请填写「页数」。')).toBeVisible();
    expect(screen.getByText('请选择「书架」。')).toBeVisible();
    expect(mocks.create).not.toHaveBeenCalled();

    fireEvent.change(screen.getByRole('textbox', { name: /书名/ }), {
      target: { value: '保留的输入' },
    });
    fireEvent.change(screen.getByRole('spinbutton', { name: /页数/ }), {
      target: { value: '3.5' },
    });
    fireEvent.click(screen.getByRole('button', { name: '保存' }));

    expect(await screen.findByText('「页数」必须是整数。')).toBeVisible();
    expect(screen.getByRole('textbox', { name: /书名/ })).toHaveValue('保留的输入');
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it('edits an existing record with its version', async () => {
    const mocks = capability([record]);
    renderApp(mocks.source);
    await screen.findByText('三体');

    fireEvent.click(screen.getByRole('button', { name: '编辑' }));
    const title = screen.getByRole('textbox', { name: /书名/ });
    expect(title).toHaveValue('三体');
    fireEvent.change(title, { target: { value: '三体（修订版）' } });
    fireEvent.click(screen.getByRole('button', { name: '保存' }));

    await waitFor(() =>
      expect(mocks.update).toHaveBeenCalledWith(
        'r1',
        expect.objectContaining({ title: '三体（修订版）' }),
        3,
      ),
    );
    expect(await screen.findByText('三体（修订版）')).toBeVisible();
    expect(screen.getByRole('status')).toHaveTextContent('修改已保存。');
  });

  it('prompts a reload on version conflict and preserves the draft', async () => {
    const mocks = capability([record]);
    const latest: PersonalRecord = {
      ...record,
      version: 4,
      data: { ...record.data, notes: '他人更新' },
    };
    mocks.update
      .mockRejectedValueOnce(new PersonalRecordVersionConflictError())
      .mockResolvedValueOnce(latest);
    mocks.list.mockResolvedValueOnce([record]).mockResolvedValueOnce([latest]);

    renderApp(mocks.source);
    await screen.findByText('三体');
    fireEvent.click(screen.getByRole('button', { name: '编辑' }));
    const title = screen.getByRole('textbox', { name: /书名/ });
    fireEvent.change(title, { target: { value: '我的修改' } });
    fireEvent.click(screen.getByRole('button', { name: '保存' }));

    expect(await screen.findByText(/已在别处更新/)).toBeVisible();
    expect(screen.getByRole('textbox', { name: /书名/ })).toHaveValue('我的修改');

    fireEvent.click(screen.getByRole('button', { name: /重新载入/ }));
    await waitFor(() => expect(mocks.list).toHaveBeenCalledTimes(2));
    expect(await screen.findByText(/已载入最新版本/)).toBeVisible();
    expect(screen.getByRole('textbox', { name: /书名/ })).toHaveValue('我的修改');

    fireEvent.click(screen.getByRole('button', { name: '保存' }));
    await waitFor(() => expect(mocks.update).toHaveBeenCalledTimes(2));
    expect(mocks.update.mock.calls[1]?.[2]).toBe(4);
    expect(await screen.findByText('修改已保存。')).toBeVisible();
  });

  it('keeps the draft as a new record when the conflicting record was deleted', async () => {
    const mocks = capability([record]);
    mocks.update.mockRejectedValueOnce(new PersonalRecordVersionConflictError());
    mocks.list.mockResolvedValueOnce([record]).mockResolvedValueOnce([]);

    renderApp(mocks.source);
    await screen.findByText('三体');
    fireEvent.click(screen.getByRole('button', { name: '编辑' }));
    fireEvent.change(screen.getByRole('textbox', { name: /书名/ }), {
      target: { value: '我的修改' },
    });
    fireEvent.click(screen.getByRole('button', { name: '保存' }));
    expect(await screen.findByText(/已在别处更新/)).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: /重新载入/ }));
    expect(await screen.findByText(/原记录已被删除/)).toBeVisible();
    expect(screen.getByRole('heading', { name: '新建记录' })).toBeVisible();
    expect(screen.getByRole('textbox', { name: /书名/ })).toHaveValue('我的修改');

    fireEvent.click(screen.getByRole('button', { name: '保存' }));
    await waitFor(() => expect(mocks.create).toHaveBeenCalledTimes(1));
    expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({ title: '我的修改' }));
    expect(await screen.findByText('记录已保存。')).toBeVisible();
  });

  it('requires a second confirmation before deleting', async () => {
    const mocks = capability([record]);
    renderApp(mocks.source);
    await screen.findByText('三体');

    fireEvent.click(screen.getByRole('button', { name: '删除' }));
    expect(screen.getByRole('alertdialog', { name: '确认删除记录' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(mocks.remove).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: '删除' }));
    fireEvent.click(screen.getByRole('button', { name: '确认删除' }));
    await waitFor(() => expect(mocks.remove).toHaveBeenCalledWith('r1', 3));
    expect(await screen.findByText('还没有借阅记录。')).toBeVisible();
    expect(screen.getByRole('status')).toHaveTextContent('记录已删除。');
  });

  it('reloads before retrying a conflicted delete', async () => {
    const mocks = capability([record]);
    const latest: PersonalRecord = { ...record, version: 4 };
    mocks.remove
      .mockRejectedValueOnce(new PersonalRecordVersionConflictError())
      .mockResolvedValueOnce(undefined);
    mocks.list.mockResolvedValueOnce([record]).mockResolvedValueOnce([latest]);

    renderApp(mocks.source);
    await screen.findByText('三体');
    fireEvent.click(screen.getByRole('button', { name: '删除' }));
    fireEvent.click(screen.getByRole('button', { name: '确认删除' }));

    expect(await screen.findByText(/请重新载入后再确认删除/)).toBeVisible();
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /重新载入/ }));
    await waitFor(() => expect(mocks.list).toHaveBeenCalledTimes(2));
    expect(await screen.findByText('已载入最新版本，请再次确认删除。')).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: '删除' }));
    fireEvent.click(screen.getByRole('button', { name: '确认删除' }));
    await waitFor(() => expect(mocks.remove).toHaveBeenCalledTimes(2));
    expect(mocks.remove.mock.calls[1]).toEqual(['r1', 4]);
    expect(await screen.findByText('记录已删除。')).toBeVisible();
  });

  it('shows a retryable failure state when records cannot load', async () => {
    const mocks = capability();
    mocks.list.mockRejectedValueOnce(new Error('读取失败')).mockResolvedValueOnce([]);

    renderApp(mocks.source);
    expect(await screen.findByText('读取失败')).toBeVisible();
    expect(screen.getByRole('button', { name: '重试' })).toBeEnabled();

    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(await screen.findByText('还没有借阅记录。')).toBeVisible();
  });

  it('keeps the draft when a save fails for a non-conflict reason', async () => {
    const mocks = capability();
    mocks.create.mockRejectedValueOnce(new Error('网络中断'));
    renderApp(mocks.source);
    await screen.findByText('还没有借阅记录。');

    fireEvent.click(screen.getByRole('button', { name: /新建记录/ }));
    fireEvent.change(screen.getByRole('textbox', { name: /书名/ }), {
      target: { value: '草稿' },
    });
    fireEvent.change(screen.getByRole('spinbutton', { name: /页数/ }), {
      target: { value: '1' },
    });
    fireEvent.change(screen.getByRole('combobox', { name: /书架/ }), {
      target: { value: 'a' },
    });
    fireEvent.click(screen.getByRole('button', { name: '保存' }));

    expect(await screen.findByText('网络中断')).toBeVisible();
    expect(screen.getByRole('textbox', { name: /书名/ })).toHaveValue('草稿');
    expect(screen.getByRole('button', { name: '保存' })).toBeEnabled();
  });

  it('renders generated definition and record text as text, never HTML', async () => {
    const hostile = validatePersonalRecordsDefinition({
      version: 1,
      kind: 'personal-records',
      title: '<img src=x onerror="window.__personalAppXss = 1">',
      summary: '<script>window.__personalAppXss = 2</script>',
      fields: [{ key: 'title', label: '<b>书名</b>', type: 'text' }],
    });
    const mocks = capability([
      {
        id: 'r1',
        version: 1,
        data: { title: '<img src=x>' },
      },
    ]);

    renderApp(mocks.source, hostile);

    expect(
      await screen.findByText('<img src=x onerror="window.__personalAppXss = 1">'),
    ).toBeVisible();
    expect(screen.getByText('<script>window.__personalAppXss = 2</script>')).toBeVisible();
    expect(screen.getByText('<b>书名</b>')).toBeVisible();
    expect(screen.getByText('<img src=x>')).toBeVisible();
    expect(document.querySelector('img, script')).toBeNull();
    expect((window as unknown as { __personalAppXss?: number }).__personalAppXss).toBeUndefined();
  });
});
