import { sourceLines } from '../text-evidence/source';
import {
  analyzeAudit,
  findingStatusLabels,
  kindLabels,
  reviewItems,
  statusLabels,
  type GeoAudit,
  type GeoQuestionAudit,
} from './geo';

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

export function geoFileName(audit: GeoAudit) {
  const base = audit.sources[0]?.title ?? '审核报告';
  return 'GEO审核-' + base.replace(/[<>:"/\\|?*\p{Cc}]/gu, '_').slice(0, 80) + '.html';
}

function citationsFor(question: GeoQuestionAudit) {
  if (!question.citations.length) return '<p class="empty">没有可引用的原文行。</p>';
  return `<ul class="cites">${question.citations
    .map(
      (citation) => `<li>
        <b>${escapeHtml(citation.sourceTitle)} · 第 ${citation.line} 行</b>
        <span>${escapeHtml(citation.text)}</span>
      </li>`,
    )
    .join('')}</ul>`;
}

export function geoReportDocument(audit: GeoAudit) {
  const analysis = analyzeAudit(audit);
  const lineCount = audit.sources.reduce((total, source) => total + sourceLines(source).length, 0);
  const pending = reviewItems(audit, analysis);
  const doneActions = audit.actions.filter(({ done }) => done).length;

  const questions = analysis.questions.length
    ? analysis.questions
        .map(
          (question, index) => `<article class="question" data-status="${question.status}">
        <h3><span class="index">${String(index + 1).padStart(2, '0')}</span>
          <span class="question-text">${escapeHtml(question.text)}</span>
          <span class="status">${statusLabels[question.status]}</span>
        </h3>
        <p class="reason">${escapeHtml(question.reason)}</p>
        ${citationsFor(question)}
        ${
          question.conflicts.length
            ? `<p class="warn">引用原文存在口径冲突：${question.conflicts
                .map(
                  (conflict) =>
                    `${escapeHtml(conflict.topic)}（${conflict.values
                      .map(escapeHtml)
                      .join(' / ')}）`,
                )
                .join('；')}</p>`
            : ''
        }
      </article>`,
        )
        .join('')
    : '<p class="empty">尚未记录问题。请先在应用内添加买家会提出的问题。</p>';

  const conflicts = analysis.conflicts.length
    ? analysis.conflicts
        .map(
          (conflict) => `<article class="conflict">
        <h3>${escapeHtml(conflict.topic)}</h3>
        <p>识别到 ${conflict.values.length} 种数字口径：<b>${conflict.values
          .map(escapeHtml)
          .join(' / ')}</b>。这些数字由本地规则从原文提取，仍需人工确认是否确实冲突。</p>
        <ul>${conflict.readings
          .map(
            (reading) => `<li>
              <b>${escapeHtml(reading.sourceTitle)} · 第 ${reading.line} 行</b>
              <span>${escapeHtml(reading.text)}</span>
            </li>`,
          )
          .join('')}</ul>
      </article>`,
        )
        .join('')
    : '<p class="empty">未发现自动识别出的数字口径不一致。</p>';

  const review = pending.length
    ? `<ul class="review">${pending
        .map(
          (item) => `<li data-status="${item.status}">
            <p><span class="tag">${item.kind === 'question' ? '问题' : '口径'}</span>
              <b>${escapeHtml(item.title)}</b>
              <span class="status">${findingStatusLabels[item.status]}</span></p>
            <p>${escapeHtml(item.summary)}</p>
            ${item.note ? `<p class="note">复核备注：${escapeHtml(item.note)}</p>` : ''}
          </li>`,
        )
        .join('')}</ul>`
    : '<p class="empty">没有需要复核的事项。</p>';

  const actions = audit.actions.length
    ? `<p class="progress">${doneActions} / ${audit.actions.length} 已完成</p>
      <ul class="actions">${audit.actions
        .map(
          (action) => `<li data-done="${action.done}">
            <span class="check" aria-hidden="true">${action.done ? '√' : '○'}</span>
            <span>${escapeHtml(action.text)}</span>
          </li>`,
        )
        .join('')}</ul>`
    : '<p class="empty">行动清单为空。</p>';

  const sources = audit.sources.length
    ? audit.sources
        .map((source) => {
          const lines = sourceLines(source);
          return `<article class="source">
        <h3>${escapeHtml(source.title)}</h3>
        <p class="meta">${kindLabels[source.kind]} · ${lines.length} 行${
          source.url ? ` · ${escapeHtml(source.url)}` : ''
        }</p>
        <ol>${lines
          .map(
            (line) =>
              `<li><span class="line-no">${line.line}</span><span>${escapeHtml(
                line.text,
              )}</span></li>`,
          )
          .join('')}</ol>
      </article>`;
        })
        .join('')
    : '<p class="empty">没有来源材料。</p>';

  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
  <title>GEO 审核报告</title>
  <style>
    :root { color-scheme: light; background: #f3f1ea; color: #1b2927; }
    * { box-sizing: border-box; }
    body { margin: 0; font: 13px/1.6 'Microsoft YaHei UI', 'PingFang SC', system-ui, sans-serif; }
    main { width: min(100%, 880px); margin-inline: auto; padding: clamp(16px, 5vw, 48px); background: #fffefa; }
    h1, h2, h3, p, ul, ol, dl, dd { margin: 0; }
    header.cover { border-block-end: 3px solid #14485a; padding-block-end: 18px; }
    .kicker { color: #8a5a33; font-size: 12px; font-weight: 700; letter-spacing: .08em; }
    h1 { margin-block: 6px 10px; font-size: clamp(24px, 5.5vw, 38px); line-height: 1.2; color: #123c4b; }
    .lead { color: #4d5b56; max-width: 68ch; }
    dl.summary { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 10px; margin-block-start: 18px; }
    dl.summary div { border-block-start: 2px solid #c9d4cf; padding-block-start: 7px; }
    dl.summary dt { color: #5c6a64; font-size: 11px; }
    dl.summary dd { font-size: 19px; font-weight: 700; color: #14485a; }
    section { margin-block-start: 30px; }
    h2 { margin-block-end: 12px; font-size: 18px; color: #14485a; border-block-end: 1px solid #d7ddd8; padding-block-end: 6px; }
    h3 { font-size: 14px; }
    article.question, article.conflict, article.source { border: 1px solid #d7ddd8; border-radius: 6px; padding: 11px 13px; margin-block-end: 10px; break-inside: avoid; }
    article.question[data-status='missing'] { border-inline-start: 4px solid #a33d2a; }
    article.question[data-status='ambiguous'] { border-inline-start: 4px solid #9a6414; }
    article.question[data-status='supported'] { border-inline-start: 4px solid #1d6b54; }
    article.question h3 { display: flex; flex-wrap: wrap; gap: 7px; align-items: baseline; }
    .index { color: #8a9691; font: 700 11px/1 ui-monospace, Consolas, monospace; }
    .question-text { flex: 1 1 18rem; }
    .status { color: #4d5b56; font-size: 11px; font-weight: 700; }
    .reason { color: #4d5b56; margin-block-start: 4px; }
    ul.cites, article.conflict ul { list-style: none; padding: 0; margin-block-start: 8px; display: grid; gap: 6px; }
    ul.cites li, article.conflict li { display: grid; gap: 2px; padding-inline-start: 9px; border-inline-start: 2px solid #b9cfc8; }
    ul.cites b, article.conflict b { color: #14485a; font-size: 11px; }
    .warn { margin-block-start: 8px; padding: 7px 9px; background: #fbf0e8; color: #7a3f22; border-inline-start: 3px solid #b45c37; }
    .empty { color: #6a7772; font-style: italic; }
    ul.review { list-style: none; padding: 0; display: grid; gap: 8px; }
    ul.review li { border: 1px solid #d7ddd8; border-radius: 5px; padding: 9px 11px; break-inside: avoid; }
    ul.review li[data-status='open'] { border-inline-start: 4px solid #9a6414; }
    ul.review li[data-status='resolved'] { border-inline-start: 4px solid #1d6b54; }
    ul.review li[data-status='ignored'] { border-inline-start: 4px solid #8a9691; opacity: .82; }
    .tag { color: #5c6a64; font-size: 11px; margin-inline-end: 6px; }
    ul.review b { margin-inline-end: 7px; }
    .note { color: #5c6a64; margin-block-start: 4px; }
    .progress { color: #4d5b56; margin-block-end: 6px; }
    ul.actions { list-style: none; padding: 0; display: grid; gap: 5px; }
    ul.actions li { display: flex; gap: 8px; }
    ul.actions li[data-done='true'] span:last-child { color: #6a7772; text-decoration: line-through; }
    .check { color: #14485a; font-weight: 700; }
    .source .meta { color: #5c6a64; font-size: 11px; margin-block: 3px 7px; }
    .source ol { list-style: none; padding: 0; display: grid; gap: 2px; font-size: 12px; }
    .source li { display: grid; grid-template-columns: 2.2em minmax(0, 1fr); gap: 6px; }
    .line-no { color: #8a9691; font: 11px/1.6 ui-monospace, Consolas, monospace; text-align: end; }
    footer { margin-block-start: 28px; padding-block-start: 10px; border-block-start: 1px solid #d7ddd8; color: #6a7772; font-size: 11px; }
    @media (max-width: 560px) {
      dl.summary { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    }
    @media print {
      :root { background: #fff; }
      @page { margin: 14mm; }
      main { width: 100%; padding: 0; background: #fff; }
      article.question, article.conflict, article.source, ul.review li { break-inside: avoid; }
      h2 { break-after: avoid; }
    }
  </style>
</head>
<body>
  <main>
    <header class="cover">
      <p class="kicker">GEO 员工 · 本地审核报告</p>
      <h1>问题引用地图与优化清单</h1>
      <p class="lead">本报告只依据用户粘贴的 ${audit.sources.length} 份材料（共 ${lineCount} 行原文）生成，不包含外部检索结果，也不代表任何搜索引擎或生成式引擎的实际排名。</p>
      <dl class="summary">
        <div><dt>问题</dt><dd>${analysis.questions.length}</dd></div>
        <div><dt>有据可引</dt><dd>${analysis.counts.supported}</dd></div>
        <div><dt>表述含糊</dt><dd>${analysis.counts.ambiguous}</dd></div>
        <div><dt>缺少答案</dt><dd>${analysis.counts.missing}</dd></div>
      </dl>
    </header>
    <section>
      <h2>一、问题引用地图</h2>
      ${questions}
    </section>
    <section>
      <h2>二、来源口径不一致</h2>
      ${conflicts}
    </section>
    <section>
      <h2>三、待复核事项</h2>
      ${review}
    </section>
    <section>
      <h2>四、行动清单</h2>
      ${actions}
    </section>
    <section>
      <h2>五、来源材料原文</h2>
      ${sources}
    </section>
    <footer>本报告由 GEO 员工根据上述用户提供的原文在本地生成。修改材料或清单后，请重新导出。</footer>
  </main>
</body>
</html>
`;
}
