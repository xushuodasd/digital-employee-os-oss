/**
 * Test fixtures for the document preview parsers. These helpers only build
 * local in-memory OOXML archives; they are never imported by application code.
 */
import { deflateRawSync } from 'node:zlib';

const encoder = new TextEncoder();

function u16(value: number): Uint8Array {
  return new Uint8Array([value & 0xff, (value >>> 8) & 0xff]);
}

function u32(value: number): Uint8Array {
  return new Uint8Array([
    value & 0xff,
    (value >>> 8) & 0xff,
    (value >>> 16) & 0xff,
    (value >>> 24) & 0xff,
  ]);
}

function concat(parts: Uint8Array[]): Uint8Array {
  const length = parts.reduce((total, part) => total + part.length, 0);
  const result = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.length;
  }
  return result;
}

export function ascii(value: string): Uint8Array {
  return encoder.encode(value);
}

export function blobOf(bytes: Uint8Array, type = ''): Blob {
  return new Blob([new Uint8Array(bytes)], { type });
}

export type ZipFixtureEntry = {
  name: string;
  data: string | Uint8Array;
  deflate?: boolean;
  declaredUncompressedSize?: number;
};

/** Minimal stored/deflated ZIP writer used only to build test fixtures. */
export function zip(entries: ZipFixtureEntry[]): Uint8Array {
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const name = ascii(entry.name);
    const data = typeof entry.data === 'string' ? ascii(entry.data) : entry.data;
    const body = entry.deflate ? new Uint8Array(deflateRawSync(data)) : data;
    const method = entry.deflate ? 8 : 0;
    const uncompressedSize = entry.declaredUncompressedSize ?? data.length;

    const local = concat([
      u32(0x04034b50),
      u16(20),
      u16(0),
      u16(method),
      u16(0),
      u16(0),
      u32(0),
      u32(body.length),
      u32(uncompressedSize),
      u16(name.length),
      u16(0),
      name,
      body,
    ]);
    const central = concat([
      u32(0x02014b50),
      u16(20),
      u16(20),
      u16(0),
      u16(method),
      u16(0),
      u16(0),
      u32(0),
      u32(body.length),
      u32(uncompressedSize),
      u16(name.length),
      u16(0),
      u16(0),
      u16(0),
      u16(0),
      u32(0),
      u32(offset),
      name,
    ]);

    locals.push(local);
    centrals.push(central);
    offset += local.length;
  }

  const centralBytes = concat(centrals);
  const end = concat([
    u32(0x06054b50),
    u16(0),
    u16(0),
    u16(entries.length),
    u16(entries.length),
    u32(centralBytes.length),
    u32(offset),
    u16(0),
  ]);

  return concat([...locals, centralBytes, end]);
}

const DOCX_DOCUMENT = `<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p>
      <w:pPr><w:pStyle w:val="Heading1"/></w:pPr>
      <w:r><w:t>Project Plan</w:t></w:r>
    </w:p>
    <w:p><w:r><w:t>Hello </w:t></w:r><w:r><w:t>world</w:t></w:r></w:p>
    <w:tbl>
      <w:tr>
        <w:tc><w:p><w:r><w:t>Name</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>Status</w:t></w:r></w:p></w:tc>
      </w:tr>
      <w:tr>
        <w:tc><w:p><w:r><w:t>Alpha</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>Done</w:t></w:r></w:p></w:tc>
      </w:tr>
    </w:tbl>
  </w:body>
</w:document>`;

export function docxFixture(): Uint8Array {
  return zip([{ name: 'word/document.xml', data: DOCX_DOCUMENT, deflate: true }]);
}

const WORKBOOK = `<?xml version="1.0" encoding="UTF-8"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"
  xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    <sheet name="Budget" sheetId="1" r:id="rId1"/>
    <sheet name="Summary" sheetId="2" r:id="rId2"/>
  </sheets>
</workbook>`;

export const WORKBOOK_RELS = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1"
    Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet"
    Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2"
    Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet"
    Target="worksheets/sheet2.xml"/>
</Relationships>`;

const SHARED_STRINGS = `<?xml version="1.0" encoding="UTF-8"?>
<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <si><t>Item</t></si>
  <si><r><t>Cost</t></r></si>
</sst>`;

const WORKSHEET = `<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    <row r="1">
      <c r="A1" t="s"><v>0</v></c>
      <c r="B1" t="s"><v>1</v></c>
    </row>
    <row r="10">
      <c r="A10" t="inlineStr"><is><t>Alpha</t></is></c>
      <c r="B10"><v>42</v></c>
    </row>
    <row>
      <c r="A11" t="b"><v>1</v></c>
      <c r="B11"><f>SUM(B10:B10)</f><v>42</v></c>
    </row>
  </sheetData>
</worksheet>`;

const SUMMARY_SHEET = `<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    <row r="1"><c r="A1" t="inlineStr"><is><t>Year total</t></is></c></row>
  </sheetData>
</worksheet>`;

export function xlsxFixture(relationships = WORKBOOK_RELS): Uint8Array {
  return zip([
    { name: 'xl/workbook.xml', data: WORKBOOK, deflate: true },
    { name: 'xl/_rels/workbook.xml.rels', data: relationships },
    { name: 'xl/sharedStrings.xml', data: SHARED_STRINGS, deflate: true },
    { name: 'xl/worksheets/sheet1.xml', data: WORKSHEET },
    { name: 'xl/worksheets/sheet2.xml', data: SUMMARY_SHEET },
  ]);
}

export function styledXlsxFixture(cells: string, date1904 = false): Uint8Array {
  const styles = String.raw`<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
    <numFmts count="4">
      <numFmt numFmtId="164" formatCode="yyyy-mm-dd"/>
      <numFmt numFmtId="165" formatCode="0\%"/>
      <numFmt numFmtId="166" formatCode="yyyy-mm-dd hh:mm:ss"/>
      <numFmt numFmtId="167" formatCode="0.0#%"/>
    </numFmts>
    <cellXfs count="8">
      <xf numFmtId="0"/><xf numFmtId="164"/><xf numFmtId="9"/><xf numFmtId="10"/>
      <xf numFmtId="165"/><xf numFmtId="14"/><xf numFmtId="166"/><xf numFmtId="167"/>
    </cellXfs>
  </styleSheet>`;
  return zip([
    {
      name: 'xl/workbook.xml',
      data: WORKBOOK.replace('<sheets>', `<workbookPr date1904="${date1904 ? 1 : 0}"/><sheets>`),
    },
    { name: 'xl/_rels/workbook.xml.rels', data: WORKBOOK_RELS },
    { name: 'xl/styles.xml', data: styles },
    {
      name: 'xl/worksheets/sheet1.xml',
      data: `<worksheet><sheetData><row>${cells}</row></sheetData></worksheet>`,
    },
  ]);
}
