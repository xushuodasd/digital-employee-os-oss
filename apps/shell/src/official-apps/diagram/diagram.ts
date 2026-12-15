import { newId } from '../../shell/id';

export const MAX_NODES = 40;
export const MAX_LINKS = 60;
export const MAX_TITLE = 80;
export const MAX_LABEL = 60;
export const MAX_SOURCE = 8000;
export const MAX_COORD = 10_000;

export const NODE_WIDTH = 160;
export const NODE_HEIGHT = 64;
export const GRID = 8;
export const ARROW_STEP = 16;

export type DiagramNode = {
  id: string;
  label: string;
  x: number;
  y: number;
};

export type DiagramLink = {
  id: string;
  from: string;
  to: string;
};

export type Diagram = {
  version: 1;
  title: string;
  source: string;
  nodes: DiagramNode[];
  links: DiagramLink[];
};

export type ParseResult =
  | { ok: true; nodes: DiagramNode[]; links: DiagramLink[]; warnings: string[] }
  | { ok: false; errors: string[] };

export function emptyDiagram(): Diagram {
  return { version: 1, title: '未命名架构图', source: '', nodes: [], links: [] };
}

export function canvasSize(nodes: DiagramNode[]) {
  let width = 520;
  let height = 460;
  for (const node of nodes) {
    width = Math.max(width, node.x + NODE_WIDTH + 48);
    height = Math.max(height, node.y + NODE_HEIGHT + 48);
  }
  return { width, height };
}

function snap(value: number) {
  const bounded = Math.min(MAX_COORD, Math.max(0, value));
  return Math.round(bounded / GRID) * GRID;
}

export function moveNodeTo(diagram: Diagram, id: string, x: number, y: number): Diagram {
  if (!diagram.nodes.some((node) => node.id === id)) return diagram;
  const nextX = snap(x);
  const nextY = snap(y);
  return {
    ...diagram,
    nodes: diagram.nodes.map((node) => (node.id === id ? { ...node, x: nextX, y: nextY } : node)),
  };
}

export function moveNodeBy(diagram: Diagram, id: string, dx: number, dy: number): Diagram {
  const node = diagram.nodes.find((entry) => entry.id === id);
  if (!node) return diagram;
  return moveNodeTo(diagram, id, node.x + dx, node.y + dy);
}

export function addNodeTo(
  diagram: Diagram,
  label: string,
): { diagram: Diagram; node: DiagramNode | null; error: string | null } {
  const trimmed = label.trim();
  if (!trimmed) return { diagram, node: null, error: '请输入节点名称。' };
  if (trimmed.length > MAX_LABEL) {
    return { diagram, node: null, error: `节点名称不能超过 ${MAX_LABEL} 个字符。` };
  }
  if (diagram.nodes.length >= MAX_NODES) {
    return { diagram, node: null, error: `一张图最多支持 ${MAX_NODES} 个节点。` };
  }
  const bottom = diagram.nodes.reduce(
    (maximum, node) => Math.max(maximum, node.y + NODE_HEIGHT),
    0,
  );
  const node: DiagramNode = {
    id: newId(),
    label: trimmed,
    x: 48,
    y: snap(bottom ? bottom + 40 : 48),
  };
  return {
    diagram: { ...diagram, nodes: [...diagram.nodes, node] },
    node,
    error: null,
  };
}

export function removeNodeFrom(diagram: Diagram, id: string): Diagram {
  return {
    ...diagram,
    nodes: diagram.nodes.filter((node) => node.id !== id),
    links: diagram.links.filter((link) => link.from !== id && link.to !== id),
  };
}

export function validateLink(
  nodes: DiagramNode[],
  links: DiagramLink[],
  from: string,
  to: string,
): string | null {
  if (!from || !to) return '请选择连线的起点和终点。';
  if (!nodes.some((node) => node.id === from) || !nodes.some((node) => node.id === to)) {
    return '所选节点已不存在，请重新选择。';
  }
  if (from === to) return '连线不能从同一个节点出发和到达。';
  if (links.some((link) => link.from === from && link.to === to)) {
    return '这两个节点之间已有同方向的连线。';
  }
  if (links.length >= MAX_LINKS) return `一张图最多支持 ${MAX_LINKS} 条连线。`;
  return null;
}

export function addLinkTo(
  diagram: Diagram,
  from: string,
  to: string,
): { diagram: Diagram; error: string | null } {
  const error = validateLink(diagram.nodes, diagram.links, from, to);
  if (error) return { diagram, error };
  return {
    diagram: {
      ...diagram,
      links: [...diagram.links, { id: newId(), from, to }],
    },
    error: null,
  };
}

const arrow = /\s*(?:-+>|→|=>)\s*/u;

/**
 * Reads a small, documented text format. Each non-comment line either declares
 * a node or joins two or more node names with an arrow. Repeating a name refers
 * to the same node, and repeating a directed pair is reported, not duplicated.
 */
export function parseDescription(source: string): ParseResult {
  if (!source.trim()) return { ok: false, errors: ['请输入流程描述。'] };

  const errors: string[] = [];
  const names: string[] = [];
  const pairs: Array<{ from: string; to: string }> = [];

  for (const [index, raw] of source.split(/\r\n|\n|\r/).entries()) {
    let line = raw.trim();
    if (!line || line.startsWith('#') || line.startsWith('//')) continue;
    line = line.replace(/^[-*•]\s+/u, '').trim();
    if (!line) continue;

    const parts = line.split(arrow).map((part) => part.trim());
    if (parts.some((part) => !part)) {
      errors.push(`第 ${index + 1} 行：连线两端都需要节点名称。`);
      continue;
    }
    if (parts.some((part) => part.length > MAX_LABEL)) {
      errors.push(`第 ${index + 1} 行：节点名称不能超过 ${MAX_LABEL} 个字符。`);
      continue;
    }

    for (const part of parts) {
      if (!names.includes(part)) names.push(part);
    }
    for (let position = 0; position < parts.length - 1; position += 1) {
      const from = parts[position];
      const to = parts[position + 1];
      if (!from || !to) continue;
      if (from === to) {
        errors.push(`第 ${index + 1} 行：连线不能指向同一个节点。`);
        continue;
      }
      pairs.push({ from, to });
    }
  }

  if (errors.length) return { ok: false, errors };
  if (!names.length) {
    return {
      ok: false,
      errors: ['没有识别到节点。请每行写一条连线，例如「登录页 -> 工作台」。'],
    };
  }
  if (names.length > MAX_NODES) {
    return {
      ok: false,
      errors: [`描述包含 ${names.length} 个节点，一张图最多支持 ${MAX_NODES} 个。`],
    };
  }

  const ids = new Map(names.map((name) => [name, newId()]));
  const links: DiagramLink[] = [];
  const seen = new Set<string>();
  let duplicates = 0;

  for (const pair of pairs) {
    const from = ids.get(pair.from);
    const to = ids.get(pair.to);
    if (!from || !to) continue;
    const key = `${from}\u0000${to}`;
    if (seen.has(key)) {
      duplicates += 1;
      continue;
    }
    seen.add(key);
    links.push({ id: newId(), from, to });
  }

  if (links.length > MAX_LINKS) {
    return {
      ok: false,
      errors: [`描述包含 ${links.length} 条不重复连线，一张图最多支持 ${MAX_LINKS} 条。`],
    };
  }

  return {
    ok: true,
    nodes: layoutNodes(names, ids, links),
    links,
    warnings: duplicates ? [`已合并 ${duplicates} 条重复连线。`] : [],
  };
}

/** Assigns a stable top-to-bottom layer and a left-to-right position inside it. */
function layoutNodes(
  names: string[],
  ids: Map<string, string>,
  links: DiagramLink[],
): DiagramNode[] {
  const identity = names
    .map((name) => ids.get(name))
    .filter((id): id is string => id !== undefined);
  const labels = new Map(names.map((name) => [ids.get(name) ?? '', name]));
  const outgoing = new Map<string, string[]>();
  const incoming = new Map<string, string[]>();
  for (const id of identity) {
    outgoing.set(id, []);
    incoming.set(id, []);
  }
  for (const link of links) {
    outgoing.get(link.from)?.push(link.to);
    incoming.get(link.to)?.push(link.from);
  }

  const depth = new Map<string, number>();
  const remaining = new Map(identity.map((id) => [id, incoming.get(id)?.length ?? 0]));
  const ready = identity.filter((id) => remaining.get(id) === 0);
  const placed = new Set<string>();

  while (placed.size < identity.length) {
    let id = ready.shift();
    if (id === undefined) {
      const candidate = identity.find((entry) => !placed.has(entry));
      if (!candidate) break;
      const parents = (incoming.get(candidate) ?? []).filter((parent) => placed.has(parent));
      depth.set(
        candidate,
        parents.length ? Math.max(...parents.map((parent) => (depth.get(parent) ?? 0) + 1)) : 0,
      );
      id = candidate;
    }
    if (placed.has(id)) continue;
    placed.add(id);
    if (!depth.has(id)) depth.set(id, 0);

    const currentDepth = depth.get(id) ?? 0;
    for (const child of outgoing.get(id) ?? []) {
      depth.set(child, Math.max(depth.get(child) ?? 0, currentDepth + 1));
      const left = (remaining.get(child) ?? 1) - 1;
      remaining.set(child, left);
      if (left === 0) ready.push(child);
    }
  }

  const columns = new Map<number, string[]>();
  for (const id of identity) {
    const column = depth.get(id) ?? 0;
    const bucket = columns.get(column);
    if (bucket) bucket.push(id);
    else columns.set(column, [id]);
  }

  const nodes: DiagramNode[] = [];
  for (const [depthValue, rowIds] of [...columns.entries()].sort(
    (left, right) => left[0] - right[0],
  )) {
    rowIds.forEach((id, column) => {
      nodes.push({
        id,
        label: labels.get(id) ?? '',
        x: 48 + column * 200,
        y: 48 + depthValue * 104,
      });
    });
  }
  return nodes;
}

export function reviewDiagram(diagram: Diagram): string[] {
  const errors: string[] = [];
  const title = diagram.title.trim();
  if (!title) errors.push('请填写图稿标题。');
  else if (title.length > MAX_TITLE) {
    errors.push(`图稿标题不能超过 ${MAX_TITLE} 个字符。`);
  }
  if (diagram.source.length > MAX_SOURCE) {
    errors.push(`流程描述不能超过 ${MAX_SOURCE} 个字符。`);
  }
  if (diagram.nodes.length > MAX_NODES) {
    errors.push(`一张图最多支持 ${MAX_NODES} 个节点。`);
  }
  if (diagram.links.length > MAX_LINKS) {
    errors.push(`一张图最多支持 ${MAX_LINKS} 条连线。`);
  }
  if (!diagram.nodes.length) {
    errors.push('画布上还没有节点，请先添加节点或从描述生成。');
  }

  const ids = new Set<string>();
  for (const node of diagram.nodes) {
    if (!node.id || ids.has(node.id)) errors.push('节点标识重复，请重新添加该节点。');
    ids.add(node.id);
    if (!node.label.trim()) errors.push('存在尚未命名的节点，请补充节点名称。');
    else if (node.label.trim().length > MAX_LABEL) {
      errors.push(`节点名称不能超过 ${MAX_LABEL} 个字符。`);
    }
    if (
      !Number.isSafeInteger(node.x) ||
      !Number.isSafeInteger(node.y) ||
      node.x < 0 ||
      node.y < 0 ||
      node.x > MAX_COORD ||
      node.y > MAX_COORD
    ) {
      errors.push('存在超出画布范围的节点位置。');
    }
  }

  const pairs = new Set<string>();
  for (const link of diagram.links) {
    if (!ids.has(link.from) || !ids.has(link.to)) {
      errors.push('存在指向已删除节点的连线。');
      continue;
    }
    if (link.from === link.to) {
      errors.push('连线不能从同一个节点出发和到达。');
      continue;
    }
    const key = `${link.from}\u0000${link.to}`;
    if (pairs.has(key)) errors.push('存在重复连线。');
    pairs.add(key);
  }

  return [...new Set(errors)];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function isBoundedInteger(value: unknown, minimum: number, maximum: number): value is number {
  return (
    typeof value === 'number' && Number.isSafeInteger(value) && value >= minimum && value <= maximum
  );
}

function unsupported(): never {
  throw new Error('架构图数据不完整或格式不受支持。');
}

/**
 * Bounded schema decoder shared by loading, saving and the server response.
 * The editor converts its complete payload through this function before it is
 * sent, so persisted data never contains an unreachable link or broken node.
 */
export function decodeDiagram(data: Record<string, unknown>): Diagram {
  if (!Object.keys(data).length) return emptyDiagram();

  const { version, title, source, nodes, links } = data;
  if (
    version !== 1 ||
    typeof title !== 'string' ||
    !title.trim() ||
    title.length > MAX_TITLE ||
    typeof source !== 'string' ||
    source.length > MAX_SOURCE ||
    !Array.isArray(nodes) ||
    nodes.length > MAX_NODES ||
    !Array.isArray(links) ||
    links.length > MAX_LINKS
  ) {
    unsupported();
  }

  const nodeIds = new Set<string>();
  const parsedNodes: DiagramNode[] = [];
  for (const value of nodes) {
    if (!isRecord(value)) unsupported();
    const { id, label, x, y } = value;
    if (typeof id !== 'string' || !id || id.length > 64 || nodeIds.has(id)) unsupported();
    if (typeof label !== 'string' || !label.trim() || label.length > MAX_LABEL) unsupported();
    if (!isBoundedInteger(x, 0, MAX_COORD) || !isBoundedInteger(y, 0, MAX_COORD)) {
      unsupported();
    }
    nodeIds.add(id);
    parsedNodes.push({ id, label: label.trim(), x, y });
  }

  const linkIds = new Set<string>();
  const pairs = new Set<string>();
  const parsedLinks: DiagramLink[] = [];
  for (const value of links) {
    if (!isRecord(value)) unsupported();
    const { id, from, to } = value;
    if (typeof id !== 'string' || !id || id.length > 64 || linkIds.has(id)) unsupported();
    if (
      typeof from !== 'string' ||
      !nodeIds.has(from) ||
      typeof to !== 'string' ||
      !nodeIds.has(to) ||
      from === to
    ) {
      unsupported();
    }
    const pair = `${from}\u0000${to}`;
    if (pairs.has(pair)) unsupported();
    linkIds.add(id);
    pairs.add(pair);
    parsedLinks.push({ id, from, to });
  }

  return {
    version: 1,
    title: title.trim(),
    source,
    nodes: parsedNodes,
    links: parsedLinks,
  };
}

export function nodeTextLines(label: string): string[] {
  const characters = Array.from(label.trim());
  const perLine = 11;
  const lines: string[] = [];
  for (let start = 0; start < characters.length && lines.length < 3; start += perLine) {
    lines.push(characters.slice(start, start + perLine).join(''));
  }
  if (characters.length > perLine * 3) {
    lines[2] =
      Array.from(lines[2] ?? '')
        .slice(0, perLine - 1)
        .join('') + '…';
  }
  return lines.length ? lines : [' '];
}

function decimal(value: number) {
  return Math.round(value * 10) / 10;
}

function boundaryPoint(node: DiagramNode, towardX: number, towardY: number) {
  const centerX = node.x + NODE_WIDTH / 2;
  const centerY = node.y + NODE_HEIGHT / 2;
  const dx = towardX - centerX;
  const dy = towardY - centerY;
  if (!dx && !dy) return { x: centerX, y: centerY };
  const scale = Math.min(
    dx === 0 ? Infinity : (NODE_WIDTH / 2 + 3) / Math.abs(dx),
    dy === 0 ? Infinity : (NODE_HEIGHT / 2 + 3) / Math.abs(dy),
  );
  return { x: centerX + dx * scale, y: centerY + dy * scale };
}

export function linkPath(from: DiagramNode, to: DiagramNode) {
  const fromX = from.x + NODE_WIDTH / 2;
  const fromY = from.y + NODE_HEIGHT / 2;
  const toX = to.x + NODE_WIDTH / 2;
  const toY = to.y + NODE_HEIGHT / 2;
  const start = boundaryPoint(from, toX, toY);
  const end = boundaryPoint(to, fromX, fromY);
  const middle = (start.y + end.y) / 2;
  return `M ${decimal(start.x)} ${decimal(start.y)} C ${decimal(start.x)} ${decimal(middle)}, ${decimal(end.x)} ${decimal(middle)}, ${decimal(end.x)} ${decimal(end.y)}`;
}
