import { bounded, isoDate, record } from '../text-evidence/source';

export const kanbanVersion = 1;
export const cardLimit = 40;
export const dependencyLimit = 6;
export const titleLimit = 120;
export const descriptionLimit = 600;
export const assigneeLimit = 40;
export const projectTitleLimit = 80;

export const statuses = ['todo', 'doing', 'review', 'done'] as const;
export type Status = (typeof statuses)[number];

export const statusLabels: Record<Status, string> = {
  todo: '待开始',
  doing: '进行中',
  review: '待验收',
  done: '已完成',
};

export type KanbanCard = {
  id: string;
  title: string;
  description: string;
  assignee: string;
  startDate: string;
  dueDate: string;
  status: Status;
  dependsOn: string[];
};

export type KanbanBoard = {
  version: 1;
  title: string;
  cards: KanbanCard[];
};

export type DependencyInfo = {
  id: string;
  title: string;
  status: Status;
};

export type CycleRef = {
  ids: string[];
  titles: string[];
};

export type CardAnalysis = {
  blocked: boolean;
  waiting: DependencyInfo[];
  missing: string[];
  cycle: CycleRef | null;
  overdueDays: number;
};

export type BoardAnalysis = {
  cards: Map<string, CardAnalysis>;
  byStatus: Record<Status, number>;
  blockedCount: number;
  overdueCount: number;
  cycleCount: number;
  missingCount: number;
};

const cardIdPattern = /^[a-zA-Z0-9_-]{1,64}$/;

export function defaultBoard(): KanbanBoard {
  return { version: 1, title: '项目任务看板', cards: [] };
}

export function todayIso(now = new Date()): string {
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${now.getFullYear()}-${month}-${day}`;
}

function isStatus(value: unknown): value is Status {
  return typeof value === 'string' && (statuses as readonly string[]).includes(value);
}

function isCard(value: unknown): value is KanbanCard {
  if (!record(value)) return false;
  return (
    typeof value.id === 'string' &&
    cardIdPattern.test(value.id) &&
    bounded(value.title, titleLimit) &&
    Boolean(value.title.trim()) &&
    bounded(value.description, descriptionLimit) &&
    bounded(value.assignee, assigneeLimit) &&
    (value.startDate === '' || isoDate(value.startDate)) &&
    (value.dueDate === '' || isoDate(value.dueDate)) &&
    (value.startDate === '' ||
      value.dueDate === '' ||
      (value.startDate as string) <= (value.dueDate as string)) &&
    isStatus(value.status) &&
    Array.isArray(value.dependsOn) &&
    value.dependsOn.length <= dependencyLimit &&
    value.dependsOn.every((id) => typeof id === 'string' && cardIdPattern.test(id)) &&
    new Set(value.dependsOn).size === value.dependsOn.length
  );
}

export function decodeKanban(data: Record<string, unknown>): KanbanBoard {
  if (!Object.keys(data).length) return defaultBoard();
  const { version, title, cards } = data;
  if (
    version !== kanbanVersion ||
    typeof title !== 'string' ||
    !bounded(title, projectTitleLimit) ||
    !title.trim() ||
    !Array.isArray(cards) ||
    cards.length > cardLimit ||
    !cards.every(isCard) ||
    new Set(cards.map((card: KanbanCard) => card.id)).size !== cards.length
  ) {
    throw new Error('无法读取已保存的项目看板，请重新加载。');
  }
  return {
    version: 1,
    title,
    cards: (cards as KanbanCard[]).map(
      ({ id, title: cardTitle, description, assignee, startDate, dueDate, status, dependsOn }) => ({
        id,
        title: cardTitle,
        description,
        assignee,
        startDate,
        dueDate,
        status,
        dependsOn: [...dependsOn],
      }),
    ),
  };
}

export function daysOverdue(dueDate: string, today = todayIso()): number {
  if (!dueDate) return 0;
  const due = Date.parse(`${dueDate}T00:00:00Z`);
  const current = Date.parse(`${today}T00:00:00Z`);
  if (!Number.isFinite(due) || !Number.isFinite(current)) return 0;
  return Math.max(0, Math.floor((current - due) / 86_400_000));
}

function stronglyConnected(cardIds: string[], dependencies: Map<string, string[]>): string[][] {
  const indices = new Map<string, number>();
  const lowLinks = new Map<string, number>();
  const stack: string[] = [];
  const onStack = new Set<string>();
  const components: string[][] = [];
  let nextIndex = 0;

  function visit(id: string) {
    indices.set(id, nextIndex);
    lowLinks.set(id, nextIndex);
    nextIndex += 1;
    stack.push(id);
    onStack.add(id);
    for (const dependency of dependencies.get(id) ?? []) {
      if (!indices.has(dependency)) {
        visit(dependency);
        lowLinks.set(id, Math.min(lowLinks.get(id)!, lowLinks.get(dependency)!));
      } else if (onStack.has(dependency)) {
        lowLinks.set(id, Math.min(lowLinks.get(id)!, indices.get(dependency)!));
      }
    }
    if (lowLinks.get(id) !== indices.get(id)) return;
    const component: string[] = [];
    let node = stack.pop();
    while (node !== undefined) {
      onStack.delete(node);
      component.push(node);
      if (node === id) break;
      node = stack.pop();
    }
    components.push(component);
  }

  for (const id of cardIds) {
    if (!indices.has(id)) visit(id);
  }
  return components;
}

// Every card in a cycle gets a path that starts and ends on that card, so the
// cause shown next to the card always matches the card the reader is looking at.
function findCyclePathFrom(
  start: string,
  members: Set<string>,
  dependencies: Map<string, string[]>,
): string[] {
  const path = [start];
  const seen = new Set([start]);

  function walk(node: string): boolean {
    for (const dependency of dependencies.get(node) ?? []) {
      if (!members.has(dependency)) continue;
      if (dependency === start) {
        path.push(start);
        return true;
      }
      if (seen.has(dependency)) continue;
      seen.add(dependency);
      path.push(dependency);
      if (walk(dependency)) return true;
      path.pop();
    }
    return false;
  }

  return walk(start) ? path : [start, start];
}

function findCycles(
  cards: KanbanCard[],
  dependencies: Map<string, string[]>,
): Map<string, string[]> {
  const cycles = new Map<string, string[]>();
  for (const component of stronglyConnected(
    cards.map((card) => card.id),
    dependencies,
  )) {
    const only = component[0];
    const selfLoop =
      component.length === 1 && only !== undefined && (dependencies.get(only) ?? []).includes(only);
    if (component.length === 1 && !selfLoop) continue;
    const members = new Set(component);
    for (const id of component) {
      cycles.set(id, findCyclePathFrom(id, members, dependencies));
    }
  }
  return cycles;
}

export function analyzeBoard(board: KanbanBoard, today = todayIso()): BoardAnalysis {
  const cardsById = new Map<string, KanbanCard>(board.cards.map((card) => [card.id, card]));
  const dependencies = new Map<string, string[]>(
    board.cards.map((card) => [
      card.id,
      card.dependsOn.filter((dependency) => cardsById.has(dependency)),
    ]),
  );
  const cycles = findCycles(board.cards, dependencies);
  const byStatus: Record<Status, number> = { todo: 0, doing: 0, review: 0, done: 0 };
  const cards = new Map<string, CardAnalysis>();
  let blockedCount = 0;
  let overdueCount = 0;
  let cycleCount = 0;
  let missingCount = 0;

  for (const card of board.cards) {
    byStatus[card.status] += 1;
    const waiting: DependencyInfo[] = [];
    const missing: string[] = [];
    for (const dependencyId of card.dependsOn) {
      const dependency = cardsById.get(dependencyId);
      if (!dependency) {
        missing.push(dependencyId);
      } else if (dependency.status !== 'done') {
        waiting.push({
          id: dependency.id,
          title: dependency.title,
          status: dependency.status,
        });
      }
    }
    const cycleIds = cycles.get(card.id);
    const cycle = cycleIds
      ? {
          ids: cycleIds,
          titles: cycleIds.map((id) => cardsById.get(id)?.title ?? id),
        }
      : null;
    const overdue = card.status !== 'done' ? daysOverdue(card.dueDate, today) : 0;
    const blocked =
      card.status !== 'done' && (waiting.length > 0 || missing.length > 0 || cycle !== null);
    cards.set(card.id, { blocked, waiting, missing, cycle, overdueDays: overdue });
    if (blocked) blockedCount += 1;
    if (overdue > 0) overdueCount += 1;
    if (cycle) cycleCount += 1;
    if (missing.length > 0) missingCount += 1;
  }

  return { cards, byStatus, blockedCount, overdueCount, cycleCount, missingCount };
}

export function blockedReasons(analysis: CardAnalysis): string[] {
  const reasons: string[] = [];
  if (analysis.cycle) reasons.push('依赖环：' + analysis.cycle.titles.join(' → '));
  if (analysis.missing.length > 0) {
    reasons.push('依赖任务已不存在：' + analysis.missing.join('、'));
  }
  if (analysis.waiting.length > 0) {
    reasons.push(
      '等待' +
        analysis.waiting
          .map((dependency) => `「${dependency.title}」（${statusLabels[dependency.status]}）`)
          .join('、'),
    );
  }
  return reasons;
}

export function moveCard(
  board: KanbanBoard,
  cardId: string,
  status: Status,
  today = todayIso(),
): { board: KanbanBoard; error: string | null } {
  const card = board.cards.find((item) => item.id === cardId);
  if (!card) return { board, error: '任务已不存在，请重新加载看板。' };
  if (card.status === status) return { board, error: null };
  if (status === 'done') {
    const analysis = analyzeBoard(board, today).cards.get(cardId);
    const reasons = analysis ? blockedReasons(analysis) : [];
    if (reasons.length > 0) {
      return {
        board,
        error: `无法完成「${card.title}」：${reasons.join('；')}。`,
      };
    }
  }
  return {
    board: {
      ...board,
      cards: board.cards.map((item) => (item.id === cardId ? { ...item, status } : item)),
    },
    error: null,
  };
}

export function boardExportJson(board: KanbanBoard, today = todayIso(), now = new Date()): string {
  const analysis = analyzeBoard(board, today);
  return (
    JSON.stringify(
      {
        format: 'qiyao-kanban',
        version: kanbanVersion,
        exportedAt: now.toISOString(),
        project: { title: board.title },
        columns: statuses.map((status) => ({
          id: status,
          label: statusLabels[status],
          count: analysis.byStatus[status],
        })),
        summary: {
          total: board.cards.length,
          byStatus: analysis.byStatus,
          blocked: analysis.blockedCount,
          overdue: analysis.overdueCount,
          dependencyCycles: analysis.cycleCount,
          missingDependencies: analysis.missingCount,
        },
        cards: board.cards.map((card) => {
          const status = analysis.cards.get(card.id);
          return {
            id: card.id,
            title: card.title,
            description: card.description,
            assignee: card.assignee || null,
            startDate: card.startDate || null,
            dueDate: card.dueDate || null,
            status: card.status,
            statusLabel: statusLabels[card.status],
            dependsOn: card.dependsOn,
            blocked: status?.blocked ?? false,
            overdueDays: status?.overdueDays ?? 0,
            waitingOn: status?.waiting ?? [],
            missingDependencies: status?.missing ?? [],
            dependencyCycle: status?.cycle?.titles ?? [],
          };
        }),
      },
      null,
      2,
    ) + '\n'
  );
}

export function boardFileName(title: string, today = todayIso()): string {
  const safe = (title.trim() || '项目任务看板').replace(/[<>:"/\\|?*\p{Cc}]/gu, '_').slice(0, 80);
  return `看板-${safe}-${today}.json`;
}
