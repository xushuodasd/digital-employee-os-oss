import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, type ApiApp, type ApiOfficialAppUserState } from '../../api/client';
import { useSessionStore } from '../../session/sessionStore';
import App from './App';
import type { SleepData } from './sleep';

const app: ApiApp = {
  id: 'official-sleep',
  name: '睡眠监测器',
  entry: 'builtin',
  version: '1.0.0',
  type: 'native',
  category: 'lifestyle',
  permissions: [],
  distribution: 'builtin',
  installed: true,
  plan: 'free',
  priceCents: 0,
  trialDays: 0,
  ratingAvg: 0,
  ratingCount: 0,
  updateAvailable: false,
};

const validCsv = [
  'date,start,end,source,asleep_minutes,deep_minutes,rem_minutes,light_minutes,awake_minutes,efficiency_percent',
  '2026-12-04,23:10,07:05,腕带 A,430,95,80,225,30,93.5',
  '2026-12-03,22:50,06:40,腕带 B,405,,70,unknown,25,',
].join('\n');

function sleepServer() {
  let record: ApiOfficialAppUserState = { revision: 0, data: {} };
  let failSaves = false;
  const saves: SleepData[] = [];

  vi.spyOn(api, 'getOfficialAppState').mockImplementation(async () => structuredClone(record));
  vi.spyOn(api, 'saveOfficialAppState').mockImplementation(async (_token, _org, _app, input) => {
    if (failSaves) throw new Error('network down');
    const data = structuredClone(input.data) as unknown as SleepData;
    saves.push(data);
    record = { revision: input.revision + 1, data };
    return structuredClone(record);
  });

  return {
    saves,
    setFailSaves(value: boolean) {
      failSaves = value;
    },
  };
}

function uploadCsv(csv: string, name = 'sleep.csv') {
  const input = screen.getByLabelText('选择 CSV 文件') as HTMLInputElement;
  const file = new File([csv], name, { type: 'text/csv' });
  Object.defineProperty(input, 'files', { configurable: true, value: [file] });
  fireEvent.change(input);
}

beforeEach(() => {
  useSessionStore.setState({
    status: 'signedIn',
    token: 'owner',
    user: {
      id: 'owner',
      orgId: 'studio',
      email: 'owner@example.test',
      displayName: 'Owner',
      roles: ['member'],
    },
    apps: [app],
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  act(() => useSessionStore.setState({ status: 'signedOut', token: null, user: null, apps: [] }));
});

describe('睡眠监测器', () => {
  it('imports a device CSV, saves tracked values, and reopens the history', async () => {
    const backend = sleepServer();
    const page = render(<App />);
    expect(await screen.findByRole('heading', { name: '还没有睡眠记录' })).toBeInTheDocument();

    uploadCsv(validCsv);
    expect(await screen.findByText(/已读入 2 行/)).toBeInTheDocument();

    const records = screen.getByRole('region', { name: '记录明细' });
    expect(within(records).getByText('腕带 A')).toBeInTheDocument();
    expect(within(records).getByText('腕带 B')).toBeInTheDocument();
    expect(screen.getAllByText('未记录').length).toBeGreaterThan(0);
    expect(screen.getByRole('region', { name: '趋势统计' })).toHaveTextContent('共 2 晚');

    fireEvent.click(screen.getByRole('button', { name: '保存记录与设置' }));
    expect(await screen.findByText('记录与设置已保存')).toBeInTheDocument();
    expect(backend.saves).toHaveLength(1);
    expect(backend.saves[0]).toMatchObject({
      version: 1,
      settings: { rangeDays: 7, sourceFilter: '' },
      sessions: [
        {
          date: '2026-12-03',
          source: '腕带 B',
          asleepMinutes: 405,
          deepMinutes: null,
          lightMinutes: null,
          efficiencyPercent: null,
        },
        {
          date: '2026-12-04',
          source: '腕带 A',
          asleepMinutes: 430,
          deepMinutes: 95,
          efficiencyPercent: 93.5,
        },
      ],
    });

    page.unmount();
    render(<App />);
    const reopened = await screen.findByRole('region', { name: '记录明细' });
    expect(within(reopened).getByText('腕带 A')).toBeInTheDocument();
    expect(within(reopened).getByText('腕带 B')).toBeInTheDocument();
  });

  it('keeps imported records when saving fails and retries without losing edits', async () => {
    const backend = sleepServer();
    render(<App />);
    expect(await screen.findByRole('heading', { name: '还没有睡眠记录' })).toBeInTheDocument();
    uploadCsv(validCsv);
    expect(await screen.findByText(/已读入 2 行/)).toBeInTheDocument();

    backend.setFailSaves(true);
    fireEvent.click(screen.getByRole('button', { name: '保存记录与设置' }));
    expect(await screen.findByText('保存失败，请重试。')).toBeInTheDocument();
    const records = screen.getByRole('region', { name: '记录明细' });
    expect(within(records).getByText('腕带 A')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '保存记录与设置' })).toBeEnabled();

    backend.setFailSaves(false);
    fireEvent.click(screen.getByRole('button', { name: '重试保存' }));
    expect(await screen.findByText('记录与设置已保存')).toBeInTheDocument();
    expect(backend.saves).toHaveLength(1);
  });

  it('rejects an invalid CSV with row feedback and leaves the imported history intact', async () => {
    const backend = sleepServer();
    render(<App />);
    expect(await screen.findByRole('heading', { name: '还没有睡眠记录' })).toBeInTheDocument();
    uploadCsv(validCsv);
    expect(await screen.findByText(/已读入 2 行/)).toBeInTheDocument();

    const invalid = [
      'date,start,end,source,asleep_minutes',
      '2026-02-30,23:00,07:00,腕带 C,430',
      '2026-12-04,23:00,07:00,腕带 C,9999',
    ].join('\n');
    uploadCsv(invalid, 'bad.csv');

    expect(await screen.findByText(/未导入任何记录，当前记录未改变/)).toBeInTheDocument();
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('第 2 行');
    expect(alert).toHaveTextContent('第 3 行');

    const records = screen.getByRole('region', { name: '记录明细' });
    expect(within(records).getByText('腕带 A')).toBeInTheDocument();
    expect(within(records).queryByText('腕带 C')).toBeNull();
    expect(backend.saves).toHaveLength(0);
  });

  it('keeps simulator records in their own source when filtering an imported device', async () => {
    sleepServer();
    render(<App />);
    expect(await screen.findByRole('heading', { name: '还没有睡眠记录' })).toBeInTheDocument();
    uploadCsv(validCsv);
    expect(await screen.findByText(/已读入 2 行/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '载入模拟数据' }));
    expect(await screen.findByText(/已载入 14 晚模拟记录/)).toBeInTheDocument();

    const source = screen.getByLabelText('数据来源');
    fireEvent.change(source, { target: { value: '腕带 A' } });
    expect(source).toHaveValue('腕带 A');
    const stats = screen.getByRole('region', { name: '趋势统计' });
    expect(stats).toHaveTextContent('共 1 晚');

    const records = screen.getByRole('region', { name: '记录明细' });
    expect(within(records).getByText('腕带 A')).toBeInTheDocument();
    expect(within(records).queryByText('腕带 B')).toBeNull();
    expect(within(records).queryByText('模拟设备（本地生成）')).toBeNull();
  });
});
