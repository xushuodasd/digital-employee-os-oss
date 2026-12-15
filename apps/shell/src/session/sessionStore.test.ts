import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiApp, ApiUser } from '../api/client';
import { useSessionStore } from './sessionStore';

const STORAGE_KEY = 'deos.session.v1';
const RESTORE_PATH = '/v1/auth/browser/restore';

const user: ApiUser = {
  id: 'user-1',
  orgId: 'org-1',
  email: 'demo@deos.local',
  displayName: 'Demo Owner',
  roles: ['owner'],
};

const appDefaults = {
  plan: 'free' as const,
  priceCents: 0,
  trialDays: 0,
  ratingAvg: 0,
  ratingCount: 0,
  updateAvailable: false,
};

const catalog: ApiApp[] = [
  {
    ...appDefaults,
    id: 'app-store',
    name: '应用市场',
    version: '1.0.0',
    type: 'native',
    category: 'market',
    entry: 'apps/app-store',
    permissions: ['app.read'],
    installed: false,
  },
  {
    ...appDefaults,
    id: 'system-settings',
    name: '系统设置',
    version: '1.0.0',
    type: 'native',
    category: 'system',
    entry: 'apps/system-settings',
    permissions: [],
    installed: false,
  },
  {
    ...appDefaults,
    id: 'legacy-app',
    name: '已下架应用',
    version: '0.0.1',
    type: 'native',
    category: 'legacy',
    entry: 'apps/legacy',
    permissions: [],
    installed: false,
  },
];

function reply(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => (body === undefined ? '' : JSON.stringify(body)),
  } as Response;
}

function resetSession() {
  useSessionStore.setState({
    status: 'checking',
    token: null,
    expiresAt: null,
    user: null,
    apps: [],
    coreVersion: null,
    appsLoading: false,
    appsError: null,
    installing: null,
    uninstalling: null,
    audit: [],
    auditLoading: false,
    auditError: null,
    auditFilter: {},
    serverUnread: 0,
    error: null,
  });
}

const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  resetSession();
  window.localStorage.clear();
  window.sessionStorage.clear();
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('sessionStore', () => {
  it('boots signed out when there is no browser session', async () => {
    fetchMock.mockResolvedValueOnce(reply({ code: 'UNAUTHENTICATED' }, 401));
    await useSessionStore.getState().boot();

    expect(useSessionStore.getState().status).toBe('signedOut');
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
      RESTORE_PATH,
      expect.objectContaining({ method: 'POST' }),
    );
  });

  it('signs in and persists the session before the catalog is requested', async () => {
    const expiresAt = new Date(Date.now() + 60_000).toISOString();
    fetchMock
      .mockResolvedValueOnce(reply({ token: 'token-1', expiresAt, user }))
      .mockResolvedValueOnce(reply({ items: catalog }));

    const ok = await useSessionStore.getState().signIn(' Demo@deos.local ', 'demo1234');

    expect(ok).toBe(true);
    const state = useSessionStore.getState();
    expect(state.status).toBe('signedIn');
    expect(state.user?.email).toBe('demo@deos.local');
    expect(state.apps).toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await state.loadApps();
    expect(useSessionStore.getState().apps.map((app) => app.id)).toEqual([
      'app-store',
      'system-settings',
    ]);

    const [loginCall, appsCall] = fetchMock.mock.calls;
    expect(String(loginCall?.[0])).toBe('/v1/auth/login');
    const loginInit = loginCall?.[1] as RequestInit;
    expect(loginInit.method).toBe('POST');
    expect(JSON.parse(String(loginInit.body))).toEqual({
      email: 'Demo@deos.local',
      password: 'demo1234',
    });

    expect(String(appsCall?.[0])).toBe('/v1/orgs/org-1/apps');
    const appsInit = appsCall?.[1] as RequestInit;
    expect((appsInit.headers as Record<string, string>).Authorization).toBe('Bearer token-1');

    const stored = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? '{}') as {
      token?: string;
    };
    expect(stored.token).toBe('token-1');
  });

  it('reports invalid credentials without storing a session', async () => {
    fetchMock.mockResolvedValueOnce(
      reply(
        { code: 'INVALID_CREDENTIALS', message: 'invalid email or password', traceId: 't' },
        401,
      ),
    );

    const ok = await useSessionStore.getState().signIn('demo@deos.local', 'wrong');

    expect(ok).toBe(false);
    expect(useSessionStore.getState().status).toBe('signedOut');
    expect(useSessionStore.getState().error).toBe('邮箱或密码不正确');
    expect(window.localStorage.getItem(STORAGE_KEY)).toBeNull();
  });

  it('reports a network error when the control plane is unreachable', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));

    const ok = await useSessionStore.getState().signIn('demo@deos.local', 'demo1234');

    expect(ok).toBe(false);
    expect(useSessionStore.getState().error).toContain('无法连接控制面');
  });

  it('clears an expired stored session on boot', async () => {
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        token: 'stale-token',
        expiresAt: new Date(Date.now() - 60_000).toISOString(),
        user,
      }),
    );
    fetchMock.mockResolvedValueOnce(reply({ code: 'UNAUTHENTICATED' }, 401));

    await useSessionStore.getState().boot();

    expect(useSessionStore.getState().status).toBe('signedOut');
    expect(useSessionStore.getState().error).toBe('登录已过期，请重新登录');
    expect(window.localStorage.getItem(STORAGE_KEY)).toBeNull();
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
      RESTORE_PATH,
      expect.objectContaining({ method: 'POST' }),
    );
  });

  it.each(['missing', 'expired'])(
    'restores a browser session when the stored session is %s',
    async (caseName) => {
      if (caseName === 'expired') {
        window.localStorage.setItem(
          STORAGE_KEY,
          JSON.stringify({
            token: 'stale-token',
            expiresAt: new Date(Date.now() - 60_000).toISOString(),
            user,
          }),
        );
      }
      const session = {
        token: 'restored-token',
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        user,
      };
      fetchMock.mockResolvedValueOnce(reply(session)).mockResolvedValueOnce(reply(user));

      await useSessionStore.getState().boot();

      expect(useSessionStore.getState()).toMatchObject({ status: 'signedIn', ...session });
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(fetchMock).toHaveBeenNthCalledWith(
        1,
        RESTORE_PATH,
        expect.objectContaining({ method: 'POST' }),
      );
      expect(fetchMock).toHaveBeenNthCalledWith(
        2,
        '/v1/me',
        expect.objectContaining({
          headers: expect.objectContaining({ Authorization: 'Bearer restored-token' }),
        }),
      );
      expect(window.localStorage.getItem(STORAGE_KEY)).toBe(JSON.stringify(session));
    },
  );

  it('revokes the cookie session on explicit sign-out and skips automatic restore', async () => {
    useSessionStore.setState({ status: 'signedIn', token: 'token-1', user });
    fetchMock.mockResolvedValueOnce(reply(undefined, 204));

    useSessionStore.getState().signOut();
    await useSessionStore.getState().boot();

    expect(useSessionStore.getState()).toMatchObject({
      status: 'signedOut',
      token: null,
      user: null,
    });
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
      '/v1/auth/browser/logout',
      expect.objectContaining({ method: 'POST' }),
    );
  });

  it.each(['refreshed', 'different-account', 'explicit-signout'] as const)(
    'honors a %s storage change while boot is validating the previous token',
    async (change) => {
      const expiresAt = new Date(Date.now() + 60_000).toISOString();
      const first = { token: 'token-boot', expiresAt, user };
      const replacement = {
        token: 'token-other-tab',
        expiresAt,
        user: change === 'different-account' ? { ...user, orgId: 'org-other' } : user,
      };
      let finish!: (response: Response) => void;
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(first));
      fetchMock.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));

      const boot = useSessionStore.getState().boot();
      if (change === 'explicit-signout') {
        window.localStorage.removeItem(STORAGE_KEY);
        window.localStorage.setItem('deos.explicit-signout', '1');
      } else {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(replacement));
      }
      finish(change === 'refreshed' ? reply({ code: 'UNAUTHENTICATED' }, 401) : reply(user));
      await boot;

      if (change === 'refreshed') {
        expect(useSessionStore.getState()).toMatchObject({ status: 'signedIn', ...replacement });
      } else {
        expect(useSessionStore.getState()).toMatchObject({
          status: 'signedOut',
          token: null,
          user: null,
        });
      }
      expect(window.localStorage.getItem(STORAGE_KEY)).toBe(
        change === 'explicit-signout' ? null : JSON.stringify(replacement),
      );
    },
  );

  it('discards catalog and audit responses from the previous account', async () => {
    const nextUser = { ...user, id: 'user-2', orgId: 'org-2' };
    let finishCatalog!: (response: Response) => void;
    let finishAudit!: (response: Response) => void;
    fetchMock
      .mockReturnValueOnce(new Promise((resolve) => (finishCatalog = resolve)))
      .mockReturnValueOnce(new Promise((resolve) => (finishAudit = resolve)))
      .mockResolvedValueOnce(
        reply({
          token: 'token-2',
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
          user: nextUser,
        }),
      )
      .mockResolvedValueOnce(reply({ items: [catalog[1]], coreVersion: 'org-2' }));

    useSessionStore.setState({ status: 'signedIn', token: 'token-1', user });
    const catalogRequest = useSessionStore.getState().loadApps();
    const auditRequest = useSessionStore.getState().refreshAudit({ action: 'app.install' });
    useSessionStore.getState().signOut('登录已过期，请重新登录');
    await useSessionStore.getState().signIn(nextUser.email, 'demo1234');
    await useSessionStore.getState().loadApps();

    finishCatalog(reply({ items: [catalog[0]], coreVersion: 'org-1' }));
    finishAudit(reply({ items: [{ id: 'private-audit-record' }] }));
    await Promise.all([catalogRequest, auditRequest]);

    expect(useSessionStore.getState()).toMatchObject({
      status: 'signedIn',
      user: nextUser,
      apps: [catalog[1]],
      coreVersion: 'org-2',
      audit: [],
      auditFilter: {},
    });
  });

  it('keeps the filtered audit when the initial unfiltered request finishes later', async () => {
    useSessionStore.setState({ status: 'signedIn', token: 'token-1', user });
    let finishInitial!: (response: Response) => void;
    const filtered = { id: 2, action: 'app.install' };
    fetchMock
      .mockReturnValueOnce(new Promise((resolve) => (finishInitial = resolve)))
      .mockResolvedValueOnce(reply({ items: [filtered] }));

    const initialRequest = useSessionStore.getState().refreshAudit();
    await useSessionStore.getState().refreshAudit({ action: 'app.install' });
    finishInitial(reply({ items: [{ id: 1, action: 'app.uninstall' }, filtered] }));
    await initialRequest;

    expect(useSessionStore.getState()).toMatchObject({
      status: 'signedIn',
      audit: [filtered],
      auditFilter: { action: 'app.install' },
      auditLoading: false,
      auditError: null,
    });
  });

  it.each([500, 401])('ignores stale audit HTTP %i while resetting the filters', async (status) => {
    useSessionStore.setState({ status: 'signedIn', token: 'token-1', user });
    let finishFilter!: (response: Response) => void;
    let finishReset!: (response: Response) => void;
    fetchMock
      .mockReturnValueOnce(new Promise((resolve) => (finishFilter = resolve)))
      .mockReturnValueOnce(new Promise((resolve) => (finishReset = resolve)));

    const filteredRequest = useSessionStore.getState().refreshAudit({ action: 'app.install' });
    const resetRequest = useSessionStore.getState().refreshAudit();
    finishFilter(reply({ message: 'Previous audit request failed' }, status));
    await filteredRequest;

    expect(useSessionStore.getState()).toMatchObject({
      status: 'signedIn',
      auditLoading: true,
      auditError: null,
    });

    const unfiltered = [{ id: 1 }, { id: 2 }];
    finishReset(reply({ items: unfiltered }));
    await resetRequest;

    expect(useSessionStore.getState()).toMatchObject({
      status: 'signedIn',
      audit: unfiltered,
      auditFilter: {},
      auditLoading: false,
      auditError: null,
    });
  });

  it('shows the latest audit error without showing rows for the previous filter', async () => {
    useSessionStore.setState({ status: 'signedIn', token: 'token-1', user });
    fetchMock
      .mockResolvedValueOnce(reply({ items: [{ id: 1, action: 'app.install' }] }))
      .mockResolvedValueOnce(reply({ message: 'Audit request failed' }, 500));

    await useSessionStore.getState().refreshAudit({ action: 'app.install' });
    await useSessionStore.getState().refreshAudit({ action: 'app.uninstall' });

    expect(useSessionStore.getState()).toMatchObject({
      audit: [],
      auditFilter: { action: 'app.uninstall' },
      auditLoading: false,
      auditError: 'Audit request failed',
    });
  });

  it('signs out when the catalog request is rejected with 401', async () => {
    const expiresAt = new Date(Date.now() + 60_000).toISOString();
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ token: 'token-1', expiresAt, user }));
    fetchMock
      .mockResolvedValueOnce(reply(user))
      .mockResolvedValueOnce(
        reply({ code: 'UNAUTHENTICATED', message: 'expired', traceId: 't' }, 401),
      );

    await useSessionStore.getState().boot();
    await useSessionStore.getState().loadApps();

    expect(useSessionStore.getState().status).toBe('signedOut');
    expect(useSessionStore.getState().error).toBe('登录已过期，请重新登录');
    expect(window.localStorage.getItem(STORAGE_KEY)).toBeNull();
  });

  it('installs an app with an idempotency key and updates the catalog', async () => {
    useSessionStore.setState({
      status: 'signedIn',
      token: 'token-1',
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      user,
      apps: catalog,
    });
    fetchMock.mockResolvedValueOnce(reply({ id: 'install-1' }, 201));

    const outcome = await useSessionStore.getState().installApp('system-settings');

    expect(outcome).toEqual({ ok: true });
    expect(useSessionStore.getState().apps[1]?.installed).toBe(true);

    const call = fetchMock.mock.calls[0];
    expect(String(call?.[0])).toBe('/v1/orgs/org-1/apps/system-settings/install');
    const init = call?.[1] as RequestInit;
    expect((init.headers as Record<string, string>)['Idempotency-Key']).toBeTruthy();
    expect(JSON.parse(String(init.body))).toEqual({
      version: '1.0.0',
      scopes: [],
    });
  });

  it('uninstalls an app and clears its install state', async () => {
    useSessionStore.setState({
      status: 'signedIn',
      token: 'token-1',
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      user,
      apps: catalog.map((app) =>
        app.id === 'system-settings' ? { ...app, installed: true, installedVersion: '1.0.0' } : app,
      ),
    });
    fetchMock.mockResolvedValueOnce(reply(undefined, 204));

    const outcome = await useSessionStore.getState().uninstallApp('system-settings');

    expect(outcome).toEqual({ ok: true });
    const app = useSessionStore.getState().apps.find((item) => item.id === 'system-settings');
    expect(app?.installed).toBe(false);
    expect(app?.installedVersion).toBeUndefined();

    const call = fetchMock.mock.calls[0];
    expect(String(call?.[0])).toBe('/v1/orgs/org-1/apps/system-settings');
    expect((call?.[1] as RequestInit).method).toBe('DELETE');
  });

  it('protects the app store from uninstall', async () => {
    useSessionStore.setState({
      status: 'signedIn',
      token: 'token-1',
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      user,
      apps: catalog,
    });

    const outcome = await useSessionStore.getState().uninstallApp('app-store');

    expect(outcome.ok).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('explains a 403 install without signing out', async () => {
    useSessionStore.setState({
      status: 'signedIn',
      token: 'token-1',
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      user: { ...user, roles: ['viewer'] },
      apps: catalog,
    });
    fetchMock.mockResolvedValueOnce(
      reply({ code: 'FORBIDDEN', message: 'insufficient role', traceId: 't' }, 403),
    );

    const outcome = await useSessionStore.getState().installApp('system-settings');

    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      expect(outcome.message).toContain('没有安装权限');
    }
    expect(useSessionStore.getState().status).toBe('signedIn');
    expect(useSessionStore.getState().apps[1]?.installed).toBe(false);
  });

  it('keeps remote catalog apps without a registered client entry', async () => {
    const expiresAt = new Date(Date.now() + 60_000).toISOString();
    const remote: ApiApp = {
      ...appDefaults,
      id: 'remote-demo',
      name: '远程演示',
      version: '0.1.0',
      type: 'remote',
      category: 'demo',
      entry: 'http://127.0.0.1:4174/',
      permissions: ['host.notify'],
      distribution: 'remote',
      installed: false,
    };
    fetchMock
      .mockResolvedValueOnce(reply({ token: 'token-1', expiresAt, user }))
      .mockResolvedValueOnce(reply({ items: [remote], coreVersion: '0.26.0' }));

    const ok = await useSessionStore.getState().signIn('demo@deos.local', 'demo1234');
    expect(ok).toBe(true);
    await useSessionStore.getState().loadApps();

    expect(useSessionStore.getState().apps.map((app) => app.id)).toEqual(['remote-demo']);
  });
});

describe('cross-tab session events', () => {
  function signedIn(token = 'token-1') {
    const expiresAt = new Date(Date.now() + 60_000).toISOString();
    useSessionStore.setState({ status: 'signedIn', token, expiresAt, user });
    return expiresAt;
  }

  function storageEvent(key: string | null, newValue: string | null) {
    window.dispatchEvent(new StorageEvent('storage', { key, newValue }));
  }

  it('adopts a refreshed token for the same account', () => {
    signedIn();
    const expiresAt = new Date(Date.now() + 120_000).toISOString();
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ token: 'token-2', expiresAt, user }));

    storageEvent(STORAGE_KEY, 'token-2');

    const state = useSessionStore.getState();
    expect(state.status).toBe('signedIn');
    expect(state.token).toBe('token-2');
    expect(state.expiresAt).toBe(expiresAt);
    expect(state.user?.id).toBe(user.id);
  });

  it('signs out locally when another tab clears the session', () => {
    signedIn();
    window.localStorage.removeItem(STORAGE_KEY);

    storageEvent(STORAGE_KEY, null);

    const state = useSessionStore.getState();
    expect(state.status).toBe('signedOut');
    expect(state.token).toBeNull();
    expect(state.user).toBeNull();
    expect(state.error).toContain('请重新登录');
  });

  it('signs out locally when another tab clears all storage', () => {
    signedIn();
    window.localStorage.clear();

    storageEvent(null, null);

    expect(useSessionStore.getState().status).toBe('signedOut');
    expect(useSessionStore.getState().token).toBeNull();
  });

  it('honors an explicit sign-out broadcast from another tab', () => {
    signedIn();
    window.localStorage.setItem('deos.explicit-signout', '1');

    storageEvent('deos.explicit-signout', '1');

    expect(useSessionStore.getState().status).toBe('signedOut');
    expect(useSessionStore.getState().error).toContain('其他标签页');
  });

  it('never adopts a different account from another tab', () => {
    signedIn();
    const other = { ...user, id: 'user-2', email: 'other@deos.local' };
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        token: 'token-other',
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        user: other,
      }),
    );

    storageEvent(STORAGE_KEY, 'token-other');

    const state = useSessionStore.getState();
    expect(state.status).toBe('signedOut');
    expect(state.token).toBeNull();
    expect(state.error).toContain('其他标签页');
  });
});

describe('browser session renewal', () => {
  let fixtureId = 0;

  function due() {
    const current = {
      token: `token-near-expiry-${++fixtureId}`,
      expiresAt: new Date(Date.now() + 5_000).toISOString(),
      user,
    };
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(current));
    useSessionStore.setState({ status: 'signedIn', ...current, serverUnread: 4 });
    return current;
  }

  it('coalesces renewal and replaces only the credentials of the same account', async () => {
    const current = due();
    const next = {
      ...current,
      token: 'token-fresh',
      expiresAt: new Date(Date.now() + 900_000).toISOString(),
    };
    let finish!: (response: Response) => void;
    fetchMock.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));

    const first = useSessionStore.getState().renewBrowserSession();
    const second = useSessionStore.getState().renewBrowserSession();
    expect(first).toBe(second);
    finish(reply(next));
    await first;

    expect(useSessionStore.getState()).toMatchObject({
      status: 'signedIn',
      ...next,
      serverUnread: 4,
    });
    expect(window.localStorage.getItem(STORAGE_KEY)).toBe(JSON.stringify(next));
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
      RESTORE_PATH,
      expect.objectContaining({ method: 'POST', headers: { Accept: 'application/json' } }),
    );
  });

  it('backs off after a temporary failure without clearing the account', async () => {
    const current = due();
    fetchMock.mockResolvedValueOnce(reply({ code: 'ACCOUNT_UNAVAILABLE' }, 503));
    await useSessionStore.getState().renewBrowserSession();
    await useSessionStore.getState().renewBrowserSession();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(useSessionStore.getState()).toMatchObject({ status: 'signedIn', ...current });
  });

  it.each([401, 403])('returns to login if the cookie is rejected with %i', async (status) => {
    due();
    fetchMock.mockResolvedValueOnce(reply({ code: 'UNAUTHENTICATED' }, status));

    await useSessionStore.getState().renewBrowserSession();

    expect(useSessionStore.getState()).toMatchObject({
      status: 'signedOut',
      token: null,
      user: null,
      error: '登录已过期，请重新登录',
    });
    expect(window.localStorage.getItem(STORAGE_KEY)).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('returns to login instead of adopting a different tenant from the cookie', async () => {
    const current = due();
    fetchMock.mockResolvedValueOnce(
      reply({
        ...current,
        token: 'unexpected',
        expiresAt: new Date(Date.now() + 900_000).toISOString(),
        user: { ...user, orgId: 'org-other' },
      }),
    );

    await useSessionStore.getState().renewBrowserSession();

    expect(useSessionStore.getState()).toMatchObject({
      status: 'signedOut',
      token: null,
      user: null,
    });
    expect(window.localStorage.getItem(STORAGE_KEY)).toBeNull();
  });

  it('ignores a late restoration after the user switches accounts', async () => {
    const current = due();
    let finish!: (response: Response) => void;
    const replacement = {
      token: 'replacement',
      expiresAt: new Date(Date.now() + 900_000).toISOString(),
      user: { ...user, id: 'other-user' },
    };
    fetchMock
      .mockReturnValueOnce(new Promise((resolve) => (finish = resolve)))
      .mockResolvedValueOnce(reply(replacement));
    const renewal = useSessionStore.getState().renewBrowserSession();
    await useSessionStore.getState().signIn('other@example.test', 'fixture');
    finish(reply({ ...current, token: 'old-fresh', expiresAt: replacement.expiresAt }));
    await renewal;

    expect(useSessionStore.getState()).toMatchObject({ status: 'signedIn', ...replacement });
    expect(window.localStorage.getItem(STORAGE_KEY)).toBe(JSON.stringify(replacement));
  });

  it('joins renewal rather than signing out on a late notification 401', async () => {
    const current = due();
    const next = {
      ...current,
      token: 'token-fresh',
      expiresAt: new Date(Date.now() + 900_000).toISOString(),
    };
    let finish!: (response: Response) => void;
    fetchMock
      .mockReturnValueOnce(new Promise((resolve) => (finish = resolve)))
      .mockResolvedValueOnce(reply(next));
    const unread = useSessionStore.getState().refreshServerUnread();
    await useSessionStore.getState().renewBrowserSession();
    finish(reply({ code: 'UNAUTHENTICATED' }, 401));
    await unread;

    expect(useSessionStore.getState()).toMatchObject({
      status: 'signedIn',
      ...next,
      serverUnread: 4,
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe('server notification badge count', () => {
  function signedIn() {
    useSessionStore.setState({
      status: 'signedIn',
      token: 'token-1',
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      user,
    });
  }

  function notification(id: string, read: boolean) {
    return {
      id,
      orgId: 'org-1',
      userId: 'user-1',
      title: id,
      body: '',
      read,
      createdAt: '2026-12-07T00:00:00Z',
    };
  }

  it('counts unread server notifications from the current account', async () => {
    signedIn();
    fetchMock.mockResolvedValueOnce(
      reply({
        items: [notification('n1', false), notification('n2', true), notification('n3', false)],
      }),
    );

    await useSessionStore.getState().refreshServerUnread();

    expect(useSessionStore.getState().serverUnread).toBe(2);
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe('/v1/orgs/org-1/notifications?limit=30');
  });

  it('clears a stale count and signs out when the badge request is unauthorized', async () => {
    signedIn();
    useSessionStore.getState().setServerUnread(3);
    fetchMock.mockResolvedValueOnce(reply({ code: 'UNAUTHENTICATED' }, 401));

    await useSessionStore.getState().refreshServerUnread();

    expect(useSessionStore.getState().status).toBe('signedOut');
    expect(useSessionStore.getState().serverUnread).toBe(0);
  });

  it('never lets a stale response overwrite a newer count', async () => {
    signedIn();
    let resolveFirst: ((value: Response) => void) | undefined;
    fetchMock
      .mockReturnValueOnce(
        new Promise<Response>((resolve) => {
          resolveFirst = resolve;
        }),
      )
      .mockResolvedValueOnce(reply({ items: [notification('n2', false)] }));

    const first = useSessionStore.getState().refreshServerUnread();
    await useSessionStore.getState().refreshServerUnread();
    resolveFirst?.(reply({ items: [] }));
    await first;

    expect(useSessionStore.getState().serverUnread).toBe(1);
  });
});
