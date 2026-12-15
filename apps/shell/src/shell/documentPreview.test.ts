import { Blob as NodeBlob } from 'node:buffer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ascii,
  blobOf,
  docxFixture,
  styledXlsxFixture,
  WORKBOOK_RELS,
  xlsxFixture,
  zip,
} from './documentPreview.fixtures';
import { loadPreview, MAX_TEXT_PREVIEW_SIZE, previewKindOf, PreviewError } from './documentPreview';

beforeEach(() => vi.stubGlobal('Blob', NodeBlob));
afterEach(() => vi.unstubAllGlobals());

describe('previewKindOf', () => {
  it('selects the supported preview formats', () => {
    expect(previewKindOf('notes.md', 10)).toBe('markdown');
    expect(previewKindOf('README.markdown', 10)).toBe('markdown');
    expect(previewKindOf('manual.pdf', 10)).toBe('pdf');
    expect(previewKindOf('report.docx', 10)).toBe('docx');
    expect(previewKindOf('budget.xlsx', 10)).toBe('xlsx');
    expect(previewKindOf('notes.txt', 10)).toBe('text');
  });

  it('keeps legacy and unsupported formats on the download path', () => {
    expect(previewKindOf('legacy.doc', 10)).toBeNull();
    expect(previewKindOf('legacy.xls', 10)).toBeNull();
    expect(previewKindOf('archive.zip', 10)).toBeNull();
    expect(previewKindOf('image.png', 10)).toBeNull();
    expect(previewKindOf('notes.md', MAX_TEXT_PREVIEW_SIZE + 1)).toBeNull();
  });
});

describe('loadPreview', () => {
  it('returns Markdown text unchanged', async () => {
    const source = '# 标题\n\n| A | B |\n| --- | --- |\n| 1 | 2 |';
    await expect(loadPreview('markdown', new Blob([source]))).resolves.toEqual({
      kind: 'markdown',
      text: source,
    });
  });

  it('rejects blobs above the preview size limit', async () => {
    const oversized = new Blob([new Uint8Array(MAX_TEXT_PREVIEW_SIZE + 1)]);
    await expect(loadPreview('text', oversized)).rejects.toMatchObject({ code: 'too-large' });
  });

  it('accepts a PDF signature and normalises the blob MIME type', async () => {
    const document = await loadPreview('pdf', blobOf(ascii('%PDF-1.7\n%%EOF\n'), 'text/plain'));
    expect(document.kind).toBe('pdf');
    if (document.kind === 'pdf') {
      expect(document.blob.type).toBe('application/pdf');
    }
  });

  it('rejects bytes that are not a PDF', async () => {
    const error = await loadPreview('pdf', blobOf(ascii('<html>not a pdf</html>'))).catch(
      (reason: unknown) => reason,
    );
    expect(error).toBeInstanceOf(PreviewError);
    expect(error).toMatchObject({ code: 'malformed' });
  });

  it('extracts DOCX headings, paragraphs and tables', async () => {
    await expect(loadPreview('docx', blobOf(docxFixture()))).resolves.toEqual({
      kind: 'docx',
      truncated: false,
      blocks: [
        { type: 'heading', level: 1, text: 'Project Plan' },
        { type: 'paragraph', text: 'Hello world' },
        {
          type: 'table',
          rows: [
            ['Name', 'Status'],
            ['Alpha', 'Done'],
          ],
        },
      ],
    });
  });

  it('limits empty Word table rows and cells across the whole document', async () => {
    const table = (columns: number) =>
      `<w:tbl>${`<w:tr>${'<w:tc/>'.repeat(columns)}</w:tr>`.repeat(200)}</w:tbl>`;
    const xml = `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
      <w:body>${table(40)}${table(30)}</w:body>
    </w:document>`;
    const document = await loadPreview(
      'docx',
      blobOf(zip([{ name: 'word/document.xml', data: xml, deflate: true }])),
    );
    if (document.kind !== 'docx') throw new Error('Expected a DOCX preview');

    expect(document.truncated).toBe(true);
    const tables = document.blocks.flatMap((block) => (block.type === 'table' ? [block.rows] : []));
    expect(tables.map((rows) => rows.length)).toEqual([200, 133]);
    expect(tables[1]?.at(-1)).toEqual(Array<string>(7).fill(''));
  });

  it('rejects malformed and missing DOCX content', async () => {
    await expect(
      loadPreview('docx', blobOf(ascii('this is not a zip archive'))),
    ).rejects.toMatchObject({ code: 'malformed' });

    await expect(
      loadPreview('docx', blobOf(zip([{ name: 'word/styles.xml', data: '<x/>' }]))),
    ).rejects.toMatchObject({ code: 'malformed' });
  });

  it('rejects XML entity declarations', async () => {
    const xml = `<?xml version="1.0"?>
<!DOCTYPE document [<!ENTITY payload "expanded">]>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body><w:p><w:r><w:t>&payload;</w:t></w:r></w:p></w:body>
</w:document>`;
    await expect(
      loadPreview('docx', blobOf(zip([{ name: 'word/document.xml', data: xml }]))),
    ).rejects.toMatchObject({ code: 'unsupported' });
  });

  it('bounds declared and actual decompressed entry sizes', async () => {
    const declaredBomb = zip([
      {
        name: 'word/document.xml',
        data: '<w:document/>',
        declaredUncompressedSize: 9 * 1024 * 1024,
      },
    ]);
    await expect(loadPreview('docx', blobOf(declaredBomb))).rejects.toMatchObject({
      code: 'too-large',
    });

    const lyingEntry = zip([
      {
        name: 'word/document.xml',
        data: 'x'.repeat(100),
        deflate: true,
        declaredUncompressedSize: 50,
      },
    ]);
    await expect(loadPreview('docx', blobOf(lyingEntry))).rejects.toMatchObject({
      code: 'too-large',
    });
  });

  it('extracts XLSX sheets, shared strings, inline strings and cached values', async () => {
    const document = await loadPreview('xlsx', blobOf(xlsxFixture()));
    expect(document).toEqual({
      kind: 'xlsx',
      truncated: false,
      sheets: [
        {
          name: 'Budget',
          truncated: false,
          rows: [
            { number: 1, values: ['Item', 'Cost'] },
            { number: 10, values: ['Alpha', '42'] },
            { number: 11, values: ['TRUE', '42'] },
          ],
        },
        { name: 'Summary', truncated: false, rows: [{ number: 1, values: ['Year total'] }] },
      ],
    });
  });

  it('uses XLSX number styles for dates, percentages and numeric cached results only', async () => {
    const workbook = styledXlsxFixture(`
      <c s="1"><v>46360</v></c>
      <c s="2"><v>0.2</v></c>
      <c s="3"><f>1/5</f><v>0.205</v></c>
      <c><v>0.2</v></c>
      <c s="4"><v>0.2</v></c>
      <c s="1" t="str"><v>46360</v></c>
      <c s="5"><v>46360</v></c>
      <c s="7"><v>0.2015</v></c>
      <c s="2"><v>0x20</v></c>`);
    const document = await loadPreview('xlsx', blobOf(workbook));
    expect(document).toMatchObject({
      sheets: [
        {
          rows: [
            {
              values: [
                '2026-12-04',
                '20%',
                '20.50%',
                '0.2',
                '0.2',
                '46360',
                '12/4/26',
                '20.15%',
                '0x20',
              ],
            },
          ],
        },
      ],
    });
  });

  it('uses the workbook date system for both date-only and date-time cells', async () => {
    const workbook = styledXlsxFixture('<c s="1"><v>0</v></c><c s="6"><v>1.5</v></c>', true);
    const document = await loadPreview('xlsx', blobOf(workbook));
    expect(document).toMatchObject({
      sheets: [{ rows: [{ values: ['1904-01-01', '1904-01-02 12:00:00'] }] }],
    });
  });

  it('preserves the 1900 date system around the Excel leap-day compatibility value', async () => {
    const workbook = styledXlsxFixture(
      '<c s="1"><v>59</v></c><c s="1"><v>60</v></c><c s="1"><v>61</v></c>',
    );
    const document = await loadPreview('xlsx', blobOf(workbook));
    expect(document).toMatchObject({
      sheets: [{ rows: [{ values: ['1900-02-28', '1900-02-29', '1900-03-01'] }] }],
    });
  });

  it('does not follow worksheet relationships outside the workbook package', async () => {
    const relationships = WORKBOOK_RELS.replace(
      /worksheets\/sheet[12]\.xml/g,
      '../../../../outside.xml',
    );
    await expect(loadPreview('xlsx', blobOf(xlsxFixture(relationships)))).rejects.toMatchObject({
      code: 'malformed',
    });
  });
});
