import { useEffect } from 'react';
import { browserSessionRenewalAt, useSessionStore } from './sessionStore';

export function useBrowserSessionRenewal() {
  const token = useSessionStore((state) => (state.status === 'signedIn' ? state.token : null));
  const expiresAt = useSessionStore((state) => state.expiresAt);

  useEffect(() => {
    if (!token || !expiresAt) return;
    let timer: number | undefined;
    let pending = false;
    let disposed = false;

    function check() {
      window.clearTimeout(timer);
      if (disposed || pending || document.visibilityState === 'hidden' || !navigator.onLine) return;
      const wakeAt = browserSessionRenewalAt();
      if (wakeAt === null) return;
      const wait = wakeAt - Date.now();
      if (wait > 0) {
        timer = window.setTimeout(check, Math.min(wait, 2_147_483_647));
        return;
      }
      pending = true;
      void useSessionStore
        .getState()
        .renewBrowserSession()
        .finally(() => {
          pending = false;
          check();
        });
    }

    document.addEventListener('visibilitychange', check);
    window.addEventListener('focus', check);
    window.addEventListener('online', check);
    check();
    return () => {
      disposed = true;
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', check);
      window.removeEventListener('focus', check);
      window.removeEventListener('online', check);
    };
  }, [expiresAt, token]);
}
