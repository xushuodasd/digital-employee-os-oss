// @vitest-environment node

import { Buffer } from 'node:buffer';
import { createRequire } from 'node:module';
import { expect, it } from 'vitest';
import { createDeckFile } from './deckExport';

// Read the artifact with the ZIP reader bundled with pptxgenjs.
const require = createRequire(import.meta.url);
const { loadAsync } = createRequire(require.resolve('pptxgenjs'))('jszip') as {
  loadAsync: (file: Buffer) => Promise<{
    file: {
      (pattern: RegExp): unknown[];
      (name: string): { async(type: 'string'): Promise<string> } | null;
    };
  }>;
};

it('exports the reordered slide contents and speaker notes as editable OOXML', async () => {
  const result = await createDeckFile({
    title: '运营/交付复盘',
    theme: 'dark',
    slides: [
      {
        id: 'actions',
        layout: 'list',
        title: '本周行动',
        bullets: ['跟进 R&D 验收 🔍\t已记录'],
        notes: '现场说明\r\n下一项',
      },
      { id: 'cover', layout: 'cover', title: '运营交付复盘', bullets: [] },
      { id: 'support', layout: 'content', title: '数据', bullets: ['新增 24 项'] },
    ],
  });
  expect(result.fileName).toBe('运营-交付复盘.pptx');
  const archive = await loadAsync(Buffer.from(await result.blob.arrayBuffer()));
  expect(archive.file(/^ppt\/slides\/slide\d+\.xml$/)).toHaveLength(3);
  expect(await archive.file('ppt/slides/slide1.xml')?.async('string')).toContain(
    '跟进 R&amp;D 验收 🔍',
  );
  expect(await archive.file('ppt/slides/slide2.xml')?.async('string')).toContain('运营交付复盘');
  expect(await archive.file('ppt/slides/slide3.xml')?.async('string')).toContain('新增 24 项');
  expect(await archive.file('ppt/notesSlides/notesSlide1.xml')?.async('string')).toContain(
    '现场说明',
  );
});

it.each([
  ['title', '\uFFFE', '文稿标题'],
  ['title', '\u0000', '文稿标题'],
  ['slide', '\uFFFF', '第 1 页的标题'],
  ['slide', '\uD800', '第 1 页的标题'],
  ['bullet', '\u000B', '第 1 页的第 1 条要点'],
  ['note', '\u001F', '第 1 页的备注'],
  ['note', '\uDC00', '第 1 页的备注'],
])(
  'rejects invalid XML from the %s field before packaging the file',
  async (field, invalid, label) => {
    const value = `材料${invalid}复盘`;
    await expect(
      createDeckFile({
        title: field === 'title' ? value : '运营复盘',
        theme: 'default',
        slides: [
          {
            id: 'content',
            title: field === 'slide' ? value : '验收',
            bullets: [field === 'bullet' ? value : '完成 24 项'],
            notes: field === 'note' ? value : '检查原始记录',
          },
        ],
      }),
    ).rejects.toThrow(`${label}包含无法导出到 PPTX 的字符`);
  },
);
