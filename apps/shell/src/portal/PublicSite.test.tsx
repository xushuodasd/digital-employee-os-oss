import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import PublicSite from './PublicSite';

vi.mock('./WhiteDwarfScene', () => ({
  default: () => <span data-testid="hero-scene" />,
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('七曜公开站点', () => {
  it('shows the public pages, source repository and current account link', () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const { rerender } = render(<PublicSite pathname="/" sessionStatus="signedOut" />);

    expect(screen.getByRole('link', { name: '登录' })).toHaveAttribute('href', '/login');
    const nav = within(screen.getByRole('navigation', { name: '官网导航' }));
    expect(nav.getAllByRole('link').map((link) => link.textContent)).toEqual([
      '首页',
      'DLC',
      '更新日志',
      '源代码',
    ]);
    expect(nav.getByRole('link', { name: '源代码' })).toHaveAttribute(
      'href',
      'https://github.com/xushuodasd/digital-employee-os-oss',
    );
    expect(screen.getByRole('link', { name: '浏览 DLC' })).toHaveAttribute('href', '/dlc');
    expect(screen.queryByRole('heading', { name: '近期产品更新' })).not.toBeInTheDocument();
    expect(screen.queryByRole('contentinfo')).not.toBeInTheDocument();
    expect(fetch).not.toHaveBeenCalled();

    rerender(<PublicSite pathname="/news/" sessionStatus="signedIn" accountName="七曜用户" />);
    expect(
      screen.getByRole('heading', { name: /^七曜最近\s*有哪些更新$/, level: 1 }),
    ).toBeInTheDocument();
    expect(document.title).toBe('更新日志｜七曜');
    expect(
      within(screen.getByRole('navigation', { name: '页脚导航' })).getByRole('link', {
        name: '更新日志',
      }),
    ).toHaveAttribute('href', '/news');
    const profile = screen.getByRole('link', { name: '用户中心' });
    expect(profile).toHaveAttribute('href', '/account');
    expect(profile).toHaveTextContent('用户中心');
    expect(
      within(screen.getByRole('navigation', { name: '官网导航' })).getByRole('link', {
        name: '更新日志',
      }),
    ).toHaveAttribute('aria-current', 'page');
  });

  it('groups existing updates under their release date and labels their platforms', () => {
    render(<PublicSite pathname="/news" sessionStatus="signedOut" />);

    const timeline = screen.getByRole('list', { name: '更新记录' });
    expect(screen.getByRole('link', { name: '查看更新' })).toHaveAttribute(
      'href',
      `#${timeline.id}`,
    );
    const release = within(timeline);
    expect(release.getByText('2026-11-27')).toHaveAttribute('datetime', '2026-11-27');
    expect(
      release.getAllByText(/^(桌面端|Web 工作台)$/).map((platform) => platform.textContent),
    ).toEqual(['桌面端', 'Web 工作台']);
    expect(
      release.getAllByRole('heading', { level: 3 }).map((heading) => heading.textContent),
    ).toEqual(['新增功能', '体验优化']);
    expect(
      release.getAllByRole('list').map((group) =>
        within(group)
          .getAllByRole('listitem')
          .map(({ id }) => id),
      ),
    ).toEqual([['desktop-sign-in', 'cloud-work'], ['web-workspace']]);
  });

  it('shows the homepage while session verification runs without a premature login link', () => {
    const { rerender } = render(
      <PublicSite pathname="/" sessionStatus="checking" accountName="缓存名称" />,
    );
    expect(screen.getByRole('heading', { level: 1 })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: '登录' })).not.toBeInTheDocument();
    expect(screen.queryByText('缓存名称')).not.toBeInTheDocument();

    rerender(<PublicSite pathname="/" sessionStatus="signedOut" />);
    expect(screen.getByRole('link', { name: '登录' })).toHaveAttribute('href', '/login');
  });

  it('keeps the white dwarf on the homepage and shares the decorative starfield on other public pages', () => {
    const { container, rerender } = render(<PublicSite pathname="/" sessionStatus="signedOut" />);
    const hero = within(screen.getByRole('region', { name: /七曜.*数字员工工作台/ }));
    expect(hero.getByTestId('hero-scene').closest('[aria-hidden]')).toHaveAttribute(
      'aria-hidden',
      'true',
    );
    expect(hero.queryByRole('button', { hidden: true })).not.toBeInTheDocument();
    expect(container.querySelector('.public-starfield')).not.toBeInTheDocument();

    rerender(<PublicSite pathname="/dlc" sessionStatus="signedOut" />);
    const starfield = container.querySelector('.public-starfield');
    expect(starfield).toHaveAttribute('aria-hidden', 'true');
    expect(screen.queryByTestId('hero-scene')).not.toBeInTheDocument();

    rerender(<PublicSite pathname="/news" sessionStatus="signedOut" />);
    expect(container.querySelector('.public-starfield')).toBe(starfield);
    expect(screen.queryByTestId('hero-scene')).not.toBeInTheDocument();
  });

  it('lists downloadable examples in order without requesting private release data', () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    render(<PublicSite pathname="/dlc" sessionStatus="signedOut" />);

    const examples = within(screen.getByRole('region', { name: '示例 DLC' }));
    expect(examples.getAllByRole('heading', { level: 3 }).map((item) => item.textContent)).toEqual([
      '会议行动项',
      '周报提纲',
      '客户跟进纪要',
    ]);
    expect(examples.getAllByRole('link').map((link) => link.getAttribute('href'))).toEqual([
      '/dlc-examples/meeting-actions.qydlc',
      '/dlc-examples/weekly-outline.qydlc',
      '/dlc-examples/customer-follow-up.qydlc',
    ]);
    expect(examples.getAllByRole('link').every((link) => link.hasAttribute('download'))).toBe(true);
    expect(screen.getByRole('link', { name: '登录查看 DLC' })).toHaveAttribute(
      'href',
      '/login?next=%2Fdlc',
    );
    expect(fetch).not.toHaveBeenCalled();
  });
});
