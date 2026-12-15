import type { ApiDeckInput, ApiDeckSlide } from '../../api/client';
import { newId } from '../../shell/id';

export const MAX_SLIDES = 100;
export const MAX_MATERIAL_LENGTH = 12000;

const SECTIONS = [
  { key: 'claims', title: '主要论点', layout: 'content' },
  { key: 'evidence', title: '证据', layout: 'list' },
  { key: 'actions', title: '行动项', layout: 'list' },
] as const;

type Section = (typeof SECTIONS)[number]['key'];

function classify(statement: string): Section {
  if (
    /行动|计划|下一步|待办|将.{0,12}(完成|开展|推进|处理|提交)|(?:next steps?|action items?|will\s)/i.test(
      statement,
    )
  ) {
    return 'actions';
  }
  if (
    /\d+\s*(?:[%％项条人户笔家个件倍元例份场]|同比|环比)|数据显示|样本|统计|记录显示|according to|\d+\s*(?:cases|orders|users|%)/i.test(
      statement,
    )
  ) {
    return 'evidence';
  }
  return 'claims';
}

export function generateDraft(rawTopic: string, materials: string): ApiDeckInput {
  const title = rawTopic.trim();
  if (!title) throw new Error('请输入汇报主题。');
  if ([...title].length > 120) throw new Error('请将汇报主题缩短到 120 字以内。');
  if (materials.length > MAX_MATERIAL_LENGTH) {
    throw new Error('请将汇报材料缩短到 12,000 字以内。');
  }

  const content: Record<Section, string[]> = { claims: [], evidence: [], actions: [] };
  let currentSection: Section | undefined;
  for (const line of materials.split(/\r?\n/)) {
    const item = line.trim().replace(/^(?:#{1,6}\s+|[-*•]\s*|\d+[.、)]\s+)/, '');
    const heading = /^(主要论点|论点|结论|证据|数据|行动项|下一步|待办)(?:\s*[:：]\s*|$)/.exec(
      item,
    );
    if (heading) {
      const name = heading[1] ?? '';
      currentSection = /论点|结论/.test(name)
        ? 'claims'
        : /证据|数据/.test(name)
          ? 'evidence'
          : 'actions';
    }
    const statements = item
      .slice(heading?.[0].length ?? 0)
      .split(/(?<=[。！？；])\s*|(?<=[.!?;])\s+/);
    for (const raw of statements) {
      const statement = raw.trim();
      if (!/[\p{L}\p{N}]/u.test(statement)) continue;
      const characters = [...statement];
      const section = currentSection ?? classify(statement);
      for (let start = 0; start < characters.length; start += 180) {
        content[section].push(characters.slice(start, start + 180).join(''));
      }
    }
  }

  if (Object.values(content).every((items) => !items.length)) {
    throw new Error('请输入汇报材料，例如实际进展、已核实的数据或下一步安排。');
  }

  const slides: ApiDeckSlide[] = [{ id: newId(), title, bullets: [], layout: 'cover' }];
  for (const section of SECTIONS) {
    const items = content[section.key];
    const itemsPerPage = 6;
    const pages = Math.max(1, Math.ceil(items.length / itemsPerPage));
    for (let page = 0; page < pages; page += 1) {
      slides.push({
        id: newId(),
        title: pages === 1 ? section.title : `${section.title}（${page + 1}/${pages}）`,
        layout: section.layout,
        bullets: items.slice(page * itemsPerPage, (page + 1) * itemsPerPage),
      });
    }
  }
  if (slides.length > MAX_SLIDES) throw new Error('材料超过 100 页，请分成多份文稿。');
  return { title, theme: 'default', slides };
}
