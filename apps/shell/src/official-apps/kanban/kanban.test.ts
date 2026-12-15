import { describe, expect, it } from 'vitest';
import {
  analyzeBoard,
  boardExportJson,
  decodeKanban,
  moveCard,
  type KanbanBoard,
  type KanbanCard,
} from './kanban';

function card(
  overrides: Partial<KanbanCard> & Pick<KanbanCard, 'id' | 'title' | 'status'>,
): KanbanCard {
  return {
    description: '',
    assignee: '',
    startDate: '',
    dueDate: '',
    dependsOn: [],
    ...overrides,
  };
}

describe('项目任务看板分析与导出', () => {
  it('标注等待前置、延期和缺失依赖，并区分已完成任务', () => {
    const board: KanbanBoard = {
      version: 1,
      title: '发布计划',
      cards: [
        card({ id: 'a', title: '需求确认', status: 'done', dueDate: '2026-12-01' }),
        card({
          id: 'b',
          title: '开发实现',
          status: 'doing',
          dueDate: '2026-12-09',
          dependsOn: ['a'],
        }),
        card({
          id: 'c',
          title: '验收',
          status: 'todo',
          dueDate: '2026-12-11',
          dependsOn: ['b', 'gone'],
        }),
      ],
    };

    const analysis = analyzeBoard(board, '2026-12-10');
    expect(analysis.cards.get('b')).toMatchObject({ blocked: false, overdueDays: 1 });
    expect(analysis.cards.get('c')).toMatchObject({
      blocked: true,
      overdueDays: 0,
      missing: ['gone'],
    });
    expect(analysis.cards.get('c')?.waiting).toEqual([
      { id: 'b', title: '开发实现', status: 'doing' },
    ]);
    expect(analysis).toMatchObject({
      blockedCount: 1,
      overdueCount: 1,
      cycleCount: 0,
      missingCount: 1,
    });

    const exported = JSON.parse(boardExportJson(board, '2026-12-10'));
    expect(exported).toMatchObject({
      format: 'qiyao-kanban',
      version: 1,
      project: { title: '发布计划' },
      summary: {
        total: 3,
        blocked: 1,
        overdue: 1,
        dependencyCycles: 0,
        missingDependencies: 1,
      },
    });
    expect(exported.cards[2]).toMatchObject({
      title: '验收',
      status: 'todo',
      blocked: true,
      missingDependencies: ['gone'],
      waitingOn: [{ id: 'b', title: '开发实现', status: 'doing' }],
    });
  });

  it('找出依赖环，拒绝把受阻任务移到已完成', () => {
    const board: KanbanBoard = {
      version: 1,
      title: '发布计划',
      cards: [
        card({ id: 'a', title: '需求确认', status: 'doing', dependsOn: ['b'] }),
        card({ id: 'b', title: '开发实现', status: 'doing', dependsOn: ['a'] }),
      ],
    };

    const analysis = analyzeBoard(board, '2026-12-10');
    expect(analysis.cycleCount).toBe(2);
    expect(analysis.cards.get('a')?.cycle?.titles).toEqual(['需求确认', '开发实现', '需求确认']);
    expect(analysis.cards.get('b')?.cycle?.titles).toEqual(['开发实现', '需求确认', '开发实现']);

    const result = moveCard(board, 'a', 'done', '2026-12-10');
    expect(result.error).toContain('依赖环');
    expect(result.board.cards[0]?.status).toBe('doing');
  });

  it('按边界解码看板，保留缺失引用并拒绝不支持的数据', () => {
    const decoded = decodeKanban({
      version: 1,
      title: '计划',
      cards: [
        {
          id: 'a',
          title: '任务',
          description: '',
          assignee: '',
          startDate: '',
          dueDate: '',
          status: 'todo',
          dependsOn: ['gone'],
        },
      ],
    });
    expect(decoded.cards[0]).toMatchObject({ dependsOn: ['gone'] });

    expect(() => decodeKanban({ version: 2, title: '计划', cards: [] })).toThrow('无法读取');
    expect(() =>
      decodeKanban({
        version: 1,
        title: '计划',
        cards: [
          {
            id: 'a',
            title: '任务',
            description: '',
            assignee: '',
            startDate: '',
            dueDate: '',
            status: 'todo',
            dependsOn: [],
          },
          {
            id: 'a',
            title: '重复',
            description: '',
            assignee: '',
            startDate: '',
            dueDate: '',
            status: 'todo',
            dependsOn: [],
          },
        ],
      }),
    ).toThrow('无法读取');
    expect(() =>
      decodeKanban({
        version: 1,
        title: '计划',
        cards: [
          {
            id: 'a',
            title: '任务',
            description: '',
            assignee: '',
            startDate: '',
            dueDate: '2026-02-30',
            status: 'todo',
            dependsOn: [],
          },
        ],
      }),
    ).toThrow('无法读取');
  });
});
