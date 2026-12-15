import { ChevronRight, Ellipsis, Folder, LoaderCircle, Plus, Search, X } from 'lucide-react';
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ComponentPropsWithRef,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from 'react';
import type { ApiXunxingConversationSummary } from '../api/client';
import {
  filterXunxingSessions,
  formatSessionTime,
  groupXunxingSessions,
} from './xunxingSessionGroups';

type XunxingSidebarOwnProps = {
  activeId: string | null;
  items: ApiXunxingConversationSummary[];
  archived: ApiXunxingConversationSummary[];
  archivedLoading: boolean;
  busy: boolean;
  error: string;
  narrow: boolean;
  userName: string;
  /** Task 7 supplies the directory selection flow; the sidebar only presents it. */
  currentDirectory?: string;
  directoryEditable?: boolean;
  onNew: () => void;
  onSelect: (id: string) => void;
  onArchive: (id: string) => void;
  onUnarchive: (id: string) => void;
  onDelete: (id: string) => void;
  onChangeDirectory?: (id: string) => void;
  onLoadArchived: () => void;
  onOpenCurrentDirectory?: () => void;
  onRetry?: () => void;
  onClose: () => void;
};

export type XunxingSidebarProps = XunxingSidebarOwnProps &
  Omit<ComponentPropsWithRef<'aside'>, 'children' | 'className' | 'onSelect' | 'data-narrow'>;

function directoryLabel(directory: string): string {
  return directory ? directory : '工作区根目录';
}

function menuItems(menu: HTMLElement): HTMLElement[] {
  return Array.from(menu.querySelectorAll<HTMLElement>('[role="menuitem"]')).filter(
    (item) => !item.hasAttribute('disabled'),
  );
}

function focusMenuItem(items: HTMLElement[], index: number) {
  if (items.length === 0) {
    return;
  }
  const bounded = Math.min(Math.max(index, 0), items.length - 1);
  items.forEach((item, itemIndex) => {
    item.tabIndex = itemIndex === bounded ? 0 : -1;
  });
  items[bounded]?.focus();
}

export default function XunxingSidebar({
  activeId,
  items,
  archived,
  archivedLoading,
  busy,
  error,
  narrow,
  userName,
  currentDirectory = '',
  directoryEditable = true,
  onNew,
  onSelect,
  onArchive,
  onUnarchive,
  onDelete,
  onChangeDirectory,
  onLoadArchived,
  onOpenCurrentDirectory,
  onRetry,
  onClose,
  ...rootProps
}: XunxingSidebarProps) {
  const [search, setSearch] = useState('');
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [archivedOpen, setArchivedOpen] = useState(false);
  const archivedRequested = useRef(false);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const menuRowRef = useRef<HTMLDivElement | null>(null);
  const menuTriggerRef = useRef<HTMLButtonElement | null>(null);
  const retryRef = useRef<(() => void) | null>(null);

  const closeMenu = useCallback((restoreFocus: boolean) => {
    setMenuFor(null);
    setConfirmDelete(false);
    if (restoreFocus) {
      const trigger = menuTriggerRef.current;
      if (trigger?.isConnected) {
        trigger.focus();
      }
    }
  }, []);

  useEffect(() => {
    if (menuFor === null) {
      return;
    }
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key !== 'Escape') {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      closeMenu(true);
    }
    function handlePointerDown(event: PointerEvent) {
      const row = menuRowRef.current;
      if (row && event.target instanceof Node && row.contains(event.target)) {
        return;
      }
      closeMenu(false);
    }
    document.addEventListener('keydown', handleKeyDown, true);
    document.addEventListener('pointerdown', handlePointerDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown, true);
      document.removeEventListener('pointerdown', handlePointerDown);
    };
  }, [closeMenu, menuFor]);

  // Move focus into the menu when it opens and when the delete confirmation
  // replaces the normal items. The first item is 取消 in the confirm step.
  useEffect(() => {
    if (menuFor === null) {
      return;
    }
    const menu = menuRef.current;
    if (!menu) {
      return;
    }
    focusMenuItem(menuItems(menu), 0);
  }, [confirmDelete, menuFor]);

  function handleMenuKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    const menu = menuRef.current;
    if (!menu) {
      return;
    }
    const items = menuItems(menu);
    if (items.length === 0) {
      return;
    }
    const activeIndex = items.indexOf(document.activeElement as HTMLElement);
    let next: number;
    switch (event.key) {
      case 'ArrowDown':
        next = activeIndex < 0 ? 0 : (activeIndex + 1) % items.length;
        break;
      case 'ArrowUp':
        next = activeIndex < 0 ? items.length - 1 : (activeIndex - 1 + items.length) % items.length;
        break;
      case 'Home':
        next = 0;
        break;
      case 'End':
        next = items.length - 1;
        break;
      default:
        return;
    }
    event.preventDefault();
    event.stopPropagation();
    focusMenuItem(items, next);
  }

  function toggleMenu(id: string, event: ReactMouseEvent<HTMLButtonElement>) {
    menuTriggerRef.current = event.currentTarget;
    if (menuFor === id) {
      closeMenu(true);
      return;
    }
    setMenuFor(id);
    setConfirmDelete(false);
  }

  function runAction(action: () => void) {
    retryRef.current = action;
    action();
    closeMenu(false);
  }

  function toggleArchived() {
    const next = !archivedOpen;
    setArchivedOpen(next);
    if (next && !archivedRequested.current) {
      archivedRequested.current = true;
      retryRef.current = onLoadArchived;
      onLoadArchived();
    }
  }

  function renderRow(item: ApiXunxingConversationSummary, archivedRow: boolean) {
    const title = item.title || '未命名对话';
    const menuOpen = menuFor === item.id;
    const active = !archivedRow && item.id === activeId;
    return (
      <div
        key={`${archivedRow ? 'archived' : 'active'}:${item.id}`}
        className="xunxing-session-row"
        role="listitem"
        data-active={active ? 'true' : undefined}
        data-menu-open={menuOpen ? 'true' : undefined}
        ref={menuOpen ? menuRowRef : undefined}
      >
        <button
          type="button"
          className="xunxing-history-item xunxing-session-main"
          data-active={active ? 'true' : undefined}
          aria-current={active ? 'true' : undefined}
          onClick={() => onSelect(item.id)}
        >
          <span className="xunxing-session-title">{title}</span>
          <time dateTime={item.updatedAt}>{formatSessionTime(item.updatedAt)}</time>
        </button>
        <button
          type="button"
          className="xunxing-session-more"
          aria-label="会话操作"
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          ref={menuOpen ? menuTriggerRef : undefined}
          onClick={(event) => toggleMenu(item.id, event)}
        >
          <Ellipsis size={15} aria-hidden="true" />
        </button>

        {menuOpen ? (
          <div
            ref={menuRef}
            className="xunxing-session-menu"
            role="menu"
            aria-label={`${title} 操作`}
            onKeyDown={handleMenuKeyDown}
          >
            {confirmDelete ? (
              <div role="group" aria-label="确认删除">
                <p className="xunxing-session-menu-note" role="presentation">
                  删除后不可恢复
                </p>
                <div className="xunxing-session-menu-confirm" role="none">
                  <button
                    type="button"
                    role="menuitem"
                    tabIndex={-1}
                    className="xunxing-session-menu-cancel"
                    onClick={() => setConfirmDelete(false)}
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    tabIndex={-1}
                    className="xunxing-session-menu-danger"
                    disabled={busy}
                    onClick={() => runAction(() => onDelete(item.id))}
                  >
                    删除
                  </button>
                </div>
              </div>
            ) : archivedRow ? (
              <>
                <button
                  type="button"
                  role="menuitem"
                  tabIndex={-1}
                  disabled={busy}
                  onClick={() => runAction(() => onUnarchive(item.id))}
                >
                  恢复
                </button>
                <button
                  type="button"
                  role="menuitem"
                  tabIndex={-1}
                  className="xunxing-session-menu-danger"
                  onClick={() => setConfirmDelete(true)}
                >
                  删除…
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  role="menuitem"
                  tabIndex={-1}
                  disabled={busy}
                  onClick={() => runAction(() => onArchive(item.id))}
                >
                  归档
                </button>
                {onChangeDirectory &&
                (directoryEditable || item.id !== activeId) &&
                item.kind !== 'personal_app_build' ? (
                  <button
                    type="button"
                    role="menuitem"
                    tabIndex={-1}
                    disabled={busy}
                    onClick={() => runAction(() => onChangeDirectory(item.id))}
                  >
                    更换目录…
                  </button>
                ) : null}
                <button
                  type="button"
                  role="menuitem"
                  tabIndex={-1}
                  className="xunxing-session-menu-danger"
                  onClick={() => setConfirmDelete(true)}
                >
                  删除…
                </button>
              </>
            )}
          </div>
        ) : null}
      </div>
    );
  }

  const groups = groupXunxingSessions(filterXunxingSessions(items, search));
  const searching = search.trim().length > 0;

  return (
    <aside {...rootProps} className="xunxing-history" data-narrow={narrow ? 'true' : undefined}>
      <header className="xunxing-sidebar-brand">
        <h3>七曜巡星</h3>
        {narrow ? (
          <button
            type="button"
            className="xunxing-icon-button xunxing-history-close"
            aria-label="关闭对话历史"
            title="关闭对话历史"
            onClick={onClose}
          >
            <X size={15} aria-hidden="true" />
          </button>
        ) : null}
      </header>

      <button type="button" className="xunxing-sidebar-new" onClick={onNew} disabled={busy}>
        <Plus size={15} aria-hidden="true" />
        新建会话
      </button>

      <label className="xunxing-sidebar-search">
        <Search size={13} aria-hidden="true" />
        <input
          type="search"
          aria-label="搜索会话"
          placeholder="搜索会话…"
          value={search}
          autoComplete="off"
          onChange={(event) => setSearch(event.target.value)}
        />
      </label>

      <div className="xunxing-sidebar-scroll">
        {error ? (
          <div className="xunxing-sidebar-error" role="alert">
            <span>{error}</span>
            <button
              type="button"
              onClick={() => (retryRef.current ? retryRef.current() : onRetry?.())}
            >
              重试
            </button>
          </div>
        ) : null}

        {groups.length === 0 ? (
          <p className="xunxing-history-state">
            {searching ? '没有匹配的会话' : '还没有会话，点上方新建会话开始'}
          </p>
        ) : (
          <nav className="xunxing-session-groups" aria-label="对话列表">
            {groups.map((group) => (
              <section key={group.key} className="xunxing-session-group">
                <h4>{group.label}</h4>
                <div className="xunxing-session-items" role="list">
                  {group.items.map((item) => renderRow(item, false))}
                </div>
              </section>
            ))}
          </nav>
        )}

        <section className="xunxing-archived">
          <button
            type="button"
            className="xunxing-archived-toggle"
            aria-expanded={archivedOpen}
            onClick={toggleArchived}
          >
            <ChevronRight size={13} aria-hidden="true" />
            已归档
            {archived.length > 0 ? ` ${archived.length}` : ''}
          </button>
          {archivedOpen ? (
            archivedLoading ? (
              <p className="xunxing-history-state" role="status">
                <LoaderCircle size={13} className="spin" aria-hidden="true" />
                正在读取已归档会话…
              </p>
            ) : archived.length === 0 ? (
              <p className="xunxing-history-state">还没有归档会话</p>
            ) : (
              <div className="xunxing-session-items" role="list">
                {archived.map((item) => renderRow(item, true))}
              </div>
            )
          ) : null}
        </section>
      </div>

      <footer className="xunxing-sidebar-footer">
        <button
          type="button"
          className="xunxing-sidebar-directory"
          onClick={onOpenCurrentDirectory}
          disabled={!onOpenCurrentDirectory}
          title={directoryLabel(currentDirectory)}
        >
          <Folder size={13} aria-hidden="true" />
          <span>工作目录：{directoryLabel(currentDirectory)}</span>
        </button>
        <span className="xunxing-sidebar-user">{userName}</span>
      </footer>
    </aside>
  );
}
