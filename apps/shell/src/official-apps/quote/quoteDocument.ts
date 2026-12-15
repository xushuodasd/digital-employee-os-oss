import { quoteAmount, quoteTotal, type Quote } from './quote';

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

export function quoteFileName(title: string) {
  return '报价-' + title.replace(/[<>:"/\\|?*\p{Cc}]/gu, '_').slice(0, 100) + '.html';
}

// The editable window previews these exact bytes in a sandboxed frame.
export function quoteDocument(quote: Quote) {
  const title = escapeHtml(quote.title || '项目报价单');
  const rows = quote.items.map(
    ({ service, unit, quantity, unitPriceCents }) => `<tr>
      <th scope="row">${escapeHtml(service)}</th>
      <td>${quantity} ${escapeHtml(unit)}</td>
      <td>${quoteAmount(unitPriceCents)}</td>
      <td>${quoteAmount(quantity * unitPriceCents)}</td>
    </tr>`,
  );
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
  <title>${title}</title>
  <style>
    :root { color-scheme: light; background: #fff; color: #17233a; }
    * { box-sizing: border-box; }
    body { margin: 0; font: 13px/1.55 'Microsoft YaHei UI', 'PingFang SC', system-ui, sans-serif; }
    main { width: min(100%, 730px); margin-inline: auto; padding: clamp(14px, 5.5vw, 45px); overflow-wrap: anywhere; }
    header { border-block-start: 5px solid #284c86; padding-block: 13px 20px; }
    h1, h2, p { margin: 0; }
    h1 { font-size: clamp(23px, 6vw, 36px); line-height: 1.2; }
    h2 { font-size: 14px; line-height: 1.25; margin-block-end: 7px; }
    dl { margin-block: 14px 0; display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: 5px 14px; }
    dt, .empty { color: #52637b; }
    dd { margin: 0; font-weight: 600; }
    section { margin-block-end: 18px; }
    .note { white-space: pre-wrap; }
    table { width: 100%; border-collapse: collapse; table-layout: fixed; font-variant-numeric: tabular-nums; }
    th, td { padding: 8px 4px; border-block-end: 1px solid #d7dfeb; text-align: right; vertical-align: top; }
    thead { background: #edf2f9; }
    thead th:first-child { width: 35%; }
    thead th:nth-child(2) { width: 17%; }
    th:first-child { text-align: left; }
    thead th { font-size: 11px; }
    .empty { padding-block: 10px; }
    .total { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 5px 12px; background: #edf2f9; padding: 10px; border-block-end: 2px solid #284c86; break-inside: avoid; }
    .total strong { font-size: clamp(17px, 5vw, 27px); color: #284c86; font-variant-numeric: tabular-nums; }
    @media (max-width: 380px) { table { font-size: 11px; } th, td { padding-inline: 2px; } }
    @media print {
      @page { margin: 16mm; }
      main { width: 100%; padding: 0; }
      thead { display: table-header-group; }
      tr { break-inside: avoid; }
      h2 { break-after: avoid; }
    }
  </style>
</head>
<body>
  <main>
    <header>
      <h1>${title}</h1>
      <dl><dt>报价对象</dt><dd>${escapeHtml(quote.customer) || '待填写'}</dd></dl>
    </header>
    <section>
      <h2>服务范围</h2>
      <p class="note${quote.scope ? '' : ' empty'}">${escapeHtml(quote.scope) || '待填写'}</p>
    </section>
    <section>
      <h2>服务明细</h2>
      <table>
        <thead><tr>
          <th scope="col">服务项目</th><th scope="col">数量</th>
          <th scope="col">单价（元）</th><th scope="col">小计（元）</th>
        </tr></thead>
        <tbody>${rows.join('') || '<tr><td class="empty" colspan="4">待添加服务项目</td></tr>'}</tbody>
      </table>
      <p class="total">报价合计（人民币） <strong>${quoteAmount(quoteTotal(quote))}</strong></p>
    </section>
    ${quote.terms ? `<section><h2>商务条款</h2><p class="note">${escapeHtml(quote.terms)}</p></section>` : ''}
  </main>
</body>
</html>
`;
}
