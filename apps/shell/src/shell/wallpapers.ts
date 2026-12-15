import whiteDwarf from './assets/fluent/white-dwarf.webp';
import qiyaoDawn from './assets/fluent/qiyao-dawn.webp';
import qiyaoDusk from './assets/fluent/qiyao-dusk.webp';
import fluent1 from './assets/fluent/fluent-1.webp';
import fluent2 from './assets/fluent/fluent-2.webp';
import fluent3 from './assets/fluent/fluent-3.webp';
import fluent4 from './assets/fluent/fluent-4.webp';
import fluent5 from './assets/fluent/fluent-5.webp';
import fluent6 from './assets/fluent/fluent-6.webp';

export type Wallpaper = {
  id: string;
  name: string;
  url: string;
};

// Qiyao dawn/dusk plates recovered from the repository's git history; the
// Fluent wallpapers are derived from FluentOS-On-Web (MIT License,
// Copyright (c) 2026 YoYoPAN1115).
export const WALLPAPERS: Wallpaper[] = [
  { id: 'obsidian', name: '曜石', url: '' },
  { id: 'white-dwarf', name: '白矮星', url: whiteDwarf },
  { id: 'qiyao-dawn', name: '七曜晨光', url: qiyaoDawn },
  { id: 'qiyao-dusk', name: '七曜暮色', url: qiyaoDusk },
  { id: 'fluent-1', name: '流光紫', url: fluent1 },
  { id: 'fluent-2', name: '晨雾蓝', url: fluent2 },
  { id: 'fluent-3', name: '琥珀山峦', url: fluent3 },
  { id: 'fluent-4', name: '暮金波浪', url: fluent4 },
  { id: 'fluent-5', name: '青绿极光', url: fluent5 },
  { id: 'fluent-6', name: '橙红晚霞', url: fluent6 },
];

export function wallpaperAt(index: number): Wallpaper {
  const length = WALLPAPERS.length;
  const safe = ((index % length) + length) % length;
  return WALLPAPERS[safe] ?? WALLPAPERS[0]!;
}
