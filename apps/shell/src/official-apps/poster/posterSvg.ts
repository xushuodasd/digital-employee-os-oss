import { getTemplate, mixColor, type CopyKey, type Poster, type PosterTemplate } from './poster';

export type PosterSvg = { markup: string; width: number; height: number };

type TextOptions = {
  x: number;
  y: number;
  maxUnits: number;
  maxLines: number;
  size: number;
  lineHeight: number;
  fill: string;
  family?: 'sans' | 'serif';
  weight?: number;
  anchor?: 'start' | 'middle' | 'end';
  letterSpacing?: number;
};

const SANS = "'Microsoft YaHei','PingFang SC','Noto Sans CJK SC',system-ui,sans-serif";
const SERIF = "'Noto Serif CJK SC','Songti SC','STSong','SimSun',serif";
const SPACE_UNITS = 0.3;

const escapeMap: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

function escapeXml(value: string) {
  return value.replace(/[&<>"']/g, (character) => escapeMap[character] ?? character);
}

function glyphUnits(character: string) {
  if (/[⺀-鿿豈-﫿︰-﹏＀-￯]/u.test(character)) return 1;
  if (/\s/u.test(character)) return SPACE_UNITS;
  if (/[A-Za-z0-9@#&+._%/-]/u.test(character)) return 0.56;
  return 0.62;
}

function measure(text: string) {
  let units = 0;
  for (const character of text) units += glyphUnits(character);
  return units;
}

function tokenize(text: string, maxUnits: number): string[] {
  const result: string[] = [];
  for (const token of text.match(/[A-Za-z0-9@#&+._%/-]+|\s+|./gu) ?? []) {
    if (/^\s+$/u.test(token)) {
      result.push(' ');
    } else if (/^[A-Za-z0-9@#&+._%/-]+$/u.test(token) && measure(token) > maxUnits) {
      for (const character of token) result.push(character);
    } else {
      result.push(token);
    }
  }
  return result;
}

/** Wraps CJK and Latin copy without splitting Latin words unless they exceed a line. */
export function wrapText(text: string, maxUnits: number, maxLines: number): string[] {
  const limit = Math.max(1, maxUnits);
  const lines: string[] = [];

  for (const paragraph of text.split(/\r\n|\r|\n/)) {
    const trimmed = paragraph.trim();
    if (!trimmed) continue;
    let line = '';
    let units = 0;

    for (const token of tokenize(trimmed, limit)) {
      if (token === ' ') {
        if (line && !line.endsWith(' ')) {
          line += ' ';
          units += SPACE_UNITS;
        }
        continue;
      }
      const tokenUnits = measure(token);
      if (line && units + tokenUnits > limit) {
        lines.push(line.trimEnd());
        line = token;
        units = tokenUnits;
      } else {
        line += token;
        units += tokenUnits;
      }
    }
    if (line.trim()) lines.push(line.trimEnd());
  }

  if (lines.length <= maxLines) return lines;
  const kept = lines.slice(0, Math.max(1, maxLines));
  const last = kept[kept.length - 1];
  if (last !== undefined) kept[kept.length - 1] = `${last.slice(0, -1)}…`;
  return kept;
}

function textBlock(text: string, options: TextOptions) {
  const lines = wrapText(text, options.maxUnits, options.maxLines);
  if (!lines.length) return { markup: '', bottom: options.y };

  const attrs = [
    `y="${options.y}"`,
    `font-family="${options.family === 'serif' ? SERIF : SANS}"`,
    `font-size="${options.size}"`,
    `fill="${options.fill}"`,
  ];
  if (options.weight !== undefined) attrs.push(`font-weight="${options.weight}"`);
  if (options.anchor) attrs.push(`text-anchor="${options.anchor}"`);
  if (options.letterSpacing !== undefined) {
    attrs.push(`letter-spacing="${options.letterSpacing}"`);
  }

  const tspans = lines
    .map(
      (line, index) =>
        `<tspan x="${options.x}"${index ? ` dy="${options.lineHeight}"` : ''}>${escapeXml(line)}</tspan>`,
    )
    .join('');

  return {
    markup: `<text ${attrs.join(' ')}>${tspans}</text>`,
    bottom: options.y + (lines.length - 1) * options.lineHeight,
  };
}

type CopySource = { text: string; ghost: boolean };

function sourceOf(value: string, placeholder: string, showPlaceholders: boolean): CopySource {
  if (value.trim()) return { text: value, ghost: false };
  return { text: showPlaceholders ? placeholder : '', ghost: true };
}

function fillFor(color: string, ghost: boolean, background: string) {
  return ghost ? mixColor(color, background, 0.55) : color;
}

function copySourceOf(
  poster: Poster,
  template: PosterTemplate,
  key: CopyKey,
  showPlaceholders: boolean,
) {
  return sourceOf(poster[key], template.labels[key], showPlaceholders);
}

function photoHref(poster: Poster) {
  return poster.photo ? escapeXml(poster.photo.dataUrl) : '';
}

function activityArt(poster: Poster, placeholders: boolean) {
  const template = getTemplate('activity');
  const { background: bg, ink, accent } = poster;
  const panel = mixColor(bg, ink, 0.08);
  const quiet = mixColor(ink, bg, 0.42);

  const media = poster.photo
    ? `<defs><clipPath id="poster-activity-photo"><rect x="72" y="88" width="936" height="560" rx="4"/></clipPath></defs>
       <image href="${photoHref(poster)}" x="72" y="88" width="936" height="560" preserveAspectRatio="xMidYMid slice" clip-path="url(#poster-activity-photo)"/>
       <rect x="72" y="88" width="936" height="560" rx="4" fill="none" stroke="${ink}" stroke-opacity="0.14" stroke-width="2"/>`
    : `<rect x="72" y="88" width="936" height="560" rx="4" fill="${panel}"/>
       <circle cx="848" cy="310" r="224" fill="${accent}"/>
       <circle cx="848" cy="310" r="168" fill="none" stroke="${bg}" stroke-opacity="0.5" stroke-width="2"/>
       <path d="M120 560 H620" stroke="${ink}" stroke-opacity="0.28" stroke-width="2"/>
       <rect x="120" y="216" width="12" height="268" fill="${accent}"/>`;

  const headline = copySourceOf(poster, template, 'headline', placeholders);
  const head = textBlock(headline.text, {
    x: 108,
    y: 784,
    maxUnits: 10,
    maxLines: 2,
    size: 84,
    lineHeight: 100,
    fill: fillFor(ink, headline.ghost, bg),
    weight: 700,
  });
  const subhead = copySourceOf(poster, template, 'subhead', placeholders);
  const sub = textBlock(subhead.text, {
    x: 108,
    y: head.bottom + 54,
    maxUnits: 26,
    maxLines: 2,
    size: 32,
    lineHeight: 44,
    fill: fillFor(accent, subhead.ghost, bg),
    weight: 600,
  });
  const detail = copySourceOf(poster, template, 'detail', placeholders);
  const body = textBlock(detail.text, {
    x: 108,
    y: sub.bottom + 34,
    maxUnits: 34,
    maxLines: 4,
    size: 25,
    lineHeight: 40,
    fill: fillFor(quiet, detail.ghost, bg),
  });
  const footer = copySourceOf(poster, template, 'footer', placeholders);
  const foot = textBlock(footer.text, {
    x: 72,
    y: 1342,
    maxUnits: 42,
    maxLines: 2,
    size: 22,
    lineHeight: 32,
    fill: fillFor(ink, footer.ghost, bg),
    weight: 600,
  });

  return `<rect width="1080" height="1440" fill="${bg}"/>
    ${media}
    <rect x="72" y="706" width="9" height="112" fill="${accent}"/>
    ${head.markup}
    ${sub.markup}
    ${body.markup}
    <line x1="72" y1="1302" x2="1008" y2="1302" stroke="${ink}" stroke-opacity="0.18" stroke-width="2"/>
    ${foot.markup}
    <rect x="1008" y="1326" width="14" height="14" fill="${accent}"/>`;
}

function brandArt(poster: Poster, placeholders: boolean) {
  const template = getTemplate('brand');
  const { background: bg, ink, accent } = poster;
  const surface = mixColor(bg, ink, 0.04);
  const quiet = mixColor(ink, bg, 0.42);

  const media = poster.photo
    ? `<defs><clipPath id="poster-brand-photo"><circle cx="540" cy="346" r="176"/></clipPath></defs>
       <circle cx="540" cy="346" r="190" fill="none" stroke="${accent}" stroke-width="2"/>
       <image href="${photoHref(poster)}" x="364" y="170" width="352" height="352" preserveAspectRatio="xMidYMid slice" clip-path="url(#poster-brand-photo)"/>`
    : `<circle cx="540" cy="346" r="190" fill="${surface}"/>
       <circle cx="540" cy="346" r="176" fill="none" stroke="${ink}" stroke-opacity="0.18" stroke-width="2"/>
       <circle cx="540" cy="346" r="120" fill="none" stroke="${accent}" stroke-opacity="0.5" stroke-width="2"/>
       <circle cx="540" cy="346" r="8" fill="${accent}"/>`;

  const headline = copySourceOf(poster, template, 'headline', placeholders);
  const head = textBlock(headline.text, {
    x: 540,
    y: 714,
    maxUnits: 15,
    maxLines: 2,
    size: 58,
    lineHeight: 78,
    fill: fillFor(ink, headline.ghost, bg),
    family: 'serif',
    weight: 600,
    anchor: 'middle',
  });
  const subhead = copySourceOf(poster, template, 'subhead', placeholders);
  const sub = textBlock(subhead.text, {
    x: 540,
    y: head.bottom + 54,
    maxUnits: 26,
    maxLines: 2,
    size: 24,
    lineHeight: 38,
    fill: fillFor(accent, subhead.ghost, bg),
    weight: 500,
    anchor: 'middle',
    letterSpacing: 4,
  });
  const detail = copySourceOf(poster, template, 'detail', placeholders);
  const body = textBlock(detail.text, {
    x: 540,
    y: sub.bottom + 90,
    maxUnits: 32,
    maxLines: 3,
    size: 22,
    lineHeight: 36,
    fill: fillFor(quiet, detail.ghost, bg),
    anchor: 'middle',
  });
  const footer = copySourceOf(poster, template, 'footer', placeholders);
  const foot = textBlock(footer.text, {
    x: 540,
    y: 1238,
    maxUnits: 34,
    maxLines: 2,
    size: 18,
    lineHeight: 28,
    fill: fillFor(ink, footer.ghost, bg),
    anchor: 'middle',
    letterSpacing: 3,
  });

  return `<rect width="1080" height="1350" fill="${bg}"/>
    <rect x="44" y="44" width="992" height="1262" fill="none" stroke="${ink}" stroke-opacity="0.22" stroke-width="2"/>
    <path d="M540 104 l24 24 -24 24 -24 -24z" fill="${accent}"/>
    ${media}
    ${head.markup}
    ${sub.markup}
    <line x1="440" y1="${sub.bottom + 48}" x2="640" y2="${sub.bottom + 48}" stroke="${ink}" stroke-opacity="0.24" stroke-width="1.5"/>
    ${body.markup}
    ${foot.markup}`;
}

function productArt(poster: Poster, placeholders: boolean) {
  const template = getTemplate('product');
  const { background: bg, ink, accent } = poster;
  const surface = mixColor(bg, ink, 0.05);
  const quiet = mixColor(ink, bg, 0.42);
  const tint = mixColor(accent, bg, 0.8);

  const media = poster.photo
    ? `<defs><linearGradient id="poster-product-fade" x1="0" y1="0" x2="0" y2="1">
         <stop offset="62%" stop-color="${bg}" stop-opacity="0"/>
         <stop offset="100%" stop-color="${bg}" stop-opacity="0.9"/>
       </linearGradient></defs>
       <image href="${photoHref(poster)}" x="0" y="0" width="1200" height="930" preserveAspectRatio="xMidYMid slice"/>
       <rect x="0" y="650" width="1200" height="280" fill="url(#poster-product-fade)"/>`
    : `<rect width="1200" height="930" fill="${tint}"/>
       <circle cx="830" cy="380" r="300" fill="${mixColor(accent, bg, 0.25)}"/>
       <circle cx="830" cy="380" r="214" fill="none" stroke="${bg}" stroke-opacity="0.5" stroke-width="2"/>
       <path d="M0 780 L1200 500" stroke="${bg}" stroke-opacity="0.25" stroke-width="2"/>
       <rect x="112" y="188" width="10" height="470" fill="${bg}" opacity="0.4"/>`;

  const headline = copySourceOf(poster, template, 'headline', placeholders);
  const head = textBlock(headline.text, {
    x: 112,
    y: 1040,
    maxUnits: 13,
    maxLines: 2,
    size: 72,
    lineHeight: 86,
    fill: fillFor(ink, headline.ghost, bg),
    weight: 700,
  });
  const subhead = copySourceOf(poster, template, 'subhead', placeholders);
  const sub = textBlock(subhead.text, {
    x: 112,
    y: head.bottom + 32,
    maxUnits: 28,
    maxLines: 2,
    size: 29,
    lineHeight: 42,
    fill: fillFor(accent, subhead.ghost, bg),
    weight: 600,
  });
  const detail = copySourceOf(poster, template, 'detail', placeholders);
  const body = textBlock(detail.text, {
    x: 112,
    y: sub.bottom + 24,
    maxUnits: 38,
    maxLines: 3,
    size: 24,
    lineHeight: 38,
    fill: fillFor(quiet, detail.ghost, bg),
  });
  const footer = copySourceOf(poster, template, 'footer', placeholders);
  const foot = textBlock(footer.text, {
    x: 112,
    y: 1398,
    maxUnits: 44,
    maxLines: 2,
    size: 19,
    lineHeight: 30,
    fill: fillFor(ink, footer.ghost, bg),
  });

  return `<rect width="1200" height="1500" fill="${bg}"/>
    ${media}
    <rect x="64" y="852" width="1072" height="584" rx="26" fill="${surface}" stroke="${ink}" stroke-opacity="0.12" stroke-width="2"/>
    <rect x="112" y="916" width="76" height="8" fill="${accent}"/>
    ${head.markup}
    ${sub.markup}
    ${body.markup}
    <line x1="112" y1="1370" x2="1088" y2="1370" stroke="${ink}" stroke-opacity="0.16" stroke-width="1.5"/>
    ${foot.markup}`;
}

function socialArt(poster: Poster, placeholders: boolean) {
  const template = getTemplate('social');
  const { background: bg, ink, accent } = poster;
  const surface = mixColor(bg, ink, 0.04);
  const quiet = mixColor(ink, bg, 0.42);

  const media = poster.photo
    ? `<defs><clipPath id="poster-social-photo"><circle cx="792" cy="232" r="88"/></clipPath></defs>
       <circle cx="792" cy="232" r="98" fill="none" stroke="${accent}" stroke-width="2"/>
       <image href="${photoHref(poster)}" x="704" y="144" width="176" height="176" preserveAspectRatio="xMidYMid slice" clip-path="url(#poster-social-photo)"/>`
    : `<circle cx="792" cy="232" r="88" fill="none" stroke="${accent}" stroke-opacity="0.65" stroke-width="2"/>
       <circle cx="792" cy="232" r="34" fill="${accent}"/>
       <circle cx="792" cy="232" r="122" fill="none" stroke="${ink}" stroke-opacity="0.14" stroke-width="2"/>`;

  const headline = copySourceOf(poster, template, 'headline', placeholders);
  const head = textBlock(headline.text, {
    x: 152,
    y: 414,
    maxUnits: 10,
    maxLines: 3,
    size: 70,
    lineHeight: 88,
    fill: fillFor(ink, headline.ghost, bg),
    family: 'serif',
    weight: 600,
  });
  const subhead = copySourceOf(poster, template, 'subhead', placeholders);
  const sub = textBlock(subhead.text, {
    x: 152,
    y: head.bottom + 42,
    maxUnits: 24,
    maxLines: 2,
    size: 27,
    lineHeight: 38,
    fill: fillFor(accent, subhead.ghost, bg),
    weight: 600,
  });
  const detail = copySourceOf(poster, template, 'detail', placeholders);
  const body = textBlock(detail.text, {
    x: 152,
    y: sub.bottom + 30,
    maxUnits: 30,
    maxLines: 4,
    size: 23,
    lineHeight: 34,
    fill: fillFor(quiet, detail.ghost, bg),
  });
  const footer = copySourceOf(poster, template, 'footer', placeholders);
  const foot = textBlock(footer.text, {
    x: 152,
    y: 904,
    maxUnits: 40,
    maxLines: 2,
    size: 18,
    lineHeight: 28,
    fill: fillFor(ink, footer.ghost, bg),
    weight: 600,
  });

  return `<rect width="1080" height="1080" fill="${bg}"/>
    <rect x="84" y="76" width="904" height="904" rx="64" fill="${accent}" opacity="0.25" transform="rotate(3 540 540)"/>
    <rect x="88" y="68" width="904" height="904" rx="64" fill="${surface}" stroke="${ink}" stroke-opacity="0.1" stroke-width="2"/>
    <rect x="152" y="150" width="52" height="6" fill="${accent}"/>
    <rect x="152" y="166" width="32" height="6" fill="${accent}" opacity="0.6"/>
    ${media}
    ${head.markup}
    ${sub.markup}
    ${body.markup}
    <line x1="152" y1="862" x2="928" y2="862" stroke="${ink}" stroke-opacity="0.16" stroke-width="1.5"/>
    ${foot.markup}
    <circle cx="928" cy="898" r="10" fill="${accent}"/>`;
}

const arts: Record<Poster['template'], (poster: Poster, placeholders: boolean) => string> = {
  activity: activityArt,
  brand: brandArt,
  product: productArt,
  social: socialArt,
};

export type PosterSvgOptions = { placeholders?: boolean };

/**
 * Builds the one SVG document used by both the on-screen frame and the local
 * raster export. All user copy is escaped before it reaches this string.
 */
export function posterSvg(poster: Poster, options: PosterSvgOptions = {}): PosterSvg {
  const template = getTemplate(poster.template);
  const placeholders = options.placeholders ?? false;
  const draw = arts[poster.template];
  const title = poster.headline.trim() || template.name;
  const markup = `<svg xmlns="http://www.w3.org/2000/svg" width="${template.width}" height="${template.height}" viewBox="0 0 ${template.width} ${template.height}" role="img" aria-label="海报预览"><title>${escapeXml(title)}</title>${draw(poster, placeholders)}</svg>`;
  return { markup, width: template.width, height: template.height };
}
