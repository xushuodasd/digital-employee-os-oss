import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import type { AppDefinition } from './appRegistry';
import { useDesktopStore } from './desktopStore';
import { launchApp, useInstalledDesktopApps } from './launcher';

type Command = {
  id: string;
  label: string;
  hint: string;
  icon: AppDefinition['icon'];
  run: () => void;
};

import type { DesktopShortcut } from './releasedPersonalApps';

export function CommandPalette({ releasedApps = [] }: { releasedApps?: DesktopShortcut[] } = {}) {
  const commandOpen = useDesktopStore((state) => state.commandOpen);
  const setCommandOpen = useDesktopStore((state) => state.setCommandOpen);
  const installedApps = [...useInstalledDesktopApps(), ...releasedApps];

  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (commandOpen) {
      setQuery('');
      setSelected(0);
      window.setTimeout(() => inputRef.current?.focus(), 0);
    }
  }, [commandOpen]);

  if (!commandOpen) {
    return null;
  }

  // 核心最小化：命令面板只检索已安装应用，避免绕过应用商店静默安装。
  const commands: Command[] = installedApps.map((app) => ({
    id: `app:${app.id}`,
    label: app.name,
    hint: app.description,
    icon: app.icon,
    run: () => void launchApp(app.id),
  }));

  const needle = query.trim().toLowerCase();
  const filtered = commands.filter((command) =>
    `${command.label} ${command.hint}`.toLowerCase().includes(needle),
  );
  const activeIndex = Math.min(selected, Math.max(0, filtered.length - 1));

  const execute = (command: Command | undefined) => {
    if (!command) {
      return;
    }
    command.run();
    setCommandOpen(false);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setSelected((value) => Math.min(value + 1, Math.max(0, filtered.length - 1)));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setSelected((value) => Math.max(0, value - 1));
    } else if (event.key === 'Enter') {
      event.preventDefault();
      execute(filtered[activeIndex]);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      setCommandOpen(false);
    }
  };

  return (
    <div
      className="command-backdrop"
      onPointerDown={() => setCommandOpen(false)}
      role="presentation"
    >
      <section
        className="command-palette"
        aria-label="命令面板"
        onPointerDown={(event) => event.stopPropagation()}
      >
        <input
          ref={inputRef}
          className="command-input"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setSelected(0);
          }}
          onKeyDown={onKeyDown}
          placeholder="搜索已安装应用"
          aria-label="搜索已安装应用"
        />

        <div className="command-results" role="listbox">
          {filtered.map((command, index) => {
            const Icon = command.icon;
            return (
              <button
                key={command.id}
                type="button"
                className={`command-item ${index === activeIndex ? 'is-selected' : ''}`}
                onPointerEnter={() => setSelected(index)}
                onClick={() => execute(command)}
                role="option"
                aria-selected={index === activeIndex}
              >
                <span className="command-icon">
                  <Icon size={16} />
                </span>
                <span className="command-label">{command.label}</span>
                <span className="command-hint">{command.hint}</span>
              </button>
            );
          })}
          {filtered.length === 0 ? <p className="command-empty">没有匹配的应用</p> : null}
        </div>
      </section>
    </div>
  );
}
