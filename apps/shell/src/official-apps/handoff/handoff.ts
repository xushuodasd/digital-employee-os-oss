import {
  bounded,
  isSource,
  isoDate,
  record,
  sourceLimit,
  sourceLines,
} from '../text-evidence/source';
import type { EvidenceLine, TextSource } from '../text-evidence/source';

export type Version = TextSource & { date: string };
type Decision = EvidenceLine & { version: Version; topic: string; value: string };
type Action = EvidenceLine & { version: Version; topic: string; owner: string; deadline: string };
type Confirmed = { anchor: string; value: string; approved?: boolean };
type ActionEdit = Pick<Action, 'owner' | 'deadline'>;
export type SourceMark =
  { kind: 'decision'; topic: string } | ({ kind: 'action'; topic: string } & ActionEdit);

export const decisionLimit = 400;

export type Handoff = {
  version: 1;
  title: string;
  recipient: string;
  sources: Version[];
  marked?: Record<string, SourceMark>;
  confirmed: Record<string, Confirmed>;
  actionEdits: Record<string, ActionEdit>;
};

function isVersion(value: unknown): value is Version {
  return record(value) && isoDate(value.date) && isSource(value);
}

function isConfirmation(value: unknown): value is Confirmed {
  return (
    record(value) &&
    bounded(value.anchor, 80) &&
    bounded(value.value, decisionLimit) &&
    (value.approved === undefined || typeof value.approved === 'boolean')
  );
}

function isActionEdit(value: unknown): value is ActionEdit {
  return (
    record(value) && bounded(value.owner, 80) && (value.deadline === '' || isoDate(value.deadline))
  );
}

function isSourceMark(value: unknown): value is SourceMark {
  return (
    record(value) &&
    bounded(value.topic, 100) &&
    Boolean(value.topic.trim()) &&
    (value.kind === 'decision' || (value.kind === 'action' && isActionEdit(value)))
  );
}

export function decodeHandoff(data: Record<string, unknown>): Handoff {
  if (!Object.keys(data).length) {
    return { version: 1, title: '', recipient: '', sources: [], confirmed: {}, actionEdits: {} };
  }
  const { title, recipient, sources, marked, confirmed, actionEdits } = data;
  if (
    data.version !== 1 ||
    !bounded(title, 100) ||
    !bounded(recipient, 80) ||
    !Array.isArray(sources) ||
    sources.length > sourceLimit ||
    !sources.every(isVersion) ||
    new Set(sources.map(({ id }) => id)).size !== sources.length ||
    (marked !== undefined &&
      (!record(marked) ||
        Object.keys(marked).length > 200 ||
        !Object.values(marked).every(isSourceMark))) ||
    !record(confirmed) ||
    Object.keys(confirmed).length > 100 ||
    !Object.values(confirmed).every(isConfirmation) ||
    !record(actionEdits)
  ) {
    throw new Error('无法读取已保存的交接草稿。');
  }
  const sourceMarks = marked as Record<string, SourceMark> | undefined;
  const { actions } = reviewSources(sources, sourceMarks);
  const currentEdits = Object.fromEntries(
    actions.flatMap(({ anchor }) =>
      Object.hasOwn(actionEdits, anchor) ? [[anchor, actionEdits[anchor]]] : [],
    ),
  );
  if (Object.keys(currentEdits).length > 100 || !Object.values(currentEdits).every(isActionEdit)) {
    throw new Error('无法读取已保存的待办修改。');
  }
  return {
    version: 1,
    title,
    recipient,
    sources,
    ...(sourceMarks ? { marked: sourceMarks } : {}),
    confirmed: confirmed as Record<string, Confirmed>,
    actionEdits: currentEdits as Record<string, ActionEdit>,
  };
}

const fieldSeparator = /[|｜]/;
const tag = /^(?:[-*]\s*)?(决定|待办)\s*[:：]\s*(.+)$/;

export function reviewSources(sources: Handoff['sources'], marked: Handoff['marked'] = {}) {
  const decisions = new Map<string, [Decision, ...Decision[]]>();
  const actions = new Map<string, Action>();
  // Sort a copy, preserving arrival order within a day. Same-day amendments are flagged in review.
  for (const version of [...sources].sort((left, right) => left.date.localeCompare(right.date))) {
    for (const evidence of sourceLines(version)) {
      const manual = marked[evidence.anchor];
      if (manual?.kind === 'decision') {
        decisions.set(manual.topic, [
          { ...evidence, topic: manual.topic, version, value: evidence.text },
          ...(decisions.get(manual.topic) ?? []),
        ]);
        continue;
      }
      if (manual?.kind === 'action') {
        actions.set(manual.topic, { ...evidence, ...manual, version });
        continue;
      }
      const match = tag.exec(evidence.text);
      if (!match?.[2]) continue;
      const [topic, value, date] = match[2].split(fieldSeparator).map((field) => field.trim());
      if (!topic || topic.length > 100) continue;
      if (match[1] === '待办') {
        actions.set(topic, {
          ...evidence,
          topic,
          version,
          owner: value?.slice(0, 80) ?? '',
          deadline: isoDate(date) ? date : '',
        });
      } else if (value && value.length <= decisionLimit) {
        decisions.set(topic, [
          { ...evidence, topic, version, value },
          ...(decisions.get(topic) ?? []),
        ]);
      }
    }
  }
  return {
    decisions: Array.from(decisions, ([topic, [current, ...superseded]]) => {
      return {
        topic,
        current,
        superseded,
        sameDayChange: superseded.some(
          (previous) =>
            previous.version.date === current.version.date && previous.value !== current.value,
        ),
      };
    }),
    actions: [...actions.values()],
  };
}

export function citation(item: Pick<Decision, 'version' | 'line'>) {
  return `［${item.version.title} · ${item.version.date} · 第 ${item.line} 行］`;
}

export function confirmedDecision(draft: Handoff, item: Decision) {
  const saved = Object.hasOwn(draft.confirmed, item.topic)
    ? draft.confirmed[item.topic]
    : undefined;
  return saved?.anchor === item.anchor &&
    saved.approved !== false &&
    saved.value.length <= decisionLimit &&
    saved.value.trim()
    ? saved.value
    : null;
}

export function handoffArchive(draft: Handoff): string | null {
  if (!draft.recipient.trim() || draft.sources.length < 2) return null;
  const { decisions, actions } = reviewSources(draft.sources, draft.marked);
  if (!decisions.length || decisions.some(({ current }) => !confirmedDecision(draft, current))) {
    return null;
  }
  const lines = [
    draft.title.trim() || '工作交接',
    `接手人：${draft.recipient.trim()}`,
    '',
    '已确认决定',
  ];
  for (const { topic, current, superseded } of decisions) {
    lines.push(
      `${topic}：${confirmedDecision(draft, current)}`,
      `来源：${citation(current)} ${current.text}`,
    );
    for (const prior of superseded) {
      if (prior.value !== current.value) lines.push(`已被替代：${prior.value}${citation(prior)}`);
    }
  }
  lines.push('', '待办');
  for (const action of actions) {
    const { owner, deadline } = draft.actionEdits[action.anchor] ?? action;
    lines.push(
      `${action.topic}｜负责人：${owner.trim() || '待分配'}｜期限：${deadline || '待确认'}`,
      `来源：${citation(action)} ${action.text}`,
    );
  }
  if (!actions.length) lines.push('当前材料中无明确待办。');
  lines.push('', '材料版本');
  for (const source of draft.sources) lines.push(`${source.date}  ${source.title}`);
  return lines.join('\n') + '\n';
}
