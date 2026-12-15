import { citationOrder, type Paper, type PaperSource } from './paper';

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

export function paperFileName(title: string) {
  const name = title.trim() || '未命名论文';
  return '论文-' + name.replace(/[<>:"/\\|?*\p{Cc}\p{Cf}]/gu, '_').slice(0, 100) + '.html';
}

function renderInline(text: string, numbers: Map<string, number>) {
  const pattern = /\[@([^[\]\r\n]{1,64})\]/g;
  const parts: string[] = [];
  let cursor = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text))) {
    parts.push(escapeHtml(text.slice(cursor, match.index)));
    const number = numbers.get(match[1]!);
    if (number) {
      parts.push(`<sup class="cite"><a href="#ref-${number}">[${number}]</a></sup>`);
    } else {
      parts.push(escapeHtml(match[0]));
    }
    cursor = match.index + match[0].length;
  }
  parts.push(escapeHtml(text.slice(cursor)));
  return parts.join('');
}

function renderParagraphs(text: string, numbers: Map<string, number>) {
  return text
    .split(/\n{2,}/)
    .map(
      (block) =>
        `<p>${block
          .split('\n')
          .map((line) => renderInline(line, numbers))
          .join('<br>')}</p>`,
    )
    .join('\n      ');
}

function renderReference(source: PaperSource) {
  const tail = [source.venue, source.year].filter(Boolean).join(', ');
  return [
    source.authors && `${source.authors}.`,
    source.title && `${source.title}.`,
    tail && `${tail}.`,
    source.url,
  ]
    .filter(Boolean)
    .join(' ');
}

export function paperDocument(paper: Paper) {
  const title = escapeHtml(paper.title || '未命名论文');
  const order = citationOrder(paper);
  const numbers = new Map(order.map((key, index) => [key, index + 1]));
  const sourcesByKey = new Map(
    paper.sources.filter((source) => source.citeKey).map((source) => [source.citeKey, source]),
  );
  const references = order
    .map((key) => sourcesByKey.get(key))
    .filter((source): source is PaperSource => Boolean(source));
  const sections = paper.sections
    .filter((section) => section.content)
    .map(
      (section) => `<section>
      <h2>${escapeHtml(section.heading || '未命名章节')}</h2>
      ${renderParagraphs(section.content, numbers)}
    </section>`,
    );
  const referencesHtml = references.length
    ? `<section class="references">
      <h2>参考文献</h2>
      <p class="reference-note">按正文首次引用顺序编号，共 ${references.length} 条。</p>
      <ol>
        ${references
          .map(
            (source, index) =>
              `<li id="ref-${index + 1}"><span>[${index + 1}]</span> ${escapeHtml(renderReference(source))}</li>`,
          )
          .join('\n        ')}
      </ol>
    </section>`
    : '';

  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
  <title>${title}</title>
  <style>
    :root { color-scheme: light; background: #fffdf8; color: #2b2722; }
    * { box-sizing: border-box; }
    body { margin: 0; font: 15px/1.85 'Songti SC', 'Noto Serif SC', 'Source Han Serif SC', Georgia, serif; }
    main { width: min(100%, 760px); margin-inline: auto; padding: clamp(18px, 6vw, 54px); overflow-wrap: anywhere; }
    header { border-block-end: 1px solid #d9cdbb; padding-block-end: 20px; margin-block-end: 26px; }
    h1, h2, p { margin: 0; }
    h1 { font-size: clamp(24px, 6vw, 37px); line-height: 1.28; letter-spacing: 0.01em; }
    h2 { font-size: 18px; line-height: 1.4; margin-block-end: 8px; color: #6f2f1e; }
    .author { margin-block-start: 10px; color: #5f574c; }
    .keywords { margin-block-start: 12px; color: #5f574c; font-size: 13px; }
    .abstract { background: #f8f2e7; border-inline-start: 3px solid #8a3f2b; padding: 14px 16px; margin-block-end: 26px; }
    .abstract h2 { font-size: 15px; }
    .abstract p { text-align: justify; }
    section { margin-block-end: 24px; }
    section > p { margin-block-end: 10px; text-align: justify; }
    .cite { font-size: 11px; line-height: 1; }
    .cite a { color: #8a3f2b; text-decoration: none; font-weight: 700; }
    .references { margin-block-start: 34px; border-block-start: 1px solid #d9cdbb; padding-block-start: 18px; }
    .reference-note { color: #74695c; font-size: 12px; margin-block-end: 10px; }
    .references ol { margin: 0; padding: 0; list-style: none; }
    .references li { display: grid; grid-template-columns: 2.2em minmax(0, 1fr); gap: 6px; font-size: 13px; line-height: 1.65; margin-block-end: 7px; }
    .references li > span { color: #8a3f2b; font-variant-numeric: tabular-nums; }
    @media print {
      @page { margin: 18mm; }
      main { width: 100%; padding: 0; }
      h1, h2 { break-after: avoid; }
      section, .references li { break-inside: avoid; }
    }
  </style>
</head>
<body>
  <main>
    <header>
      <h1>${title}</h1>
      ${paper.author ? `<p class="author">${escapeHtml(paper.author)}</p>` : ''}
      ${paper.keywords ? `<p class="keywords">关键词：${escapeHtml(paper.keywords)}</p>` : ''}
    </header>
    ${
      paper.abstract
        ? `<section class="abstract">
      <h2>摘要</h2>
      ${renderParagraphs(paper.abstract, new Map())}
    </section>`
        : ''
    }
    ${sections.join('\n    ')}
    ${referencesHtml}
  </main>
</body>
</html>
`;
}
