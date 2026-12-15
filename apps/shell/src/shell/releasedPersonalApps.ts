import { AppWindow } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api, type ApiPersonalApp } from '../api/client';
import { POLL_INTERVALS, startVisibilityPolling } from '../hooks/visibilityPolling';
import { useSessionStore } from '../session/sessionStore';
import type { AppDefinition } from './appRegistry';
import { isPersonalShortcut, type ShortcutId } from './types';

export type DesktopShortcut = Pick<
  AppDefinition,
  'name' | 'description' | 'category' | 'icon' | 'accent'
> & {
  id: ShortcutId;
};

const catalogChanged = 'deos:personal-app-releases-changed';

const appDeleted = 'deos:personal-app-deleted';

export function notifyPersonalAppDeleted(appId: string) {
  window.dispatchEvent(new CustomEvent(appDeleted, { detail: appId }));
  refreshReleasedPersonalApps();
}

export function onPersonalAppDeleted(handle: (appId: string) => void) {
  const listener = (event: Event) => handle((event as CustomEvent<string>).detail);
  window.addEventListener(appDeleted, listener);
  return () => window.removeEventListener(appDeleted, listener);
}

export function refreshReleasedPersonalApps() {
  window.dispatchEvent(new Event(catalogChanged));
}

function releasedShortcuts(items: ApiPersonalApp[]): DesktopShortcut[] {
  // Catalog ordering follows last edit. Keep desktop positions stable across releases.
  const ordered = [...items].sort(
    (a, b) => (a.createdAt ?? '').localeCompare(b.createdAt ?? '') || a.id.localeCompare(b.id),
  );
  return ordered.flatMap(({ id, name, description, releasedVersionId }) => {
    const shortcutId = `personal-app:${id}`;
    if (!releasedVersionId || !isPersonalShortcut(shortcutId)) return [];
    return [
      {
        id: shortcutId,
        name,
        description,
        category: '个人应用',
        icon: AppWindow,
        accent: 'linear-gradient(145deg, #6366bf, #3473bc)',
      },
    ];
  });
}

export function useReleasedPersonalApps(): DesktopShortcut[] {
  const token = useSessionStore((state) => (state.status === 'signedIn' ? state.token : null));
  const orgId = useSessionStore((state) => state.user?.orgId);
  const userId = useSessionStore((state) => state.user?.id);
  const [items, setItems] = useState<DesktopShortcut[]>([]);

  // DesktopWorkspace is keyed by account, so shortcut data is discarded at sign-out or account switch.
  useEffect(() => {
    if (!token || !orgId || !userId) return;
    let pending: AbortController | undefined;
    const refresh = () => {
      pending?.abort();
      const controller = new AbortController();
      pending = controller;
      void api
        .personalApps(token, orgId, controller.signal)
        .then(({ items }) => {
          if (!controller.signal.aborted) setItems(releasedShortcuts(items ?? []));
        })
        .catch(() => {
          // A temporary catalog failure keeps the last successful listing for this account.
        });
    };
    refresh();
    const stop = startVisibilityPolling(POLL_INTERVALS.relaxed, refresh);
    const stopDeletion = onPersonalAppDeleted((id) =>
      setItems((previous) => previous.filter((item) => item.id !== `personal-app:${id}`)),
    );
    window.addEventListener(catalogChanged, refresh);
    return () => {
      stop();
      stopDeletion();
      pending?.abort();
      window.removeEventListener(catalogChanged, refresh);
    };
  }, [token, orgId, userId]);

  return items;
}
