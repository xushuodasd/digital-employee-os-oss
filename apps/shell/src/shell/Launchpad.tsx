import { useEffect, useRef, useState } from 'react';
import { Search } from 'lucide-react';
import { useDesktopStore } from './desktopStore';
import { launchApp, useInstalledDesktopApps } from './launcher';

import type { DesktopShortcut } from './releasedPersonalApps';

export function Launchpad({ releasedApps = [] }: { releasedApps?: DesktopShortcut[] } = {}) {
  const open = useDesktopStore((state) => state.launchpadOpen);
  const setOpen = useDesktopStore((state) => state.setLaunchpadOpen);
  const installedApps = [...useInstalledDesktopApps(), ...releasedApps];

  const [query, setQuery] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setQuery('');
      window.setTimeout(() => inputRef.current?.focus(), 0);
    }
  }, [open]);

  if (!open) {
    return null;
  }

  const needle = query.trim().toLowerCase();
  // 核心最小化：启动台只展示已安装应用，未安装应用统一去应用商店下载。
  const filtered = installedApps.filter((app) =>
    `${app.name} ${app.description} ${app.category}`.toLowerCase().includes(needle),
  );

  return (
    <div className="launchpad" onPointerDown={() => setOpen(false)} role="presentation">
      <div className="launchpad-inner" onPointerDown={(event) => event.stopPropagation()}>
        <div className="launchpad-search">
          <Search size={14} />
          <input
            ref={inputRef}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="搜索已安装应用"
            aria-label="搜索已安装应用"
          />
        </div>

        <div className="launchpad-grid" role="region" aria-label="启动台">
          {filtered.map((app) => {
            const Icon = app.icon;
            return (
              <button
                key={app.id}
                type="button"
                className="launchpad-app"
                aria-label={`${app.name} ${app.description}`}
                style={{ ['--fluent-app-accent' as string]: app.accent }}
                onClick={() => {
                  void launchApp(app.id);
                  setOpen(false);
                }}
              >
                <span className="launchpad-icon">
                  <Icon size={32} />
                </span>
                <span className="launchpad-name">{app.name}</span>
              </button>
            );
          })}
          {filtered.length === 0 ? (
            <p className="launchpad-empty">
              {needle ? '没有匹配的已安装应用' : '当前租户只预装应用市场，请到应用市场下载'}
            </p>
          ) : null}
        </div>
      </div>
    </div>
  );
}
