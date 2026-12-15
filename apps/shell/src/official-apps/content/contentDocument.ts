import {
  campaigns,
  channels,
  charCount,
  isSafeImageDataUrl,
  type ContentAsset,
  type ContentSnapshot,
  type ContentState,
} from './content';

const entities: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (character) => entities[character]!);
}

function escapeAttribute(text: string): string {
  return escapeHtml(text).replace(/\n/g, '&#10;');
}

export function contentFileName(productName: string): string {
  const base = productName.trim() || '未命名产品';
  return '内容方案-' + base.replace(/[<>:"/\\|?*\p{Cc}]/gu, '_').slice(0, 80) + '.html';
}

function textBlock(value: string, className = 'body'): string {
  return `<p class="${className}">${escapeHtml(value)}</p>`;
}

function channelSection(state: ContentState): string {
  return channels
    .map((channel) => {
      const draft = state.drafts[channel.id];
      const fields = channel.fields
        .filter((field) => field.required || draft[field.key])
        .map((field) => {
          const value = draft[field.key];
          const count = charCount(value);
          const content =
            field.key === 'body' ? textBlock(value) : `<p class="line">${escapeHtml(value)}</p>`;
          return `<section class="field">
            <h4>${escapeHtml(field.label)}<span>${count} / ${field.limit} 字符</span></h4>
            ${content}
          </section>`;
        })
        .join('');
      return `<article class="channel" data-channel="${channel.id}">
        <header>
          <h3>${escapeHtml(channel.name)}</h3>
          <p class="constraint">${escapeHtml(channel.constraint)}</p>
        </header>
        ${fields}
      </article>`;
    })
    .join('');
}

function assetSection(asset: ContentAsset): string {
  const image =
    asset.dataUrl && isSafeImageDataUrl(asset.dataUrl)
      ? `<figure>
          <img src="${escapeAttribute(asset.dataUrl)}" alt="${escapeAttribute(asset.altText)}">
          <figcaption>${escapeHtml(asset.fileName)}</figcaption>
        </figure>`
      : '<p class="empty">未选择本地图片；以下为文字配图方案。</p>';
  return `<section class="asset">
    <h2>配图方案</h2>
    ${image}
    <dl>
      <dt>配图说明</dt><dd>${escapeHtml(asset.description) || '<span class="empty">待补充</span>'}</dd>
      <dt>替代文本</dt><dd>${escapeHtml(asset.altText) || '<span class="empty">待补充</span>'}</dd>
    </dl>
  </section>`;
}

/** Plain-text summary for the archive list; the export escapes its own fields. */
export function snapshotSummary(snapshot: ContentSnapshot): string {
  return channels
    .map((channel) => {
      const draft = snapshot.drafts[channel.id];
      const value = (channel.id === 'weibo' ? draft.body : draft.title).trim();
      return `${channel.name}：${value ? value.slice(0, 20) : '未填写'}`;
    })
    .join('；');
}

/**
 * Builds the exported HTML from the exact drafts shown in the editor. The
 * wording is deterministic; the document says so instead of implying that a
 * model or a graphic was generated.
 */
export function contentDocument(state: ContentState): string {
  const { brief, asset } = state;
  const title = escapeHtml(brief.productName || '内容方案');
  const campaign = campaigns[brief.campaign];
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
  <title>${title} · 内容方案</title>
  <style>
    :root { color-scheme: light; background: #f3ecdf; color: #241c18; }
    * { box-sizing: border-box; }
    body { margin: 0; font: 14px/1.65 'Microsoft YaHei UI', 'PingFang SC', system-ui, sans-serif; }
    main { width: min(100%, 880px); margin-inline: auto; padding: clamp(18px, 5vw, 52px); overflow-wrap: anywhere; }
    body::before { content: ''; position: fixed; inset: 0 auto auto 0; width: 100%; height: 5px; background: #b4452f; }
    header.masthead { padding-block: 8px 20px; border-block-end: 2px solid #241c18; }
    .kicker { color: #b4452f; font-size: 11px; font-weight: 700; letter-spacing: .18em; }
    h1, h2, h3, h4, p, dl, dd, figure { margin: 0; }
    h1 { font: 700 clamp(26px, 6vw, 42px)/1.2 'Songti SC', 'SimSun', serif; margin-block-start: 4px; }
    .byline { color: #6e6157; }
    .brief { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: 6px 16px; margin-block: 18px; padding: 14px 16px; background: #fffaf2; border: 1px solid #d9cbb9; }
    .brief dt { color: #6e6157; }
    .brief dd { font-weight: 600; }
    .source { white-space: pre-wrap; }
    .channels { display: grid; gap: 18px; margin-block: 26px; }
    .channel { background: #fffaf2; border: 1px solid #d9cbb9; border-block-start: 4px solid var(--channel); }
    .channel[data-channel='wechat'] { --channel: #2f7a5d; }
    .channel[data-channel='xiaohongshu'] { --channel: #c0354a; }
    .channel[data-channel='weibo'] { --channel: #b2661d; }
    .channel > header { padding: 12px 16px; border-block-end: 1px dashed #d9cbb9; }
    h3 { font: 700 22px/1.3 'Songti SC', 'SimSun', serif; }
    .constraint { color: #6e6157; font-size: 12px; }
    .field { padding: 12px 16px 14px; }
    h4 { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 4px 12px; font-size: 12px; color: #6e6157; }
    h4 span { font-weight: 400; font-variant-numeric: tabular-nums; }
    .line { font-weight: 600; font-size: 17px; }
    .body { white-space: pre-wrap; margin-block-start: 4px; }
    .asset { margin-block-start: 26px; padding: 16px; background: #fffaf2; border: 1px solid #d9cbb9; }
    .asset h2 { font: 700 20px/1.3 'Songti SC', 'SimSun', serif; margin-block-end: 10px; }
    figure { margin-block: 0 12px; }
    figure img { display: block; max-width: 100%; max-height: 300px; object-fit: contain; border: 1px solid #d9cbb9; background: #fff; }
    figcaption { color: #6e6157; font-size: 12px; margin-block-start: 4px; }
    .asset dl { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: 5px 16px; }
    .asset dt { color: #6e6157; }
    .asset dd { white-space: pre-wrap; }
    .empty { color: #85776b; }
    footer { margin-block-start: 24px; padding-block-start: 12px; border-block-start: 1px solid #d9cbb9; color: #85776b; font-size: 12px; }
    @media (max-width: 460px) {
      main { padding: 16px; }
      .brief, .asset dl { grid-template-columns: minmax(0, 1fr); gap: 2px; }
      .brief dt, .asset dt { margin-block-start: 6px; }
    }
    @media print {
      @page { margin: 16mm; }
      body { background: #fff; }
      body::before { display: none; }
      main { width: 100%; padding: 0; }
      .channel, .asset { break-inside: avoid; }
    }
  </style>
</head>
<body>
  <main>
    <header class="masthead">
      <p class="kicker">内容员工 · 本地产出</p>
      <h1>${title}</h1>
      <p class="byline">三渠道稿件与配图方案</p>
    </header>
    <dl class="brief">
      <dt>品牌</dt><dd>${escapeHtml(brief.brandName)}</dd>
      <dt>产品</dt><dd>${escapeHtml(brief.productName)}</dd>
      <dt>活动</dt><dd>${escapeHtml(campaign.label)} · ${escapeHtml(brief.campaignName)}</dd>
      <dt>目标受众</dt><dd>${escapeHtml(brief.audience)}</dd>
      ${brief.callToAction ? `<dt>行动入口</dt><dd>${escapeHtml(brief.callToAction)}</dd>` : ''}
    </dl>
    <section id="channels">
      <h2>分渠道稿件</h2>
      <div class="channels">${channelSection(state)}</div>
    </section>
    ${assetSection(asset)}
    <section class="source-note">
      <h2>资料来源与授权</h2>
      ${textBlock(brief.sourceNote, 'source')}
      <h2>原始资料</h2>
      ${textBlock(brief.keyPoints, 'source')}
    </section>
    <footer>
      本文件由内容员工按填写资料和固定模板整理，未调用生成模型；配图为操作者选择的本地文件或文字方案，应用不生成图片。发布前请按渠道规则和品牌授权复核。
    </footer>
  </main>
</body>
</html>
`;
}
