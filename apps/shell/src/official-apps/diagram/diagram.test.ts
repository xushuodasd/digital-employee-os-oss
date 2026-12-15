import { describe, expect, it } from 'vitest';
import { decodeDiagram, parseDescription } from './diagram';

describe('流程描述解析', () => {
  it('builds chained links, merges repeated names, and reports duplicate connections', () => {
    const result = parseDescription(
      [
        '登录页 -> 工作台 -> 报表',
        '工作台 -> 登录页',
        '登录页 -> 工作台',
        '# 注释',
        '单独节点',
      ].join('\n'),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.nodes.map((node) => node.label)).toEqual(
      expect.arrayContaining(['登录页', '工作台', '报表', '单独节点']),
    );
    expect(result.nodes).toHaveLength(4);
    expect(result.links).toHaveLength(3);
    expect(result.warnings).toEqual(['已合并 1 条重复连线。']);

    const ids = new Map(result.nodes.map((node) => [node.label, node.id]));
    expect(result.links).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ from: ids.get('登录页'), to: ids.get('工作台') }),
        expect.objectContaining({ from: ids.get('工作台'), to: ids.get('报表') }),
        expect.objectContaining({ from: ids.get('工作台'), to: ids.get('登录页') }),
      ]),
    );
  });

  it('reports every malformed line with its line number and changes nothing', () => {
    expect(parseDescription('访客 ->\n服务 -> 服务')).toEqual({
      ok: false,
      errors: ['第 1 行：连线两端都需要节点名称。', '第 2 行：连线不能指向同一个节点。'],
    });
    expect(parseDescription('   ')).toEqual({ ok: false, errors: ['请输入流程描述。'] });
  });
});

describe('架构图持久化', () => {
  const nodes = [
    { id: 'a', label: '甲', x: 48, y: 48 },
    { id: 'b', label: '乙', x: 248, y: 48 },
  ];

  it('rejects links to missing nodes, self links and duplicate directions', () => {
    expect(() =>
      decodeDiagram({
        version: 1,
        title: '图',
        source: '',
        nodes,
        links: [{ id: 'l', from: 'a', to: 'missing' }],
      }),
    ).toThrow('架构图数据不完整或格式不受支持。');

    expect(() =>
      decodeDiagram({
        version: 1,
        title: '图',
        source: '',
        nodes,
        links: [{ id: 'l', from: 'a', to: 'a' }],
      }),
    ).toThrow('架构图数据不完整或格式不受支持。');

    expect(() =>
      decodeDiagram({
        version: 1,
        title: '图',
        source: '',
        nodes,
        links: [
          { id: 'l1', from: 'a', to: 'b' },
          { id: 'l2', from: 'a', to: 'b' },
        ],
      }),
    ).toThrow('架构图数据不完整或格式不受支持。');
  });

  it('normalizes labels while keeping the user source and stable geometry', () => {
    expect(
      decodeDiagram({
        version: 1,
        title: ' 登录流程 ',
        source: ' 访客 -> 登录页 ',
        nodes: [
          { id: 'a', label: ' 访客 ', x: 48, y: 48 },
          { id: 'b', label: '登录页', x: 248, y: 48 },
        ],
        links: [{ id: 'l', from: 'a', to: 'b' }],
      }),
    ).toEqual({
      version: 1,
      title: '登录流程',
      source: ' 访客 -> 登录页 ',
      nodes: [
        { id: 'a', label: '访客', x: 48, y: 48 },
        { id: 'b', label: '登录页', x: 248, y: 48 },
      ],
      links: [{ id: 'l', from: 'a', to: 'b' }],
    });
  });
});
