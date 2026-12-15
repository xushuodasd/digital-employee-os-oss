import { describe, expect, it } from 'vitest';
import { WALLPAPERS, wallpaperAt } from './wallpapers';

describe('wallpapers', () => {
  it('offers the obsidian field as the first wallpaper without an image', () => {
    expect(WALLPAPERS[0]).toEqual({ id: 'obsidian', name: '曜石', url: '' });
  });

  it('keeps nine image wallpapers after it', () => {
    expect(WALLPAPERS.slice(1)).toHaveLength(9);
    expect(WALLPAPERS.slice(1).every((item) => item.url.length > 0)).toBe(true);
  });

  it('wraps the index', () => {
    expect(wallpaperAt(WALLPAPERS.length)).toBe(WALLPAPERS[0]);
    expect(wallpaperAt(-1)).toBe(WALLPAPERS[WALLPAPERS.length - 1]);
  });
});
