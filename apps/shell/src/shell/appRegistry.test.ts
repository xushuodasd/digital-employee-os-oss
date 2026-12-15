import { describe, expect, it } from 'vitest';
import {
  apps,
  demoAppIds,
  getApp,
  personalSystemApps,
  systemAppsForWorkspace,
} from './appRegistry';

it('keeps the demo app inventory frozen', () => {
  // These eight showcase the desktop. Adding another shifts the product's
  // entertainment/work ratio, so it needs an explicit decision.
  expect([...demoAppIds].sort()).toEqual([
    'official-campus-food',
    'official-desktop-pet',
    'official-gesture-tree',
    'official-match-three',
    'official-milk-tea',
    'official-sleep',
    'official-three-kingdoms',
    'official-tower-rpg',
  ]);
});

describe('Xunxing app registration', () => {
  it('exposes the local walkthrough alongside Xunxing on personal desktops only', () => {
    expect(systemAppsForWorkspace('personal').map(({ id }) => id)).toContain('system-xunxing-demo');
    expect(systemAppsForWorkspace('team').map(({ id }) => id)).not.toContain('system-xunxing-demo');
    expect(apps.map(({ id }) => id)).not.toContain('system-xunxing-demo');
    expect(getApp('system-xunxing-demo')).toMatchObject({ name: '巡星演示', singleton: true });
  });

  it('is a personal system app, not a marketplace app', () => {
    expect(personalSystemApps.map(({ id }) => id)).toContain('system-xunxing');
    expect(systemAppsForWorkspace('personal').map(({ id }) => id)).toContain('system-xunxing');
    expect(systemAppsForWorkspace('team').map(({ id }) => id)).not.toContain('system-xunxing');
    expect(apps.map(({ id }) => id)).not.toContain('system-xunxing');
  });

  it('exposes the built-in label and reading window bounds', () => {
    expect(getApp('system-xunxing')).toMatchObject({
      name: '七曜巡星',
      category: '系统',
      singleton: true,
      defaultSize: { w: 900, h: 640 },
      minSize: { w: 340, h: 300 },
    });
  });
});

it('registers 网页 as a shared system app', () => {
  expect(systemAppsForWorkspace('personal').map(({ id }) => id)).toContain('system-web');
  expect(systemAppsForWorkspace('team').map(({ id }) => id)).toContain('system-web');
  expect(apps.map(({ id }) => id)).not.toContain('system-web');
});

it('registers 我的应用 only as a personal system window', () => {
  expect(systemAppsForWorkspace('personal').map(({ id }) => id)).toContain('system-personal-apps');
  expect(systemAppsForWorkspace('team').map(({ id }) => id)).not.toContain('system-personal-apps');
  expect(apps.map(({ id }) => id)).not.toContain('system-personal-apps');
  expect(getApp('system-personal-apps').name).toBe('我的应用');
});

it('registers 数字员工 for both workspaces', () => {
  expect(systemAppsForWorkspace('personal').map(({ id }) => id)).toContain('system-employees');
  expect(systemAppsForWorkspace('team').map(({ id }) => id)).toContain('system-employees');
  expect(apps.map(({ id }) => id)).not.toContain('system-employees');
  expect(getApp('system-employees').name).toBe('数字员工');
});
