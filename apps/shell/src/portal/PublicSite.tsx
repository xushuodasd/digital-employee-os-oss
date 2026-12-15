import { useEffect } from 'react';
import { ArrowRight } from 'lucide-react';
import type { SessionStatus } from '../session/sessionStore';
import qiyaoMark from '../assets/qiyao-mark.svg';
import DlcCatalog from './DlcCatalog';
import PublicStarfield from './PublicStarfield';
import { followPortalLink } from './routes';
import WhiteDwarfScene from './WhiteDwarfScene';
import './public-site.css';

type PublicPage = 'home' | 'dlc' | 'news';

const publicLinks = [
  { page: 'home', href: '/', label: '首页' },
  { page: 'dlc', href: '/dlc', label: 'DLC' },
  { page: 'news', href: '/news', label: '更新日志' },
] as const;

const updatePlatforms = {
  desktop: '桌面端',
  web: 'Web 工作台',
};

const changelog = [
  {
    date: '2026-11-27',
    groups: [
      {
        label: '新增功能',
        updates: [
          {
            id: 'desktop-sign-in',
            platform: 'desktop',
            title: '七曜接入组织账号',
            summary: '七曜可通过系统浏览器登录工作台，在桌面端查看和管理已登录设备。',
          },
          {
            id: 'cloud-work',
            platform: 'desktop',
            title: '桌面端可提交云端任务',
            summary: '从七曜提交文本任务，查看执行进度和结果，按组织浏览扩展发行版。',
          },
        ],
      },
      {
        label: '体验优化',
        updates: [
          {
            id: 'web-workspace',
            platform: 'web',
            title: 'Web 工作台更新',
            summary: '新版工作台按应用和今日进展组织桌面，保留窗口、程序坞和应用启动台。',
          },
        ],
      },
    ],
  },
] as const;

const pageTitles: Record<PublicPage, string> = {
  home: '七曜｜数字员工工作台',
  dlc: 'DLC｜七曜',
  news: '更新日志｜七曜',
};

function pageOf(pathname: string): PublicPage {
  switch (pathname.replace(/\/+$/, '')) {
    case '/dlc':
      return 'dlc';
    case '/news':
      return 'news';
    default:
      return 'home';
  }
}

type PublicAccount = {
  sessionStatus: SessionStatus;
  accountName?: string;
};

function PublicHeader({ page, sessionStatus }: { page: PublicPage } & PublicAccount) {
  const signedIn = sessionStatus === 'signedIn';
  const accountLabel = signedIn ? '用户中心' : '登录';

  return (
    <header className="public-header">
      <div className="public-container public-header-inner">
        <a className="public-wordmark" href="/" onClick={followPortalLink} aria-label="七曜首页">
          <img src={qiyaoMark} alt="" width="28" height="28" />
          <span>七曜</span>
        </a>
        <nav className="public-nav" aria-label="官网导航">
          {publicLinks.map((item) => (
            <a
              key={item.page}
              href={item.href}
              onClick={followPortalLink}
              aria-current={item.page === page ? 'page' : undefined}
            >
              {item.label}
            </a>
          ))}
          <a href="https://github.com/xushuodasd/digital-employee-os-oss" rel="noreferrer">
            源代码
          </a>
        </nav>
        {sessionStatus !== 'checking' && (
          <a
            className="public-account-link"
            href={signedIn ? '/account' : '/login'}
            onClick={followPortalLink}
            aria-label={accountLabel}
          >
            <span className="public-account-name">{accountLabel}</span>
            <ArrowRight aria-hidden="true" size={16} />
          </a>
        )}
      </div>
    </header>
  );
}

function PublicFooter() {
  return (
    <footer className="public-footer">
      <div className="public-container public-footer-inner">
        <div>
          <a className="public-wordmark" href="/" onClick={followPortalLink} aria-label="七曜首页">
            <img src={qiyaoMark} alt="" width="28" height="28" loading="lazy" />
            <span>七曜</span>
          </a>
          <p>数字员工工作台</p>
        </div>
        <nav aria-label="页脚导航">
          {publicLinks.map(({ href, label }) => (
            <a key={href} href={href} onClick={followPortalLink}>
              {label}
            </a>
          ))}
        </nav>
      </div>
    </footer>
  );
}

function PublicHero() {
  return (
    <section className="public-hero" aria-labelledby="public-hero-title">
      <div className="public-hero-scene" aria-hidden="true">
        <WhiteDwarfScene />
      </div>
      <div className="public-hero-scrim" aria-hidden="true" />
      <div className="public-container public-hero-copy">
        <h1 id="public-hero-title">
          <span className="public-hero-name">七曜</span>{' '}
          <span className="public-hero-description">数字员工工作台</span>
        </h1>
        <p>
          <span>在 Windows 桌面发起任务，</span> <span>到 Web 工作台查看进度和结果。</span>
        </p>
        <div className="public-actions">
          <a className="public-button public-hero-primary" href="/dlc" onClick={followPortalLink}>
            浏览 DLC <ArrowRight size={18} aria-hidden="true" />
          </a>
        </div>
      </div>
    </section>
  );
}

function PublicChangelog() {
  const { hash } = window.location;
  useEffect(() => {
    if (!hash) return;
    try {
      const target = document.getElementById(decodeURIComponent(hash.slice(1)));
      if (target?.closest('.public-changelog')) {
        target.scrollIntoView({ block: 'start' });
      }
    } catch {
      // A malformed fragment can still open the changelog.
    }
  }, [hash]);

  return (
    <section className="public-container public-changelog" aria-labelledby="public-changelog-title">
      <header className="public-changelog-intro">
        <p className="public-changelog-label">更新日志</p>
        <h1 id="public-changelog-title">
          七曜最近<span>有哪些更新</span>
        </h1>
        <p className="public-changelog-summary">七曜桌面客户端与 Web 工作台的更新记录。</p>
        <a className="public-changelog-jump" href="#changelog-entries">
          查看更新
        </a>
      </header>
      <ol
        className="public-changelog-timeline"
        id="changelog-entries"
        aria-label="更新记录"
        role="list"
        tabIndex={-1}
      >
        {changelog.map(({ date, groups }) => {
          const platforms = new Set(
            groups.flatMap(({ updates }) => updates.map(({ platform }) => platform)),
          );
          return (
            <li className="public-changelog-release" key={date}>
              <div className="public-changelog-meta">
                <h2 className="public-changelog-date">
                  <time dateTime={date}>{date}</time>
                </h2>
                <div className="public-changelog-platforms">
                  {[...platforms].map((platform) => (
                    <span
                      className="public-changelog-platform"
                      data-platform={platform}
                      key={platform}
                    >
                      {updatePlatforms[platform]}
                    </span>
                  ))}
                </div>
              </div>
              <div className="public-changelog-content">
                {groups.map(({ label, updates }) => (
                  <div className="public-changelog-group" key={label}>
                    <h3>{label}</h3>
                    <ul role="list">
                      {updates.map(({ id, title, summary }) => (
                        <li className="public-changelog-update" id={id} key={id}>
                          <h4>{title}</h4> <p>{summary}</p>
                        </li>
                      ))}
                    </ul>
                  </div>
                ))}
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

function PublicDlc({ sessionStatus }: { sessionStatus: SessionStatus }) {
  return (
    <div className="public-container public-dlc">
      <header className="public-dlc-intro">
        <h1>DLC</h1>
        <p>在七曜桌面端打开 .qydlc，可将示例导入为工作流草稿。</p>
      </header>
      <DlcCatalog sessionStatus={sessionStatus} />
    </div>
  );
}

export default function PublicSite({
  pathname,
  sessionStatus,
  accountName,
}: { pathname: string } & PublicAccount) {
  const page = pageOf(pathname);

  useEffect(() => {
    const previousTitle = document.title;
    document.title = pageTitles[page];
    return () => {
      document.title = previousTitle;
    };
  }, [page]);

  return (
    <div className="public-site" data-public-page={page}>
      {(page === 'dlc' || page === 'news') && <PublicStarfield />}
      <a className="public-skip" href="#public-main">
        跳到主要内容
      </a>
      <PublicHeader page={page} sessionStatus={sessionStatus} accountName={accountName} />
      <main id="public-main" tabIndex={-1}>
        {page === 'home' && <PublicHero />}
        {page === 'dlc' && <PublicDlc sessionStatus={sessionStatus} />}
        {page === 'news' && <PublicChangelog />}
      </main>
      {page !== 'home' && <PublicFooter />}
    </div>
  );
}
