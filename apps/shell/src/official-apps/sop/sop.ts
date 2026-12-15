import {
  bounded,
  evidenceText,
  isSource,
  record,
  sourceLimit,
  sourceLines,
} from '../text-evidence/source';
import type { EvidenceLine, TextSource } from '../text-evidence/source';

export type SopRule = { id: string; title: string; required: string };
export type Sop = {
  version: 1;
  sources: TextSource[];
  rules: SopRule[];
  notes: Record<string, string>;
};
export type SopStatus = 'matched' | 'different' | 'missing' | 'review';
export const sopStatus: Record<SopStatus, string> = {
  matched: '符合',
  different: '措辞差异',
  missing: '缺失',
  review: '人工复核',
};

type Finding = {
  key: string;
  sourceId: string;
  sourceTitle: string;
  rule: SopRule;
  status: SopStatus;
  evidence: EvidenceLine[];
};

export const ruleLimit = 12;

function isRule(value: unknown): value is SopRule {
  return (
    record(value) &&
    typeof value.id === 'string' &&
    /^[\w-]{1,64}$/.test(value.id) &&
    bounded(value.title, 80) &&
    Boolean(evidenceText(value.title)) &&
    bounded(value.required, 200)
  );
}

export function decodeSop(data: Record<string, unknown>): Sop {
  if (!Object.keys(data).length) return { version: 1, sources: [], rules: [], notes: {} };
  const { sources, rules, notes } = data;
  if (
    data.version !== 1 ||
    !Array.isArray(sources) ||
    sources.length > sourceLimit ||
    !sources.every(isSource) ||
    new Set(sources.map(({ id }) => id)).size !== sources.length ||
    !Array.isArray(rules) ||
    rules.length > ruleLimit ||
    !rules.every(isRule) ||
    new Set(rules.map(({ id }) => id)).size !== rules.length ||
    !record(notes) ||
    Object.keys(notes).length > ruleLimit * sourceLimit ||
    !Object.values(notes).every((note) => bounded(note, 240))
  ) {
    throw new Error('无法读取已保存的规范材料或规则。');
  }
  return { version: 1, sources, rules, notes: notes as Record<string, string> };
}

const heading = /^(?:#{1,6}\s+|第[一二三四五六七八九十\d]+[章节条]\s*)/;
const label = /^(?:[-*]\s*)?([^:：]+)[:：]\s*(\S.*)$/;
const denial =
  /(?:无须|无需|不须|不需(?:要)?|不必|不得|不准|不能|不再|不应|禁止|取消|不要求|非必须)(?:一律|统一|强制|继续|全部|另行|再|都|均){0,2}$/;

function negatesRequirement(line: string, expected: string) {
  if (!expected) return false;
  const clauses = line.split(/[。！？，；,;!?]/);
  return clauses.some((clause) => {
    const parts = evidenceText(clause).split(expected);
    return parts.slice(0, -1).some((prefix) => denial.test(prefix));
  });
}

function sourceGroups(lines: EvidenceLine[], topic: string) {
  const groups: EvidenceLine[][] = [];
  for (const [index, line] of lines.entries()) {
    const named = label.exec(line.text);
    if (named?.[1] && evidenceText(named[1]) === topic) {
      groups.push([line]);
    } else if (evidenceText(line.text.replace(heading, '')) === topic) {
      const section: EvidenceLine[] = [];
      for (const next of lines.slice(index + 1)) {
        if (heading.test(next.text) || next.line > (section.at(-1)?.line ?? line.line) + 1) break;
        const nextLabel = label.exec(next.text);
        if (nextLabel?.[1] && evidenceText(nextLabel[1]) === topic) break;
        section.push(next);
        if (section.length === 25) break;
      }
      groups.push(section.length ? section : [line]);
    } else if (!named && evidenceText(line.text).startsWith(topic)) {
      groups.push([line]);
    }
  }
  return groups;
}

export function compareSop(drafts: TextSource[], rules: SopRule[]): Finding[] {
  return drafts.flatMap((source) => {
    const lines = sourceLines(source);
    return rules.map((rule) => {
      const required = evidenceText(rule.required);
      const groups = sourceGroups(lines, evidenceText(rule.title));
      const denials = groups.flat().filter(({ text }) => negatesRequirement(text, required));
      const matches = groups.map((group) =>
        evidenceText(group.map(({ text }) => text).join(' ')).includes(required),
      );
      let status: SopStatus = 'missing';
      if (groups.length) {
        if (!required || (matches.some(Boolean) && !matches.every(Boolean)) || denials.length > 0) {
          status = 'review';
        } else status = matches.some(Boolean) ? 'matched' : 'different';
      }
      const excerpts = groups.flatMap((group) => {
        const matching = required
          ? group.filter((line) => evidenceText(line.text).includes(required))
          : [];
        return matching.length ? matching : group.slice(0, 3);
      });
      const evidence = [
        ...new Map([...denials, ...excerpts].map((line) => [line.anchor, line])).values(),
      ].slice(0, 12);
      return {
        key: `${source.id}:${rule.id}`,
        sourceId: source.id,
        sourceTitle: source.title,
        rule,
        status,
        evidence,
      };
    });
  });
}

export function correctionList(state: Sop) {
  const corrections = compareSop(state.sources, state.rules).filter(
    (finding) => finding.status !== 'matched',
  );
  const report = ['SOP 修订清单', '', '按当前标准做文本比对。请以所列原文为依据复核。', ''];
  for (const finding of corrections) {
    report.push(`${finding.sourceTitle} · ${finding.rule.title} · ${sopStatus[finding.status]}`);
    report.push(`当前标准：${finding.rule.required || '查看条款后人工判断'}`);
    if (!finding.evidence.length) report.push('没有找到对应条款。');
    for (const line of finding.evidence) report.push(`第 ${line.line} 行：${line.text}`);
    const note = state.notes[finding.key]?.trim();
    if (note) report.push(`修订意见：${note}`);
    report.push('');
  }
  if (!corrections.length) report.push('本次核对没有待修订的条目。');
  return report.join('\n') + '\n';
}
