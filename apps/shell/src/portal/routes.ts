import type { MouseEvent } from 'react';
import { newId } from '../shell/id';

const base = 'https://portal.invalid';
const desktopAuthorizationPrefix = '#desktop-authorize?';
const desktopAuthorizationFields = [
  'client_id',
  'response_type',
  'code_challenge_method',
  'redirect_uri',
  'code_challenge',
  'state',
  'device_name',
];
const publicPaths = new Set(['/', '/dlc', '/news']);
export const systemWorkspacePath = '/console/os';
const accountPaths = new Set([
  '/account',
  '/console/os-system',
  '/console/download',
  '/console/credits',
  '/console/usage',
  '/console/api-keys',
  '/console/pilot',
  '/console/pilot/manage',
  '/console/settings',
  '/console/models',
  systemWorkspacePath,
]);
const legacyPaths = new Map([
  ['/announcements', '/news'],
  ['/models', '/'],
  ['/pricing', '/'],
  ['/download', '/console/download'],
  ['/console', '/console/os-system'],
  ['/console/daily-brief', systemWorkspacePath],
  ['/console/os/daily-brief', systemWorkspacePath],
  ['/console/os/validation', systemWorkspacePath],
]);

export function portalPath(pathname: string) {
  return pathname.replace(/\/+$/, '') || '/';
}

export function isPublicPath(pathname: string) {
  return publicPaths.has(pathname);
}

export function requiresPortalSession(pathname: string) {
  return accountPaths.has(pathname);
}

export function isDesktopWorkspacePath(pathname: string) {
  return pathname === systemWorkspacePath;
}

export function legacyPortalPath(pathname: string) {
  return legacyPaths.get(pathname);
}

export function desktopAuthorizationQuery(hash: string): string | null {
  if (!hash.startsWith(desktopAuthorizationPrefix)) return null;

  const values = new URLSearchParams(hash.slice(desktopAuthorizationPrefix.length));
  const query = new URLSearchParams();
  for (const field of desktopAuthorizationFields) {
    const value = values.get(field);
    if (value !== null) query.set(field, value);
  }
  return query.toString();
}

export function desktopAuthorizationPath(pathname: '/login' | '/account', query: string) {
  return `${pathname}${desktopAuthorizationPrefix}${query}`;
}

export function loginNext(next: string | null): string {
  if (!next?.startsWith('/') || next.startsWith('//') || next.includes('\\')) {
    return '/account';
  }
  try {
    const url = new URL(next, base);
    const pathname = portalPath(url.pathname);
    const destination = legacyPortalPath(pathname) ?? pathname;
    if (url.origin === base && (requiresPortalSession(destination) || destination === '/dlc')) {
      const hash = desktopAuthorizationQuery(url.hash) === null ? url.hash : '';
      return `${destination}${url.search}${hash}`;
    }
  } catch {
    // Fall back when the browser can't parse an untrusted destination.
  }
  return '/account';
}

export function loginPath(next: string) {
  return `/login?${new URLSearchParams({ next: loginNext(next) })}`;
}

let leaveCheck: (() => boolean) | undefined;
let restoringLocation: string | undefined;
type PortalHistoryState = { deosPortalHistory?: { group: string; position: number } };

export function guardPortalLeave(check: () => boolean) {
  leaveCheck = check;
  function warnBeforeUnload(event: BeforeUnloadEvent) {
    event.preventDefault();
    event.returnValue = true;
  }
  window.addEventListener('beforeunload', warnBeforeUnload);
  return () => {
    if (leaveCheck === check) leaveCheck = undefined;
    window.removeEventListener('beforeunload', warnBeforeUnload);
  };
}

export function confirmPortalLeave() {
  return leaveCheck ? leaveCheck() : true;
}

function readPortalLocation() {
  const { pathname, search, hash } = window.location;
  return `${pathname}${search}${hash}`;
}

export function getPortalLocation() {
  return restoringLocation ?? readPortalLocation();
}

function changesPortalPage(current: string, next: string) {
  return portalPath(new URL(current, base).pathname) !== portalPath(new URL(next, base).pathname);
}

export function subscribePortalLocation(listener: () => void) {
  let current = readPortalLocation();
  let currentState: PortalHistoryState | null = window.history.state;

  function onLocationChange(event: Event) {
    const next = readPortalLocation();
    const nextState: PortalHistoryState | null = window.history.state;
    if (restoringLocation) {
      if (next !== restoringLocation) {
        if (!(event instanceof PopStateEvent)) return;
        window.history.pushState(currentState, '', restoringLocation);
      }
      restoringLocation = undefined;
      return;
    }
    if (
      event instanceof PopStateEvent &&
      changesPortalPage(current, next) &&
      !confirmPortalLeave()
    ) {
      const from = currentState?.deosPortalHistory;
      const to = nextState?.deosPortalHistory;
      // A canceled traversal needs to return to the original entry without remounting the editor.
      if (from && to && from.group === to.group && from.position !== to.position) {
        restoringLocation = current;
        window.history.go(from.position - to.position);
      } else {
        window.history.pushState(currentState, '', current);
      }
      return;
    }
    current = next;
    currentState = nextState;
    listener();
  }

  window.addEventListener('popstate', onLocationChange);
  window.addEventListener('hashchange', onLocationChange);
  window.addEventListener('pageshow', onLocationChange);
  return () => {
    window.removeEventListener('popstate', onLocationChange);
    window.removeEventListener('hashchange', onLocationChange);
    window.removeEventListener('pageshow', onLocationChange);
    restoringLocation = undefined;
  };
}

export function replacePortalLocation(path: string) {
  window.history.replaceState(window.history.state, '', path);
  window.dispatchEvent(new Event('popstate'));
}

export function followPortalLink(event: MouseEvent<HTMLAnchorElement>) {
  if (
    event.defaultPrevented ||
    event.button !== 0 ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.altKey
  ) {
    return;
  }
  event.preventDefault();
  const target = event.currentTarget.href;
  if (changesPortalPage(getPortalLocation(), target) && !confirmPortalLeave()) return;
  const state: PortalHistoryState | null = window.history.state;
  const entry = state?.deosPortalHistory ?? { group: newId(), position: 0 };
  if (!state?.deosPortalHistory) {
    window.history.replaceState({ ...state, deosPortalHistory: entry }, '');
  }
  window.history.pushState(
    { deosPortalHistory: { group: entry.group, position: entry.position + 1 } },
    '',
    target,
  );
  window.dispatchEvent(new Event('popstate'));
  window.scrollTo(0, 0);
}
