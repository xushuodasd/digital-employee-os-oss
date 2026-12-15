import { lazy, Suspense, useEffect, useSyncExternalStore } from 'react';
import qiyaoMark from './assets/qiyao-mark.svg';
import {
  desktopAuthorizationPath,
  desktopAuthorizationQuery,
  getPortalLocation,
  isDesktopWorkspacePath,
  isPublicPath,
  legacyPortalPath,
  loginNext,
  loginPath,
  portalPath,
  replacePortalLocation,
  requiresPortalSession,
  subscribePortalLocation,
} from './portal/routes';
import { useSessionStore } from './session/sessionStore';
import { useBrowserSessionRenewal } from './session/useBrowserSessionRenewal';
import { LoginScreen } from './shell/LoginScreen';
import { useMinimumEntryDelay } from './shell/useMinimumEntryDelay';
import './portal/portal-console.css';

const OS_ENTRY_MIN_MS = import.meta.env.MODE === 'test' ? 0 : 3000;

const loadInternalDesktop = () =>
  import('./shell/Desktop').then((module) => ({ default: module.Desktop }));

const PublicSite = lazy(() => import('./portal/PublicSite'));
const PortalConsole = lazy(() => import('./portal/PortalConsole'));
const InternalDesktop = lazy(loadInternalDesktop);

function RouteLoading({ label }: { label: string }) {
  return (
    <div className="boot-screen" aria-busy="true" role="status">
      <div className="boot-stage" aria-hidden="true">
        <span className="boot-halo" />
        <img className="boot-mark" src={qiyaoMark} alt="" width={56} height={56} />
      </div>
      <span className="boot-logo">七曜</span>
      <p>{label}</p>
      <span className="boot-progress" aria-hidden="true">
        <span className="boot-progress-bar" />
      </span>
    </div>
  );
}

export default function App() {
  useBrowserSessionRenewal();
  const status = useSessionStore((state) => state.status);
  const accountName = useSessionStore(({ status, user }) =>
    status === 'signedIn' ? user?.displayName?.trim() || user?.email?.trim() : undefined,
  );
  const boot = useSessionStore((state) => state.boot);
  const location = useSyncExternalStore(subscribePortalLocation, getPortalLocation);
  const url = new URL(window.location.origin + location);
  const pathname = portalPath(url.pathname);
  const desktopEntry = isDesktopWorkspacePath(pathname);
  const desktopReady = useMinimumEntryDelay(desktopEntry && status === 'signedIn', OS_ENTRY_MIN_MS);
  const needsSession = requiresPortalSession(pathname);
  const login = pathname === '/login';
  const desktopAuthorization =
    login || pathname === '/account' ? desktopAuthorizationQuery(url.hash) : null;
  const legacy = legacyPortalPath(pathname);
  const redirect = legacy
    ? `${legacy}${url.search}${url.hash}`
    : needsSession && status === 'signedOut'
      ? desktopAuthorization === null
        ? loginPath(location)
        : desktopAuthorizationPath('/login', desktopAuthorization)
      : login && status === 'signedIn'
        ? desktopAuthorization === null
          ? loginNext(url.searchParams.get('next'))
          : desktopAuthorizationPath('/account', desktopAuthorization)
        : null;

  useEffect(() => {
    void boot();
  }, [boot]);

  useEffect(() => {
    if (!desktopEntry || status !== 'signedIn') {
      return;
    }
    // Warm the desktop chunk behind the entry gate; the lazy boundary below
    // still owns rendering, and a failed warm stays silent.
    void loadInternalDesktop().catch(() => undefined);
  }, [desktopEntry, status]);

  useEffect(() => {
    if (redirect) {
      replacePortalLocation(redirect);
    }
  }, [redirect]);

  if (legacy) {
    return <RouteLoading label="正在打开页面…" />;
  }

  if (isPublicPath(pathname)) {
    return (
      <Suspense fallback={<RouteLoading label="正在加载七曜…" />}>
        <PublicSite pathname={pathname} sessionStatus={status} accountName={accountName} />
      </Suspense>
    );
  }

  if (!login && !needsSession) {
    return (
      <main className="portal-console portal-missing">
        <h1>页面不存在</h1>
        <a href="/">返回七曜首页</a>
      </main>
    );
  }

  if (status === 'checking') {
    return <RouteLoading label="正在恢复会话…" />;
  }

  if (status === 'signedOut') {
    return <LoginScreen />;
  }

  if (desktopEntry && !desktopReady) {
    return <RouteLoading label="正在打开工作区…" />;
  }

  return (
    <Suspense fallback={<RouteLoading label="正在打开页面…" />}>
      {login ? (
        <RouteLoading label="正在打开页面…" />
      ) : isDesktopWorkspacePath(pathname) ? (
        <InternalDesktop />
      ) : (
        <PortalConsole pathname={pathname} desktopAuthorization={desktopAuthorization} />
      )}
    </Suspense>
  );
}
