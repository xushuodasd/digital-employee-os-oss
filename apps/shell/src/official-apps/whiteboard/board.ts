import { newId } from '../../shell/id';

export const BOARD_VERSION = 1 as const;
export const BOARD_WIDTH = 1600;
export const BOARD_HEIGHT = 1000;
export const MAX_BOARD_TITLE = 80;
export const MAX_ELEMENT_TEXT = 400;
export const MAX_ELEMENTS = 300;
export const MAX_CONNECTIONS = 400;
export const MAX_STROKE_POINTS = 800;
export const MAX_TOTAL_POINTS = 12_000;
export const MAX_BOARD_BYTES = 256 * 1024;
export const HISTORY_LIMIT = 40;

export const NOTE_SWATCHES = [
  { value: '#f6d98b', name: '麦黄' },
  { value: '#f2c1a8', name: '陶粉' },
  { value: '#bfdcc8', name: '苔绿' },
  { value: '#bfd0ec', name: '雾蓝' },
  { value: '#ddc6e8', name: '藤紫' },
] as const;

export const NODE_SWATCHES = [
  { value: '#2f6f6a', name: '松绿' },
  { value: '#9a5a2d', name: '赭石' },
  { value: '#44558c', name: '靛蓝' },
  { value: '#7a4f72', name: '梅紫' },
  { value: '#68703f', name: '橄榄' },
] as const;

export const STROKE_SWATCHES = [
  { value: '#29332f', name: '墨黑' },
  { value: '#a9532f', name: '朱砂' },
  { value: '#1f6f63', name: '青绿' },
  { value: '#3d5a99', name: '群青' },
  { value: '#7a5a2c', name: '熟褐' },
] as const;

export const NOTE_COLORS: readonly string[] = NOTE_SWATCHES.map((swatch) => swatch.value);
export const NODE_COLORS: readonly string[] = NODE_SWATCHES.map((swatch) => swatch.value);
export const STROKE_COLORS: readonly string[] = STROKE_SWATCHES.map((swatch) => swatch.value);

/** Every color the built-in palettes can produce, narrowed to literal values. */
export type PaletteColor =
  | (typeof NOTE_SWATCHES)[number]['value']
  | (typeof NODE_SWATCHES)[number]['value']
  | (typeof STROKE_SWATCHES)[number]['value'];

export type Point = { x: number; y: number };

export type NoteElement = {
  id: string;
  kind: 'note';
  x: number;
  y: number;
  w: number;
  h: number;
  text: string;
  color: string;
};

export type NodeElement = {
  id: string;
  kind: 'node';
  x: number;
  y: number;
  w: number;
  h: number;
  label: string;
  color: string;
};

export type StrokeElement = {
  id: string;
  kind: 'stroke';
  color: string;
  width: number;
  points: Point[];
};

export type ConnectableElement = NoteElement | NodeElement;
export type BoardElement = NoteElement | NodeElement | StrokeElement;
export type BoardConnection = { id: string; from: string; to: string };

export type Board = {
  version: typeof BOARD_VERSION;
  title: string;
  elements: BoardElement[];
  connections: BoardConnection[];
};

export type WhiteboardPreferences = {
  version: typeof BOARD_VERSION;
  lastRoomId: string;
};

export type RoomBoardSnapshot = { revision: number; board: Board };

export type BoardDifference = { key: string; text: string };

export type ConnectionGeometry = { x1: number; y1: number; x2: number; y2: number };

const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const CONTROL_CHARACTERS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/;

export function emptyBoard(): Board {
  return { version: BOARD_VERSION, title: '共享白板', elements: [], connections: [] };
}

export function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

export function clampPoint(point: Point): Point {
  return {
    x: Math.round(clamp(point.x, 0, BOARD_WIDTH) * 10) / 10,
    y: Math.round(clamp(point.y, 0, BOARD_HEIGHT) * 10) / 10,
  };
}

export function newBoardElement(
  kind: 'note' | 'node',
  point: Point,
  index: number,
): ConnectableElement {
  if (kind === 'note') {
    const w = 210;
    const h = 130;
    return {
      id: newId(),
      kind,
      x: clamp(point.x - w / 2, 0, BOARD_WIDTH - w),
      y: clamp(point.y - h / 2, 0, BOARD_HEIGHT - h),
      w,
      h,
      text: '新便签',
      color: NOTE_COLORS[index % NOTE_COLORS.length] ?? NOTE_COLORS[0]!,
    };
  }
  const w = 190;
  const h = 88;
  return {
    id: newId(),
    kind,
    x: clamp(point.x - w / 2, 0, BOARD_WIDTH - w),
    y: clamp(point.y - h / 2, 0, BOARD_HEIGHT - h),
    w,
    h,
    label: '新节点',
    color: NODE_COLORS[index % NODE_COLORS.length] ?? NODE_COLORS[0]!,
  };
}

export function newStroke(points: Point[], color: string, width: number): StrokeElement {
  return { id: newId(), kind: 'stroke', color, width, points: points.map(clampPoint) };
}

export function newConnection(from: string, to: string): BoardConnection {
  return { id: newId(), from, to };
}

export function elementLabel(element: BoardElement): string {
  if (element.kind === 'note') {
    const firstLine = element.text.trim().split(/\r?\n/)[0]?.trim();
    return firstLine || '未命名便签';
  }
  if (element.kind === 'node') return element.label.trim() || '未命名节点';
  return `笔画（${element.points.length} 点）`;
}

function asRecord(value: unknown, name: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${name}格式有误。`);
  }
  return value as Record<string, unknown>;
}

function decodeText(value: unknown, max: number, name: string): string {
  if (typeof value !== 'string') throw new Error(`${name}必须是文本。`);
  if (value.length > max) throw new Error(`${name}过长，最多 ${max} 个字符。`);
  if (CONTROL_CHARACTERS.test(value)) throw new Error(`${name}含有无法显示的控制字符。`);
  return value;
}

function decodeId(value: unknown, name: string): string {
  if (typeof value !== 'string' || !ID_PATTERN.test(value)) {
    throw new Error(`${name}标识无效。`);
  }
  return value;
}

function decodeNumber(value: unknown, min: number, max: number, name: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    throw new Error(`${name}超出可保存范围。`);
  }
  return value;
}

function decodeColor(value: unknown, palette: readonly string[], name: string): string {
  if (typeof value !== 'string' || !palette.includes(value)) {
    throw new Error(`${name}颜色无效。`);
  }
  return value;
}

function decodePoint(value: unknown, name: string): Point {
  const point = asRecord(value, name);
  return {
    x: decodeNumber(point.x, 0, BOARD_WIDTH, `${name}横坐标`),
    y: decodeNumber(point.y, 0, BOARD_HEIGHT, `${name}纵坐标`),
  };
}

function decodeElement(value: unknown, index: number): BoardElement {
  const element = asRecord(value, `第 ${index + 1} 个内容`);
  const id = decodeId(element.id, `第 ${index + 1} 个内容`);
  if (element.kind === 'note' || element.kind === 'node') {
    const w = decodeNumber(element.w, 40, 720, `第 ${index + 1} 个内容宽度`);
    const h = decodeNumber(element.h, 32, 720, `第 ${index + 1} 个内容高度`);
    const x = decodeNumber(element.x, 0, BOARD_WIDTH, `第 ${index + 1} 个内容横坐标`);
    const y = decodeNumber(element.y, 0, BOARD_HEIGHT, `第 ${index + 1} 个内容纵坐标`);
    if (x + w > BOARD_WIDTH || y + h > BOARD_HEIGHT) {
      throw new Error(`第 ${index + 1} 个内容超出画布范围。`);
    }
    if (element.kind === 'note') {
      return {
        id,
        kind: 'note',
        x,
        y,
        w,
        h,
        text: decodeText(element.text, MAX_ELEMENT_TEXT, `第 ${index + 1} 个便签文字`),
        color: decodeColor(element.color, NOTE_COLORS, `第 ${index + 1} 个便签`),
      };
    }
    return {
      id,
      kind: 'node',
      x,
      y,
      w,
      h,
      label: decodeText(element.label, MAX_ELEMENT_TEXT, `第 ${index + 1} 个节点名称`),
      color: decodeColor(element.color, NODE_COLORS, `第 ${index + 1} 个节点`),
    };
  }
  if (element.kind === 'stroke') {
    if (!Array.isArray(element.points)) throw new Error(`第 ${index + 1} 个笔画缺少轨迹。`);
    if (element.points.length < 2 || element.points.length > MAX_STROKE_POINTS) {
      throw new Error(`第 ${index + 1} 个笔画须包含 2 至 ${MAX_STROKE_POINTS} 个点。`);
    }
    return {
      id,
      kind: 'stroke',
      width: decodeNumber(element.width, 1, 12, `第 ${index + 1} 个笔画粗细`),
      color: decodeColor(element.color, STROKE_COLORS, `第 ${index + 1} 个笔画`),
      points: element.points.map((point, pointIndex) =>
        decodePoint(point, `第 ${index + 1} 个笔画的第 ${pointIndex + 1} 个点`),
      ),
    };
  }
  throw new Error(`第 ${index + 1} 个内容类型无效。`);
}

export function decodeBoard(input: Record<string, unknown>): Board {
  if (Object.keys(input).length === 0) return emptyBoard();
  if (input.version !== BOARD_VERSION) throw new Error('白板数据版本不受支持，请重新加载。');
  const title = decodeText(input.title, MAX_BOARD_TITLE, '白板标题');
  if (!Array.isArray(input.elements)) throw new Error('白板内容格式有误。');
  if (input.elements.length > MAX_ELEMENTS) {
    throw new Error(`白板内容过多，最多 ${MAX_ELEMENTS} 个。`);
  }
  if (!Array.isArray(input.connections)) throw new Error('白板连线格式有误。');
  if (input.connections.length > MAX_CONNECTIONS) {
    throw new Error(`白板连线过多，最多 ${MAX_CONNECTIONS} 条。`);
  }

  const ids = new Set<string>();
  let totalPoints = 0;
  const elements = input.elements.map((value, index) => {
    const element = decodeElement(value, index);
    if (ids.has(element.id)) throw new Error('白板内容标识重复。');
    ids.add(element.id);
    if (element.kind === 'stroke') totalPoints += element.points.length;
    return element;
  });
  if (totalPoints > MAX_TOTAL_POINTS) {
    throw new Error(`白板笔画轨迹过多，最多 ${MAX_TOTAL_POINTS} 个点。`);
  }

  const connectable = new Set(
    elements.filter((element) => element.kind !== 'stroke').map((element) => element.id),
  );
  const pairs = new Set<string>();
  const connections = input.connections.map((value, index) => {
    const connection = asRecord(value, `第 ${index + 1} 条连线`);
    const id = decodeId(connection.id, `第 ${index + 1} 条连线`);
    if (ids.has(id)) throw new Error('白板内容标识重复。');
    ids.add(id);
    const from = decodeId(connection.from, `第 ${index + 1} 条连线起点`);
    const to = decodeId(connection.to, `第 ${index + 1} 条连线终点`);
    if (from === to) throw new Error(`第 ${index + 1} 条连线不能连接自身。`);
    if (!connectable.has(from) || !connectable.has(to)) {
      throw new Error(`第 ${index + 1} 条连线引用了不存在的内容。`);
    }
    const pair = from < to ? `${from}|${to}` : `${to}|${from}`;
    if (pairs.has(pair)) throw new Error('白板中存在重复连线。');
    pairs.add(pair);
    return { id, from, to };
  });

  return { version: BOARD_VERSION, title, elements, connections };
}

export function decodeRoomBoard(value: unknown): RoomBoardSnapshot {
  const snapshot = asRecord(value, '白板响应');
  if (
    !Number.isSafeInteger(snapshot.revision) ||
    (snapshot.revision as number) < 0 ||
    !snapshot.data ||
    typeof snapshot.data !== 'object' ||
    Array.isArray(snapshot.data)
  ) {
    throw new Error('白板版本或内容格式有误，请重试。');
  }
  return {
    revision: snapshot.revision as number,
    board: decodeBoard(snapshot.data as Record<string, unknown>),
  };
}

export type PreparedBoard = {
  data: Record<string, unknown>;
  board: Board;
  bytes: number;
};

export function prepareBoardForSave(board: Board): PreparedBoard {
  const normalized = decodeBoard(board as unknown as Record<string, unknown>);
  const serialized = JSON.stringify(normalized);
  const bytes = new TextEncoder().encode(serialized).byteLength;
  if (bytes > MAX_BOARD_BYTES) {
    throw new Error(
      `白板数据约 ${Math.ceil(bytes / 1024)} KiB，超过 256 KiB 上限。请删除部分笔画或内容后再保存。`,
    );
  }
  return {
    data: normalized as unknown as Record<string, unknown>,
    board: normalized,
    bytes,
  };
}

export function decodePreferences(input: Record<string, unknown>): WhiteboardPreferences {
  if (Object.keys(input).length === 0) return { version: BOARD_VERSION, lastRoomId: '' };
  if (input.version !== BOARD_VERSION) throw new Error('界面偏好版本不受支持。');
  if (typeof input.lastRoomId !== 'string' || input.lastRoomId.length > 100) {
    throw new Error('界面偏好中的房间标识无效。');
  }
  return { version: BOARD_VERSION, lastRoomId: input.lastRoomId };
}

export function connectionGeometry(
  from: ConnectableElement,
  to: ConnectableElement,
): ConnectionGeometry {
  const fromCenter = { x: from.x + from.w / 2, y: from.y + from.h / 2 };
  const toCenter = { x: to.x + to.w / 2, y: to.y + to.h / 2 };
  return {
    x1: rectangleEdge(fromCenter, from.w / 2, from.h / 2, toCenter).x,
    y1: rectangleEdge(fromCenter, from.w / 2, from.h / 2, toCenter).y,
    x2: rectangleEdge(toCenter, to.w / 2, to.h / 2, fromCenter).x,
    y2: rectangleEdge(toCenter, to.w / 2, to.h / 2, fromCenter).y,
  };
}

function rectangleEdge(center: Point, halfWidth: number, halfHeight: number, toward: Point): Point {
  const dx = toward.x - center.x;
  const dy = toward.y - center.y;
  if (dx === 0 && dy === 0) return center;
  const scale = Math.min(
    halfWidth / Math.max(Math.abs(dx), 1e-6),
    halfHeight / Math.max(Math.abs(dy), 1e-6),
  );
  return { x: center.x + dx * scale, y: center.y + dy * scale };
}

export function wrapLabel(text: string, perLine: number, maxLines: number): string[] {
  const normalized = text.replace(/\r\n?/g, '\n');
  const lines: string[] = [];
  for (const paragraph of normalized.split('\n')) {
    let rest = paragraph;
    while (rest.length > perLine) {
      lines.push(rest.slice(0, perLine));
      rest = rest.slice(perLine);
    }
    lines.push(rest);
    if (lines.length > maxLines) break;
  }
  if (lines.length === 0) return [''];
  if (lines.length <= maxLines) return lines;
  const shown = lines.slice(0, maxLines);
  const lastIndex = shown.length - 1;
  const last = shown[lastIndex] ?? '';
  shown[lastIndex] = last.slice(0, Math.max(0, perLine - 1)) + '…';
  return shown;
}

export function compareBoards(local: Board, remote: Board): BoardDifference[] {
  const differences: BoardDifference[] = [];
  const localTitle = local.title.trim() || '未命名';
  const remoteTitle = remote.title.trim() || '未命名';
  if (localTitle !== remoteTitle) {
    differences.push({
      key: 'title',
      text: `标题：共享版本「${remoteTitle}」→ 你的版本「${localTitle}」`,
    });
  }

  const localElements = new Map(local.elements.map((element) => [element.id, element]));
  const remoteElements = new Map(remote.elements.map((element) => [element.id, element]));

  for (const [id, localElement] of localElements) {
    const remoteElement = remoteElements.get(id);
    if (!remoteElement) {
      differences.push({
        key: `local-only-${id}`,
        text: `你的版本包含「${elementLabel(localElement)}」`,
      });
      continue;
    }
    if (localElement.kind !== remoteElement.kind) {
      differences.push({
        key: `kind-${id}`,
        text: `「${elementLabel(remoteElement)}」在共享版本中类型不同`,
      });
      continue;
    }
    if (localElement.kind === 'stroke' && remoteElement.kind === 'stroke') {
      if (!sameStroke(localElement, remoteElement)) {
        differences.push({ key: `stroke-${id}`, text: '你的笔画轨迹与共享版本不同' });
      }
      continue;
    }
    if (localElement.kind === 'stroke' || remoteElement.kind === 'stroke') continue;
    const localText = localElement.kind === 'note' ? localElement.text : localElement.label;
    const remoteText = remoteElement.kind === 'note' ? remoteElement.text : remoteElement.label;
    if (localText !== remoteText) {
      differences.push({
        key: `text-${id}`,
        text: `「${elementLabel(remoteElement)}」→「${elementLabel(localElement)}」`,
      });
    } else if (localElement.x !== remoteElement.x || localElement.y !== remoteElement.y) {
      differences.push({
        key: `move-${id}`,
        text: `移动了「${elementLabel(localElement)}」`,
      });
    } else if (localElement.w !== remoteElement.w || localElement.h !== remoteElement.h) {
      differences.push({
        key: `size-${id}`,
        text: `调整了「${elementLabel(localElement)}」的大小`,
      });
    } else if (localElement.color !== remoteElement.color) {
      differences.push({
        key: `color-${id}`,
        text: `修改了「${elementLabel(localElement)}」的颜色`,
      });
    }
  }

  for (const [id, remoteElement] of remoteElements) {
    if (!localElements.has(id)) {
      differences.push({
        key: `remote-only-${id}`,
        text: `共享版本新增「${elementLabel(remoteElement)}」`,
      });
    }
  }

  const localLabels = new Map(
    [...localElements.values()]
      .filter((element) => element.kind !== 'stroke')
      .map((element) => [element.id, elementLabel(element)]),
  );
  const remoteLabels = new Map(
    [...remoteElements.values()]
      .filter((element) => element.kind !== 'stroke')
      .map((element) => [element.id, elementLabel(element)]),
  );
  const localPairs = new Set(local.connections.map(connectionPair));
  const remotePairs = new Set(remote.connections.map(connectionPair));
  for (const connection of local.connections) {
    if (!remotePairs.has(connectionPair(connection))) {
      differences.push({
        key: `local-connection-${connection.id}`,
        text: `你的版本新增连线「${localLabels.get(connection.from) ?? '内容'} → ${
          localLabels.get(connection.to) ?? '内容'
        }」`,
      });
    }
  }
  for (const connection of remote.connections) {
    if (!localPairs.has(connectionPair(connection))) {
      differences.push({
        key: `remote-connection-${connection.id}`,
        text: `共享版本新增连线「${remoteLabels.get(connection.from) ?? '内容'} → ${
          remoteLabels.get(connection.to) ?? '内容'
        }」`,
      });
    }
  }

  if (differences.length === 0) {
    return [{ key: 'same', text: '两个版本的内容相同。' }];
  }
  if (differences.length > 20) {
    return [
      ...differences.slice(0, 20),
      {
        key: 'more',
        text: `另有 ${differences.length - 20} 处差异未列出。`,
      },
    ];
  }
  return differences;
}

function connectionPair(connection: BoardConnection) {
  return connection.from < connection.to
    ? `${connection.from}|${connection.to}`
    : `${connection.to}|${connection.from}`;
}

function sameStroke(left: StrokeElement, right: StrokeElement) {
  if (left.color !== right.color || left.width !== right.width) return false;
  if (left.points.length !== right.points.length) return false;
  return left.points.every(
    (point, index) => point.x === right.points[index]?.x && point.y === right.points[index]?.y,
  );
}

function number(value: number) {
  return String(Math.round(value * 100) / 100);
}

function escapeXml(value: string) {
  return value.replace(/[&<>"']/g, (character) => {
    switch (character) {
      case '&':
        return '&amp;';
      case '<':
        return '&lt;';
      case '>':
        return '&gt;';
      case '"':
        return '&quot;';
      default:
        return '&apos;';
    }
  });
}

function svgTextLines(lines: string[], x: number, y: number, lineHeight: number) {
  return lines
    .map(
      (line, index) =>
        `<tspan x="${number(x)}" dy="${index === 0 ? 0 : lineHeight}">${escapeXml(line)}</tspan>`,
    )
    .join('');
}

/**
 * Produce a self-contained SVG. Labels use native SVG text and escaped values.
 * There is no foreignObject, image, stylesheet or external reference.
 */
export function boardToSvg(board: Board): string {
  const fontFamily = "'Microsoft YaHei','PingFang SC',sans-serif";
  const parts: string[] = [];
  parts.push(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${BOARD_WIDTH}" height="${BOARD_HEIGHT}" viewBox="0 0 ${BOARD_WIDTH} ${BOARD_HEIGHT}" role="img" aria-label="${escapeXml(
      board.title.trim() || '共享白板',
    )}">`,
  );
  parts.push(`<title>${escapeXml(board.title.trim() || '共享白板')}</title>`);
  parts.push(
    '<defs><pattern id="wb-export-grid" width="40" height="40" patternUnits="userSpaceOnUse"><path d="M 40 0 L 0 0 0 40" fill="none" stroke="#e5ddcd" stroke-width="1"/></pattern><marker id="wb-export-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="#7a6a55"/></marker></defs>',
  );
  parts.push(`<rect width="${BOARD_WIDTH}" height="${BOARD_HEIGHT}" fill="#fbf7ed"/>`);
  parts.push(`<rect width="${BOARD_WIDTH}" height="${BOARD_HEIGHT}" fill="url(#wb-export-grid)"/>`);

  const connectable = new Map<string, ConnectableElement>();
  for (const element of board.elements) {
    if (element.kind !== 'stroke') connectable.set(element.id, element);
  }
  for (const connection of board.connections) {
    const from = connectable.get(connection.from);
    const to = connectable.get(connection.to);
    if (!from || !to) continue;
    const line = connectionGeometry(from, to);
    parts.push(
      `<line x1="${number(line.x1)}" y1="${number(line.y1)}" x2="${number(line.x2)}" y2="${number(
        line.y2,
      )}" stroke="#7a6a55" stroke-width="2" marker-end="url(#wb-export-arrow)"/>`,
    );
  }

  for (const element of board.elements) {
    if (element.kind === 'stroke') {
      const path = element.points
        .map((point, index) => `${index === 0 ? 'M' : 'L'} ${number(point.x)} ${number(point.y)}`)
        .join(' ');
      parts.push(
        `<path d="${path}" fill="none" stroke="${element.color}" stroke-width="${number(
          element.width,
        )}" stroke-linecap="round" stroke-linejoin="round"/>`,
      );
      continue;
    }
    if (element.kind === 'note') {
      const lines = wrapLabel(
        element.text,
        Math.max(4, Math.floor((element.w - 28) / 15)),
        Math.max(1, Math.floor((element.h - 24) / 20)),
      );
      parts.push(
        `<g><rect x="${number(element.x)}" y="${number(element.y)}" width="${number(
          element.w,
        )}" height="${number(element.h)}" rx="12" fill="${element.color}" stroke="#6b5b3e" stroke-opacity="0.28"/><text x="${number(
          element.x + 14,
        )}" y="${number(element.y + 28)}" font-family="${fontFamily}" font-size="15" font-weight="500" fill="#2f2a20">${svgTextLines(
          lines,
          element.x + 14,
          element.y + 28,
          20,
        )}</text></g>`,
      );
      continue;
    }
    const lines = wrapLabel(
      element.label,
      Math.max(4, Math.floor((element.w - 38) / 15)),
      Math.max(1, Math.floor((element.h - 24) / 20)),
    );
    parts.push(
      `<g><rect x="${number(element.x)}" y="${number(element.y)}" width="${number(
        element.w,
      )}" height="${number(element.h)}" rx="9" fill="#fffdf7" stroke="${
        element.color
      }" stroke-width="2"/><rect x="${number(element.x)}" y="${number(element.y)}" width="8" height="${number(
        element.h,
      )}" rx="4" fill="${element.color}"/><text x="${number(element.x + 20)}" y="${number(
        element.y + 28,
      )}" font-family="${fontFamily}" font-size="15" font-weight="600" fill="#2f2a20">${svgTextLines(
        lines,
        element.x + 20,
        element.y + 28,
        20,
      )}</text></g>`,
    );
  }

  parts.push('</svg>');
  return parts.join('');
}

export function whiteboardFileName(roomName: string) {
  const safe = roomName
    .trim()
    .replace(/[\\/:*?"<>|\u0000-\u001F]/g, '_')
    .slice(0, 60);
  return `共享白板-${safe || '协作房间'}.svg`;
}
