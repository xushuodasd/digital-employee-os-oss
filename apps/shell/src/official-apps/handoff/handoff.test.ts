import { expect, it } from 'vitest';
import { decodeHandoff, handoffArchive, reviewSources, type Handoff } from './handoff';

const first = {
  id: 'v1',
  title: '初审记录',
  date: '2026-11-21',
  body: '发布范围\n决定：上线策略｜先开放北区\n待办：核对名单｜杜然｜2026-12-07',
};
const second = {
  id: 'v2',
  title: '签批记录',
  date: '2026-12-04',
  body: '确认事项\n决定：上线策略｜先开放东区沙盒\n待办：核对名单｜林华｜2026-12-08',
};

it('orders decisions by source date, exposes original line anchors and uses the current action assignment', () => {
  const { decisions, actions } = reviewSources([second, first]);
  expect(decisions).toMatchObject([
    {
      topic: '上线策略',
      current: { anchor: 'v2:2', value: '先开放东区沙盒' },
      superseded: [{ anchor: 'v1:2', value: '先开放北区' }],
    },
  ]);
  expect(actions).toMatchObject([
    { topic: '核对名单', anchor: 'v2:3', owner: '林华', deadline: '2026-12-08' },
  ]);
});

it('requires renewed confirmation for a later decision and archives current corrections with cited versions', () => {
  const draft: Handoff = {
    version: 1,
    title: '试点移交',
    recipient: '本地演示组',
    sources: [first, second],
    confirmed: { 上线策略: { anchor: 'v1:2', value: '先开放北区' } },
    actionEdits: { 'v2:3': { owner: '宋冉', deadline: '2026-12-09' } },
  };
  expect(handoffArchive(draft)).toBeNull();
  draft.confirmed.上线策略 = { anchor: 'v2:2', value: '先开放东区沙盒，周五复盘' };
  const archive = handoffArchive(draft);
  expect(archive).toContain('上线策略：先开放东区沙盒，周五复盘');
  expect(archive).toContain('已被替代：先开放北区［初审记录 · 2026-11-21 · 第 2 行］');
  expect(archive).toContain('核对名单｜负责人：宋冉｜期限：2026-12-09');
  expect(archive).toContain('［签批记录 · 2026-12-04 · 第 3 行］');
});

it('archives manually marked extracts from unformatted versions without rewriting the original text', () => {
  const sources = [
    { ...first, body: '发布复盘\n会议讨论后倾向周五全部开放。' },
    { ...second, body: '二次审批\n值班组确认首周仅开放北区。\n杨晨周一复核班组列表。' },
  ];
  const draft: Handoff = {
    version: 1,
    title: '发布复盘',
    recipient: '运营组',
    sources,
    marked: {
      'v1:2': { kind: 'decision', topic: '上线策略' },
      'v2:2': { kind: 'decision', topic: '上线策略' },
      'v2:3': { kind: 'action', topic: '复核班组列表', owner: '杨晨', deadline: '2026-12-07' },
    },
    confirmed: { 上线策略: { anchor: 'v2:2', value: '首周仅向北区开放' } },
    actionEdits: {},
  };
  const archive = handoffArchive(draft) ?? '';
  expect(archive).toContain(
    '已被替代：会议讨论后倾向周五全部开放。［初审记录 · 2026-11-21 · 第 2 行］',
  );
  expect(archive).toContain('来源：［签批记录 · 2026-12-04 · 第 2 行］ 值班组确认首周仅开放北区。');
  expect(archive).toContain('复核班组列表｜负责人：杨晨｜期限：2026-12-07');
  expect(archive).toContain('第 3 行］ 杨晨周一复核班组列表。');
});

it('reopens drafts with obsolete edits even when the historical total exceeds the current action limit', () => {
  const body = Array.from({ length: 51 }, (_, index) => `待办：核对项目 ${index + 1}｜值班组`).join(
    '\n',
  );
  const actionEdits = Object.fromEntries(
    [first, second].flatMap((source) =>
      Array.from({ length: 51 }, (_, index) => [
        `${source.id}:${index + 1}`,
        { owner: source.title, deadline: '' },
      ]),
    ),
  );
  const draft: Handoff = {
    version: 1,
    title: '',
    recipient: '',
    sources: [
      { ...first, body },
      { ...second, body },
    ],
    confirmed: {},
    actionEdits,
  };
  const recovered = decodeHandoff(draft);
  expect(Object.keys(recovered.actionEdits)).toHaveLength(51);
  expect(recovered.actionEdits['v2:1']).toEqual({ owner: '签批记录', deadline: '' });
  expect(recovered.actionEdits['v1:1']).toBeUndefined();
});
