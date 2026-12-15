import { formatFormulaNumber, type TableEvaluation } from './formula';
import { parseNumberText, type Table, type TableRow } from './table';

const DANGEROUS_PREFIX = /^\s*[=+\-@]/;

/**
 * Quotes one CSV field and neutralises spreadsheet formula injection. Values
 * that begin with `=`, `+`, `-` or `@` (even after whitespace) are prefixed
 * with an apostrophe so a spreadsheet shows them as text instead of running
 * them as a formula. Number and formula columns are validated numeric values
 * and are written without that protection.
 */
export function csvField(value: string): string {
  let text = value;
  if (DANGEROUS_PREFIX.test(text)) text = `'${text}`;
  if (/[",\r\n]/.test(text) || /^\s|\s$/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

export function tableCsv(table: Table, rows: TableRow[], evaluation: TableEvaluation): string {
  const lines = [table.fields.map((field) => csvField(field.name)).join(',')];
  for (const row of rows) {
    lines.push(
      table.fields
        .map((field) => {
          if (field.type === 'formula') {
            const result = evaluation.formulas[field.id]?.[row.id];
            return result?.ok ? formatFormulaNumber(result.value) : '';
          }
          const raw = row.values[field.id] ?? '';
          if (field.type === 'number') {
            const number = parseNumberText(raw);
            return number === null ? '' : String(number);
          }
          return csvField(raw);
        })
        .join(','),
    );
  }
  return `${lines.join('\r\n')}\r\n`;
}

export function csvFileName(docName: string, viewName: string): string {
  const safe = (value: string) =>
    value.replace(/[<>:"/\\|?*\p{Cc}]/gu, '_').slice(0, 60) || '未命名';
  return `多维表格-${safe(docName)}-${safe(viewName)}.csv`;
}
