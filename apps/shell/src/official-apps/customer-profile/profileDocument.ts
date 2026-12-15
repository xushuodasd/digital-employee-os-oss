import { sourceLines } from '../text-evidence/source';
import {
  segmentLabels,
  segmentOrder,
  type Annotation,
  type Profile,
  type Segment,
} from './profile';

const entities: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

function escapeHtml(text: string) {
  return text.replace(/[&<>"']/g, (character) => entities[character]!);
}

function cite(profile: Profile, annotation: Annotation) {
  const conversation = profile.conversations.find((item) => item.id === annotation.sourceId);
  const line = conversation
    ? sourceLines(conversation).find((item) => item.line === annotation.line)
    : undefined;
  return {
    title: conversation?.title ?? '原文已移除',
    text: line?.text ?? '',
  };
}

function annotationArticle(profile: Profile, annotation: Annotation) {
  const source = cite(profile, annotation);
  return `<article class="evidence" data-segment="${annotation.segment}">
      <p class="claim">${escapeHtml(annotation.note)}</p>
      <blockquote>
        <p>${escapeHtml(source.text)}</p>
        <footer>${escapeHtml(source.title)} · 第 ${annotation.line} 行</footer>
      </blockquote>
    </article>`;
}

function segmentSection(profile: Profile, segment: Segment) {
  const items = profile.annotations.filter((item) => !item.conflict && item.segment === segment);
  return `<section>
      <h2>${segmentLabels[segment]}</h2>
      ${items.length ? items.map((item) => annotationArticle(profile, item)).join('') : '<p class="empty">暂无标注。</p>'}
    </section>`;
}

function conflictSection(profile: Profile) {
  const items = profile.annotations.filter((item) => item.conflict);
  return `<section class="conflicts">
      <h2>冲突与矛盾（待核对）</h2>
      <p class="lede">以下信息彼此或与已知情况不一致，需人工核对，不视为结论。</p>
      ${
        items.length
          ? items
              .map((item) => {
                const source = cite(profile, item);
                return `<article class="evidence conflict">
          <p class="claim">${escapeHtml(item.note)}</p>
          <p class="conflict-note">冲突点：${escapeHtml(item.conflictNote)}</p>
          <blockquote>
            <p>${escapeHtml(source.text)}</p>
            <footer>${escapeHtml(source.title)} · 第 ${item.line} 行 · ${segmentLabels[item.segment]}</footer>
          </blockquote>
        </article>`;
              })
              .join('')
          : '<p class="empty">未标记冲突信息。</p>'
      }
    </section>`;
}

function sourceSection(profile: Profile) {
  const conversations = profile.conversations
    .map((conversation) => {
      const rows = sourceLines(conversation)
        .map(
          (line) => `<tr><th scope="row">${line.line}</th><td>${escapeHtml(line.text)}</td></tr>`,
        )
        .join('');
      return `<article class="source">
        <h3>${escapeHtml(conversation.title)}</h3>
        <table><tbody>${rows}</tbody></table>
      </article>`;
    })
    .join('');
  return `<section class="sources">
      <h2>原文出处</h2>
      <p class="lede">行号与原会话一致，空白行未列出。</p>
      ${conversations}
    </section>`;
}

export function profileFileName(customer: string) {
  const safe =
    customer
      .replace(/[<>:"/\\|?*\p{Cc}]/gu, '_')
      .trim()
      .slice(0, 100) || '未命名客户';
  return `客户画像-${safe}.html`;
}

// The exported file contains only the user's own text, escaped, with no scripts.
export function profileDocument(profile: Profile) {
  const title = escapeHtml(profile.customer || '未命名客户');
  const evidenceCount = profile.annotations.filter((item) => !item.conflict).length;
  const conflictCount = profile.annotations.filter((item) => item.conflict).length;
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
  <title>客户画像 · ${title}</title>
  <style>
    :root { color-scheme: light; background: #fffdfa; color: #2b2130; }
    * { box-sizing: border-box; }
    body { margin: 0; font: 13px/1.6 'Microsoft YaHei UI', 'PingFang SC', system-ui, sans-serif; }
    main { width: min(100%, 780px); margin-inline: auto; padding: clamp(14px, 5.5vw, 46px); overflow-wrap: anywhere; }
    header { border-block-start: 6px solid #9c4a1f; padding-block: 14px 20px; }
    h1, h2, h3, p { margin: 0; }
    h1 { font-size: clamp(24px, 6vw, 38px); line-height: 1.2; overflow-wrap: anywhere; }
    h2 { font-size: 16px; line-height: 1.3; margin-block-end: 9px; padding-block-end: 4px; border-block-end: 1px solid #ddcfbf; color: #4a2b17; }
    h3 { font-size: 13px; line-height: 1.35; margin-block-end: 5px; }
    .eyebrow { color: #9c4a1f; font-size: 12px; font-weight: 700; letter-spacing: 0.12em; margin-block-end: 4px; }
    .lede, .empty, footer { color: #6e6172; }
    .lede { margin-block: 0 12px; font-size: 12px; }
    section { margin-block: 20px 0; }
    .note { white-space: pre-wrap; }
    .empty { padding-block: 6px; font-size: 12px; }
    .evidence { padding: 9px 12px; margin-block-start: 8px; border: 1px solid #ddcfbf; border-inline-start: 4px solid #5a5d7e; border-radius: 0 5px 5px 0; break-inside: avoid; }
    .evidence[data-segment='need'] { border-inline-start-color: #256c5b; }
    .evidence[data-segment='signal'] { border-inline-start-color: #9a5a13; }
    .claim { font-weight: 650; white-space: pre-wrap; }
    blockquote { margin: 7px 0 0; padding: 7px 10px; border-inline-start: 2px solid #c8b7a3; background: #f7f0e6; }
    blockquote p { font-size: 12px; white-space: pre-wrap; }
    blockquote footer { margin-block-start: 4px; font-size: 11px; }
    .conflicts h2 { color: #8c2c26; }
    .conflict { border-color: #e3c1bb; border-inline-start-color: #8c2c26; background: #fff9f7; }
    .conflict-note { margin-block-start: 5px; padding: 5px 8px; background: #fbeae6; color: #7c2e27; font-size: 12px; white-space: pre-wrap; }
    .sources article { margin-block-start: 12px; break-inside: avoid; }
    table { width: 100%; border-collapse: collapse; table-layout: fixed; font-variant-numeric: tabular-nums; }
    th, td { padding: 4px 6px; border-block-end: 1px solid #eadfd2; text-align: left; vertical-align: top; }
    th { width: 3.4em; color: #9c8c9d; font-size: 11px; font-weight: 400; text-align: right; }
    td { white-space: pre-wrap; }
    .footer-note { margin-block-start: 24px; padding-block-start: 10px; border-block-start: 1px solid #ddcfbf; color: #6e6172; font-size: 11px; }
    @media print {
      @page { margin: 16mm; }
      main { width: 100%; padding: 0; }
      h2 { break-after: avoid; }
      .evidence, .sources article { break-inside: avoid; }
    }
  </style>
</head>
<body>
  <main>
    <header>
      <p class="eyebrow">客户画像</p>
      <h1>${title}</h1>
      <p class="lede">根据 ${profile.conversations.length} 段会话中的 ${evidenceCount} 条原文标注整理${conflictCount ? `，另有 ${conflictCount} 条冲突待核对` : ''}。</p>
    </header>
    <section>
      <h2>画像摘要</h2>
      <p class="note">${escapeHtml(profile.summary)}</p>
    </section>
    ${segmentOrder.map((segment) => segmentSection(profile, segment)).join('')}
    ${conflictSection(profile)}
    <section>
      <h2>风险与不确定</h2>
      <p class="note${profile.risk ? '' : ' empty'}">${profile.risk ? escapeHtml(profile.risk) : '未填写。'}</p>
    </section>
    <section>
      <h2>下一步跟进</h2>
      <p class="note${profile.followUp ? '' : ' empty'}">${profile.followUp ? escapeHtml(profile.followUp) : '未填写。'}</p>
    </section>
    ${sourceSection(profile)}
    <p class="footer-note">本画像仅汇总会话原文与人工标注，不对客户个人作评价或决定。</p>
  </main>
</body>
</html>
`;
}
