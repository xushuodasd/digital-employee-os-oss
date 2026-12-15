import { LEAD_STATUSES, formatActionTime, type Campaign, type CampaignMaterial } from './campaign';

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

function filePart(value: string, fallback: string) {
  const cleaned = value
    .replace(/[<>:"/\\|?*\p{Cc}]/gu, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 64);
  return cleaned || fallback;
}

export function materialFileName(title: string): string {
  return `分发稿-${filePart(title, '未命名')}.html`;
}

export function taskFileName(campaignName: string): string {
  return `跟进任务-${filePart(campaignName, '投放活动')}.html`;
}

/** A self-contained distribution copy. Nothing in this document is sent. */
export function materialDocument(campaignName: string, material: CampaignMaterial): string {
  const title = escapeHtml(material.title || '未命名分发稿');
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="light">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
  <title>${title}</title>
  <style>
    :root { color-scheme: light; background: #f4ede2; color: #2c241f; }
    * { box-sizing: border-box; }
    body { margin: 0; font: 14px/1.7 'Microsoft YaHei UI', 'PingFang SC', system-ui, sans-serif; }
    main { width: min(100%, 760px); margin-inline: auto; padding: clamp(16px, 5vw, 48px); }
    article { background: #fffdf8; border: 1px solid #dbcdbb; border-top: 6px solid #a94d2b; border-radius: 12px; padding: clamp(20px, 5vw, 44px); box-shadow: 0 16px 42px #4a2d1f12; }
    h1, h2, p { margin: 0; }
    .kicker { color: #a94d2b; font-size: 11px; font-weight: 800; letter-spacing: .16em; }
    h1 { margin-block: 8px 10px; font-size: clamp(25px, 6vw, 40px); line-height: 1.2; overflow-wrap: anywhere; }
    .campaign { color: #7a6a5f; font-size: 12px; }
    .rule { height: 1px; margin-block: 22px; background: #dbcdbb; }
    .body { white-space: pre-wrap; overflow-wrap: anywhere; font-size: clamp(15px, 2.2vw, 17px); line-height: 1.9; }
    footer { margin-block-start: 26px; padding-block-start: 14px; border-block-start: 1px dashed #dbcdbb; color: #7a6a5f; font-size: 11px; }
    @media print {
      :root { background: #fff; }
      body { background: #fff; }
      main { width: 100%; padding: 0; }
      article { border: 0; box-shadow: none; padding: 0; }
    }
  </style>
</head>
<body>
  <main>
    <article>
      <p class="kicker">投放分发稿 · ${escapeHtml(material.channel)}</p>
      <h1>${title}</h1>
      <p class="campaign">活动：${escapeHtml(campaignName.trim() || '未命名投放活动')}</p>
      <div class="rule"></div>
      <div class="body">${escapeHtml(material.body)}</div>
      <footer>本文件由「投放员工」在浏览器本地生成，未发送到短信、邮件、企业微信或任何外部服务。请按联系人的同意情况人工分发。</footer>
    </article>
  </main>
</body>
</html>
`;
}

/** A local handoff sheet for the operational queue. */
export function taskSheetDocument(campaign: Campaign): string {
  const counts = LEAD_STATUSES.map(
    (status) => `${status} ${campaign.leads.filter((lead) => lead.status === status).length}`,
  ).join(' · ');
  const rows = campaign.leads
    .map((lead) => {
      const next = lead.nextActionAt ? formatActionTime(lead.nextActionAt) : '未安排';
      return `<tr>
        <td data-label="联系人"><strong>${escapeHtml(lead.contactName)}</strong>${lead.company ? `<br><span class="muted">${escapeHtml(lead.company)}</span>` : ''}</td>
        <td data-label="渠道与收件人">${escapeHtml(lead.channel)}<br><span class="muted">${escapeHtml(lead.recipient)}</span></td>
        <td data-label="联系同意">${escapeHtml(lead.consent)}</td>
        <td data-label="线索状态">${escapeHtml(lead.status)}</td>
        <td data-label="下次动作">${escapeHtml(next)}</td>
        <td data-label="负责人">${escapeHtml(lead.assignee)}</td>
        <td data-label="来源">${escapeHtml(lead.source) || '—'}</td>
        <td data-label="备注" class="note">${escapeHtml(lead.note) || '—'}</td>
      </tr>`;
    })
    .join('');
  const materials = campaign.materials
    .map(
      (material) =>
        `<li><strong>${escapeHtml(material.title)}</strong><span>${escapeHtml(material.channel)}</span></li>`,
    )
    .join('');

  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="light">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
  <title>跟进任务 · ${escapeHtml(campaign.name)}</title>
  <style>
    :root { color-scheme: light; background: #f4ede2; color: #2c241f; }
    * { box-sizing: border-box; }
    body { margin: 0; font: 12px/1.55 'Microsoft YaHei UI', 'PingFang SC', system-ui, sans-serif; }
    main { width: min(100%, 1120px); margin-inline: auto; padding: clamp(14px, 4vw, 42px); }
    header { padding-block-end: 16px; border-block-end: 4px solid #a94d2b; }
    h1, h2, p { margin: 0; }
    h1 { font-size: clamp(24px, 4vw, 36px); line-height: 1.2; overflow-wrap: anywhere; }
    h2 { margin-block: 24px 8px; font-size: 15px; }
    .kicker { color: #a94d2b; font-size: 11px; font-weight: 800; letter-spacing: .16em; }
    .summary { margin-block-start: 7px; color: #6f5d50; font-variant-numeric: tabular-nums; }
    .notice { margin-block-start: 10px; color: #7a6a5f; font-size: 11px; }
    table { width: 100%; border-collapse: collapse; background: #fffdf8; border: 1px solid #dbcdbb; }
    th, td { padding: 8px 7px; border-block-end: 1px solid #e7dccf; text-align: left; vertical-align: top; overflow-wrap: anywhere; }
    thead { background: #eee2d3; }
    th { font-size: 10px; letter-spacing: .04em; white-space: nowrap; }
    tbody tr:last-child td { border-block-end: 0; }
    .muted { color: #7a6a5f; font-size: 10.5px; }
    .note { white-space: pre-wrap; }
    .empty { padding: 20px; color: #7a6a5f; text-align: center; }
    ul { display: grid; gap: 6px; margin: 0; padding: 0; list-style: none; }
    li { display: flex; justify-content: space-between; gap: 12px; padding: 8px 10px; background: #fffdf8; border: 1px solid #dbcdbb; }
    li span { color: #7a6a5f; white-space: nowrap; }
    footer { margin-block-start: 26px; padding-block-start: 12px; border-block-start: 1px dashed #dbcdbb; color: #7a6a5f; font-size: 11px; }
    @media (max-width: 720px) {
      thead { display: none; }
      table, tbody, tr, td { display: block; width: 100%; }
      table { border: 0; background: transparent; }
      tr { margin-block-end: 10px; padding: 7px 10px; background: #fffdf8; border: 1px solid #dbcdbb; border-radius: 8px; }
      td { display: grid; grid-template-columns: 7.5em minmax(0, 1fr); gap: 8px; padding: 4px 0; border: 0; }
      td::before { content: attr(data-label); color: #7a6a5f; font-size: 10.5px; font-weight: 700; }
      tbody tr:last-child td { border-block-end: 0; }
    }
    @media print {
      :root { background: #fff; }
      main { width: 100%; padding: 0; }
      table { border-color: #bbb; }
    }
  </style>
</head>
<body>
  <main>
    <header>
      <p class="kicker">投放员工 · 本地导出</p>
      <h1>${escapeHtml(campaign.name)}</h1>
      <p class="summary">${campaign.leads.length} 条线索 · ${escapeHtml(counts)}</p>
      <p class="notice">本清单由浏览器本地生成，未发送任何消息。状态变更和邀约记录均需在「投放员工」内人工保存。</p>
    </header>
    <section>
      <h2>跟进任务</h2>
      <table>
        <thead><tr>
          <th scope="col">联系人</th><th scope="col">渠道与收件人</th><th scope="col">联系同意</th>
          <th scope="col">线索状态</th><th scope="col">下次动作</th><th scope="col">负责人</th>
          <th scope="col">来源</th><th scope="col">备注</th>
        </tr></thead>
        <tbody>${rows || '<tr><td class="empty" colspan="8">队列中还没有线索</td></tr>'}</tbody>
      </table>
    </section>
    ${
      materials
        ? `<section><h2>分发稿</h2><ul>${materials}</ul></section>`
        : '<section><h2>分发稿</h2><p class="muted">还没有保存分发稿。</p></section>'
    }
    <footer>导出文件仅用于本地交接与复核。发送前请再次核对收件人、联系同意状态和下次动作时间。</footer>
  </main>
</body>
</html>
`;
}
