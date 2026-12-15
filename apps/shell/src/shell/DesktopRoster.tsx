import { useEffect, useState, type ReactElement } from 'react';
import { Bot } from 'lucide-react';
import { api } from '../api/client';
import { POLL_INTERVALS, startVisibilityPolling } from '../hooks/visibilityPolling';
import { isCurrentAccountSession, useSessionStore } from '../session/sessionStore';
import { launchApp } from './launcher';
import { deriveRoster, type RosterRow } from './rosterModel';

type RosterState = { key: string; rows: RosterRow[] };

export function DesktopRoster(): ReactElement | null {
  const token = useSessionStore((state) => state.token);
  const userId = useSessionStore((state) => state.user?.id);
  const orgId = useSessionStore((state) => state.user?.orgId);
  const sessionKey = token && userId && orgId ? `${orgId}:${userId}:${token}` : null;
  const [state, setState] = useState<RosterState | null>(null);

  useEffect(() => {
    if (!token || !userId || !orgId || !sessionKey) {
      setState(null);
      return;
    }
    const account = { id: userId, orgId };
    const key = sessionKey;
    let disposed = false;
    let requestId = 0;
    let controller = new AbortController();

    const load = async () => {
      const current = ++requestId;
      const signal = controller.signal;
      try {
        const [employeeResult, taskResult] = await Promise.all([
          api.employees(token, orgId),
          api.desktopTasks(token, orgId, '', 30, signal),
        ]);
        if (
          disposed ||
          signal.aborted ||
          current !== requestId ||
          !isCurrentAccountSession(token, account)
        ) {
          return;
        }
        setState({
          key,
          rows: deriveRoster(employeeResult.items, taskResult.items, new Date()),
        });
      } catch {
        if (
          disposed ||
          signal.aborted ||
          current !== requestId ||
          !isCurrentAccountSession(token, account)
        ) {
          return;
        }
        setState(null);
      }
    };

    // Loading, errors and an empty list all render nothing at all.
    setState(null);
    void load();

    const stopPolling = startVisibilityPolling(POLL_INTERVALS.relaxed, () => {
      controller.abort();
      controller = new AbortController();
      void load();
    });

    return () => {
      disposed = true;
      requestId += 1;
      controller.abort();
      stopPolling();
    };
  }, [token, userId, orgId, sessionKey]);

  // Rows from a previous account never paint: the key must match the session.
  const rows = state && state.key === sessionKey ? state.rows : null;
  if (!rows || rows.length === 0) {
    return null;
  }

  const counts = { wait: 0, busy: 0, failed: 0, idle: 0 };
  for (const row of rows) {
    counts[row.state] += 1;
  }
  const summary = `${counts.busy} 位在忙 · ${counts.idle} 位待命${
    counts.wait > 0 ? ` · ${counts.wait} 位等你确认` : ''
  }`;

  return (
    <section className="desktop-roster" aria-label="在岗数字员工">
      <header className="roster-head">
        <strong>在岗数字员工</strong>
        <span>{summary}</span>
      </header>
      <div className="roster-list">
        {rows.map((row) => (
          <button
            key={row.id}
            type="button"
            className={`roster-row roster-row--${row.state}`}
            title={`${row.name} · ${row.roleTitle}`}
            onClick={() => void launchApp('system-xunxing')}
          >
            <span className="roster-row-tile" aria-hidden="true">
              <Bot size={18} />
            </span>
            <span className="roster-row-copy">
              <span className="roster-row-name">{row.name}</span>
              <span className="roster-row-detail">
                {row.detail}
                {row.nextRunClock ? (
                  <span className="roster-row-time"> {row.nextRunClock}</span>
                ) : null}
              </span>
            </span>
            {row.state === 'wait' ? (
              <span className="roster-row-action" aria-hidden="true">
                确认
              </span>
            ) : null}
          </button>
        ))}
      </div>
    </section>
  );
}
