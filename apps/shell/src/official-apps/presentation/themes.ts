import type { ApiDeckInput } from '../../api/client';

export const PRESENTATION_THEMES = {
  default: {
    name: '纸白',
    background: 'F5F5FC',
    title: '211A45',
    text: '3C3559',
    muted: '60577B',
    accent: '6446D3',
  },
  dark: {
    name: '深色',
    background: '231B3E',
    title: 'FAF7FF',
    text: 'E1D9F2',
    muted: 'C1B8D4',
    accent: 'CFB9FF',
  },
  minimal: {
    name: '极简',
    background: 'FFFFFF',
    title: '181721',
    text: '3E3A48',
    muted: '66616D',
    accent: '181721',
  },
} satisfies Record<
  ApiDeckInput['theme'],
  { name: string; background: string; title: string; text: string; muted: string; accent: string }
>;
