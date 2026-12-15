import { describe, expect, it } from 'vitest';
import { MAX_PHOTO_FILE_BYTES, photoFileProblem } from './photo';
import {
  MAX_PHOTO_DATA_URL,
  briefLimits,
  composeCopy,
  composeIssue,
  contrastRatio,
  copyLimits,
  decodePoster,
  emptyPoster,
  getTemplate,
  mixColor,
  palettes,
  posterFileName,
  preparePosterForSave,
  samplePoster,
  templates,
  withPalette,
  type CopyKey,
  type Poster,
  type PosterBrief,
} from './poster';
import { posterSvg } from './posterSvg';

const photo = {
  dataUrl: 'data:image/jpeg;base64,' + 'A'.repeat(80),
  width: 640,
  height: 480,
  name: '现场照片.jpg',
};

function raw(poster: Poster): Record<string, unknown> {
  return JSON.parse(JSON.stringify(poster)) as Record<string, unknown>;
}

function copyFitsLimits(copy: Record<CopyKey, string>) {
  return (Object.keys(copyLimits) as CopyKey[]).every((key) => copy[key].length <= copyLimits[key]);
}

describe('poster persistence schema', () => {
  it('defaults an empty record and round-trips every template setting', () => {
    const empty = decodePoster({});
    expect(empty).toMatchObject({
      version: 1,
      template: 'activity',
      palette: 'cinnabar',
      photo: null,
      headline: '',
    });
    expect(empty).toEqual(emptyPoster());

    const poster: Poster = {
      ...samplePoster('product'),
      palette: 'custom',
      background: '#102030',
      ink: '#f0f0f0',
      accent: '#d06040',
      photo,
      brief: {
        topic: '秋日开放日',
        audience: '合作伙伴',
        tone: 'warm',
        keywords: '协作、设计',
      },
    };
    expect(decodePoster(raw(poster))).toEqual(poster);
  });

  it('rejects unknown templates, colors, copy, tones and unsafe or oversized photos', () => {
    const base = raw(samplePoster('brand'));
    const invalid = [
      { ...base, template: 'story' },
      { ...base, palette: 'neon' },
      { ...base, background: 'beige' },
      { ...base, headline: '长'.repeat(copyLimits.headline + 1) },
      { ...base, headline: '带控制\u0000字符' },
      { ...base, brief: { topic: '', audience: '', tone: 'loud', keywords: '' } },
      {
        ...base,
        photo: {
          dataUrl: 'data:image/svg+xml;base64,PHN2Zz4=',
          width: 640,
          height: 480,
          name: 'x.svg',
        },
      },
      {
        ...base,
        photo: {
          dataUrl: 'data:image/jpeg;base64,' + 'A'.repeat(MAX_PHOTO_DATA_URL),
          width: 640,
          height: 480,
          name: 'big.jpg',
        },
      },
    ];

    for (const value of invalid) {
      expect(() => decodePoster(value as Record<string, unknown>)).toThrow(/无法读取/);
    }
  });

  it('validates a complete payload with the same decoder before saving', () => {
    const good = preparePosterForSave(samplePoster('activity'));
    expect(good.ok).toBe(true);

    const tooLarge: Poster = {
      ...samplePoster('activity'),
      photo: {
        dataUrl: 'data:image/jpeg;base64,' + 'A'.repeat(MAX_PHOTO_DATA_URL),
        width: 640,
        height: 480,
        name: 'big.jpg',
      },
    };
    const bad = preparePosterForSave(tooLarge);
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.error).toMatch(/无法保存|存储上限/);
  });
});

describe('local composition and template settings', () => {
  const brief: PosterBrief = {
    topic: '秋日开放日',
    audience: '合作伙伴',
    tone: 'warm',
    keywords: '协作、设计、产品',
  };

  it('composes deterministic template-specific copy from the brief without a network call', () => {
    const activity = composeCopy('activity', brief);
    expect(activity.headline).toBe('秋日开放日');
    expect(activity.subhead).toContain('合作伙伴');
    expect(activity.detail).toContain('协作、设计、产品');
    expect(activity.footer).toContain('合作伙伴');
    expect(composeCopy('activity', brief)).toEqual(activity);

    const product = composeCopy('product', brief);
    expect(product.subhead).toBe('为合作伙伴而设计');
    expect(product.detail).toContain('协作、设计、产品');
    expect(product.detail).not.toBe(activity.detail);
    expect(composeIssue({ ...brief, topic: '   ' })).toBe('请先填写海报主题。');
    expect(() => composeCopy('social', { ...brief, topic: ' ' })).toThrow();
  });

  it('keeps generated text inside the persisted limits for every template', () => {
    for (const template of templates) {
      const copy = composeCopy(template.id, {
        topic: '长'.repeat(briefLimits.topic),
        audience: '合'.repeat(briefLimits.audience),
        tone: 'minimal',
        keywords: '设'.repeat(briefLimits.keywords),
      });
      expect(copyFitsLimits(copy)).toBe(true);
    }
  });

  it('applies presets to all three stored colors and derives safe helper colors', () => {
    const recolored = withPalette(samplePoster('activity'), 'indigo');
    const indigo = palettes[1]!;
    expect(recolored).toMatchObject({
      palette: 'indigo',
      background: indigo.background,
      ink: indigo.ink,
      accent: indigo.accent,
    });
    expect(mixColor('#000000', '#ffffff', 0.5)).toBe('#808080');
    expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(21, 0);
    expect(contrastRatio('#777777', '#777777')).toBe(1);
  });
});

describe('poster layout and PNG destination', () => {
  it('escapes copy and renders four distinct template sizes and photo slots', () => {
    const poster: Poster = {
      ...samplePoster('activity'),
      headline: '秋季 <script> 开放日 & "朋友"',
    };
    const escaped = posterSvg(poster);
    expect(escaped.width).toBe(1080);
    expect(escaped.height).toBe(1440);
    expect(escaped.markup).toContain('&lt;script&gt;');
    expect(escaped.markup).toContain('&amp;');
    expect(escaped.markup).toContain('&quot;');
    expect(escaped.markup).not.toContain('<script>');
    expect(escaped.markup).toContain('xmlns="http://www.w3.org/2000/svg"');
    expect(escaped.markup).toContain('role="img"');

    const sizes = new Set(
      templates.map((template) => {
        const art = posterSvg(samplePoster(template.id));
        return `${art.width}x${art.height}`;
      }),
    );
    expect(sizes.size).toBe(4);

    const withPhoto = posterSvg({ ...samplePoster('social'), photo });
    expect(withPhoto.markup).toContain('data:image/jpeg;base64,');
    expect(withPhoto.markup).toContain('url(#poster-social-photo)');
  });

  it('shows placeholders only in the live preview, never in exported markup', () => {
    const blank = emptyPoster();
    const preview = posterSvg(blank, { placeholders: true });
    expect(preview.markup).toContain(getTemplate('activity').labels.headline);
    const exported = posterSvg(blank);
    expect(exported.markup).not.toContain(getTemplate('activity').labels.headline);
    expect(exported.markup).toContain('<title>活动宣传</title>');
  });

  it('creates a readable, sanitized PNG filename', () => {
    expect(posterFileName({ ...samplePoster('activity'), headline: '秋季 / 开放日' })).toBe(
      '海报-秋季 _ 开放日.png',
    );
    expect(posterFileName({ ...samplePoster('brand'), headline: '   ' })).toBe('海报-品牌发布.png');
  });
});

describe('local photo guards', () => {
  it('accepts supported images and explains unsupported or oversized files', () => {
    expect(photoFileProblem({ type: 'image/png', size: 1024 })).toBeNull();
    expect(photoFileProblem({ type: 'image/gif', size: 1024 })).toContain('仅支持');
    expect(photoFileProblem({ type: 'image/jpeg', size: MAX_PHOTO_FILE_BYTES + 1 })).toContain(
      '12 MB',
    );
    expect(photoFileProblem({ type: 'image/webp', size: 0 })).toContain('为空');
  });
});
