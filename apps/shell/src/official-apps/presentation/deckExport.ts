import PptxGenJS from 'pptxgenjs';
import type { ApiDeckInput } from '../../api/client';
import { PRESENTATION_THEMES } from './themes';

// The Unicode flag lets valid surrogate pairs pass while detecting lone surrogates.
const FORBIDDEN_XML_CHAR = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uD800-\uDFFF\uFFFE\uFFFF]/u;

function checkXmlText(text: string, field: string): void {
  const forbidden = FORBIDDEN_XML_CHAR.exec(text);
  if (forbidden) {
    const code = forbidden[0].charCodeAt(0).toString(16).padStart(4, '0').toUpperCase();
    throw new Error(`${field}包含无法导出到 PPTX 的字符（U+${code}）。请删除该字符后重试。`);
  }
}

export async function createDeckFile(
  deck: ApiDeckInput,
): Promise<{ fileName: string; blob: Blob }> {
  checkXmlText(deck.title, '文稿标题');
  deck.slides.forEach((slide, index) => {
    const page = `第 ${index + 1} 页`;
    checkXmlText(slide.title, `${page}的标题`);
    slide.bullets.forEach((bullet, bulletIndex) => {
      checkXmlText(bullet, `${page}的第 ${bulletIndex + 1} 条要点`);
    });
    if (slide.notes) checkXmlText(slide.notes, `${page}的备注`);
  });

  const palette = PRESENTATION_THEMES[deck.theme];
  const pptx = new PptxGenJS();
  pptx.layout = 'LAYOUT_16x9';
  pptx.author = '七曜 OS';
  pptx.title = deck.title;
  pptx.theme = { headFontFace: 'Microsoft YaHei', bodyFontFace: 'Microsoft YaHei' };

  deck.slides.forEach((slide, index) => {
    const page = pptx.addSlide();
    page.background = { color: palette.background };
    const cover = slide.layout === 'cover';
    const title = slide.title.trim() || `第 ${index + 1} 页`;

    page.addShape(pptx.ShapeType.rect, {
      x: 0.65,
      y: 0.55,
      w: 0.6,
      h: 0.07,
      fill: { color: palette.accent },
      line: { color: palette.accent, transparency: 100 },
    });
    page.addText(title, {
      x: 0.65,
      y: cover ? 1.4 : 0.82,
      w: 8.7,
      h: cover ? 1.15 : 0.8,
      fontSize: cover ? 36 : 27,
      bold: true,
      color: palette.title,
      margin: 0,
      valign: 'middle',
      fit: 'shrink',
    });

    const bullets = slide.bullets.map((bullet) => bullet.trim()).filter(Boolean);
    if (bullets.length > 0) {
      page.addText(
        bullets.map((text, bulletIndex) => ({
          text,
          options: { bullet: !cover, breakLine: bulletIndex < bullets.length - 1 },
        })),
        {
          x: 0.65,
          y: cover ? 2.75 : 1.82,
          w: 8.7,
          h: cover ? 2.0 : 3.0,
          fontSize: cover ? 17 : 18,
          color: palette.text,
          valign: 'top',
          fit: 'shrink',
          paraSpaceAfter: 6,
          margin: 0,
        },
      );
    }
    page.addText(deck.title, {
      x: 0.65,
      y: 5.05,
      w: 7.8,
      h: 0.22,
      fontSize: 9,
      margin: 0,
      fit: 'shrink',
      color: palette.muted,
    });
    page.addText(`${index + 1} / ${deck.slides.length}`, {
      x: 8.6,
      y: 5.05,
      w: 0.75,
      h: 0.22,
      fontSize: 10,
      margin: 0,
      color: palette.muted,
      align: 'right',
    });

    if (slide.notes) page.addNotes(slide.notes);
  });

  const cleaned = deck.title
    .replace(/[\\/:*?"<>|\u0000-\u001F]/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
  const fileName = `${[...(cleaned || '演示文稿')].slice(0, 80).join('')}.pptx`;
  const blob = (await pptx.write({ outputType: 'blob', compression: true })) as Blob;
  return { fileName, blob };
}

export async function downloadDeck(
  deck: ApiDeckInput,
  canDownload: () => boolean,
): Promise<boolean> {
  const { fileName, blob } = await createDeckFile(deck);
  if (!canDownload()) return false;
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.hidden = true;
  document.body.appendChild(link);
  try {
    link.click();
  } finally {
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 2000);
  }
  return true;
}
