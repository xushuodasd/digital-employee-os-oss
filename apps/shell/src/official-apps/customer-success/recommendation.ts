import type { Advice, AdviceStatus, CustomerCase, Fixture, Service } from './customer-success';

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

const verdictLabels: Record<Advice['verdict'], string> = {
  eligible: '可办理',
  incomplete: '需补充核实',
  incompatible: '不适用',
};

const statusLabels: Record<AdviceStatus, string> = {
  met: '符合',
  unmet: '不符合',
  unverified: '未核实',
};

function safeNamePart(value: string, fallback: string) {
  const cleaned = value
    .trim()
    .replace(/[<>:"/\\|?*\p{Cc}]/gu, '_')
    .slice(0, 100)
    .replace(/[. ]+$/u, '');
  return cleaned || fallback;
}

export function recommendationFileName(service: Service, customerCase: CustomerCase) {
  const customer = safeNamePart(customerCase.customer, '未命名客户');
  const serviceName = safeNamePart(service.name, '未命名服务');
  return `增值服务建议-${customer}-${serviceName}.html`;
}

/**
 * Produces the exported recommendation. Every user-entered value is escaped;
 * the same advice object shown in the window is rendered here so the exported
 * sources, evidence and unverified marks cannot drift from the screen.
 */
export function recommendationDocument(
  service: Service,
  customerCase: CustomerCase,
  advice: Advice,
  fixture: Fixture,
) {
  const date = new Date().toLocaleDateString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  const tiers = service.tiers.length ? service.tiers.join('、') : '未设置';
  const tierRow = `<tr data-status="${advice.tierStatus}">
      <th scope="row">客户层级在适用范围内</th>
      <td>${escapeHtml(advice.tierNote)}</td>
      <td>${statusLabels[advice.tierStatus]}</td>
      <td>${escapeHtml(service.source || '未填写出处')}</td>
    </tr>`;
  const rows = advice.items.map(
    (item) => `<tr data-status="${item.status}">
      <th scope="row">${escapeHtml(item.label)}${item.note ? `<span class="note">${escapeHtml(item.note)}</span>` : ''}</th>
      <td>${escapeHtml(item.evidence || '未填写')}</td>
      <td>${statusLabels[item.status]}</td>
      <td>${escapeHtml(item.source || '未填写出处')}</td>
    </tr>`,
  );
  const fixtureNote =
    fixture === 'sample'
      ? '<p class="fixture">数据来源：示例数据（虚构），仅用于本地演示。</p>'
      : '';

  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
  <title>增值服务办理建议 · ${escapeHtml(advice.customerName)}</title>
  <style>
    :root { color-scheme: light; background: #fffdf8; color: #26221c; }
    * { box-sizing: border-box; }
    body { margin: 0; font: 13px/1.6 'Microsoft YaHei UI', 'PingFang SC', system-ui, sans-serif; }
    main { width: min(100%, 820px); margin-inline: auto; padding: clamp(16px, 5vw, 46px); overflow-wrap: anywhere; }
    header { border-block-start: 5px solid #8a4b2f; padding-block: 12px 18px; }
    h1, h2, h3, p { margin: 0; }
    h1 { font-size: clamp(23px, 6vw, 34px); line-height: 1.22; }
    h2 { font-size: 16px; line-height: 1.3; margin-block-end: 8px; }
    h3 { font-size: 13px; }
    .kicker { color: #8a4b2f; font-size: 12px; font-weight: 700; letter-spacing: .08em; }
    .meta { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: 4px 16px; margin: 14px 0 0; }
    .meta dt { color: #6e6458; }
    .meta dd { margin: 0; font-weight: 650; }
    .fixture { margin-block-start: 10px; padding: 7px 10px; background: #f6ead9; color: #5d4a33; border-radius: 4px; font-size: 12px; }
    .verdict { margin-block: 16px; padding: 12px 14px; border-inline-start: 4px solid #6e6458; background: #f6f1e8; break-inside: avoid; }
    .verdict.eligible { border-inline-start-color: #2f6b4f; background: #eef5ef; }
    .verdict.incomplete { border-inline-start-color: #8a5a12; background: #fbf3e2; }
    .verdict.incompatible { border-inline-start-color: #a1372c; background: #fbeeec; }
    .verdict .label { font-size: 12px; font-weight: 700; color: #6e6458; letter-spacing: .08em; }
    section { margin-block-end: 20px; }
    table { width: 100%; border-collapse: collapse; table-layout: fixed; font-size: 12px; }
    th, td { padding: 8px 6px; border-block-end: 1px solid #d9cfc0; text-align: start; vertical-align: top; }
    thead { background: #ece5d9; }
    thead th { font-size: 11px; }
    thead th:nth-child(1) { width: 30%; }
    thead th:nth-child(2) { width: 34%; }
    thead th:nth-child(3) { width: 12%; }
    tbody th { font-weight: 650; }
    tbody tr[data-status='met'] td:nth-child(3) { color: #2f6b4f; font-weight: 700; }
    tbody tr[data-status='unmet'] td:nth-child(3) { color: #a1372c; font-weight: 700; }
    tbody tr[data-status='unverified'] td:nth-child(3) { color: #8a5a12; font-weight: 700; }
    .note { display: block; margin-block-start: 3px; color: #8a5a12; font-weight: 400; }
    .warning { margin-block-start: 9px; padding: 8px 10px; background: #fbf3e2; color: #6d4a10; border-radius: 4px; }
    .path, .notes { white-space: pre-wrap; }
    .source { margin-block-start: 4px; color: #6e6458; font-size: 12px; }
    footer { margin-block-start: 24px; padding-block-start: 10px; border-block-start: 1px dashed #d9cfc0; color: #6e6458; font-size: 11px; }
    @media (max-width: 420px) {
      table { font-size: 11px; }
      th, td { padding-inline: 3px; }
    }
    @media print {
      @page { margin: 16mm; }
      main { width: 100%; padding: 0; }
      thead { display: table-header-group; }
      tr, .verdict { break-inside: avoid; }
      h2 { break-after: avoid; }
    }
  </style>
</head>
<body>
  <main>
    <header>
      <p class="kicker">增值服务员工</p>
      <h1>增值服务办理建议</h1>
      <dl class="meta">
        <dt>客户</dt><dd>${escapeHtml(advice.customerName)}</dd>
        <dt>服务</dt><dd>${escapeHtml(advice.serviceName)}</dd>
        <dt>当前层级</dt><dd>${escapeHtml(advice.tier)}</dd>
        <dt>适用层级</dt><dd>${escapeHtml(tiers)}</dd>
        <dt>建议日期</dt><dd>${escapeHtml(date)}</dd>
      </dl>
      ${fixtureNote}
    </header>
    <section class="verdict ${advice.verdict}">
      <p class="label">${verdictLabels[advice.verdict]}</p>
      <h2>${escapeHtml(advice.headline)}</h2>
    </section>
    <section>
      <h2>条件核对</h2>
      <table>
        <thead><tr>
          <th scope="col">条件 / 事实</th>
          <th scope="col">案例情况 / 证据</th>
          <th scope="col">判定</th>
          <th scope="col">依据出处</th>
        </tr></thead>
        <tbody>${tierRow}${rows.join('')}</tbody>
      </table>
      ${advice.unverifiedCount ? `<p class="warning">有 ${advice.unverifiedCount} 项依据尚未核实，办理前需补充确认。</p>` : ''}
    </section>
    <section>
      <h2>下一步跟进</h2>
      <p class="path">${escapeHtml(advice.followUp || '服务目录尚未填写办理路径。')}</p>
      <p class="source">依据：${escapeHtml(advice.source || '未填写出处')}</p>
    </section>
    <section>
      <h2>跟进记录</h2>
      <p class="notes">${escapeHtml(customerCase.notes) || '暂无跟进记录。'}</p>
    </section>
    <footer>本建议由增值服务员工在本地根据服务目录与客户案例生成，未连接外部服务。</footer>
  </main>
</body>
</html>
`;
}
