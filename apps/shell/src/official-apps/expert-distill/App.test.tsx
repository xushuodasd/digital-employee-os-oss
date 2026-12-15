import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api, type ApiApp, type ApiOfficialAppUserState } from '../../api/client';
import { useSessionStore } from '../../session/sessionStore';
import { saveBlobDownload } from '../../shell/documentPreview';
import App from './App';

vi.mock('../../shell/documentPreview', () => ({ saveBlobDownload: vi.fn() }));

const app: ApiApp = {
  id: 'official-expert-distill',
  name: '专家经验蒸馏器',
  entry: 'builtin',
  version: '1.0.0',
  type: 'native',
  category: 'digital-employee',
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

function signIn(id: string) {
  useSessionStore.setState({
    status: 'signedIn',
    token: `token-${id}`,
    user: {
      id,
      orgId: 'studio',
      email: `${id}@example.test`,
      displayName: id,
      roles: ['member'],
    },
    apps: [app],
  });
}

function connect(initial: ApiOfficialAppUserState = { revision: 0, data: {} }) {
  signIn('interviewer');
  let record = initial;
  vi.spyOn(api, 'getOfficialAppState').mockImplementation(async () => record);
  const save = vi
    .spyOn(api, 'saveOfficialAppState')
    .mockImplementation(async (_token, _org, _app, input) => {
      record = { revision: input.revision + 1, data: structuredClone(input.data) };
      return record;
    });
  return { save, current: () => record };
}

function readBlob(blob: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsText(blob);
  });
}

beforeEach(() => signIn('interviewer'));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  useSessionStore.setState({ status: 'signedOut', token: null, user: null, apps: [] });
});

it('distills a followed-up answer into a reviewed, cited step that reopens and exports', async () => {
  const backend = connect();
  const view = render(<App />);

  fireEvent.click(await screen.findByRole('button', { name: '载入示例访谈' }));
  expect(screen.getByRole('button', { name: /^上门判断与雨季排查/ })).toBeInTheDocument();

  const transcript = screen.getByRole('region', { name: '访谈记录' });
  fireEvent.click(within(transcript).getByRole('button', { name: '摘录第 2 句' }));

  const capture = screen.getByRole('region', { name: '追问摘录' });
  expect(
    within(capture).getByText(
      '「如果同一故障七天内第二次报修，我会直接安排上门，不再让客户自行重启。」',
    ),
  ).toBeInTheDocument();
  expect(within(capture).getByText(/您当时依据哪些线索/)).toBeInTheDocument();

  fireEvent.click(within(capture).getByLabelText('例外情形'));
  expect(within(capture).getByText(/不再适用/)).toBeInTheDocument();
  fireEvent.click(within(capture).getByLabelText('判断依据'));

  fireEvent.change(within(capture).getByLabelText('专家回答（逐字）'), {
    target: { value: '七天内二次报修说明问题没有彻底解决，必须上门。' },
  });
  fireEvent.click(within(capture).getByRole('button', { name: '加入追问摘录' }));
  expect(
    within(capture).getByText('七天内二次报修说明问题没有彻底解决，必须上门。'),
  ).toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: /转为经验步骤/ }));
  expect((screen.getByLabelText('判断事项 1') as HTMLInputElement).value).toContain(
    '如果同一故障七天内第二次报修',
  );
  expect(screen.getByLabelText('做法 1')).toHaveValue(
    '七天内二次报修说明问题没有彻底解决，必须上门。',
  );
  expect(screen.getByLabelText('经验步骤 1 选择证据 1')).toBeChecked();

  fireEvent.change(screen.getByLabelText('判断事项 1'), {
    target: { value: '同一故障七天内二次报修' },
  });
  fireEvent.change(screen.getByLabelText('前提条件 1'), {
    target: { value: '七天内第二次报修' },
  });
  fireEvent.change(screen.getByLabelText('例外情形 1'), {
    target: { value: '客户已自行拆机' },
  });
  fireEvent.change(screen.getByLabelText('反例 1'), {
    target: { value: '客户误操作导致的重启' },
  });
  fireEvent.click(screen.getByRole('button', { name: '标记已复核' }));
  expect(screen.getByText('已复核')).toBeInTheDocument();

  fireEvent.change(screen.getByLabelText('手册标题'), {
    target: { value: '售后上门判断经验' },
  });
  fireEvent.click(screen.getByRole('button', { name: '保存手册' }));
  expect(await screen.findByText('经验手册已保存')).toBeInTheDocument();
  expect(backend.save.mock.calls[0]?.[3].data).toMatchObject({
    title: '售后上门判断经验',
    evidence: [
      {
        line: 2,
        followUp: 'reasoning',
        answer: '七天内二次报修说明问题没有彻底解决，必须上门。',
      },
    ],
    steps: [
      {
        title: '同一故障七天内二次报修',
        prerequisites: '七天内第二次报修',
        exceptions: '客户已自行拆机',
        counterexample: '客户误操作导致的重启',
        reviewed: true,
        evidenceIds: [expect.any(String)],
      },
    ],
  });

  fireEvent.click(screen.getByRole('button', { name: '导出经验手册' }));
  const [blob, name] = vi.mocked(saveBlobDownload).mock.calls[0]!;
  expect(name).toBe('售后上门判断经验-经验手册.md');
  const document = await readBlob(blob);
  expect(document).toContain('同一故障七天内第二次报修，我会直接安排上门');
  expect(document).toContain('七天内二次报修说明问题没有彻底解决，必须上门。');
  expect(document).toContain('客户已自行拆机');
  expect(document).toContain('第 2 行');
  expect(screen.getByText('已导出经验手册')).toBeInTheDocument();

  view.unmount();
  render(<App />);
  expect(await screen.findByLabelText('前提条件 1')).toHaveValue('七天内第二次报修');
  expect(screen.getByLabelText('判断事项 1')).toHaveValue('同一故障七天内二次报修');
  expect(screen.getByText('已复核')).toBeInTheDocument();
});

it('keeps interview edits after a save failure and saves them on retry', async () => {
  const backend = connect();
  backend.save.mockRejectedValueOnce(new Error('offline'));
  render(<App />);

  fireEvent.click(await screen.findByRole('button', { name: '载入示例访谈' }));
  fireEvent.change(screen.getByLabelText('手册标题'), {
    target: { value: '断网时整理的经验' },
  });
  fireEvent.click(screen.getByRole('button', { name: '保存手册' }));

  expect(await screen.findByRole('alert')).toHaveTextContent('保存失败，请重试。');
  expect(screen.getByLabelText('手册标题')).toHaveValue('断网时整理的经验');
  expect(screen.getByRole('button', { name: /^上门判断与雨季排查/ })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: '保存手册' })).toBeEnabled();

  fireEvent.click(screen.getByRole('button', { name: '保存手册' }));
  expect(await screen.findByText('经验手册已保存')).toBeInTheDocument();
  expect(backend.current().data).toMatchObject({ title: '断网时整理的经验' });
});

it('refuses to export a reviewed conclusion without a captured verbatim line', async () => {
  connect();
  render(<App />);

  await screen.findByRole('button', { name: '添加经验步骤' });
  fireEvent.click(screen.getByRole('button', { name: '添加经验步骤' }));
  fireEvent.change(screen.getByLabelText('判断事项 1'), {
    target: { value: '雨天先查电源板' },
  });
  fireEvent.change(screen.getByLabelText('做法 1'), {
    target: { value: '先测量电源板电压，再检查主板。' },
  });
  fireEvent.click(screen.getByRole('button', { name: '标记已复核' }));
  fireEvent.click(screen.getByRole('button', { name: '导出经验手册' }));

  const alert = screen.getByRole('alert');
  expect(alert).toHaveTextContent('缺少访谈证据');
  expect(alert).toHaveTextContent('请先添加至少一份访谈记录');
  expect(saveBlobDownload).not.toHaveBeenCalled();
});
