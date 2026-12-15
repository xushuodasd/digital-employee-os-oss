import { describe, expect, it } from 'vitest';
import {
  BOARD_HEIGHT,
  BOARD_WIDTH,
  NOTE_COLORS,
  NODE_COLORS,
  STROKE_COLORS,
  boardToSvg,
  compareBoards,
  decodeBoard,
  decodePreferences,
  prepareBoardForSave,
  wrapLabel,
  type Board,
  type NoteElement,
} from './board';

function noteAt(board: Board, index: number): NoteElement {
  const element = board.elements[index];
  if (!element || element.kind !== 'note') {
    throw new Error(`expected a note element at index ${index}`);
  }
  return element;
}

function validBoard(): Board {
  return {
    version: 1,
    title: '评审白板',
    elements: [
      {
        id: 'note-1',
        kind: 'note',
        x: 100,
        y: 120,
        w: 210,
        h: 130,
        text: '先确认范围',
        color: NOTE_COLORS[0]!,
      },
      {
        id: 'node-1',
        kind: 'node',
        x: 460,
        y: 160,
        w: 190,
        h: 88,
        label: '交付评审',
        color: NODE_COLORS[0]!,
      },
      {
        id: 'stroke-1',
        kind: 'stroke',
        color: STROKE_COLORS[0]!,
        width: 4,
        points: [
          { x: 80, y: 300 },
          { x: 140, y: 340 },
          { x: 200, y: 318 },
        ],
      },
    ],
    connections: [{ id: 'connection-1', from: 'note-1', to: 'node-1' }],
  };
}

describe('共享白板数据', () => {
  it('treats the initial empty object as an empty versioned board and round-trips valid data', () => {
    expect(decodeBoard({})).toEqual({
      version: 1,
      title: '共享白板',
      elements: [],
      connections: [],
    });

    const board = validBoard();
    expect(decodeBoard(board as unknown as Record<string, unknown>)).toEqual(board);
  });

  it('rejects unsupported versions, duplicate ids, invalid colors, control characters and broken connections', () => {
    const board = validBoard();
    const raw = board as unknown as Record<string, unknown>;

    expect(() => decodeBoard({ ...raw, version: 99 })).toThrow(/版本不受支持/);
    expect(() =>
      decodeBoard({
        ...raw,
        elements: [board.elements[0], { ...board.elements[1], id: 'note-1' }],
        connections: [],
      }),
    ).toThrow(/标识重复/);
    expect(() =>
      decodeBoard({
        ...raw,
        elements: [{ ...board.elements[0], color: '#000000' }],
        connections: [],
      }),
    ).toThrow(/颜色无效/);
    expect(() =>
      decodeBoard({
        ...raw,
        elements: [{ ...board.elements[0], text: '控制\u0001字符' }],
        connections: [],
      }),
    ).toThrow(/控制字符/);
    expect(() =>
      decodeBoard({
        ...raw,
        connections: [{ id: 'connection-1', from: 'note-1', to: 'missing' }],
      }),
    ).toThrow(/不存在的内容/);
    expect(() =>
      decodeBoard({
        ...raw,
        connections: [{ id: 'connection-1', from: 'note-1', to: 'note-1' }],
      }),
    ).toThrow(/不能连接自身/);
  });

  it('enforces the 256 KiB save limit with the same decoder used for stored payloads', () => {
    const elements = Array.from({ length: 300 }, (_, index) => ({
      id: `note-${index}`,
      kind: 'note' as const,
      x: (index % 10) * 150,
      y: Math.floor(index / 10) * 32,
      w: 140,
      h: 32,
      text: '白'.repeat(400),
      color: NOTE_COLORS[0]!,
    }));
    const board: Board = { version: 1, title: '超大白板', elements, connections: [] };
    expect(() => prepareBoardForSave(board)).toThrow(/256 KiB/);
  });

  it('exports a clean SVG with escaped native labels and no external assets', () => {
    const source = validBoard();
    const sourceNote = noteAt(source, 0);
    const board: Board = {
      ...source,
      title: '评审 <&>',
      elements: [
        {
          ...sourceNote,
          text: '<script>alert("x")</script> & 你好',
        },
        source.elements[1]!,
      ],
    };
    const svg = boardToSvg(board);
    expect(svg).toContain('<svg');
    expect(svg).toContain('role="img"');
    expect(svg).toContain('<title>评审 &lt;&amp;&gt;</title>');
    expect(svg).toContain('&lt;script&gt;');
    expect(svg).toContain('&quot;x&quot;');
    expect(svg).toContain('&amp;');
    expect(svg).toContain('<text');
    expect(svg).toContain('marker-end="url(#wb-export-arrow)"');
    expect(svg).not.toContain('<script>');
    expect(svg).not.toMatch(/<(?:foreignObject|image|iframe|script)\b/i);
    expect(svg).not.toContain('xlink:href');
    expect(svg).not.toContain('href=');
    expect(svg).not.toContain('http://localhost');
  });

  it('reports readable version differences without mutating either board', () => {
    const local = validBoard();
    local.title = '本地标题';
    local.elements[0] = { ...noteAt(local, 0), text: '本地便签' };
    local.elements.push({
      id: 'local-only',
      kind: 'node',
      x: 900,
      y: 300,
      w: 190,
      h: 88,
      label: '本地节点',
      color: NODE_COLORS[1]!,
    });

    const remote = validBoard();
    remote.elements[0] = { ...noteAt(remote, 0), text: '共享便签' };
    remote.elements.push({
      id: 'remote-only',
      kind: 'note',
      x: 1000,
      y: 500,
      w: 210,
      h: 130,
      text: '共享新增',
      color: NOTE_COLORS[2]!,
    });

    const differences = compareBoards(local, remote).map((difference) => difference.text);
    expect(differences.join('\n')).toContain('共享版本新增「共享新增」');
    expect(differences.join('\n')).toContain('你的版本包含「本地节点」');
    expect(differences.join('\n')).toContain('「共享便签」→「本地便签」');
    expect(differences.join('\n')).toContain('标题：共享版本「评审白板」→ 你的版本「本地标题」');
    expect(local.elements[0]!.kind).toBe('note');
    expect(remote.elements[0]!.kind).toBe('note');
  });

  it('wraps and truncates labels and validates preference versions', () => {
    expect(wrapLabel('abcdefghij', 4, 5)).toEqual(['abcd', 'efgh', 'ij']);
    expect(wrapLabel('abcdefghijkl', 5, 2)).toEqual(['abcde', 'fghi…']);
    expect(decodePreferences({})).toEqual({ version: 1, lastRoomId: '' });
    expect(decodePreferences({ version: 1, lastRoomId: 'room-a' })).toEqual({
      version: 1,
      lastRoomId: 'room-a',
    });
    expect(() => decodePreferences({ version: 2, lastRoomId: '' })).toThrow(/版本不受支持/);
    expect(BOARD_WIDTH).toBe(1600);
    expect(BOARD_HEIGHT).toBe(1000);
  });
});
