import {
  ArrowLeft,
  ArrowRight,
  ExternalLink,
  Globe,
  LoaderCircle,
  RefreshCw,
  Save,
} from 'lucide-react';
import { useEffect, useRef, useState, type ChangeEvent, type KeyboardEvent } from 'react';
import {
  api,
  ApiError,
  type ApiWebPage,
  type ApiWorkspace,
  type ApiWorkspaceRuntimePolicyView,
} from '../api/client';
import { useSessionStore } from '../session/sessionStore';
import { systemWorkspaceOf, useDesktopStore } from './desktopStore';
import './system-web.css';

type Scope = { token: string; orgId: string };
type Nav = { entries: string[]; index: number };
// 抓取成功后如何提交历史：push 追加新地址，index 跳到既有地址（后退/前进）。
type NavCommit = { kind: 'push' } | { kind: 'index'; index: number };

// 首次打开、尚未抓取时的说明文案，与设计文档保持一致。
const emptyHint =
  '公开页面可读；需要登录或强 JavaScript 的站点会提示「需要真实浏览器」，并提供在系统浏览器打开。';

function httpLink(url: string) {
  return /^https?:\/\//i.test(url);
}

function webError(error: unknown, fallback: string) {
  if (error instanceof DOMException && error.name === 'AbortError') return '';
  if (!(error instanceof ApiError)) return fallback;
  if (error.status === 401 || error.status === 403) return '权限不足或工作区已停用网页访问。';
  if (error.status === 404) return '工作区或页面不存在。';
  if (error.status === 413) return '页面过大。';
  if (error.status === 415) return '不支持的内容类型。';
  if (error.status === 429) return '频率限制或今日抓取预算已用完。';
  if (error.status === 502) return '抓取失败，请稍后重试。';
  if (error.status === 0) return '无法连接服务，请重试。';
  return '抓取失败，请重试。';
}

function openExternal(url: string) {
  window.open(url, '_blank', 'noopener,noreferrer');
}

export default function SystemWeb({ active = true }: { active?: boolean }) {
  const token = useSessionStore((state) => (state.status === 'signedIn' ? state.token : null));
  const user = useSessionStore((state) => state.user);
  const workspaceId = useDesktopStore((state) => state.workspaceId);
  if (!token || !user) {
    return (
      <section className="system-web" aria-label="网页">
        <p className="system-web-state" role="status">
          请先登录后使用网页。
        </p>
      </section>
    );
  }
  const kind = systemWorkspaceOf(workspaceId);
  return (
    <section className="system-web" aria-label="网页">
      <WebWorkspace
        key={JSON.stringify([user.orgId, user.id, kind])}
        token={token}
        orgId={user.orgId}
        kind={kind}
        active={active}
      />
    </section>
  );
}

function WebWorkspace({
  token,
  orgId,
  kind,
  active,
}: Scope & { kind: 'personal' | 'team'; active: boolean }) {
  const [selectedId, setSelectedId] = useState('');
  const [load, setLoad] = useState<
    { workspaces: ApiWorkspace[] } | { error: string } | undefined
  >();

  useEffect(() => {
    const controller = new AbortController();
    const request =
      kind === 'personal'
        ? api.ensureWorkspace(token, orgId, controller.signal).then((workspace) => [workspace])
        : api
            .listWorkspaces(token, orgId, controller.signal)
            .then(({ items }) => items.filter((workspace) => workspace.kind === 'team'));
    void request.then(
      (workspaces) => {
        if (!controller.signal.aborted) setLoad({ workspaces });
      },
      (error: unknown) => {
        if (!controller.signal.aborted) setLoad({ error: webError(error, '无法读取工作区。') });
      },
    );
    return () => controller.abort();
  }, [kind, orgId, token]);

  if (!load) {
    return (
      <p className="system-web-state" role="status">
        正在读取工作区…
      </p>
    );
  }
  if ('error' in load) {
    return (
      <p className="system-web-state" role="alert">
        {load.error}
      </p>
    );
  }

  const workspace = load.workspaces.find(({ id }) => id === selectedId) ?? load.workspaces[0];
  if (!workspace) {
    return <p className="system-web-state">没有可用的团队工作区</p>;
  }

  return (
    <>
      {load.workspaces.length > 1 && (
        <label className="system-web-workspace">
          团队工作区
          <select
            aria-label="工作区"
            value={workspace.id}
            onChange={(event) => setSelectedId(event.target.value)}
          >
            {load.workspaces.map(({ id }) => (
              <option key={id} value={id}>
                工作区 {id.slice(0, 8)}
              </option>
            ))}
          </select>
        </label>
      )}
      <WebBrowser
        key={workspace.id}
        token={token}
        orgId={orgId}
        workspaceId={workspace.id}
        active={active}
      />
    </>
  );
}

function WebBrowser({
  token,
  orgId,
  workspaceId,
  active,
}: Scope & { workspaceId: string; active: boolean }) {
  const [policy, setPolicy] = useState<ApiWorkspaceRuntimePolicyView>();
  const [policyError, setPolicyError] = useState('');
  const [policyRevision, setPolicyRevision] = useState(0);
  const [url, setUrl] = useState('');
  const [page, setPage] = useState<ApiWebPage | null>(null);
  const [nav, setNav] = useState<Nav>({ entries: [], index: -1 });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [savedPath, setSavedPath] = useState('');
  const [saving, setSaving] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const requestRef = useRef<AbortController | null>(null);
  const navRef = useRef(nav);

  useEffect(() => {
    const controller = new AbortController();
    setPolicy(undefined);
    setPolicyError('');
    void api.getWorkspaceRuntimePolicy(token, orgId, workspaceId, controller.signal).then(
      (next) => {
        if (!controller.signal.aborted) setPolicy(next);
      },
      (loadError: unknown) => {
        if (!controller.signal.aborted)
          setPolicyError(webError(loadError, '无法读取网页访问设置。'));
      },
    );
    return () => controller.abort();
  }, [orgId, policyRevision, token, workspaceId]);

  useEffect(() => () => requestRef.current?.abort(), []);

  useEffect(() => {
    function onKeyDown(event: globalThis.KeyboardEvent) {
      // 只有活动窗口响应窗口级快捷键，否则最小化或被遮挡的窗口会抢走焦点
      // 并阻止其他应用收到 Ctrl+L / Esc。
      if (!active) return;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'l') {
        event.preventDefault();
        inputRef.current?.focus();
        return;
      }
      if (event.key === 'Escape' && requestRef.current) {
        event.preventDefault();
        requestRef.current.abort();
        requestRef.current = null;
        setLoading(false);
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [active]);

  function commitNav(next: Nav) {
    navRef.current = next;
    setNav(next);
  }

  async function load(target: string, commit?: NavCommit) {
    const trimmed = target.trim();
    if (!trimmed) return;
    requestRef.current?.abort();
    const controller = new AbortController();
    requestRef.current = controller;
    setLoading(true);
    setError('');
    setSavedPath('');
    setUrl(trimmed);
    try {
      const next = await api.webFetch(token, orgId, workspaceId, trimmed, controller.signal);
      if (controller.signal.aborted) return;
      setPage(next);
      // 历史索引只在抓取成功后推进，失败的后退/前进不会让索引与显示的页面错位。
      if (commit?.kind === 'push') {
        const current = navRef.current;
        const entries = [...current.entries.slice(0, current.index + 1), trimmed];
        commitNav({ entries, index: entries.length - 1 });
      } else if (commit?.kind === 'index') {
        const current = navRef.current;
        commitNav({ entries: current.entries, index: commit.index });
      }
    } catch (fetchError) {
      if (controller.signal.aborted) return;
      setError(webError(fetchError, '抓取失败，请重试。'));
    } finally {
      if (requestRef.current === controller) requestRef.current = null;
      if (!controller.signal.aborted) setLoading(false);
    }
  }

  function go(delta: number) {
    const { entries, index } = navRef.current;
    const nextIndex = index + delta;
    const target = entries[nextIndex];
    if (!target) return;
    void load(target, { kind: 'index', index: nextIndex });
  }

  function refresh() {
    const { entries, index } = navRef.current;
    const target = index >= 0 ? entries[index] : url;
    if (target) void load(target);
  }

  async function save() {
    if (!page || saving) return;
    setSaving(true);
    setSavedPath('');
    setError('');
    try {
      const result = await api.webSavePage(token, orgId, workspaceId, {
        url: page.url,
        title: page.title,
        content: page.text,
      });
      setSavedPath(result.path);
    } catch (saveError) {
      setError(webError(saveError, '保存失败，请重试。'));
    } finally {
      setSaving(false);
    }
  }

  if (policyError) {
    return (
      <div className="system-web-state" role="alert">
        <p>{policyError}</p>
        <button type="button" onClick={() => setPolicyRevision((value) => value + 1)}>
          重试
        </button>
      </div>
    );
  }
  if (!policy) {
    return (
      <p className="system-web-state" role="status">
        正在读取网页访问设置…
      </p>
    );
  }
  if (policy.webAccessAvailable === false) {
    return <p className="system-web-state">部署未开放网页访问</p>;
  }
  if (policy.webAccessEnabled === false) {
    return (
      <div className="system-web-state">
        <p>此工作区已停用网页访问。</p>
        <button type="button" onClick={() => useDesktopStore.getState().openApp('system-settings')}>
          去设置
        </button>
      </div>
    );
  }

  const safeLinks = (page?.links ?? []).filter((link) => httpLink(link.url));
  const notice =
    page && page.notice !== 'none'
      ? page.notice === 'empty_content'
        ? '页面没有可读取的正文。'
        : '需要真实浏览器才能完整显示此页面。'
      : '';
  const externalUrl = page ? page.finalUrl || page.url : '';

  return (
    <>
      <header className="system-web-chrome">
        <nav className="system-web-navigation" aria-label="浏览历史">
          <button
            type="button"
            className="system-web-icon"
            aria-label="后退"
            title="后退"
            disabled={nav.index <= 0}
            onClick={() => go(-1)}
          >
            <ArrowLeft size={16} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="system-web-icon"
            aria-label="前进"
            title="前进"
            disabled={nav.index < 0 || nav.index >= nav.entries.length - 1}
            onClick={() => go(1)}
          >
            <ArrowRight size={16} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="system-web-icon"
            aria-label="刷新"
            title="刷新"
            disabled={loading || nav.index < 0}
            onClick={refresh}
          >
            <RefreshCw size={16} aria-hidden="true" />
          </button>
        </nav>
        <form
          className="system-web-address"
          role="search"
          onSubmit={(event) => {
            event.preventDefault();
            void load(url, { kind: 'push' });
          }}
        >
          <input
            ref={inputRef}
            aria-label="网址"
            placeholder="输入网页地址"
            value={url}
            onChange={(event: ChangeEvent<HTMLInputElement>) => setUrl(event.target.value)}
            onKeyDown={(event: KeyboardEvent<HTMLInputElement>) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                void load(url, { kind: 'push' });
              }
            }}
          />
          <button type="submit" disabled={loading || !url.trim()}>
            读取
          </button>
        </form>
        <button
          type="button"
          className="system-web-save"
          disabled={!page || saving}
          onClick={() => void save()}
        >
          <Save size={15} aria-hidden="true" />
          {saving ? '正在保存…' : '保存到工作区'}
        </button>
      </header>
      {error && (
        <p className="system-web-error" role="alert">
          {error}
        </p>
      )}
      {savedPath && (
        <p className="system-web-saved" role="status">
          已保存到 {savedPath}
        </p>
      )}
      <div className="system-web-content" aria-busy={loading}>
        {loading && (
          <div className="system-web-loading" role="status">
            <LoaderCircle size={22} aria-hidden="true" />
            正在读取网页…
          </div>
        )}
        {!page && !loading && !error && (
          <div className="system-web-empty">
            <Globe size={28} aria-hidden="true" />
            <p>{emptyHint}</p>
          </div>
        )}
        {notice && (
          <div className="system-web-notice" role="note">
            <span>{notice}</span>
            {externalUrl && (
              <button type="button" onClick={() => openExternal(externalUrl)}>
                <ExternalLink size={15} aria-hidden="true" />
                在系统浏览器打开
              </button>
            )}
          </div>
        )}
        {page && !loading && (
          <article className="system-web-article" aria-label="网页正文">
            <h2>{page.title || page.url}</h2>
            {page.text && <p className="system-web-text">{page.text}</p>}
            {safeLinks.length > 0 && (
              <section className="system-web-links" aria-label="页面链接">
                <h3>链接</h3>
                <ul>
                  {safeLinks.map((link) => (
                    <li key={`${link.text}:${link.url}`}>
                      <button
                        type="button"
                        title={link.url}
                        onClick={() => void load(link.url, { kind: 'push' })}
                      >
                        {link.text || link.url}
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            )}
            {page.tables.map((table, tableIndex) => (
              <div
                key={`table-${tableIndex}`}
                className="system-web-table"
                aria-label={`表格 ${tableIndex + 1}`}
              >
                <table>
                  <thead>
                    <tr>
                      {table.headers.map((header, headerIndex) => (
                        <th key={`head-${headerIndex}`} scope="col">
                          {header}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {table.rows.map((row, rowIndex) => (
                      <tr key={`row-${rowIndex}`}>
                        {row.map((cell, cellIndex) => (
                          <td key={`cell-${cellIndex}`}>{cell}</td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ))}
            {page.truncated && (
              <p className="system-web-note">正文已截断，仅显示开头的部分内容。</p>
            )}
          </article>
        )}
      </div>
    </>
  );
}
