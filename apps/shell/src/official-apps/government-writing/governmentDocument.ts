import { genreLabels, type GovernmentDocument } from './government';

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

function chineseDate(value: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return value;
  const [, year = '', month = '', day = ''] = match;
  return `${year}年${Number(month)}月${Number(day)}日`;
}

function paragraphs(body: string) {
  return body
    .split(/\r\n|\r|\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => `<p>${escapeHtml(line)}</p>`)
    .join('');
}

export function governmentFileName(document: GovernmentDocument) {
  const title =
    document.title
      .replace(/[<>:"/\\|?*\p{Cc}]/gu, '_')
      .slice(0, 80)
      .trim() || '未命名';
  return `${genreLabels[document.genre]}-${title}.html`;
}

// The preview and the downloaded file use the same escaped bytes. No script,
// network resource, seal image or approval mark is included.
export function governmentDocument(document: GovernmentDocument) {
  const title = escapeHtml(document.title || '未命名公文');
  const unit = escapeHtml(document.unit || '责任单位待填写');
  const date = chineseDate(document.issueDate);
  const body = paragraphs(document.body) || '<p class="empty">正文待填写</p>';
  const minutesMeta =
    document.genre === 'minutes'
      ? `<dl class="meta">
          <dt>整理单位</dt><dd>${unit}</dd>
          <dt>成文日期</dt><dd>${escapeHtml(date)}</dd>
        </dl>`
      : '';
  const signature =
    document.genre === 'minutes'
      ? ''
      : `<div class="signature">
          <p>${unit}</p>
          <p>${escapeHtml(date)}</p>
        </div>`;

  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
  <title>${title}</title>
  <style>
    :root { color-scheme: light; background: #fff; color: #1d1b18; }
    * { box-sizing: border-box; }
    body { margin: 0; font: 16px/1.9 'FangSong', 'STFangsong', 'Songti SC', 'SimSun', serif; }
    main { width: min(100%, 760px); margin-inline: auto; padding: clamp(20px, 6vw, 58px) clamp(16px, 6vw, 52px); overflow-wrap: anywhere; }
    h1, p, dl, dd { margin: 0; }
    h1 { font-family: 'Songti SC', 'STSong', 'SimSun', serif; font-size: clamp(23px, 5.4vw, 30px); line-height: 1.45; font-weight: 700; text-align: center; letter-spacing: 0.02em; margin-block-end: 30px; }
    .meta { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: 4px 16px; margin-block-end: 26px; padding-block-end: 14px; border-block-end: 1px solid #bbb3a8; font-size: 14px; }
    .meta dt { color: #6a6258; }
    .meta dd { font-weight: 600; }
    .body p { text-indent: 2em; margin-block-end: 0.35em; }
    .body p.empty { color: #7a7268; }
    .signature { margin-block-start: 38px; text-align: right; line-height: 1.7; }
    .signature p:first-child { margin-block-end: 2px; }
    footer { margin-block-start: 44px; padding-block-start: 10px; border-block-start: 1px solid #ded8cf; color: #8a8277; font: 10px/1.5 'Microsoft YaHei UI', 'PingFang SC', system-ui, sans-serif; }
    @media (max-width: 380px) {
      body { font-size: 15px; }
      .body p { text-indent: 1.6em; }
    }
    @media print {
      @page { size: A4; margin: 22mm 20mm; }
      body { font-size: 12pt; }
      main { width: 100%; padding: 0; }
      h1 { font-size: 20pt; }
      footer { break-inside: avoid; }
    }
  </style>
</head>
<body>
  <main>
    <h1>${title}</h1>
    ${minutesMeta}
    <article class="body">${body}</article>
    ${signature}
    <footer>本稿由 AI 公文协作助手在本地排版，需经人工核稿；不含公章与审批结论。</footer>
  </main>
</body>
</html>
`;
}
