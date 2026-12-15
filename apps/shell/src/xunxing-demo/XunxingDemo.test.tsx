import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useDesktopStore } from '../shell/desktopStore';
import * as downloads from '../shell/documentPreview';
import * as reports from './attendanceReport';
import XunxingDemo from './XunxingDemo';
import { analyze, analysisPrompt, appPrompt, briefExample, sampleCsv, summary } from './scenarios';

function click(name: string) {
  fireEvent.click(screen.getByRole('button', { name }));
}

function upload(text: string) {
  const file = {
    name: '活动.csv',
    size: 100,
    arrayBuffer: async () => new TextEncoder().encode(text).buffer,
  };
  fireEvent.change(screen.getByLabelText('选择本地 CSV'), { target: { files: [file] } });
}

afterEach(() => {
  useDesktopStore.setState({ xunxingExample: null });
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('revises the eligible list and copies only the current public draft', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  const open = vi.spyOn(useDesktopStore.getState(), 'openApp').mockImplementation(() => {});
  render(<XunxingDemo />);
  click('复制草稿');
  await screen.findByRole('button', { name: '已复制' });
  expect(writeText.mock.calls[0]?.[0]).toContain('北风工坊');
  click('加入更正与转载');
  expect(screen.getByText(/原稿已失效/)).toBeVisible();
  expect(screen.getByText(/\[01\]\[05\]\[06\]/)).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: /主办方更正/ }));
  expect(screen.getByText(/场次调整为仅现场参加/)).toBeVisible();
  click('复制草稿');
  await screen.findByRole('button', { name: '已复制' });
  const updated = writeText.mock.calls[1]?.[0];
  expect(updated).toContain('白桦代码夜 · 12 月 22 日 19:30，报名截止 12 月 16 日 21:00 [04]');
  expect(updated).not.toMatch(/北风|核对|星桥|云杉/);
  click('带到巡星');
  expect(open).toHaveBeenCalledWith('system-xunxing');
  expect(useDesktopStore.getState().xunxingExample).toEqual({
    text: briefExample(true).prompt,
    build: false,
  });
  click('重置为初稿');
  expect(screen.queryByText(/原稿已失效/)).toBeNull();
});

it('uses weighted rates and clears stale results on CSV errors, never transfers imported rows', async () => {
  vi.spyOn(useDesktopStore.getState(), 'openApp').mockImplementation(() => {});
  render(<XunxingDemo />);
  click('数据分析');
  expect(screen.getByText('75.0%')).toBeVisible();
  upload('报名人数,活动,到场人数\n1,内部样本,1\n9,示例,2');
  expect(await screen.findByText('30.0%')).toBeVisible();
  expect(screen.getByText(/内部样本到场率最高/)).toBeVisible();
  click('带到巡星');
  expect(useDesktopStore.getState().xunxingExample).toEqual({ text: analysisPrompt, build: false });
  upload('活动,报名人数,到场人数\n示例,1,2');
  expect(await screen.findByRole('alert')).toHaveTextContent('到场人数超过报名人数');
  expect(screen.queryByText('30.0%')).toBeNull();
  click('恢复样例');
  expect(screen.getByText('75.0%')).toBeVisible();
});

it('handles ties and zero denominators and rejects duplicates and invalid counts', () => {
  const csv = (rows: string) => analyze('活动,报名人数,到场人数\n' + rows);
  expect(csv('甲,0,0').insight).toContain('无法计算');
  expect(csv('甲,4,2\n乙,2,1').insight).toContain('并列第一');
  expect(() => csv('甲,4,2\n甲,2,1')).toThrow(/重复/);
  expect(() => csv('甲,-1,1')).toThrow(/非负整数/);
  expect(() => csv('甲,1,')).toThrow(/非负整数/);
});

it('distinguishes attendance rate from missed check-ins across all rows', () => {
  const data = analyze(sampleCsv);
  expect(data).toMatchObject({ total: 320, arrived: 240, missed: 80, sample: true });
  expect(summary(data)).toContain('活动到场复盘（示例数据）');
  expect(summary(data)).toContain('到场率最低｜星桥实验课 · 64.3%');
  expect(summary(data)).toContain('未到场最多｜北风工坊 · 28 人次');
  expect(summary(data)).toContain('先核对「北风工坊」');
  const csv = (rows: string) => analyze('活动,报名人数,到场人数\n' + rows);
  expect(csv('甲,0,0\n乙,2,2').signals).toEqual([]);
  expect(csv('甲,0,0').signals).toEqual([]);
  const tied = csv('丙,0,0\n甲,2,1\n乙,2,1');
  expect(summary(tied)).toContain('到场率最低 · 2 场并列');
  expect(summary(tied)).toContain('未到场最多 · 2 场并列');
  const many = csv(Array.from({ length: 11 }, (_, i) => '第' + i + '场,20,' + (20 - i)).join('\n'));
  expect(many.signals[1]).toMatchObject({ activity: '第10场', value: '10 人次' });
});

it('uses the current report for copy and export and removes both actions on invalid import', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  const png = new Blob(['example'], { type: 'image/png' });
  const draw = vi.spyOn(reports, 'attendancePng').mockResolvedValue(png);
  const save = vi.spyOn(downloads, 'saveBlobDownload').mockImplementation(() => {});
  render(<XunxingDemo />);
  click('数据分析');
  click('复制汇报');
  await screen.findByText('汇报文字已复制。');
  expect(writeText).toHaveBeenCalledWith(summary(analyze(sampleCsv)));
  const rows = '活动,报名人数,到场人数\n本地活动,5,3\n另一场,1,0';
  upload(rows);
  await screen.findByText('当前表格 · 2 场活动');
  click('复制汇报');
  await screen.findByText('汇报文字已复制。');
  expect(writeText.mock.calls.at(-1)?.[0]).toEqual(summary(analyze(rows)));
  expect(writeText.mock.calls.at(-1)?.[0]).not.toMatch(/北风|示例数据/);
  click('导出复盘图');
  await waitFor(() => expect(save).toHaveBeenCalledWith(png, '活动到场复盘.png'));
  expect(draw).toHaveBeenCalledWith(analyze(rows));
  upload('活动,报名人数,到场人数\n错误,1,2');
  await screen.findByRole('alert');
  expect(screen.queryByRole('button', { name: '导出复盘图' })).toBeNull();
  expect(screen.queryByRole('button', { name: '复制汇报' })).toBeNull();
});

it('offers a manual fallback when clipboard permission is denied and reports image errors', async () => {
  vi.stubGlobal('navigator', {
    clipboard: { writeText: vi.fn().mockRejectedValue(new Error('Denied')) },
  });
  vi.spyOn(reports, 'attendancePng').mockRejectedValue(new Error('Unavailable'));
  render(<XunxingDemo />);
  click('数据分析');
  click('复制汇报');
  expect(await screen.findByRole('textbox', { name: '汇报文字' })).toHaveValue(
    summary(analyze(sampleCsv)),
  );
  click('导出复盘图');
  expect(await screen.findByRole('status')).toHaveTextContent('生成图片失败');
});

it('edits records in memory across tabs, discards on reset and only transfers the sample request', async () => {
  vi.spyOn(useDesktopStore.getState(), 'openApp').mockImplementation(() => {});
  render(<XunxingDemo />);
  click('应用生成');
  await screen.findByText('小禾');
  click('新建记录');
  fireEvent.change(screen.getByRole('textbox', { name: /姓名/ }), {
    target: { value: '测试同学' },
  });
  fireEvent.change(screen.getByRole('textbox', { name: /活动/ }), {
    target: { value: '内部活动' },
  });
  fireEvent.click(screen.getByRole('checkbox', { name: /已签到/ }));
  click('保存');
  expect(await screen.findByText('测试同学')).toBeVisible();
  click('数据分析');
  click('应用生成');
  expect(screen.getByText('测试同学')).toBeVisible();
  click('带到巡星');
  expect(useDesktopStore.getState().xunxingExample).toEqual({ text: appPrompt, build: true });
  click('重置预览');
  await waitFor(() => expect(screen.queryByText('测试同学')).toBeNull());
  expect(await screen.findByText('小禾')).toBeVisible();
});
