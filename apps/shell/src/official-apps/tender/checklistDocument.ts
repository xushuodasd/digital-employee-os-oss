import { categoryLabels, evidenceLabels, type Tender } from './tender';

const csvHeader = [
  '序号',
  '类别',
  '响应事项',
  '证据状态',
  '证据说明',
  '负责人',
  '截止日期',
  '备注',
  '原文摘录',
  '材料',
  '行号',
];

function escapeCell(value: string) {
  return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

/** A UTF-8 CSV with a BOM so spreadsheet tools preserve the Chinese columns. */
export function checklistCsv(tender: Tender) {
  const sourceTitles = new Map(
    tender.sources.map((source): [string, string] => [source.id, source.title]),
  );
  const rows = tender.items.map((item, index) => [
    String(index + 1),
    categoryLabels[item.category],
    item.criterion,
    evidenceLabels[item.evidenceStatus],
    item.response,
    item.owner,
    item.dueDate,
    item.note,
    item.citation.text,
    sourceTitles.get(item.citation.sourceId) ?? '',
    String(item.citation.line),
  ]);
  return (
    String.fromCharCode(0xfeff) +
    [csvHeader, ...rows].map((row) => row.map(escapeCell).join(',')).join('\r\n') +
    '\r\n'
  );
}

export function checklistFileName(title: string) {
  const name = (title.trim() || '招标响应清单').replace(/[<>:"/\\|?*\p{Cc}]/gu, '_').slice(0, 100);
  return `招标响应清单-${name}.csv`;
}
