import { useEffect, useState } from 'react';
import { ArrowDownToLine, ArrowUpRight, Boxes, Globe, Monitor } from 'lucide-react';
import qiyaoMark from '../assets/qiyao-mark.svg';
import whiteDwarfDesktop from './assets/white-dwarf-desktop.webp';
import whiteDwarfMobile from './assets/white-dwarf-mobile.webp';
import { followPortalLink } from './routes';
import './console-download.css';

type InstallerState = { status: 'loading' | 'error' } | { status: 'ready'; href?: string };

const requirements = [
  { label: 'Windows x64', icon: Monitor },
  { label: '.NET Framework 4.8', icon: Boxes },
  { label: 'Microsoft Edge WebView2 Runtime', icon: Globe },
];

function installerHref(configured: unknown) {
  if (typeof configured !== 'string' || !configured.trim()) return undefined;
  try {
    const url = new URL(configured, window.location.href);
    if (url.username || url.password) return undefined;
    if (url.protocol === 'https:') return url.href;
    if (url.protocol === 'http:' && url.origin === window.location.origin) return url.href;
  } catch {
    // Invalid configuration has no download action.
  }
  return undefined;
}

export function ConsoleDownload() {
  const [installer, setInstaller] = useState<InstallerState>({ status: 'loading' });
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    const request = new AbortController();
    async function load() {
      try {
        const response = await fetch('/v1/public/portal', {
          credentials: 'omit',
          headers: { Accept: 'application/json' },
          signal: request.signal,
        });
        if (!response.ok) throw new Error('Installer settings are unavailable');
        const data: unknown = await response.json();
        if (!data || typeof data !== 'object' || Array.isArray(data)) {
          throw new Error('Invalid portal response');
        }
        const configured = (data as { desktopDownloadUrl?: unknown }).desktopDownloadUrl;
        if (configured !== undefined && typeof configured !== 'string') {
          throw new Error('Invalid installer setting');
        }
        if (!request.signal.aborted) {
          setInstaller({ status: 'ready', href: installerHref(configured) });
        }
      } catch {
        if (!request.signal.aborted) setInstaller({ status: 'error' });
      }
    }
    void load();
    return () => request.abort();
  }, [revision]);

  function retry() {
    setInstaller({ status: 'loading' });
    setRevision((current) => current + 1);
  }

  return (
    <div className="console-download">
      <section className="console-download-hero" aria-labelledby="download-title">
        <div className="console-download-intro">
          <h1 id="download-title" className="console-download-title">
            下载七曜桌面端
          </h1>
          <p className="console-download-lede">在 Windows 上处理任务，连接组织云工作台。</p>
          <div className="console-download-actions">
            <div className="console-download-primary">
              {installer.status === 'loading' && (
                <p className="console-download-state" role="status">
                  正在加载安装包…
                </p>
              )}
              {installer.status === 'error' && (
                <div className="console-download-failure">
                  <p className="console-download-state console-download-state--error" role="alert">
                    安装包暂时无法加载。
                  </p>
                  <button className="console-download-retry" type="button" onClick={retry}>
                    重新加载
                  </button>
                </div>
              )}
              {installer.status === 'ready' &&
                (installer.href ? (
                  <a className="console-download-cta" href={installer.href}>
                    <ArrowDownToLine size={18} aria-hidden="true" />
                    下载 Windows 版
                  </a>
                ) : (
                  <p className="console-download-state">当前部署暂未发布 Windows 安装包。</p>
                ))}
            </div>
            <a className="console-download-secondary" href="/console/os" onClick={followPortalLink}>
              打开 Web 工作台 <ArrowUpRight size={15} aria-hidden="true" />
            </a>
          </div>
        </div>
        <figure className="console-download-cover" aria-hidden="true">
          <picture>
            <source media="(max-width: 760px)" srcSet={whiteDwarfMobile} />
            <img src={whiteDwarfDesktop} alt="" fetchPriority="high" />
          </picture>
          <img className="console-download-emblem" src={qiyaoMark} alt="" width="70" height="70" />
        </figure>
      </section>
      <section className="console-download-requirements" aria-labelledby="download-requirements">
        <h2 id="download-requirements">系统要求</h2>
        <ul>
          {requirements.map(({ label, icon: Icon }) => (
            <li key={label}>
              <Icon size={15} aria-hidden="true" />
              <span>{label}</span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
