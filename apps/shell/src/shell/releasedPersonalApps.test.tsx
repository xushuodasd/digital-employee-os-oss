import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { api } from '../api/client';
import { useSessionStore } from '../session/sessionStore';
import { useDesktopStore } from './desktopStore';
import { launchApp, openPersonalAppReceipt } from './launcher';
import { refreshReleasedPersonalApps, useReleasedPersonalApps } from './releasedPersonalApps';

afterEach(() => {
  vi.restoreAllMocks();
  useSessionStore.setState({ status: 'signedOut', user: null, token: null });
});

it('keeps a single shortcut through an update and opens the release resolved at click time', async () => {
  const appId = '1905687d-1507-47a7-98da-94840a20efad';
  const draftId = 'ccf16019-919f-4113-96ae-c517ad94001e';
  const portfolio = { id: appId, name: '七曜作品集', description: '我的作品' };
  const draft = { ...portfolio, id: draftId, name: '草稿' };
  useSessionStore.setState({
    status: 'signedIn',
    token: 'test-token',
    user: {
      id: 'test-user',
      orgId: 'test-org',
      displayName: 'Test',
      email: 'test@deos.local',
      roles: [],
    },
  });
  const catalog = vi.spyOn(api, 'personalApps').mockResolvedValue({
    items: [draft, { ...portfolio, releasedVersionId: 'v1' }],
  });
  const { result } = renderHook(useReleasedPersonalApps);
  await waitFor(() =>
    expect(result.current.map((entry) => entry.id)).toEqual([`personal-app:${appId}`]),
  );
  const shortcut = `personal-app:${appId}` as const;

  vi.spyOn(api, 'personalAppRelease').mockResolvedValue({
    appId,
    versionId: 'v2',
    publishedAt: '',
  });
  const version = vi.spyOn(api, 'personalAppVersion').mockResolvedValue({
    id: 'v2',
    appId,
    versionNumber: 2,
    createdAt: '',
    definition: { kind: 'linux-web-program', title: portfolio.name },
  });
  const open = vi.spyOn(useDesktopStore.getState(), 'openApp').mockImplementation(() => {});
  await launchApp(shortcut);
  expect(version).toHaveBeenCalledWith('test-token', 'test-org', appId, 'v2');
  expect(open).toHaveBeenCalledWith('personal-program', {
    appId,
    versionId: 'v2',
    name: portfolio.name,
    preview: false,
  });

  const catalogOpen = vi.spyOn(useDesktopStore.getState(), 'openPersonalAppFromCatalog');
  const notify = vi
    .spyOn(useDesktopStore.getState(), 'pushNotification')
    .mockImplementation(() => {});
  const receipt = {
    appId,
    versionId: 'v2',
    versionNumber: 2,
    title: portfolio.name,
    preview: false,
  };
  open.mockClear();
  await openPersonalAppReceipt(receipt);
  expect(open).toHaveBeenCalledWith('personal-program', {
    appId,
    versionId: 'v2',
    name: portfolio.name,
    preview: false,
  });
  expect(catalogOpen).not.toHaveBeenCalled();

  for (const stale of [{ versionId: 'v1' }, { versionNumber: 1 }, { appId: draftId }]) {
    open.mockClear();
    await openPersonalAppReceipt({ ...receipt, ...stale });
    expect(open).not.toHaveBeenCalled();
    expect(catalogOpen).not.toHaveBeenCalled();
    expect(notify).toHaveBeenCalledWith('个人应用', expect.stringContaining('正式版已变更'));
    notify.mockClear();
  }

  catalog.mockResolvedValue({
    items: [{ ...portfolio, name: '新版七曜作品集', releasedVersionId: 'v2' }, draft],
  });
  act(refreshReleasedPersonalApps);
  await waitFor(() =>
    expect(result.current.map(({ id, name }) => ({ id, name }))).toEqual([
      { id: shortcut, name: '新版七曜作品集' },
    ]),
  );
});
