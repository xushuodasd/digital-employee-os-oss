import { fireEvent, render, screen, within } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { ApiXunxingConversationSummary } from '../api/client';
import XunxingSidebar from './XunxingSidebar';

type SidebarProps = ComponentProps<typeof XunxingSidebar>;

function localIso(daysAgo: number, hour: number, minute = 0): string {
  const value = new Date();
  value.setDate(value.getDate() - daysAgo);
  value.setHours(hour, minute, 0, 0);
  return value.toISOString();
}

const todayLate: ApiXunxingConversationSummary = {
  id: 'today-late',
  title: '松墨账本需求',
  updatedAt: localIso(0, 11),
};
const todayEarly: ApiXunxingConversationSummary = {
  id: 'today-early',
  title: '周报整理',
  updatedAt: localIso(0, 9),
};
const yesterdayItem: ApiXunxingConversationSummary = {
  id: 'yesterday',
  title: '客户名单核对',
  updatedAt: localIso(1, 18, 2),
};

function defaultProps(overrides: Partial<SidebarProps> = {}): SidebarProps {
  return {
    activeId: todayLate.id,
    items: [todayEarly, todayLate, yesterdayItem],
    archived: [],
    archivedLoading: false,
    busy: false,
    error: '',
    narrow: true,
    userName: 'demo-user',
    currentDirectory: '',
    onNew: vi.fn(),
    onSelect: vi.fn(),
    onArchive: vi.fn(),
    onUnarchive: vi.fn(),
    onDelete: vi.fn(),
    onLoadArchived: vi.fn(),
    onOpenCurrentDirectory: vi.fn(),
    onClose: vi.fn(),
    ...overrides,
  };
}

function renderSidebar(overrides: Partial<SidebarProps> = {}) {
  const props = defaultProps(overrides);
  const view = render(<XunxingSidebar {...props} />);
  return { ...view, props };
}

function mainButtons(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>('.xunxing-session-main'));
}

describe('XunxingSidebar', () => {
  it('renders date groups in order and marks the active session', () => {
    const { container } = renderSidebar();

    const headings = screen.getAllByRole('heading', { level: 4 }).map((node) => node.textContent);
    expect(headings).toEqual(['今天', '昨天']);

    const rows = mainButtons(container);
    expect(rows[0]).toHaveTextContent('松墨账本需求');
    expect(rows[1]).toHaveTextContent('周报整理');
    expect(rows[2]).toHaveTextContent('客户名单核对');
    expect(rows[0]).toHaveAttribute('aria-current', 'true');
    expect(rows[1]).not.toHaveAttribute('aria-current');
  });

  it('filters by title and restores the list when the query is cleared', () => {
    const { container } = renderSidebar();
    const search = screen.getByRole('searchbox', { name: '搜索会话' });

    fireEvent.change(search, { target: { value: '风险' } });
    expect(screen.getByText('没有匹配的会话')).toBeVisible();
    expect(mainButtons(container)).toHaveLength(0);

    fireEvent.change(search, { target: { value: '松墨' } });
    expect(mainButtons(container).map((node) => node.textContent)).toEqual([
      expect.stringContaining('松墨账本需求'),
    ]);

    fireEvent.change(search, { target: { value: '' } });
    expect(mainButtons(container)).toHaveLength(3);
  });

  it('archives and deletes only after the inline confirmation', () => {
    const onArchive = vi.fn();
    const onDelete = vi.fn();
    const first = renderSidebar({ activeId: null, items: [todayLate], onArchive, onDelete });

    fireEvent.click(screen.getByRole('button', { name: '会话操作' }));
    expect(screen.getByRole('menuitem', { name: '归档' })).toBeVisible();
    fireEvent.click(screen.getByRole('menuitem', { name: '删除…' }));
    expect(screen.getByText('删除后不可恢复')).toBeVisible();

    fireEvent.click(screen.getByRole('menuitem', { name: '取消' }));
    expect(onDelete).not.toHaveBeenCalled();
    expect(screen.queryByText('删除后不可恢复')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('menuitem', { name: '删除…' }));
    fireEvent.click(screen.getByRole('menuitem', { name: '删除' }));
    expect(onDelete).toHaveBeenCalledTimes(1);
    expect(onDelete).toHaveBeenCalledWith('today-late');
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    first.unmount();

    const onArchiveOnly = vi.fn();
    renderSidebar({ activeId: null, items: [todayLate], onArchive: onArchiveOnly });
    fireEvent.click(screen.getByRole('button', { name: '会话操作' }));
    fireEvent.click(screen.getByRole('menuitem', { name: '归档' }));
    expect(onArchiveOnly).toHaveBeenCalledTimes(1);
    expect(onArchiveOnly).toHaveBeenCalledWith('today-late');
  });

  it('loads archived sessions once on first expand and restores one', () => {
    const onLoadArchived = vi.fn();
    const onUnarchive = vi.fn();
    const { rerender } = renderSidebar({ onLoadArchived, onUnarchive });

    fireEvent.click(screen.getByRole('button', { name: /已归档/ }));
    expect(onLoadArchived).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: /已归档/ }));
    fireEvent.click(screen.getByRole('button', { name: /已归档/ }));
    expect(onLoadArchived).toHaveBeenCalledTimes(1);

    rerender(
      <XunxingSidebar {...defaultProps({ onLoadArchived, onUnarchive, archivedLoading: true })} />,
    );
    expect(screen.getByText('正在读取已归档会话…')).toBeVisible();

    rerender(
      <XunxingSidebar
        {...defaultProps({
          onLoadArchived,
          onUnarchive,
          archived: [{ ...todayEarly, id: 'archived-1', title: '已归档周报' }],
        })}
      />,
    );
    expect(screen.getByText('已归档周报')).toBeVisible();
    const archivedRow = screen.getByText('已归档周报').closest('.xunxing-session-row');
    expect(archivedRow).not.toBeNull();
    fireEvent.click(within(archivedRow as HTMLElement).getByRole('button', { name: '会话操作' }));
    fireEvent.click(screen.getByRole('menuitem', { name: '恢复' }));
    expect(onUnarchive).toHaveBeenCalledTimes(1);
    expect(onUnarchive).toHaveBeenCalledWith('archived-1');
  });

  it('shows the working directory and user name in the footer', () => {
    const onOpenCurrentDirectory = vi.fn();
    const { unmount } = renderSidebar({
      currentDirectory: 'projects/账本',
      userName: 'demo-user',
      onOpenCurrentDirectory,
    });

    expect(screen.getByText('demo-user')).toBeVisible();
    const directory = screen.getByRole('button', { name: '工作目录：projects/账本' });
    fireEvent.click(directory);
    expect(onOpenCurrentDirectory).toHaveBeenCalledTimes(1);
    unmount();

    renderSidebar({ currentDirectory: '', onOpenCurrentDirectory: undefined });
    expect(screen.getByRole('button', { name: '工作目录：工作区根目录' })).toBeDisabled();
  });

  it('renders a 120-character title as a single truncated line', () => {
    const longTitle = '长'.repeat(120);
    const { container } = renderSidebar({
      activeId: null,
      items: [{ ...todayLate, title: longTitle }],
    });

    const title = screen.getByText(longTitle);
    expect(title).toHaveClass('xunxing-session-title');
    expect(mainButtons(container)).toHaveLength(1);
  });

  it('closes the row menu with Escape and returns focus to the trigger', () => {
    renderSidebar({ activeId: null, items: [todayLate] });

    const trigger = screen.getByRole('button', { name: '会话操作' });
    fireEvent.click(trigger);
    expect(screen.getByRole('menu')).toBeVisible();

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it('moves focus through the menu with arrow, Home, and End keys', () => {
    renderSidebar({
      activeId: null,
      items: [todayLate],
      onChangeDirectory: vi.fn(),
    });

    fireEvent.click(screen.getByRole('button', { name: '会话操作' }));
    const menu = screen.getByRole('menu');
    const archive = screen.getByRole('menuitem', { name: '归档' });
    const changeDirectory = screen.getByRole('menuitem', { name: '更换目录…' });
    const remove = screen.getByRole('menuitem', { name: '删除…' });

    expect(archive).toHaveFocus();
    expect(archive).toHaveAttribute('tabindex', '0');
    expect(changeDirectory).toHaveAttribute('tabindex', '-1');

    fireEvent.keyDown(menu, { key: 'ArrowDown' });
    expect(changeDirectory).toHaveFocus();
    expect(changeDirectory).toHaveAttribute('tabindex', '0');
    expect(archive).toHaveAttribute('tabindex', '-1');

    fireEvent.keyDown(menu, { key: 'End' });
    expect(remove).toHaveFocus();

    fireEvent.keyDown(menu, { key: 'Home' });
    expect(archive).toHaveFocus();

    fireEvent.keyDown(menu, { key: 'ArrowUp' });
    expect(remove).toHaveFocus();
  });

  it('focuses 取消 when the delete confirmation opens', () => {
    const onDelete = vi.fn();
    renderSidebar({ activeId: null, items: [todayLate], onDelete });

    fireEvent.click(screen.getByRole('button', { name: '会话操作' }));
    fireEvent.click(screen.getByRole('menuitem', { name: '删除…' }));

    expect(screen.getByText('删除后不可恢复')).toBeVisible();
    const cancel = screen.getByRole('menuitem', { name: '取消' });
    expect(cancel).toHaveFocus();

    fireEvent.keyDown(screen.getByRole('menu'), { key: 'ArrowDown' });
    expect(screen.getByRole('menuitem', { name: '删除' })).toHaveFocus();
    expect(onDelete).not.toHaveBeenCalled();
  });

  it('reports row action errors inline with a retry action', () => {
    renderSidebar({ error: '归档失败，请稍后重试。' });

    expect(screen.getByRole('alert')).toHaveTextContent('归档失败，请稍后重试。');
    expect(screen.getByRole('button', { name: '重试' })).toBeVisible();
  });

  it('does not render a directory change action unless a handler is provided', () => {
    renderSidebar({ activeId: null, items: [todayLate] });
    fireEvent.click(screen.getByRole('button', { name: '会话操作' }));
    expect(screen.queryByRole('menuitem', { name: '更换目录…' })).not.toBeInTheDocument();
  });

  it('keeps 更换目录… on non-active idle rows while the active row has a live turn', () => {
    const buildItem: ApiXunxingConversationSummary = {
      id: 'build-1',
      title: '制作应用会话',
      updatedAt: localIso(0, 8),
      kind: 'personal_app_build',
    };
    renderSidebar({
      activeId: todayLate.id,
      items: [todayEarly, todayLate, buildItem],
      directoryEditable: false,
      onChangeDirectory: vi.fn(),
    });

    const openMenu = (title: string) => {
      const row = screen.getByText(title).closest('.xunxing-session-row');
      fireEvent.click(within(row as HTMLElement).getByRole('button', { name: '会话操作' }));
    };

    openMenu('周报整理');
    expect(screen.getByRole('menuitem', { name: '更换目录…' })).toBeVisible();
    fireEvent.keyDown(document, { key: 'Escape' });

    openMenu('松墨账本需求');
    expect(screen.queryByRole('menuitem', { name: '更换目录…' })).not.toBeInTheDocument();
    fireEvent.keyDown(document, { key: 'Escape' });

    openMenu('制作应用会话');
    expect(screen.queryByRole('menuitem', { name: '更换目录…' })).not.toBeInTheDocument();
  });

  it('renders the optional directory change action when provided', () => {
    const onChangeDirectory = vi.fn();
    renderSidebar({ activeId: null, items: [todayLate], onChangeDirectory });

    fireEvent.click(screen.getByRole('button', { name: '会话操作' }));
    fireEvent.click(screen.getByRole('menuitem', { name: '更换目录…' }));
    expect(onChangeDirectory).toHaveBeenCalledWith('today-late');
  });
});
