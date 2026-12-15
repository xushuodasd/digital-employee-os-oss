import { create } from 'zustand';
import {
  api,
  ApiError,
  type ApiApp,
  type ApiAuditEntry,
  type ApiAuditFilters,
  type ApiUser,
} from '../api/client';
import { isOfficialAppId, isOfficialBuiltinApp, knownAppIds } from '../shell/appRegistry';
import { switchDesktopAccount, syncDesktopOfficialApps } from '../shell/desktopStore';
import { newId } from '../shell/id';
import { canReadAudit } from './roles';

const STORAGE_KEY = 'deos.session.v1';
const SIGNED_OUT_KEY = 'deos.explicit-signout';
const LOGIN_REQUIRED_KEY = 'deos.browser-login-required';
const RENEW_BEFORE_MS = 30_000;
const RENEW_TIMEOUT_MS = 10_000;
const RENEW_RETRY_MS = 15_000;
const MAX_RENEW_RETRY_MS = 60_000;

type StoredSession = {
  token: string;
  expiresAt: string;
  user: ApiUser;
};

export type SessionStatus = 'checking' | 'signedOut' | 'signedIn';

export type InstallOutcome = { ok: true } | { ok: false; message: string };

type SessionState = {
  status: SessionStatus;
  token: string | null;
  expiresAt: string | null;
  user: ApiUser | null;
  apps: ApiApp[];
  coreVersion: string | null;
  appsLoading: boolean;
  appsError: string | null;
  installing: string | null;
  uninstalling: string | null;
  audit: ApiAuditEntry[];
  auditLoading: boolean;
  auditError: string | null;
  auditFilter: ApiAuditFilters;
  serverUnread: number;
  error: string | null;

  boot: () => Promise<void>;
  renewBrowserSession: () => Promise<void>;
  signIn: (email: string, password: string) => Promise<boolean>;
  signOut: (message?: string) => void;
  loadApps: () => Promise<void>;
  installApp: (appId: string, options?: { subscribe?: boolean }) => Promise<InstallOutcome>;
  uninstallApp: (appId: string) => Promise<InstallOutcome>;
  refreshAudit: (filters?: ApiAuditFilters) => Promise<void>;
  refreshServerUnread: () => Promise<void>;
  setServerUnread: (count: number) => void;
};

function storage(): Storage | null {
  return typeof window === 'undefined' ? null : window.localStorage;
}

function readStored(): StoredSession | null {
  const raw = storage()?.getItem(STORAGE_KEY);
  if (!raw) {
    return null;
  }
  try {
    const parsed = JSON.parse(raw) as Partial<StoredSession>;
    if (!parsed.token || !parsed.expiresAt || !parsed.user?.id || !parsed.user.orgId) {
      return null;
    }
    return parsed as StoredSession;
  } catch {
    return null;
  }
}

function writeStored(session: StoredSession): void {
  storage()?.setItem(STORAGE_KEY, JSON.stringify(session));
}

function clearStored(): void {
  storage()?.removeItem(STORAGE_KEY);
}

function isExpired(expiresAt: string): boolean {
  const timestamp = Date.parse(expiresAt);
  return Number.isNaN(timestamp) || timestamp <= Date.now();
}

function messageOf(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return '请求失败，请稍后重试';
}

function isUnauthorized(error: unknown): boolean {
  return error instanceof ApiError && error.status === 401;
}

function unauthorizedMessage(): string {
  return '登录已过期，请重新登录';
}

function normalizeApps(items: ApiApp[]): ApiApp[] {
  return items.filter((item) => knownAppIds.has(item.id) || item.distribution === 'remote');
}

let bootTask: Promise<void> | null = null;
let sessionAttempt = 0;
let renewalTask: Promise<void> | null = null;
let renewalRetry: { token: string; attempt: number; after: number; delay: number } | null = null;
let auditRequestId = 0;
let catalogRequestId = 0;
let unreadRequestId = 0;

const emptyAccountResources = {
  apps: [] as ApiApp[],
  coreVersion: null,
  appsLoading: false,
  appsError: null,
  installing: null,
  uninstalling: null,
  audit: [] as ApiAuditEntry[],
  auditLoading: false,
  auditError: null,
  auditFilter: {},
  serverUnread: 0,
};

function reauthenticateInTab() {
  window.sessionStorage.setItem(LOGIN_REQUIRED_KEY, '1');
}

function validSession(session: StoredSession | null | undefined): session is StoredSession {
  return (
    !!session &&
    typeof session.token === 'string' &&
    !!session.token.trim() &&
    typeof session.expiresAt === 'string' &&
    !isExpired(session.expiresAt) &&
    !!session.user?.id &&
    !!session.user.orgId
  );
}

export const useSessionStore = create<SessionState>((set, get) => ({
  status: 'checking',
  token: null,
  expiresAt: null,
  user: null,
  ...emptyAccountResources,
  error: null,

  boot: () => {
    if (get().status === 'signedIn') {
      return Promise.resolve();
    }
    if (bootTask) {
      return bootTask;
    }
    const attempt = sessionAttempt;
    bootTask = (async () => {
      const initial = readStored();
      const signedIn = (session: StoredSession) => {
        set({ status: 'signedIn', ...session, ...emptyAccountResources, error: null });
      };
      const signedOut = (error: string | null) => {
        set({
          status: 'signedOut',
          token: null,
          expiresAt: null,
          user: null,
          ...emptyAccountResources,
          error,
        });
      };
      const explicitSignOut = () => storage()?.getItem(SIGNED_OUT_KEY) === '1';
      const checkSharedStorage = () => {
        if (attempt !== sessionAttempt) return true;
        if (explicitSignOut()) {
          signedOut(null);
          return true;
        }
        const latest = readStored();
        if (latest?.token === initial?.token) return false;
        if (validSession(latest) && (!initial || sameAccount(initial.user, latest.user))) {
          signedIn(latest);
        } else {
          reauthenticateInTab();
          signedOut('登录状态已在其他标签页变更，请重新登录');
        }
        return true;
      };
      if (window.sessionStorage.getItem(LOGIN_REQUIRED_KEY) === '1' || explicitSignOut()) {
        signedOut(
          window.sessionStorage.getItem(LOGIN_REQUIRED_KEY) === '1' ? unauthorizedMessage() : null,
        );
        return;
      }
      let stored = initial;
      if (!validSession(stored)) {
        try {
          stored = await api.restoreBrowserSession();
        } catch {
          stored = null;
        }
        if (checkSharedStorage()) return;
        if (!validSession(stored)) {
          clearStored();
          signedOut(initial ? unauthorizedMessage() : null);
          return;
        }
        if (initial && !sameAccount(stored.user, initial.user)) {
          reauthenticateInTab();
          clearStored();
          signedOut('当前网页会话的账号已更改，请重新登录');
          return;
        }
      }

      try {
        const user = await api.me(stored.token);
        if (checkSharedStorage()) return;
        if (!sameAccount(user, stored.user)) {
          reauthenticateInTab();
          clearStored();
          signedOut('当前网页会话的账号已更改，请重新登录');
          return;
        }
        const session = { ...stored, user: { ...stored.user, ...user } };
        writeStored(session);
        signedIn(session);
      } catch (error) {
        if (checkSharedStorage()) return;
        if (isUnauthorized(error)) {
          clearStored();
          signedOut(unauthorizedMessage());
          return;
        }
        signedOut(messageOf(error));
      }
    })().finally(() => {
      bootTask = null;
    });
    return bootTask;
  },

  renewBrowserSession: () => {
    const { status, token, expiresAt, user } = get();
    if (status !== 'signedIn' || !token || !expiresAt || !user) return Promise.resolve();
    const attempt = sessionAttempt;
    if (renewalTask) return renewalTask;
    if ((browserSessionRenewalAt() ?? Infinity) > Date.now()) return Promise.resolve();

    const isCurrent = () => attempt === sessionAttempt && isCurrentAccountSession(token, user);
    const storedAtStart = readStored()?.token === token;
    const requireLogin = (keepStored: boolean, error: string) => {
      reauthenticateInTab();
      if (keepStored) {
        sessionAttempt += 1;
        set({
          status: 'signedOut',
          token: null,
          expiresAt: null,
          user: null,
          ...emptyAccountResources,
          error,
        });
      } else {
        get().signOut(error);
      }
    };
    const adopt = (next: StoredSession) => {
      const refreshApps = get().apps.length > 0 || get().appsLoading;
      set({ ...next, error: null });
      if (refreshApps) void get().loadApps();
    };
    const retry = () => {
      const previous =
        renewalRetry?.token === token && renewalRetry.attempt === attempt ? renewalRetry.delay : 0;
      const delay = previous ? Math.min(MAX_RENEW_RETRY_MS, previous * 2) : RENEW_RETRY_MS;
      renewalRetry = { token, attempt, after: Date.now() + delay, delay };
    };
    const useSharedSession = () => {
      if (!isCurrent()) return true;
      const stored = readStored();
      if (storage()?.getItem(SIGNED_OUT_KEY) === '1' || (!stored && storedAtStart)) {
        requireLogin(true, unauthorizedMessage());
        return true;
      }
      if (stored && !sameAccount(stored.user, user)) {
        requireLogin(true, '账号已在其他标签页切换，请重新登录');
        return true;
      }
      if (validSession(stored) && stored.token !== token) {
        adopt(stored);
        return true;
      }
      return false;
    };
    renewalTask = (async () => {
      try {
        const next = await api.restoreBrowserSession(AbortSignal.timeout(RENEW_TIMEOUT_MS));
        if (useSharedSession()) return;
        if (!validSession(next)) {
          requireLogin(false, unauthorizedMessage());
          return;
        }
        if (!sameAccount(next.user, user)) {
          requireLogin(false, '当前网页会话的账号已更改，请重新登录');
          return;
        }
        const renewedAt = Date.now();
        const lifetime = Date.parse(next.expiresAt) - renewedAt;
        // For a short-lived replacement, wait through at least half its lifetime
        // so the renewal window cannot trigger a loop of immediate POSTs.
        renewalRetry = {
          token: next.token,
          attempt,
          after: renewedAt + Math.min(RENEW_RETRY_MS, lifetime / 2),
          delay: 0,
        };
        const session = { ...next, user: { ...user, ...next.user } };
        writeStored(session);
        adopt(session);
      } catch (error) {
        if (useSharedSession()) return;
        if (error instanceof ApiError && [400, 401, 403].includes(error.status)) {
          requireLogin(false, unauthorizedMessage());
          return;
        }
        retry();
      }
    })().finally(() => {
      renewalTask = null;
    });
    return renewalTask;
  },

  signIn: async (email, password) => {
    const attempt = ++sessionAttempt;
    set({ error: null });
    try {
      const result = await api.login(email.trim(), password);
      if (attempt !== sessionAttempt) return false;
      const session: StoredSession = {
        token: result.token,
        expiresAt: result.expiresAt,
        user: result.user,
      };
      writeStored(session);
      storage()?.removeItem(SIGNED_OUT_KEY);
      window.sessionStorage.removeItem(LOGIN_REQUIRED_KEY);
      set({
        status: 'signedIn',
        token: session.token,
        expiresAt: session.expiresAt,
        user: session.user,
        ...emptyAccountResources,
        error: null,
      });
      return isCurrentAccountSession(session.token, session.user);
    } catch (error) {
      if (attempt !== sessionAttempt) return false;
      if (error instanceof ApiError && error.status === 401) {
        set({ status: 'signedOut', error: '邮箱或密码不正确' });
      } else if (error instanceof ApiError && error.status === 403) {
        set({ status: 'signedOut', error: '当前账号没有登录权限' });
      } else {
        set({ status: 'signedOut', error: messageOf(error) });
      }
      return false;
    }
  },

  signOut: (message) => {
    const attempt = ++sessionAttempt;
    clearStored();
    if (!message) {
      storage()?.setItem(SIGNED_OUT_KEY, '1');
      void api.logoutBrowserSession().catch(() => {
        if (attempt === sessionAttempt && get().status === 'signedOut')
          set({ error: '已退出当前页面。联网后可完成网页会话撤销。' });
      });
    }
    set({
      status: 'signedOut',
      token: null,
      expiresAt: null,
      user: null,
      ...emptyAccountResources,
      error: message ?? null,
    });
  },

  loadApps: async () => {
    const { token, user } = get();
    if (!token || !user) {
      return;
    }
    const requestId = ++catalogRequestId;
    const attempt = sessionAttempt;
    const isCurrentRequest = () =>
      requestId === catalogRequestId &&
      attempt === sessionAttempt &&
      isCurrentAccountSession(token, user);
    set({ appsLoading: true, appsError: null });
    try {
      const { items, coreVersion } = await api.apps(token, user.orgId);
      if (!isCurrentRequest()) return;
      set({ apps: normalizeApps(items), coreVersion: coreVersion ?? null, appsLoading: false });
    } catch (error) {
      if (!isCurrentRequest()) return;
      if (isUnauthorized(error)) {
        set({ appsLoading: false });
        handleUnauthorizedSessionRequest(token, user);
        return;
      }
      set({
        ...(error instanceof ApiError && error.status === 403
          ? { apps: get().apps.filter((app) => !isOfficialAppId(app.id)) }
          : {}),
        appsLoading: false,
        appsError: messageOf(error),
      });
    }
  },

  installApp: async (appId, options) => {
    const { token, user, apps, installing } = get();
    if (!token || !user) {
      return { ok: false, message: '登录状态已失效' };
    }
    const app = apps.find((item) => item.id === appId);
    if (!app) {
      return { ok: false, message: '应用不存在或目录未同步' };
    }
    if (app.installed) {
      return { ok: true };
    }
    if (installing) {
      return { ok: false, message: '已有安装任务进行中，请稍候' };
    }

    const official = isOfficialBuiltinApp(app);
    const attempt = sessionAttempt;
    set({ installing: appId });
    try {
      const install = await api.install(token, user.orgId, appId, {
        version: app.version,
        scopes: app.permissions,
        idempotencyKey: newId(),
        subscribe: options?.subscribe,
      });
      if (!isCurrentSessionAccount(attempt, user)) return { ok: false, message: '登录状态已变更' };
      if (official) {
        // The install response may predate another user's uninstall. Re-read the catalog.
        await get().loadApps();
        if (!isCurrentSessionAccount(attempt, user))
          return { ok: false, message: '登录状态已变更' };
        set({ installing: null });
        const verified = get().apps.find((item) => item.id === appId);
        return verified?.distribution === 'builtin' && verified.installed
          ? { ok: true }
          : { ok: false, message: '暂未确认应用已安装，请刷新应用市场后重试。' };
      }
      set({
        apps: get().apps.map((item) =>
          item.id === appId
            ? {
                ...item,
                installed: true,
                installedVersion: app.version,
                updateAvailable: false,
                subscriptionStatus: install?.subscriptionStatus ?? item.subscriptionStatus,
                currentPeriodEnd: install?.currentPeriodEnd ?? item.currentPeriodEnd,
              }
            : item,
        ),
        installing: null,
      });
      return { ok: true };
    } catch (error) {
      if (!isCurrentSessionAccount(attempt, user)) return { ok: false, message: '登录状态已变更' };
      if (isUnauthorized(error)) {
        set({ installing: null });
        handleUnauthorizedSessionRequest(token, user);
        return { ok: false, message: unauthorizedMessage() };
      }
      if (error instanceof ApiError && error.status === 403) {
        set({ installing: null });
        return { ok: false, message: '当前角色没有安装权限，请联系管理员' };
      }
      set({ installing: null });
      return { ok: false, message: messageOf(error) };
    }
  },

  uninstallApp: async (appId) => {
    const { token, user, uninstalling } = get();
    if (!token || !user) {
      return { ok: false, message: '登录状态已失效' };
    }
    if (appId === 'app-store') {
      return { ok: false, message: '应用市场是核心入口，不能卸载' };
    }
    if (uninstalling) {
      return { ok: false, message: '已有卸载任务进行中，请稍候' };
    }

    const attempt = sessionAttempt;
    set({ uninstalling: appId });
    try {
      await api.uninstallApp(token, user.orgId, appId);
      if (!isCurrentSessionAccount(attempt, user)) return { ok: false, message: '登录状态已变更' };
      // A catalog response started before this uninstall can still report an installation.
      const official = isOfficialAppId(appId);
      if (official) catalogRequestId += 1;
      set({
        apps: get().apps.map((item) =>
          item.id === appId
            ? {
                ...item,
                installed: false,
                installedVersion: undefined,
                updateAvailable: false,
                subscriptionStatus: 'none',
                subscribedPriceCents: undefined,
                currentPeriodEnd: undefined,
              }
            : item,
        ),
        ...(official ? { appsLoading: false } : {}),
        uninstalling: null,
      });
      return { ok: true };
    } catch (error) {
      if (!isCurrentSessionAccount(attempt, user)) return { ok: false, message: '登录状态已变更' };
      if (isUnauthorized(error)) {
        set({ uninstalling: null });
        handleUnauthorizedSessionRequest(token, user);
        return { ok: false, message: unauthorizedMessage() };
      }
      set({ uninstalling: null });
      if (error instanceof ApiError && error.status === 403) {
        return { ok: false, message: '当前角色没有卸载权限，请联系管理员' };
      }
      return { ok: false, message: messageOf(error) };
    }
  },

  refreshAudit: async (filters) => {
    const { token, user } = get();
    if (!token || !user) {
      return;
    }
    const requestId = ++auditRequestId;
    if (!canReadAudit(user.roles)) {
      set({ audit: [], auditLoading: false, auditError: null, auditFilter: {} });
      return;
    }
    const attempt = sessionAttempt;
    const isCurrentRequest = () =>
      requestId === auditRequestId && isCurrentSessionAccount(attempt, user);
    const auditFilter = filters ?? {};
    set({ audit: [], auditLoading: true, auditError: null, auditFilter });
    try {
      const { items } = await api.audit(token, user.orgId, auditFilter);
      if (!isCurrentRequest()) return;
      set({ audit: canReadAudit(get().user?.roles ?? []) ? items : [], auditLoading: false });
    } catch (error) {
      if (!isCurrentRequest()) return;
      if (isUnauthorized(error)) {
        set({ auditLoading: false });
        handleUnauthorizedSessionRequest(token, user);
        return;
      }
      set({ auditLoading: false, auditError: messageOf(error) });
    }
  },

  refreshServerUnread: async () => {
    const { token, user } = get();
    if (!token || !user) {
      return;
    }
    const requestId = ++unreadRequestId;
    const attempt = sessionAttempt;
    try {
      const { items } = await api.notifications(token, user.orgId, { limit: 30 });
      if (
        requestId !== unreadRequestId ||
        attempt !== sessionAttempt ||
        !isCurrentAccountSession(token, user)
      ) {
        return;
      }
      set({ serverUnread: items.filter((notification) => !notification.read).length });
    } catch (error) {
      if (requestId !== unreadRequestId || attempt !== sessionAttempt) {
        return;
      }
      if (isUnauthorized(error)) {
        handleUnauthorizedSessionRequest(token, user);
      }
    }
  },

  setServerUnread: (count) => {
    const next = Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 0;
    if (get().serverUnread !== next) {
      set({ serverUnread: next });
    }
  },
}));

export function isCurrentAccountSession(
  token: string,
  account: Pick<ApiUser, 'id' | 'orgId'>,
): boolean {
  const session = useSessionStore.getState();
  return (
    session.status === 'signedIn' &&
    session.token === token &&
    session.user?.id === account.id &&
    session.user.orgId === account.orgId
  );
}

function isCurrentSessionAccount(attempt: number, account: ApiUser): boolean {
  const state = useSessionStore.getState();
  return (
    attempt === sessionAttempt && state.status === 'signedIn' && sameAccount(state.user, account)
  );
}

function handleUnauthorizedSessionRequest(token: string, user: ApiUser): void {
  if (!isCurrentAccountSession(token, user)) return;
  const state = useSessionStore.getState();
  if (state.expiresAt && Date.parse(state.expiresAt) - Date.now() <= RENEW_BEFORE_MS) {
    void state.renewBrowserSession();
  } else {
    state.signOut(unauthorizedMessage());
  }
}

export function browserSessionRenewalAt(): number | null {
  const { status, token, expiresAt, user } = useSessionStore.getState();
  if (status !== 'signedIn' || !token || !expiresAt || !user) return null;
  const expiration = Date.parse(expiresAt);
  const retryAt =
    renewalRetry?.token === token && renewalRetry.attempt === sessionAttempt
      ? renewalRetry.after
      : 0;
  return Math.max(Number.isFinite(expiration) ? expiration - RENEW_BEFORE_MS : 0, retryAt);
}

useSessionStore.subscribe(({ status, token, user, apps }, previous) => {
  const account = status === 'signedIn' && token ? user : null;
  switchDesktopAccount(account);
  if (!account) return;
  if (apps !== previous.apps && apps !== emptyAccountResources.apps) {
    syncDesktopOfficialApps(apps);
  } else if (apps !== previous.apps || !sameAccount(account, previous.user)) {
    syncDesktopOfficialApps(null);
  }
});

function sameAccount(a: ApiUser | null, b: ApiUser | null): boolean {
  return !!a && !!b && a.id === b.id && a.orgId === b.orgId;
}

/**
 * Another tab owns the same browser storage. A sign-out or an account switch
 * there must not leave this tab holding a stale token, and it must never adopt
 * a different account silently. Same-account re-login only refreshes the token.
 */
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    if (event.key !== null && event.key !== STORAGE_KEY && event.key !== SIGNED_OUT_KEY) {
      return;
    }
    const state = useSessionStore.getState();
    if (state.status !== 'signedIn') {
      return;
    }

    if (event.key === SIGNED_OUT_KEY) {
      if (event.newValue !== '1') return;
      sessionAttempt += 1;
      useSessionStore.setState({
        status: 'signedOut',
        token: null,
        expiresAt: null,
        user: null,
        ...emptyAccountResources,
        error: '已在其他标签页退出登录',
      });
      return;
    }

    const next = readStored();
    if (!next || isExpired(next.expiresAt)) {
      sessionAttempt += 1;
      useSessionStore.setState({
        status: 'signedOut',
        token: null,
        expiresAt: null,
        user: null,
        ...emptyAccountResources,
        error: '登录状态已在其他标签页失效，请重新登录',
      });
      return;
    }
    if (next.token === state.token) {
      return;
    }
    if (sameAccount(next.user, state.user)) {
      useSessionStore.setState({
        token: next.token,
        expiresAt: next.expiresAt,
        user: next.user,
      });
      // Keep already authorized windows open while revalidating their grants.
      if (state.apps.length > 0 || state.appsLoading) {
        void useSessionStore.getState().loadApps();
      }
      return;
    }
    sessionAttempt += 1;
    reauthenticateInTab();
    useSessionStore.setState({
      status: 'signedOut',
      token: null,
      expiresAt: null,
      user: null,
      ...emptyAccountResources,
      error: '账号已在其他标签页切换，请重新登录',
    });
  });
}
