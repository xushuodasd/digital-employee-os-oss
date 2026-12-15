import { meetingDateLabel, type MeetingNote, type ParsedLine } from './meeting';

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

function clipSource(text: string) {
  return text.length > 150 ? `${text.slice(0, 149)}…` : text;
}

function citation(line: number, byLine: Map<number, ParsedLine>) {
  const source = byLine.get(line);
  if (!source) return '';
  const detail = [source.time, source.speaker].filter(Boolean).join(' · ');
  return `<span class="citation">第 ${source.line} 行${detail ? ` · ${escapeHtml(detail)}` : ''}「${escapeHtml(clipSource(source.text))}」</span>`;
}

export function meetingFileName(title: string) {
  const safe = title
    .trim()
    .replace(/[<>:"/\\|?*\p{Cc}]/gu, '_')
    .slice(0, 80);
  return `会议纪要-${safe || '未命名'}.html`;
}

// The downloaded file is self-contained and uses the same restricted policy as
// the in-window previews: no scripts, no external resources, no form actions.
export function meetingDocument(note: MeetingNote, lines: ParsedLine[]) {
  const byLine = new Map(lines.map((line) => [line.line, line] as const));
  const speakers = new Set(lines.flatMap((line) => (line.speaker ? [line.speaker] : [])));
  const date = meetingDateLabel(note.date);

  const topics = note.topics.length
    ? `<ol class="topics">${note.topics
        .map(
          (topic) => `<li><h3>${escapeHtml(topic.title)}</h3>${citation(topic.line, byLine)}</li>`,
        )
        .join('')}</ol>`
    : '<p class="empty">本次纪要没有单独列出议题。</p>';

  const decisions = note.decisions.length
    ? `<ol class="decisions">${note.decisions
        .map(
          (decision) =>
            `<li><p>${escapeHtml(decision.text)}</p>${citation(decision.line, byLine)}</li>`,
        )
        .join('')}</ol>`
    : '<p class="empty">本次纪要没有收录决定。</p>';

  const actions = note.actions.length
    ? `<div class="table-wrap"><table>
        <thead><tr>
          <th scope="col">行动项</th><th scope="col">负责人</th>
          <th scope="col">期限</th><th scope="col">来源</th>
        </tr></thead>
        <tbody>${note.actions
          .map(
            (action) => `<tr>
              <th scope="row">${escapeHtml(action.title)}</th>
              <td>${escapeHtml(action.owner) || '<span class="empty">待分配</span>'}</td>
              <td>${escapeHtml(action.due) || '<span class="empty">待确认</span>'}</td>
              <td class="source">${citation(action.line, byLine) || '<span class="empty">手动添加</span>'}</td>
            </tr>`,
          )
          .join('')}</tbody>
      </table></div>`
    : '<p class="empty">本次纪要没有收录行动项。</p>';

  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
  <title>${escapeHtml(note.title || '会议纪要')}</title>
  <style>
    :root { color-scheme: light; background: #f2efe6; color: #22322e; }
    * { box-sizing: border-box; }
    body { margin: 0; font: 14px/1.65 'Microsoft YaHei UI', 'PingFang SC', system-ui, sans-serif; }
    main { width: min(100%, 820px); margin-inline: auto; background: #fffdf7; padding: clamp(20px, 6vw, 54px); overflow-wrap: anywhere; }
    h1, h2, h3, p, ol { margin: 0; }
    h1, h2, h3 { font-family: 'Songti SC', 'STSong', 'SimSun', serif; line-height: 1.28; }
    header { padding-block-end: 20px; border-block-end: 3px solid #1f6f64; }
    h1 { font-size: clamp(24px, 6vw, 36px); }
    .date { margin-block-start: 7px; color: #5e6b65; }
    .lede { margin-block-start: 8px; color: #5e6b65; font-size: 12px; }
    section { margin-block: 22px; }
    h2 { font-size: 18px; padding-block-end: 5px; border-block-end: 2px solid #1f6f64; }
    .topics, .decisions { padding-inline-start: 1.4em; }
    .topics li, .decisions li { margin-block: 10px; break-inside: avoid; }
    .topics h3 { font-size: 15px; }
    .decisions p { white-space: pre-wrap; }
    .citation { display: block; margin-block-start: 3px; color: #637169; font-size: 11.5px; line-height: 1.45; }
    .table-wrap { overflow-x: auto; }
    table { width: 100%; border-collapse: collapse; table-layout: fixed; font-size: 12.5px; }
    th, td { padding: 8px 6px; border-block-end: 1px solid #d8d2c4; text-align: left; vertical-align: top; }
    thead { background: #edf2ed; }
    thead th { font-size: 11px; }
    thead th:first-child { width: 34%; }
    thead th:nth-child(2) { width: 15%; }
    thead th:nth-child(3) { width: 17%; }
    tbody th { font-weight: 650; }
    .source .citation { margin: 0; }
    .empty { color: #7b857f; font-size: 12px; font-weight: 400; }
    footer { margin-block-start: 28px; padding-block-start: 12px; border-block-start: 1px solid #d8d2c4; color: #637169; font-size: 11.5px; }
    @media (max-width: 420px) {
      main { padding-inline: 16px; }
      table { font-size: 11px; }
      th, td { padding-inline: 3px; }
    }
    @media print {
      :root { background: #fff; }
      @page { margin: 16mm; }
      main { width: 100%; padding: 0; }
      section, li, tr { break-inside: avoid; }
      h2 { break-after: avoid; }
    }
  </style>
</head>
<body>
  <main>
    <header>
      <h1>${escapeHtml(note.title || '会议纪要')}</h1>
      ${date ? `<p class="date">${escapeHtml(date)}</p>` : ''}
      <p class="lede">依据 ${lines.length} 行导入文字稿整理${speakers.size ? `，识别到 ${speakers.size} 位发言人` : ''}。${note.transcript ? '' : '本纪要未关联文字稿。'}</p>
    </header>
    <section><h2>议题</h2>${topics}</section>
    <section><h2>决定</h2>${decisions}</section>
    <section><h2>行动项</h2>${actions}</section>
    <footer>本纪要由编辑者依据导入文字稿核对。音频未上传，也未进行音频转写；文字稿与核对结果保存在当前账号的应用数据中，原始表达以文字稿为准。</footer>
  </main>
</body>
</html>
`;
}
