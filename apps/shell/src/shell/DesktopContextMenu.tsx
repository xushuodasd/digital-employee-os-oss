import { Fragment, useLayoutEffect, useRef, type KeyboardEvent } from 'react';
import type { LucideIcon } from 'lucide-react';

export type DesktopMenuAction = {
  label: string;
  icon: LucideIcon;
  run: () => void;
  disabled?: boolean;
  danger?: boolean;
  separatorBefore?: boolean;
};

type DesktopContextMenuProps = {
  label: string;
  x: number;
  y: number;
  actions: DesktopMenuAction[];
  onDismiss: () => void;
  onSelect: (action: DesktopMenuAction) => void;
  className?: string;
  placement?: 'below' | 'above';
};

export function DesktopContextMenu({
  label,
  x,
  y,
  actions,
  onDismiss,
  onSelect,
  className,
  placement = 'below',
}: DesktopContextMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const menu = menuRef.current;
    if (!menu) return;
    const margin = 8;
    const fitsBelow = y + menu.offsetHeight + margin <= window.innerHeight;
    const top = placement === 'above' || !fitsBelow ? y - menu.offsetHeight - margin : y;
    const fitsRight = x + menu.offsetWidth + margin <= window.innerWidth;
    const left = fitsRight ? x : x - menu.offsetWidth - margin;
    menu.style.left = `${Math.max(margin, Math.min(left, window.innerWidth - menu.offsetWidth - margin))}px`;
    menu.style.top = `${Math.max(margin, Math.min(top, window.innerHeight - menu.offsetHeight - margin))}px`;
    const first = menu.querySelector<HTMLButtonElement>('button:not(:disabled)');
    (first ?? menu).focus({ preventScroll: true });
  }, [x, y, placement]);

  function handleKeys(event: KeyboardEvent<HTMLDivElement>) {
    const buttons = Array.from(
      event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'),
    );
    const current = buttons.findIndex((button) => button === document.activeElement);
    if (event.key === 'Escape' || event.key === 'Tab') {
      if (event.key === 'Escape') event.preventDefault();
      event.stopPropagation();
      onDismiss();
      return;
    }
    if (!buttons.length) return;

    let next: number;
    switch (event.key) {
      case 'ArrowDown':
        next = current < 0 ? 0 : (current + 1) % buttons.length;
        break;
      case 'ArrowUp':
        next = current < 0 ? buttons.length - 1 : (current - 1 + buttons.length) % buttons.length;
        break;
      case 'Home':
        next = 0;
        break;
      case 'End':
        next = buttons.length - 1;
        break;
      default:
        return;
    }
    event.preventDefault();
    event.stopPropagation();
    buttons[next]?.focus();
  }

  return (
    <div
      ref={menuRef}
      className={`system-popover system-context-menu${className ? ` ${className}` : ''}`}
      role="menu"
      aria-label={label}
      tabIndex={-1}
      onKeyDown={handleKeys}
      onContextMenu={(event) => event.preventDefault()}
    >
      {actions.map((action) => (
        <Fragment key={action.label}>
          {action.separatorBefore ? (
            <div className="context-menu-separator" role="separator" />
          ) : null}
          <button
            type="button"
            role="menuitem"
            tabIndex={-1}
            disabled={action.disabled}
            className={action.danger ? 'is-danger' : undefined}
            onClick={() => onSelect(action)}
          >
            <action.icon size={16} aria-hidden="true" />
            {action.label}
          </button>
        </Fragment>
      ))}
    </div>
  );
}
