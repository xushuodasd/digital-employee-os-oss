import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { api, type ApiApp, type ApiOfficialAppUserState } from '../../api/client';
import { useSessionStore } from '../../session/sessionStore';
import App from './App';

const catalog: ApiApp = {
  id: 'official-handoff',
  name: '工作交接助手',
  entry: 'apps/official-handoff',
  version: '1.0.0',
  type: 'native',
  category: 'operations',
  permissions: ['app.open'],
  distribution: 'builtin',
  installed: true,
  plan: 'free',
  priceCents: 0,
  trialDays: 0,
  ratingAvg: 0,
  ratingCount: 0,
  updateAvailable: false,
};

afterEach(() => {
  vi.restoreAllMocks();
  useSessionStore.setState({ status: 'signedOut', token: null, user: null, apps: [] });
});

function connect(initial: ApiOfficialAppUserState = { revision: 0, data: {} }) {
  useSessionStore.setState({
    status: 'signedIn',
    token: 'local-session',
    user: {
      id: 'reviewer',
      displayName: '复核人',
      orgId: 'sample',
      email: 'local@example.test',
      roles: [],
    },
    apps: [catalog],
  });
  let record = initial;
  vi.spyOn(api, 'getOfficialAppState').mockImplementation(async () => record);
  return vi
    .spyOn(api, 'saveOfficialAppState')
    .mockImplementation(async (_token, _org, _app, input) => {
      record = { revision: input.revision + 1, data: structuredClone(input.data) };
      return record;
    });
}

it('reopens an explicitly confirmed handoff and requires another confirmation after importing a newer decision', async () => {
  connect();
  const view = render(<App />);
  fireEvent.click(await screen.findByRole('button', { name: '使用示例记录' }));
  fireEvent.change(screen.getByLabelText('接手人'), { target: { value: '值班组' } });
  const decisions = screen.getByRole('region', { name: '决定复核' });
  fireEvent.click(within(decisions).getByRole('button', { name: '确认当前决定' }));
  fireEvent.click(screen.getByRole('button', { name: '保存草稿' }));
  await screen.findByText('交接草稿已保存');
  view.unmount();
  render(<App />);
  expect(await screen.findByRole('button', { name: '导出交接包' })).toBeEnabled();

  fireEvent.change(screen.getByLabelText('材料标题'), { target: { value: '最新确认' } });
  fireEvent.change(screen.getByLabelText('版本日期'), { target: { value: '2026-12-05' } });
  fireEvent.change(screen.getByLabelText('记录正文'), {
    target: { value: '决定：开放范围｜只保留内部试用' },
  });
  fireEvent.click(screen.getByRole('button', { name: '添加版本' }));
  expect(screen.getByRole('button', { name: '导出交接包' })).toBeDisabled();
  expect(
    within(screen.getByRole('region', { name: '决定复核' })).getByText('只保留内部试用'),
  ).toBeVisible();
});

it('requires a distilled decision for a long extract and preserves the full source after saving', async () => {
  const raw = '这段试点讨论有多项说明。'.repeat(45) + '原文末尾仍应保留。';
  const save = connect({
    revision: 1,
    data: {
      version: 1,
      title: '试点复盘',
      recipient: '运营组',
      sources: [
        { id: 'old', title: '第一版', date: '2026-11-20', body: '待办：准备确认资料' },
        { id: 'new', title: '第二版', date: '2026-12-04', body: raw },
      ],
      marked: { 'new:1': { kind: 'decision', topic: '试点范围' } },
      confirmed: {},
      actionEdits: {},
    },
  });
  const view = render(<App />);
  const editor = await screen.findByLabelText('拟交接决定');
  expect(editor).toHaveValue('');
  const confirm = screen.getByRole('button', { name: '确认当前决定' });
  expect(confirm).toBeDisabled();
  fireEvent.change(editor, { target: { value: raw } });
  expect(confirm).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: '保存草稿' }));
  expect(save).not.toHaveBeenCalled();
  expect(screen.getByRole('alert')).toHaveTextContent('400 字');

  const summary = '先向试点班组开放，周五复盘。';
  fireEvent.change(editor, { target: { value: summary } });
  fireEvent.click(confirm);
  fireEvent.click(screen.getByRole('button', { name: '保存草稿' }));
  await screen.findByText('交接草稿已保存');
  expect(save.mock.calls[0]?.[3].data).toMatchObject({
    sources: [{ id: 'old' }, { id: 'new', body: raw }],
    confirmed: { 试点范围: { anchor: 'new:1', value: summary, approved: true } },
  });
  view.unmount();
  render(<App />);
  expect(await screen.findByLabelText('拟交接决定')).toHaveValue(summary);
  expect(screen.getByRole('button', { name: '导出交接包' })).toBeEnabled();
});

it('writes only current action edits after a replacement version is pasted', async () => {
  const save = connect({
    revision: 1,
    data: {
      version: 1,
      title: '',
      recipient: '',
      sources: [{ id: 'old', title: '第一版', date: '2026-11-20', body: '待办：备份文档｜一班' }],
      confirmed: {},
      actionEdits: { 'old:1': { owner: '一班已校对', deadline: '' } },
    },
  });
  render(<App />);
  expect(await screen.findByLabelText('负责人')).toHaveValue('一班已校对');
  fireEvent.change(screen.getByLabelText('材料标题'), { target: { value: '第二版' } });
  fireEvent.change(screen.getByLabelText('版本日期'), { target: { value: '2026-12-04' } });
  fireEvent.change(screen.getByLabelText('记录正文'), {
    target: { value: '待办：备份文档｜二班' },
  });
  fireEvent.click(screen.getByRole('button', { name: '添加版本' }));
  expect(screen.getByLabelText('负责人')).toHaveValue('二班');
  fireEvent.change(screen.getByLabelText('负责人'), { target: { value: '二班值班人' } });
  fireEvent.click(screen.getByRole('button', { name: '保存草稿' }));
  await screen.findByText('交接草稿已保存');
  const actionEdits = save.mock.calls[0]?.[3].data.actionEdits;
  expect(Object.values(actionEdits as object)).toEqual([{ owner: '二班值班人', deadline: '' }]);
});
