import { saveBlobDownload } from '../../shell/documentPreview';

export const maxCsvBytes = 80 * 1024;
const maxRows = 300;
const maxColumns = 24;

export type CsvRow = { line: number; cells: string[] };
export type CsvTable = { headers: string[]; rows: CsvRow[] };

export function readCsv(source: string): CsvTable {
  if (new TextEncoder().encode(source).byteLength > maxCsvBytes) {
    throw new Error('CSV 最多 80 KiB，请拆分文件后导入。');
  }
  if (source.includes('\0')) throw new Error('CSV 包含空字节，请以 UTF-8 编码保存后重试。');

  const text = source.replace(/^\ufeff/, '').replace(/\r\n?/g, '\n');
  const records: CsvRow[] = [];
  let line = 1;
  let startLine = 1;
  let row: string[] = [];
  let cell = '';
  let quote: 'open' | 'closed' | null = null;

  function finishCell() {
    if (row.length === maxColumns) throw new Error('CSV 最多支持 24 列。');
    row.push(cell);
    cell = '';
    quote = null;
  }

  function finishRow() {
    finishCell();
    if (row.some((value) => value.trim())) {
      if (records.length > maxRows) throw new Error('CSV 最多支持 300 行数据。');
      records.push({ line: startLine, cells: row });
    }
    row = [];
  }

  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (quote === 'open') {
      if (char === '"' && text[index + 1] === '"') {
        cell += '"';
        index += 1;
      } else if (char === '"') {
        quote = 'closed';
      } else {
        cell += char;
        if (char === '\n') line += 1;
      }
    } else if (char === ',') {
      finishCell();
    } else if (char === '\n') {
      finishRow();
      line += 1;
      startLine = line;
    } else if (char === '"' && quote === null && !cell) {
      quote = 'open';
    } else if (char === '"' || quote === 'closed') {
      throw new Error('第 ' + line + ' 行引号格式错误。');
    } else {
      cell += char;
    }
  }
  if (quote === 'open') throw new Error('第 ' + startLine + ' 行的引号没有闭合。');
  if (cell || row.length || quote === 'closed') finishRow();

  const headings = records.shift();
  if (!headings || !records.length) throw new Error('CSV 需要表头和至少一行数据。');
  const headers = headings.cells.map((header) => header.trim());
  if (headers.some((header) => !header || header.length > 80)) {
    throw new Error('列名不能为空，最多 80 字。');
  }
  if (new Set(headers).size !== headers.length) throw new Error('列名重复，请修改表头。');
  for (const record of records) {
    if (record.cells.length !== headers.length) {
      throw new Error('第 ' + record.line + ' 行列数与表头不一致。');
    }
  }
  return { headers, rows: records };
}

export function requiredColumns(table: CsvTable, fields: string[]): number[] {
  return fields.map((field) => {
    const index = table.headers.indexOf(field);
    if (index < 0) throw new Error('缺少列「' + field + '」。');
    return index;
  });
}

function csvField(value: string | number) {
  const raw = String(value);
  const safe =
    typeof value === 'string' && (/^\s*[=+\-@]/.test(raw) || /^[\t\r\n]/.test(raw))
      ? "'" + raw
      : raw;
  return '"' + safe.replace(/"/g, '""') + '"';
}

export function csvText(rows: readonly (readonly (string | number)[])[]) {
  return '\ufeff' + rows.map((row) => row.map(csvField).join(',')).join('\r\n') + '\r\n';
}

export function downloadCsv(name: string, rows: readonly (readonly (string | number)[])[]) {
  saveBlobDownload(new Blob([csvText(rows)], { type: 'text/csv;charset=utf-8' }), name);
}

export async function readCsvFile(file: File) {
  if (file.size > maxCsvBytes) throw new Error('CSV 最多 80 KiB，请拆分文件后导入。');
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
  } catch {
    throw new Error('无法读取文本，请以 UTF-8 编码保存 CSV。');
  }
}

export function checkAppStateSize(state: Record<string, unknown>) {
  if (new TextEncoder().encode(JSON.stringify(state)).byteLength > 250 * 1024) {
    throw new Error('当前资料与记录超出应用存档上限。请缩小资料范围后保存。');
  }
}
