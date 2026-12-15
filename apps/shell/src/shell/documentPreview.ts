/**
 * Read-only document preview helpers.
 *
 * Only local, already-downloaded bytes are inspected. Nothing here resolves
 * external relationships, evaluates spreadsheet formulas, runs macros or
 * reaches the network. Archives are decompressed with hard size and entry
 * limits so a crafted file cannot expand without bound.
 */

import {
  BUILTIN_NUMBER_FORMATS,
  compileNumberFormat,
  type NumberFormatter,
} from './spreadsheetNumberFormat';

export type PreviewKind = 'text' | 'markdown' | 'pdf' | 'docx' | 'xlsx';

export type PreviewFailure = 'too-large' | 'unsupported' | 'malformed';

export class PreviewError extends Error {
  constructor(
    readonly code: PreviewFailure,
    message: string,
  ) {
    super(message);
    this.name = 'PreviewError';
  }
}

export const MAX_TEXT_PREVIEW_SIZE = 256 * 1024;
export const MAX_DOCUMENT_PREVIEW_SIZE = 4 * 1024 * 1024;
export const MAX_PDF_PREVIEW_SIZE = 16 * 1024 * 1024;

const LIMITS = {
  zipEntries: 512,
  zipEntryBytes: 8 * 1024 * 1024,
  zipNameBytes: 1024,
  xmlChars: 4 * 1024 * 1024,
  docBlocks: 4000,
  docChars: 200_000,
  docTableElements: 12_300, // Up to one full preview table across the entire document.
  tableRows: 300,
  tableColumns: 40,
  tableCellChars: 1000,
  sheetCount: 24,
  sheetRows: 300,
  sheetLastRow: 1_048_576,
  sheetColumns: 40,
  sheetChars: 300_000,
  cellChars: 1000,
  sharedStrings: 20_000,
  sharedStringChars: 200_000,
} as const;

export type DocxBlock =
  | { type: 'heading'; level: number; text: string }
  | { type: 'paragraph'; text: string }
  | { type: 'table'; rows: string[][] };

type WorkbookRow = { number: number; values: string[] };

export type WorkbookSheet = {
  name: string;
  rows: WorkbookRow[];
  truncated: boolean;
};

export type PreviewDocument =
  | { kind: 'text'; text: string }
  | { kind: 'markdown'; text: string }
  | { kind: 'pdf'; blob: Blob }
  | { kind: 'docx'; blocks: DocxBlock[]; truncated: boolean }
  | { kind: 'xlsx'; sheets: WorkbookSheet[]; truncated: boolean };

export function previewSizeLimit(kind: PreviewKind): number {
  switch (kind) {
    case 'pdf':
      return MAX_PDF_PREVIEW_SIZE;
    case 'docx':
    case 'xlsx':
      return MAX_DOCUMENT_PREVIEW_SIZE;
    default:
      return MAX_TEXT_PREVIEW_SIZE;
  }
}

function kindForName(name: string): PreviewKind | null {
  if (/\.(md|markdown)$/i.test(name)) return 'markdown';
  if (/\.pdf$/i.test(name)) return 'pdf';
  if (/\.docx$/i.test(name)) return 'docx';
  if (/\.xlsx$/i.test(name)) return 'xlsx';
  if (/\.(txt|csv|json|log|yaml|yml|xml|html|css|js|ts|py|sh|go)$/i.test(name)) {
    return 'text';
  }
  return null;
}

/**
 * Maps a listed workspace entry to a preview kind. Legacy binary Office
 * formats (`.doc`, `.xls`), unknown extensions and oversized files return
 * `null`, which keeps them on the existing download path.
 */
export function previewKindOf(name: string, size: number): PreviewKind | null {
  if (!Number.isFinite(size) || size < 0) return null;
  const kind = kindForName(name);
  if (!kind) return null;
  return size <= previewSizeLimit(kind) ? kind : null;
}

export async function loadPreview(kind: PreviewKind, blob: Blob): Promise<PreviewDocument> {
  if (blob.size > previewSizeLimit(kind)) {
    throw new PreviewError('too-large', '文件过大，请下载查看。');
  }

  if (kind === 'text') {
    return { kind: 'text', text: await blob.text() };
  }
  if (kind === 'markdown') {
    return { kind: 'markdown', text: await blob.text() };
  }

  const bytes = new Uint8Array(await blob.arrayBuffer());

  if (kind === 'pdf') {
    validatePdf(bytes);
    // Normalise the MIME type instead of trusting the response header.
    return {
      kind: 'pdf',
      blob: new Blob([new Uint8Array(bytes)], { type: 'application/pdf' }),
    };
  }

  const archive = readZip(bytes);
  if (kind === 'docx') {
    const documentXml = await archive.read('word/document.xml');
    if (!documentXml) {
      throw new PreviewError('malformed', '此文档缺少可预览的正文。');
    }
    const parsed = parseDocx(documentXml);
    return { kind: 'docx', blocks: parsed.blocks, truncated: parsed.truncated };
  }

  const parsed = await parseXlsx(archive);
  return { kind: 'xlsx', sheets: parsed.sheets, truncated: parsed.truncated };
}

export function saveBlobDownload(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

function validatePdf(bytes: Uint8Array) {
  const marker = [0x25, 0x50, 0x44, 0x46, 0x2d]; // %PDF-
  if (bytes.length < 8 || marker.some((value, index) => bytes[index] !== value)) {
    throw new PreviewError('malformed', '文件不是有效的 PDF。');
  }
}

/* ------------------------------------------------------------------ */
/* Bounded ZIP reader (stored and deflate entries)                     */
/* ------------------------------------------------------------------ */

const LOCAL_HEADER = 0x04034b50;
const CENTRAL_HEADER = 0x02014b50;
const END_OF_CENTRAL_DIRECTORY = 0x06054b50;

type ZipEntry = {
  method: number;
  flags: number;
  compressedSize: number;
  uncompressedSize: number;
  localOffset: number;
};

type ZipArchive = {
  read(name: string): Promise<Uint8Array | null>;
};

type DecompressionStreamLike = {
  readable: ReadableStream<Uint8Array>;
  writable: WritableStream<Uint8Array>;
};
type DecompressionStreamConstructor = new (format: 'deflate-raw') => DecompressionStreamLike;

function readZip(bytes: Uint8Array): ZipArchive {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const entries = parseCentralDirectory(bytes, view);
  return {
    async read(name: string) {
      const entry = entries.get(name);
      if (!entry) return null;
      return extractEntry(bytes, view, entry);
    },
  };
}

function parseCentralDirectory(bytes: Uint8Array, view: DataView): Map<string, ZipEntry> {
  const eocd = findEndOfCentralDirectory(bytes, view);
  const disk = view.getUint16(eocd + 4, true);
  const centralDisk = view.getUint16(eocd + 6, true);
  const entriesOnDisk = view.getUint16(eocd + 8, true);
  const totalEntries = view.getUint16(eocd + 10, true);
  const centralSize = view.getUint32(eocd + 12, true);
  const centralOffset = view.getUint32(eocd + 16, true);

  if (
    disk !== 0 ||
    centralDisk !== 0 ||
    entriesOnDisk !== totalEntries ||
    totalEntries === 0xffff ||
    centralSize === 0xffffffff ||
    centralOffset === 0xffffffff
  ) {
    throw new PreviewError('unsupported', '不支持此压缩文档结构。');
  }
  if (totalEntries > LIMITS.zipEntries) {
    throw new PreviewError('too-large', '文档条目过多，请下载查看。');
  }
  if (centralOffset + centralSize > eocd || centralOffset + centralSize > bytes.length) {
    throw new PreviewError('malformed', '文档压缩目录不完整。');
  }

  const entries = new Map<string, ZipEntry>();
  const decoder = new TextDecoder('utf-8');
  let offset = centralOffset;

  for (let index = 0; index < totalEntries; index += 1) {
    if (offset + 46 > bytes.length) {
      throw new PreviewError('malformed', '文档压缩目录不完整。');
    }
    if (view.getUint32(offset, true) !== CENTRAL_HEADER) {
      throw new PreviewError('malformed', '文档压缩目录无效。');
    }

    const flags = view.getUint16(offset + 8, true);
    const method = view.getUint16(offset + 10, true);
    const compressedSize = view.getUint32(offset + 20, true);
    const uncompressedSize = view.getUint32(offset + 24, true);
    const nameLength = view.getUint16(offset + 28, true);
    const extraLength = view.getUint16(offset + 30, true);
    const commentLength = view.getUint16(offset + 32, true);
    const localOffset = view.getUint32(offset + 42, true);
    const next = offset + 46 + nameLength + extraLength + commentLength;

    if (
      nameLength === 0 ||
      nameLength > LIMITS.zipNameBytes ||
      next > bytes.length ||
      next < offset
    ) {
      throw new PreviewError('malformed', '文档压缩目录无效。');
    }
    if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff) {
      throw new PreviewError('unsupported', '不支持过大的压缩文档。');
    }
    if (flags & 0x1) {
      throw new PreviewError('unsupported', '不支持加密的压缩文档。');
    }

    const name = decoder.decode(bytes.subarray(offset + 46, offset + 46 + nameLength));
    if (!name || name.includes('\0')) {
      throw new PreviewError('malformed', '文档压缩目录无效。');
    }
    if (entries.has(name)) {
      throw new PreviewError('malformed', '文档压缩目录包含重复条目。');
    }

    entries.set(name, { method, flags, compressedSize, uncompressedSize, localOffset });
    offset = next;
  }

  return entries;
}

function findEndOfCentralDirectory(bytes: Uint8Array, view: DataView): number {
  const minimum = Math.max(0, bytes.length - 22 - 0xffff);
  for (let offset = bytes.length - 22; offset >= minimum; offset -= 1) {
    if (view.getUint32(offset, true) !== END_OF_CENTRAL_DIRECTORY) continue;
    // Ignore signatures that are only part of a trailing archive comment.
    const commentLength = view.getUint16(offset + 20, true);
    if (offset + 22 + commentLength <= bytes.length) return offset;
  }
  throw new PreviewError('malformed', '文件不是有效的压缩文档。');
}

async function extractEntry(
  bytes: Uint8Array,
  view: DataView,
  entry: ZipEntry,
): Promise<Uint8Array> {
  if (entry.flags & 0x1) {
    throw new PreviewError('unsupported', '不支持加密的压缩文档。');
  }
  if (entry.method !== 0 && entry.method !== 8) {
    throw new PreviewError('unsupported', '不支持此压缩方式。');
  }
  if (entry.uncompressedSize > LIMITS.zipEntryBytes) {
    throw new PreviewError('too-large', '文档内容过大，请下载查看。');
  }
  if (entry.localOffset + 30 > bytes.length) {
    throw new PreviewError('malformed', '文档压缩条目不完整。');
  }
  if (view.getUint32(entry.localOffset, true) !== LOCAL_HEADER) {
    throw new PreviewError('malformed', '文档压缩条目无效。');
  }

  const nameLength = view.getUint16(entry.localOffset + 26, true);
  const extraLength = view.getUint16(entry.localOffset + 28, true);
  const start = entry.localOffset + 30 + nameLength + extraLength;
  const end = start + entry.compressedSize;
  if (start < entry.localOffset || end > bytes.length) {
    throw new PreviewError('malformed', '文档压缩条目不完整。');
  }

  if (entry.method === 0) {
    if (entry.compressedSize !== entry.uncompressedSize) {
      throw new PreviewError('malformed', '文档压缩条目无效。');
    }
    return bytes.subarray(start, end);
  }

  return inflateRaw(bytes.subarray(start, end), entry.uncompressedSize);
}

function deflateReader(data: Uint8Array): ReadableStreamDefaultReader<Uint8Array> {
  const Decompression = (globalThis as { DecompressionStream?: DecompressionStreamConstructor })
    .DecompressionStream;
  if (!Decompression) {
    throw new PreviewError('unsupported', '当前环境不支持压缩文档预览。');
  }

  try {
    const source = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(data));
        controller.close();
      },
    });
    return source.pipeThrough(new Decompression('deflate-raw')).getReader();
  } catch {
    throw new PreviewError('unsupported', '当前环境不支持压缩文档预览。');
  }
}

async function inflateRaw(data: Uint8Array, expectedSize: number): Promise<Uint8Array> {
  const reader = deflateReader(data);
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    for (;;) {
      const result = await reader.read();
      if (result.done) break;
      total += result.value.byteLength;
      if (total > expectedSize || total > LIMITS.zipEntryBytes) {
        try {
          await reader.cancel();
        } catch {
          // The stream may already be errored; the size failure is what matters.
        }
        throw new PreviewError('too-large', '文档内容过大，请下载查看。');
      }
      chunks.push(result.value);
    }
  } catch (error) {
    if (error instanceof PreviewError) throw error;
    throw new PreviewError('malformed', '文档压缩内容无效。');
  }

  if (total !== expectedSize) {
    throw new PreviewError('malformed', '文档压缩内容不完整。');
  }

  const output = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return output;
}

/* ------------------------------------------------------------------ */
/* OOXML parsing                                                       */
/* ------------------------------------------------------------------ */

function parseXml(bytes: Uint8Array): Document {
  const text = new TextDecoder('utf-8').decode(bytes);
  if (text.length > LIMITS.xmlChars) {
    throw new PreviewError('too-large', '文档 XML 内容过大，请下载查看。');
  }
  // External and internal entity declarations are never needed by OOXML and
  // are rejected before the parser can expand anything.
  if (/<!doctype|<!entity/i.test(text)) {
    throw new PreviewError('unsupported', '不支持包含实体声明的文档。');
  }

  let document: Document;
  try {
    document = new DOMParser().parseFromString(text, 'application/xml');
  } catch {
    throw new PreviewError('malformed', '文档 XML 内容无效。');
  }
  if (
    !document.documentElement ||
    document.documentElement.localName === 'parsererror' ||
    document.getElementsByTagName('parsererror').length > 0
  ) {
    throw new PreviewError('malformed', '文档 XML 内容无效。');
  }
  return document;
}

function elementChildren(parent: Element, localName: string): Element[] {
  const children: Element[] = [];
  for (const node of Array.from(parent.childNodes)) {
    if (node.nodeType === 1 && (node as Element).localName === localName) {
      children.push(node as Element);
    }
  }
  return children;
}

function allElements(parent: Element, localName: string): Element[] {
  return Array.from(parent.getElementsByTagNameNS('*', localName));
}

function firstElement(parent: Element, localName: string): Element | null {
  return parent.getElementsByTagNameNS('*', localName).item(0);
}

function attributeByLocalName(element: Element, localName: string): string {
  for (let index = 0; index < element.attributes.length; index += 1) {
    const attribute = element.attributes.item(index);
    if (attribute?.localName === localName) return attribute.value;
  }
  return '';
}

function clip(text: string, maximum: number): string {
  return text.length > maximum ? `${text.slice(0, maximum)}…` : text;
}

/** Collects WordprocessingML text without following any relationship. */
function wordText(element: Element): string {
  const parts: string[] = [];
  const visit = (node: Node) => {
    if (node.nodeType !== 1) return;
    const child = node as Element;
    switch (child.localName) {
      case 't':
        parts.push(child.textContent ?? '');
        return;
      case 'tab':
        parts.push('\t');
        return;
      case 'br':
      case 'cr':
        parts.push('\n');
        return;
      case 'p':
        if (child !== element && parts.length > 0) parts.push('\n');
        break;
      default:
        break;
    }
    for (const descendant of Array.from(child.childNodes)) visit(descendant);
  };
  for (const child of Array.from(element.childNodes)) visit(child);
  return parts.join('');
}

function headingLevel(paragraph: Element): number {
  const properties = elementChildren(paragraph, 'pPr')[0];
  if (!properties) return 0;

  const style = elementChildren(properties, 'pStyle')[0];
  const styleId = style ? attributeByLocalName(style, 'val').trim() : '';
  const match = /^(?:heading|标题)\s*([1-6])$/i.exec(styleId) ?? /^([1-6])$/.exec(styleId);
  if (match?.[1]) return Number(match[1]);

  const outline = elementChildren(properties, 'outlineLvl')[0];
  if (outline) {
    const value = Number(attributeByLocalName(outline, 'val'));
    if (Number.isInteger(value) && value >= 0 && value <= 5) return value + 1;
  }
  return 0;
}

function parseTable(
  table: Element,
  budget: number,
): { rows: string[][]; elements: number; truncated: boolean } {
  const rows: string[][] = [];
  let elements = 0;
  let truncated = false;

  for (const row of elementChildren(table, 'tr')) {
    if (rows.length >= LIMITS.tableRows || elements >= budget) {
      truncated = true;
      break;
    }
    elements += 1;
    const cells: string[] = [];
    for (const cell of elementChildren(row, 'tc')) {
      if (cells.length >= LIMITS.tableColumns || elements >= budget) {
        truncated = true;
        break;
      }
      elements += 1;
      const text = elementChildren(cell, 'p')
        .map((paragraph) => wordText(paragraph).trim())
        .filter(Boolean)
        .join('\n');
      cells.push(clip(text, LIMITS.tableCellChars));
    }
    rows.push(cells);
  }

  return { rows, elements, truncated };
}

function parseDocx(bytes: Uint8Array): { blocks: DocxBlock[]; truncated: boolean } {
  const document = parseXml(bytes);
  const body = allElements(document.documentElement, 'body')[0];
  if (!body) {
    throw new PreviewError('malformed', '此文档缺少可预览的正文。');
  }

  const blocks: DocxBlock[] = [];
  let characters = 0;
  let tableElements = 0;
  let truncated = false;

  const append = (block: DocxBlock, length: number) => {
    if (blocks.length >= LIMITS.docBlocks || characters + length > LIMITS.docChars) {
      truncated = true;
      return false;
    }
    blocks.push(block);
    characters += length;
    return true;
  };

  for (const node of Array.from(body.childNodes)) {
    if (node.nodeType !== 1) continue;
    const element = node as Element;

    if (element.localName === 'p') {
      const text = wordText(element).trim();
      if (!text) continue;
      const level = headingLevel(element);
      const block: DocxBlock = level
        ? { type: 'heading', level, text }
        : { type: 'paragraph', text };
      if (!append(block, text.length)) break;
    } else if (element.localName === 'tbl') {
      const table = parseTable(element, LIMITS.docTableElements - tableElements);
      tableElements += table.elements;
      if (table.truncated) truncated = true;
      if (table.rows.length === 0) continue;
      const length = table.rows.reduce(
        (rowTotal, row) => rowTotal + row.reduce((cellTotal, cell) => cellTotal + cell.length, 0),
        0,
      );
      if (!append({ type: 'table', rows: table.rows }, length)) break;
    }
  }

  return { blocks, truncated };
}

/* ------------------------------------------------------------------ */
/* XLSX parsing                                                        */
/* ------------------------------------------------------------------ */

function resolveWorksheetTarget(target: string): string | null {
  const trimmed = target.trim();
  if (!trimmed || trimmed.includes('\\') || /^[a-z][a-z0-9+.-]*:/i.test(trimmed)) {
    return null;
  }

  let value = trimmed;
  if (value.startsWith('/')) {
    value = value.slice(1);
  } else if (!value.startsWith('xl/')) {
    value = `xl/${value}`;
  }

  const segments: string[] = [];
  for (const segment of value.split('/')) {
    if (!segment || segment === '.') continue;
    if (segment === '..') {
      if (segments.length === 0) return null;
      segments.pop();
    } else {
      segments.push(segment);
    }
  }

  const resolved = segments.join('/');
  return /^xl\/worksheets\/[A-Za-z0-9._-]+\.xml$/i.test(resolved) ? resolved : null;
}

async function readSharedStrings(
  archive: ZipArchive,
): Promise<{ values: string[]; truncated: boolean }> {
  const bytes = await archive.read('xl/sharedStrings.xml');
  if (!bytes) return { values: [], truncated: false };

  const document = parseXml(bytes);
  const values: string[] = [];
  let characters = 0;
  let truncated = false;

  for (const item of allElements(document.documentElement, 'si')) {
    if (values.length >= LIMITS.sharedStrings) {
      truncated = true;
      break;
    }
    const text = wordText(item);
    if (characters + text.length > LIMITS.sharedStringChars) {
      truncated = true;
      break;
    }
    values.push(text);
    characters += text.length;
  }

  return { values, truncated };
}

async function readNumberFormats(archive: ZipArchive, date1904: boolean) {
  const bytes = await archive.read('xl/styles.xml');
  if (!bytes) return [];

  let styleSheet: Element;
  try {
    styleSheet = parseXml(bytes).documentElement;
  } catch (error) {
    if (error instanceof PreviewError && error.code === 'malformed') return [];
    throw error;
  }

  const cellFormats = firstElement(styleSheet, 'cellXfs');
  if (!cellFormats) return [];
  const customFormats = new Map<string, string>();
  const formats = firstElement(styleSheet, 'numFmts');
  if (formats) {
    for (const format of elementChildren(formats, 'numFmt')) {
      const id = format.getAttribute('numFmtId');
      const code = format.getAttribute('formatCode');
      if (id && code) customFormats.set(id, code);
    }
  }

  const compiled = new Map<string, NumberFormatter | undefined>();
  return elementChildren(cellFormats, 'xf').map((format) => {
    const id = format.getAttribute('numFmtId') ?? '';
    if (!/^\d+$/.test(id)) return;
    if (!compiled.has(id)) {
      const code = customFormats.get(id) ?? BUILTIN_NUMBER_FORMATS[id];
      compiled.set(id, code ? compileNumberFormat(code, date1904) : undefined);
    }
    return compiled.get(id);
  });
}

function columnIndex(reference: string): number | null {
  const match = /^([A-Z]+)(?:[0-9]+)?$/i.exec(reference.trim());
  const letters = match?.[1];
  if (!letters) return null;

  let index = 0;
  for (const letter of letters.toUpperCase()) {
    index = index * 26 + (letter.charCodeAt(0) - 64);
  }
  return index - 1;
}

function cellText(
  cell: Element,
  sharedStrings: string[],
  formats: Array<NumberFormatter | undefined>,
): string {
  const type = cell.getAttribute('t') ?? '';
  const value = firstElement(cell, 'v')?.textContent ?? '';

  if (type === 's') {
    const index = Number(value);
    if (!Number.isInteger(index) || index < 0 || index >= sharedStrings.length) return '';
    return sharedStrings[index] ?? '';
  }
  if (type === 'inlineStr') {
    const inline = firstElement(cell, 'is');
    return inline ? wordText(inline) : value;
  }
  if (type === 'b') {
    if (value === '1') return 'TRUE';
    if (value === '0') return 'FALSE';
    return value;
  }
  // Formula definitions are never evaluated. A numeric cached result uses the
  // same cell style as a directly entered number.
  if (type !== '' && type !== 'n') return value;
  const style = cell.getAttribute('s') ?? '0';
  const format = /^\d+$/.test(style) ? formats[Number(style)] : undefined;
  if (!format || !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value.trim())) return value;
  const number = Number(value);
  return Number.isFinite(number) ? (format(number) ?? value) : value;
}

function parseWorksheet(
  bytes: Uint8Array,
  sharedStrings: string[],
  formats: Array<NumberFormatter | undefined>,
  budget: number,
): { rows: WorkbookRow[]; characters: number; truncated: boolean } {
  const document = parseXml(bytes);
  const sheetData = allElements(document.documentElement, 'sheetData')[0];
  if (!sheetData) return { rows: [], characters: 0, truncated: false };

  const rows: WorkbookRow[] = [];
  let nextRowNumber = 1;
  let characters = 0;
  let truncated = false;

  for (const row of allElements(sheetData, 'row')) {
    if (rows.length >= LIMITS.sheetRows) {
      truncated = true;
      break;
    }

    const reference = Number(row.getAttribute('r'));
    const rowNumber =
      Number.isInteger(reference) && reference > 0 && reference <= LIMITS.sheetLastRow
        ? reference
        : nextRowNumber;
    nextRowNumber = rowNumber + 1;

    const values: string[] = [];
    let nextColumn = 0;

    for (const cell of elementChildren(row, 'c')) {
      if (values.length >= LIMITS.sheetColumns) {
        truncated = true;
        break;
      }

      const referenceIndex = columnIndex(cell.getAttribute('r') ?? '');
      const index = referenceIndex === null ? nextColumn : referenceIndex;
      if (index < 0 || index >= LIMITS.sheetColumns) {
        truncated = true;
        continue;
      }

      nextColumn = index + 1;
      while (values.length <= index) values.push('');
      values[index] = clip(cellText(cell, sharedStrings, formats), LIMITS.cellChars);
    }

    while (values.length > 0 && values[values.length - 1] === '') values.pop();

    const rowCharacters = values.reduce((total, value) => total + value.length, 0);
    if (characters + rowCharacters > budget) {
      truncated = true;
      break;
    }
    rows.push({ number: rowNumber, values });
    characters += rowCharacters;
  }

  return { rows, characters, truncated };
}

async function parseXlsx(
  archive: ZipArchive,
): Promise<{ sheets: WorkbookSheet[]; truncated: boolean }> {
  const workbookBytes = await archive.read('xl/workbook.xml');
  if (!workbookBytes) {
    throw new PreviewError('malformed', '此工作簿缺少可预览的内容。');
  }
  const workbook = parseXml(workbookBytes);
  const epoch = firstElement(workbook.documentElement, 'workbookPr')?.getAttribute('date1904');

  const targets = new Map<string, string>();
  const relationshipsBytes = await archive.read('xl/_rels/workbook.xml.rels');
  if (relationshipsBytes) {
    const relationships = parseXml(relationshipsBytes);
    for (const relationship of allElements(relationships.documentElement, 'Relationship')) {
      const id = relationship.getAttribute('Id') ?? '';
      const type = relationship.getAttribute('Type') ?? '';
      const target = resolveWorksheetTarget(relationship.getAttribute('Target') ?? '');
      if (id && target && (!type || type.endsWith('/worksheet'))) {
        targets.set(id, target);
      }
    }
  }

  const shared = await readSharedStrings(archive);
  const formats = await readNumberFormats(archive, epoch === '1' || epoch === 'true');
  const sheets: WorkbookSheet[] = [];
  let characters = 0;
  let truncated = shared.truncated;

  for (const sheet of allElements(workbook.documentElement, 'sheet')) {
    if (sheets.length >= LIMITS.sheetCount) {
      truncated = true;
      break;
    }

    const relationshipId = attributeByLocalName(sheet, 'id');
    const target = targets.get(relationshipId);
    if (!target) continue;

    const bytes = await archive.read(target);
    if (!bytes) continue;

    const parsed = parseWorksheet(
      bytes,
      shared.values,
      formats,
      Math.max(0, LIMITS.sheetChars - characters),
    );
    characters += parsed.characters;
    sheets.push({
      name: (sheet.getAttribute('name') ?? '').trim() || `工作表 ${sheets.length + 1}`,
      rows: parsed.rows,
      truncated: parsed.truncated,
    });
    if (parsed.truncated) truncated = true;
  }

  if (sheets.length === 0) {
    throw new PreviewError('malformed', '此工作簿没有可预览的工作表。');
  }

  return { sheets, truncated };
}
