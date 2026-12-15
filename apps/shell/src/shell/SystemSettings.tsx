import {
  Accessibility,
  Bell,
  Check,
  ExternalLink,
  Gauge,
  Image,
  Info,
  type LucideIcon,
  Moon,
  Palette,
  Server,
  Sun,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ApiError,
  api,
  type ApiWorkspace,
  type ApiWorkspaceAIKey,
  type ApiWorkspaceWebApp,
} from '../api/client';
import { followPortalLink } from '../portal/routes';
import { useSessionStore } from '../session/sessionStore';
import { systemWorkspaceOf, useDesktopStore } from './desktopStore';
import { WALLPAPERS, wallpaperAt } from './wallpapers';
import WorkspaceRuntimePolicySettings, {
  TeamWorkspaceRuntimePolicySettings,
} from './WorkspaceRuntimePolicySettings';
import '../apps/settings-app.css';

type SettingsPage =
  | 'appearance'
  | 'wallpaper'
  | 'notifications'
  | 'accessibility'
  | 'container'
  | 'workspace-policy'
  | 'about';

const buildInfo = {
  version: typeof __DEOS_APP_VERSION__ === 'string' ? __DEOS_APP_VERSION__ : '0.0.0',
  commit: typeof __DEOS_BUILD_COMMIT__ === 'string' ? __DEOS_BUILD_COMMIT__ : 'unknown',
  time: typeof __DEOS_BUILD_TIME__ === 'string' ? __DEOS_BUILD_TIME__ : '',
};

function formatBuildTime(value: string): string {
  if (!value) return '未知';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(date);
}

const workspaceStateLabel: Record<string, string> = {
  ready: '运行中',
  stopped: '已停止',
  starting: '启动中',
  stopping: '停止中',
  error: '异常',
};

const workspaceStateTone: Record<string, 'ready' | 'stopped' | 'busy' | 'error'> = {
  ready: 'ready',
  stopped: 'stopped',
  starting: 'busy',
  stopping: 'busy',
  error: 'error',
};

function workspaceAIKeyStatusLabel(status: string) {
  switch (status) {
    case 'active':
      return '可用';
    case 'revoked':
      return '已吊销';
    case 'expired':
      return '已过期';
    default:
      return status;
  }
}

const navGroups: {
  id: string;
  label: string;
  items: {
    id: SettingsPage;
    label: string;
    icon: LucideIcon;
    personalOnly?: boolean;
    teamOnly?: boolean;
  }[];
}[] = [
  {
    id: 'personal',
    label: '个性化',
    items: [
      { id: 'appearance', label: '外观', icon: Palette },
      { id: 'wallpaper', label: '壁纸', icon: Image },
      { id: 'notifications', label: '通知', icon: Bell },
    ],
  },
  {
    id: 'accessibility',
    label: '辅助功能',
    items: [{ id: 'accessibility', label: '无障碍', icon: Accessibility }],
  },
  {
    id: 'workspace',
    label: '工作区',
    items: [
      { id: 'container', label: '个人工作区', icon: Server, personalOnly: true },
      { id: 'workspace-policy', label: '团队工作区', icon: Server, teamOnly: true },
    ],
  },
  {
    id: 'about',
    label: '关于',
    items: [{ id: 'about', label: '关于与诊断', icon: Info }],
  },
];

type AIAccessState =
  | { status: 'loading' }
  | { status: 'unavailable' }
  | { status: 'error' }
  | { status: 'ready'; key: ApiWorkspaceAIKey | null };

function WorkspaceAIAccessStatus({
  token,
  orgId,
  workspaceId,
}: {
  token: string;
  orgId: string;
  workspaceId: string;
}) {
  const [state, setState] = useState<AIAccessState>({ status: 'loading' });
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    let current = true;
    setState({ status: 'loading' });
    api.listWorkspaceAIKeys(token, orgId, workspaceId).then(
      (result) => {
        if (!current) return;
        setState({
          status: 'ready',
          key: result.items.find((key) => key.name === 'default') ?? null,
        });
      },
      (error: unknown) => {
        if (!current) return;
        if (
          error instanceof ApiError &&
          error.status === 503 &&
          error.code === 'AI_KEYS_UNAVAILABLE'
        ) {
          setState({ status: 'unavailable' });
          return;
        }
        setState({ status: 'error' });
      },
    );
    return () => {
      current = false;
    };
  }, [token, orgId, workspaceId, revision]);

  return (
    <section className="settings-group" aria-labelledby="container-ai-access-title">
      <div className="settings-group-head">
        <h2 id="container-ai-access-title">AI 接入</h2>
      </div>
      {state.status === 'loading' ? (
        <div className="settings-line">
          <div className="settings-line-copy">
            <p className="settings-line-desc">正在读取 AI 接入状态…</p>
          </div>
        </div>
      ) : null}
      {state.status === 'unavailable' ? (
        <div className="settings-line">
          <div className="settings-line-copy">
            <p className="settings-line-desc">部署未开启 AI 接入</p>
          </div>
        </div>
      ) : null}
      {state.status === 'error' ? (
        <div className="settings-line">
          <div className="settings-line-copy">
            <p className="settings-line-desc">无法读取 AI 接入状态。</p>
          </div>
          <div className="settings-line-control">
            <button
              type="button"
              className="settings-action"
              onClick={() => setRevision((value) => value + 1)}
            >
              重新加载
            </button>
          </div>
        </div>
      ) : null}
      {state.status === 'ready' ? (
        state.key ? (
          <dl className="settings-facts" aria-label="默认 API 密钥">
            <div>
              <dt>默认密钥</dt>
              <dd>{state.key.prefix}</dd>
            </div>
            <div>
              <dt>状态</dt>
              <dd>{workspaceAIKeyStatusLabel(state.key.status)}</dd>
            </div>
          </dl>
        ) : (
          <div className="settings-line">
            <div className="settings-line-copy">
              <p className="settings-line-desc">尚未创建默认密钥。</p>
            </div>
          </div>
        )
      ) : null}
      {state.status !== 'unavailable' ? (
        <div className="settings-line">
          <div className="settings-line-copy">
            <p className="settings-line-desc">
              轮换或吊销密钥后，交互式工作区需重启后生效；已打开的个人程序会在下次打开时使用新密钥。
            </p>
          </div>
          <div className="settings-line-control">
            <a className="settings-action" href="/console/api-keys" onClick={followPortalLink}>
              管理密钥
            </a>
          </div>
        </div>
      ) : null}
    </section>
  );
}

export default function SystemSettings() {
  const token = useSessionStore((state) => state.token);
  const user = useSessionStore((state) => state.user);
  return <SystemSettingsPane key={JSON.stringify([user?.orgId, user?.id, token])} />;
}

function SystemSettingsPane() {
  const theme = useDesktopStore((state) => state.theme);
  const setTheme = useDesktopStore((state) => state.setTheme);
  const lowPerf = useDesktopStore((state) => state.lowPerf);
  const toggleLowPerf = useDesktopStore((state) => state.toggleLowPerf);
  const notifyEnabled = useDesktopStore((state) => state.notifyEnabled);
  const setNotifyEnabled = useDesktopStore((state) => state.setNotifyEnabled);
  const dndEnabled = useDesktopStore((state) => state.dndEnabled);
  const setDndEnabled = useDesktopStore((state) => state.setDndEnabled);
  const reducedMotion = useDesktopStore((state) => state.reducedMotion);
  const setReducedMotion = useDesktopStore((state) => state.setReducedMotion);
  const wallpaperIndex = useDesktopStore((state) => state.wallpaperIndex);
  const setWallpaper = useDesktopStore((state) => state.setWallpaper);
  const cycleWallpaper = useDesktopStore((state) => state.cycleWallpaper);
  const workspaceKind = systemWorkspaceOf(useDesktopStore((state) => state.workspaceId));
  const token = useSessionStore((state) => state.token);
  const user = useSessionStore((state) => state.user);
  const orgId = user?.orgId;

  const [page, setPage] = useState<SettingsPage>('appearance');
  const contentRef = useRef<HTMLDivElement>(null);
  const firstRender = useRef(true);
  const [linuxWs, setLinuxWs] = useState<ApiWorkspace | null>(null);
  const [linuxBusy, setLinuxBusy] = useState(false);
  const [linuxError, setLinuxError] = useState<string | null>(null);
  const [webApps, setWebApps] = useState<ApiWorkspaceWebApp[]>([]);
  const [webPort, setWebPort] = useState('8080');
  const [webLabel, setWebLabel] = useState('');
  const [webBusy, setWebBusy] = useState(false);
  const [webError, setWebError] = useState<string | null>(null);
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'error'>('idle');

  const visibleGroups = useMemo(
    () =>
      navGroups
        .map((group) => ({
          ...group,
          items: group.items.filter(
            (item) =>
              (!item.personalOnly || workspaceKind === 'personal') &&
              (!item.teamOnly || workspaceKind === 'team'),
          ),
        }))
        .filter((group) => group.items.length > 0),
    [workspaceKind],
  );
  const visiblePages = useMemo(
    () => visibleGroups.flatMap((group) => group.items.map((item) => item.id)),
    [visibleGroups],
  );

  useEffect(() => {
    if (!visiblePages.includes(page)) {
      setPage(visiblePages[0] ?? 'appearance');
    }
  }, [page, visiblePages]);

  useEffect(() => {
    if (firstRender.current) {
      firstRender.current = false;
      return;
    }
    setCopyState('idle');
    contentRef.current
      ?.querySelector<HTMLElement>('[data-settings-pane]')
      ?.focus({ preventScroll: true });
  }, [page]);

  const refreshLinuxWorkspace = useCallback(async () => {
    if (!token || !orgId || workspaceKind !== 'personal') return;
    setLinuxError(null);
    try {
      const ws = await api.ensureWorkspace(token, orgId);
      setLinuxWs(ws);
    } catch (error) {
      const message = error instanceof Error ? error.message : '无法读取容器状态';
      setLinuxError(message);
      setLinuxWs(null);
    }
  }, [token, orgId, workspaceKind]);

  useEffect(() => {
    if (workspaceKind === 'personal') void refreshLinuxWorkspace();
  }, [workspaceKind, refreshLinuxWorkspace]);

  async function runLinuxAction(action: 'start' | 'stop') {
    if (!token || !orgId || !linuxWs || linuxBusy) return;
    setLinuxBusy(true);
    setLinuxError(null);
    try {
      const next =
        action === 'start'
          ? await api.startWorkspace(token, orgId, linuxWs.id)
          : await api.stopWorkspace(token, orgId, linuxWs.id);
      setLinuxWs(next);
    } catch (error) {
      const message = error instanceof Error ? error.message : '操作失败';
      setLinuxError(message);
    } finally {
      setLinuxBusy(false);
    }
  }

  const refreshWebApps = useCallback(async () => {
    if (!token || !orgId || !linuxWs) {
      setWebApps([]);
      return;
    }
    try {
      const result = await api.listWorkspaceWebApps(token, orgId, linuxWs.id);
      setWebApps(result.items);
    } catch {
      setWebApps([]);
    }
  }, [token, orgId, linuxWs]);

  useEffect(() => {
    if (page === 'container' && linuxWs) void refreshWebApps();
  }, [page, linuxWs, refreshWebApps]);

  async function registerWebApp() {
    if (!token || !orgId || !linuxWs || webBusy) return;
    const port = Number.parseInt(webPort, 10);
    if (!Number.isInteger(port) || port < 1024 || port > 65535) {
      setWebError('端口需在 1024-65535 之间');
      return;
    }
    setWebBusy(true);
    setWebError(null);
    try {
      await api.registerWorkspaceWebApp(token, orgId, linuxWs.id, port, webLabel.trim());
      setWebLabel('');
      await refreshWebApps();
    } catch (error) {
      setWebError(error instanceof Error ? error.message : '登记端口失败');
    } finally {
      setWebBusy(false);
    }
  }

  async function openWebApp(app: ApiWorkspaceWebApp) {
    if (!token || !orgId || !linuxWs || webBusy) return;
    // Open the window synchronously so the user gesture is not lost while the
    // one-time ticket is requested.
    const popup = window.open('about:blank', '_blank');
    setWebBusy(true);
    setWebError(null);
    try {
      const session = await api.createWorkspaceWebSession(token, orgId, linuxWs.id, app.port);
      if (popup && !popup.closed) {
        popup.opener = null;
        popup.location.href = session.entryUrl;
      } else {
        window.open(session.entryUrl, '_blank', 'noopener,noreferrer');
      }
    } catch (error) {
      popup?.close();
      setWebError(error instanceof Error ? error.message : '打开应用失败');
    } finally {
      setWebBusy(false);
    }
  }

  const currentWallpaper = wallpaperAt(wallpaperIndex);
  const statusLabel = linuxWs
    ? (workspaceStateLabel[linuxWs.observedState] ?? linuxWs.observedState)
    : '读取中…';
  const statusTone = linuxWs ? (workspaceStateTone[linuxWs.observedState] ?? 'stopped') : 'pending';
  const buildTimeLabel = formatBuildTime(buildInfo.time);
  const workspaceKindLabel = workspaceKind === 'team' ? '团队' : '个人';

  function diagnosticsText() {
    return [
      '七曜数字员工 OS',
      `版本: ${buildInfo.version}`,
      `构建提交: ${buildInfo.commit}`,
      `构建时间: ${buildTimeLabel}`,
      `账户: ${user?.displayName ?? '未知'} <${user?.email ?? '未知'}>`,
      `组织: ${orgId ?? '未知'}`,
      `工作区: ${workspaceKindLabel}`,
      `主题: ${theme === 'dark' ? '深色' : '浅色'}`,
      `性能模式: ${lowPerf ? '已开启' : '已关闭'}`,
      `减少动态效果: ${reducedMotion ? '已开启' : '已关闭'}`,
      `视口: ${window.innerWidth}×${window.innerHeight}`,
      `浏览器: ${navigator.userAgent || '未知'}`,
    ].join('\n');
  }

  async function copyDiagnostics() {
    try {
      if (!navigator.clipboard?.writeText) {
        throw new Error('clipboard unavailable');
      }
      await navigator.clipboard.writeText(diagnosticsText());
      setCopyState('copied');
    } catch {
      setCopyState('error');
    }
  }

  return (
    <div className="settings-app" aria-label="系统设置">
      <aside className="settings-nav" aria-label="设置导航">
        <div className="settings-nav-header">
          <span className="settings-nav-title">系统设置</span>
        </div>
        {visibleGroups.map((group) => (
          <div
            key={group.id}
            className="settings-nav-group"
            role="group"
            aria-labelledby={`settings-nav-group-${group.id}`}
          >
            <span id={`settings-nav-group-${group.id}`} className="settings-nav-group-label">
              {group.label}
            </span>
            {group.items.map(({ id, label, icon: Icon }) => (
              <button
                key={id}
                type="button"
                className={`settings-nav-item ${page === id ? 'is-active' : ''}`}
                aria-current={page === id ? 'page' : undefined}
                onClick={() => setPage(id)}
              >
                <Icon size={17} strokeWidth={1.7} aria-hidden="true" />
                <span>{label}</span>
              </button>
            ))}
          </div>
        ))}
      </aside>

      <div className="settings-content" ref={contentRef}>
        {page === 'wallpaper' ? (
          <section className="settings-pane" data-settings-pane tabIndex={-1} aria-label="壁纸设置">
            <header className="settings-pane-header">
              <h1>壁纸</h1>
              <p>
                选择桌面背景。当前：<strong>{currentWallpaper.name}</strong>
              </p>
            </header>

            <div className="settings-wallpaper-grid" role="radiogroup" aria-label="选择壁纸">
              {WALLPAPERS.map((wallpaper, index) => (
                <button
                  key={wallpaper.id}
                  type="button"
                  role="radio"
                  aria-checked={index === wallpaperIndex}
                  className={`settings-wallpaper-card ${
                    index === wallpaperIndex ? 'is-active' : ''
                  }`}
                  onClick={() => setWallpaper(index)}
                >
                  <span
                    className={`settings-wallpaper-thumb${
                      wallpaper.url ? '' : ' settings-wallpaper-thumb--field'
                    }`}
                  >
                    {wallpaper.url ? (
                      <img src={wallpaper.url} alt="" loading="lazy" draggable={false} />
                    ) : null}
                    {index === wallpaperIndex ? (
                      <span className="settings-wallpaper-check">
                        <Check size={16} strokeWidth={2.2} aria-hidden="true" />
                      </span>
                    ) : null}
                  </span>
                  <span className="settings-wallpaper-name">{wallpaper.name}</span>
                </button>
              ))}
            </div>

            <footer className="settings-pane-footer">
              <button type="button" className="settings-action" onClick={cycleWallpaper}>
                随机下一张
              </button>
            </footer>
          </section>
        ) : null}

        {page === 'appearance' ? (
          <section className="settings-pane" data-settings-pane tabIndex={-1} aria-label="外观设置">
            <header className="settings-pane-header">
              <h1>外观</h1>
              <p>主题模式与性能偏好。</p>
            </header>

            <div className="settings-card">
              <div className="settings-row">
                <span className="settings-row-icon">
                  {theme === 'dark' ? (
                    <Moon size={18} strokeWidth={1.7} />
                  ) : (
                    <Sun size={18} strokeWidth={1.7} />
                  )}
                </span>
                <div className="settings-row-body">
                  <strong>颜色模式</strong>
                  <small>{theme === 'dark' ? '深色' : '浅色'}</small>
                </div>
                <div className="settings-segment" role="group" aria-label="颜色模式">
                  <button
                    type="button"
                    aria-pressed={theme === 'light'}
                    className={theme === 'light' ? 'is-active' : ''}
                    onClick={() => setTheme('light')}
                  >
                    <Sun size={14} aria-hidden="true" />
                    浅色
                  </button>
                  <button
                    type="button"
                    aria-pressed={theme === 'dark'}
                    className={theme === 'dark' ? 'is-active' : ''}
                    onClick={() => setTheme('dark')}
                  >
                    <Moon size={14} aria-hidden="true" />
                    深色
                  </button>
                </div>
              </div>

              <div className="settings-row">
                <span className="settings-row-icon">
                  <Gauge size={18} strokeWidth={1.7} />
                </span>
                <div className="settings-row-body">
                  <strong>性能模式</strong>
                  <small>减少毛玻璃与动画，适合低性能设备。</small>
                </div>
                <button
                  type="button"
                  className={`settings-toggle ${lowPerf ? 'is-on' : ''}`}
                  role="switch"
                  aria-checked={lowPerf}
                  aria-label="性能模式"
                  onClick={toggleLowPerf}
                >
                  <span className="settings-toggle-thumb" aria-hidden="true" />
                </button>
              </div>
            </div>
          </section>
        ) : null}

        {page === 'notifications' ? (
          <section className="settings-pane" data-settings-pane tabIndex={-1} aria-label="通知设置">
            <header className="settings-pane-header">
              <h1>通知</h1>
              <p>控制桌面提醒与未读标记。</p>
            </header>

            <div className="settings-card">
              <div className="settings-row">
                <span className="settings-row-icon">
                  <Bell size={18} strokeWidth={1.7} />
                </span>
                <div className="settings-row-body">
                  <strong>桌面通知</strong>
                  <small>新通知在桌面右下角显示气泡，点击通知中心仍可查看全部记录。</small>
                </div>
                <button
                  type="button"
                  className={`settings-toggle ${notifyEnabled ? 'is-on' : ''}`}
                  role="switch"
                  aria-checked={notifyEnabled}
                  aria-label="桌面通知"
                  onClick={() => setNotifyEnabled(!notifyEnabled)}
                >
                  <span className="settings-toggle-thumb" aria-hidden="true" />
                </button>
              </div>

              <div className="settings-row">
                <span className="settings-row-icon">
                  <Bell size={18} strokeWidth={1.7} />
                </span>
                <div className="settings-row-body">
                  <strong>免打扰</strong>
                  <small>不显示气泡和未读角标，通知仍会保留在通知中心。</small>
                </div>
                <button
                  type="button"
                  className={`settings-toggle ${dndEnabled ? 'is-on' : ''}`}
                  role="switch"
                  aria-checked={dndEnabled}
                  aria-label="免打扰"
                  onClick={() => setDndEnabled(!dndEnabled)}
                >
                  <span className="settings-toggle-thumb" aria-hidden="true" />
                </button>
              </div>
            </div>
          </section>
        ) : null}

        {page === 'accessibility' ? (
          <section
            className="settings-pane"
            data-settings-pane
            tabIndex={-1}
            aria-label="无障碍设置"
          >
            <header className="settings-pane-header">
              <h1>无障碍</h1>
              <p>调整界面动效，降低视觉干扰。</p>
            </header>

            <div className="settings-card">
              <div className="settings-row">
                <span className="settings-row-icon">
                  <Accessibility size={18} strokeWidth={1.7} />
                </span>
                <div className="settings-row-body">
                  <strong>减少动态效果</strong>
                  <small>关闭窗口与弹层的动画和过渡，系统级的减少动态效果设置仍会生效。</small>
                </div>
                <button
                  type="button"
                  className={`settings-toggle ${reducedMotion ? 'is-on' : ''}`}
                  role="switch"
                  aria-checked={reducedMotion}
                  aria-label="减少动态效果"
                  onClick={() => setReducedMotion(!reducedMotion)}
                >
                  <span className="settings-toggle-thumb" aria-hidden="true" />
                </button>
              </div>
            </div>
          </section>
        ) : null}

        {page === 'container' && workspaceKind === 'personal' ? (
          <section
            className="settings-pane settings-pane--container settings-pane--flat"
            data-settings-pane
            tabIndex={-1}
            aria-label="工作区设置"
          >
            <header className="settings-pane-header">
              <h1>工作区</h1>
              <p>个人 Linux 工作区与容器内 Web 应用。</p>
            </header>

            <section className="settings-group" aria-labelledby="container-runtime-title">
              <div className="settings-group-head">
                <h2 id="container-runtime-title">运行状态</h2>
                <span className={`settings-status settings-status--${statusTone}`} role="status">
                  <span className="settings-status-dot" aria-hidden="true" />
                  <span>{statusLabel}</span>
                </span>
              </div>

              <div className="settings-line">
                <div className="settings-line-copy">
                  <strong className="settings-line-title">个人 Linux 工作区</strong>
                  <p className="settings-line-desc">停止容器会关闭实例，卷内文件保留。</p>
                </div>
                <div className="settings-line-control">
                  <button
                    type="button"
                    className="settings-action settings-action--primary"
                    disabled={linuxBusy || !linuxWs}
                    aria-busy={linuxBusy || undefined}
                    onClick={() => void runLinuxAction('start')}
                  >
                    启动
                  </button>
                  <button
                    type="button"
                    className="settings-action settings-action--danger"
                    disabled={linuxBusy || !linuxWs}
                    aria-busy={linuxBusy || undefined}
                    onClick={() => void runLinuxAction('stop')}
                  >
                    停止
                  </button>
                </div>
              </div>

              <dl className="settings-facts" aria-label="工作目录与配额">
                <div>
                  <dt>工作目录</dt>
                  <dd>/workspace（持久卷）</dd>
                </div>
                <div>
                  <dt>容量</dt>
                  <dd>256 MiB</dd>
                </div>
                <div>
                  <dt>上传上限</dt>
                  <dd>32 MiB</dd>
                </div>
              </dl>

              {linuxWs?.lastError ? (
                <p className="settings-inline-error">
                  <strong>最近错误</strong>
                  {linuxWs.lastError}
                </p>
              ) : null}
            </section>

            {linuxError ? <p className="settings-inline-error">{linuxError}</p> : null}

            {token && orgId && linuxWs ? (
              <WorkspaceRuntimePolicySettings
                key={linuxWs.id}
                token={token}
                orgId={orgId}
                workspaceId={linuxWs.id}
              />
            ) : null}

            {token && orgId && linuxWs ? (
              <WorkspaceAIAccessStatus
                key={`ai-${linuxWs.id}`}
                token={token}
                orgId={orgId}
                workspaceId={linuxWs.id}
              />
            ) : null}

            <section className="settings-group" aria-labelledby="container-web-apps-title">
              <div className="settings-group-head">
                <h2 id="container-web-apps-title">Web 应用</h2>
              </div>

              <form
                className="settings-web-form"
                aria-label="登记 Web 应用"
                onSubmit={(event) => {
                  event.preventDefault();
                  void registerWebApp();
                }}
              >
                <div className="settings-line-copy">
                  <strong className="settings-line-title">端口登记</strong>
                  <p className="settings-line-desc">
                    登记容器内以 0.0.0.0 监听的端口，在独立来源的新窗口打开。
                  </p>
                </div>
                <div className="settings-web-form-controls">
                  <label className="settings-field settings-field--port">
                    <span className="settings-field-label">端口</span>
                    <input
                      aria-label="容器端口"
                      className="settings-input"
                      inputMode="numeric"
                      value={webPort}
                      onChange={(event) => setWebPort(event.target.value)}
                    />
                  </label>
                  <label className="settings-field settings-field--name">
                    <span className="settings-field-label">名称</span>
                    <input
                      aria-label="应用名称"
                      className="settings-input"
                      placeholder="可选"
                      value={webLabel}
                      onChange={(event) => setWebLabel(event.target.value)}
                    />
                  </label>
                  <button
                    type="submit"
                    className="settings-action settings-action--primary settings-web-submit"
                    disabled={webBusy || !linuxWs}
                  >
                    登记
                  </button>
                </div>
              </form>

              {webError ? <p className="settings-inline-error">{webError}</p> : null}

              {webApps.length ? (
                <ul className="settings-web-list" aria-label="已登记的 Web 应用">
                  {webApps.map((app) => (
                    <li className="settings-web-item" key={app.id}>
                      <div className="settings-web-item-copy">
                        <strong>{app.label || '未命名应用'}</strong>
                        <small>
                          端口 {app.port} · 容器内 0.0.0.0:{app.port}
                        </small>
                      </div>
                      <button
                        type="button"
                        className="settings-action"
                        disabled={webBusy || linuxWs?.observedState !== 'ready'}
                        onClick={() => void openWebApp(app)}
                      >
                        <ExternalLink size={14} aria-hidden="true" />
                        打开
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="settings-empty">
                  还没有登记端口。启动容器后，在终端中运行服务，再登记其监听端口。
                </p>
              )}
            </section>
          </section>
        ) : null}
        {page === 'workspace-policy' && workspaceKind === 'team' && token && orgId ? (
          <TeamWorkspaceRuntimePolicySettings token={token} orgId={orgId} />
        ) : null}

        {page === 'about' ? (
          <section
            className="settings-pane settings-pane--flat"
            data-settings-pane
            tabIndex={-1}
            aria-label="关于与诊断"
          >
            <header className="settings-pane-header">
              <h1>关于与诊断</h1>
              <p>版本、账户与运行环境信息，反馈问题时可以一并附上。</p>
            </header>

            <div className="settings-about">
              <section className="settings-group" aria-labelledby="about-product-title">
                <div className="settings-group-head">
                  <h2 id="about-product-title">产品</h2>
                </div>
                <dl className="settings-facts" aria-label="产品信息">
                  <div>
                    <dt>产品</dt>
                    <dd>七曜数字员工 OS</dd>
                  </div>
                  <div>
                    <dt>版本</dt>
                    <dd>{buildInfo.version}</dd>
                  </div>
                  <div>
                    <dt>构建提交</dt>
                    <dd>{buildInfo.commit}</dd>
                  </div>
                  <div>
                    <dt>构建时间</dt>
                    <dd>{buildTimeLabel}</dd>
                  </div>
                </dl>
              </section>

              <section className="settings-group" aria-labelledby="about-account-title">
                <div className="settings-group-head">
                  <h2 id="about-account-title">当前账户</h2>
                </div>
                <dl className="settings-facts" aria-label="账户信息">
                  <div>
                    <dt>显示名</dt>
                    <dd>{user?.displayName ?? '未知'}</dd>
                  </div>
                  <div>
                    <dt>邮箱</dt>
                    <dd>{user?.email ?? '未知'}</dd>
                  </div>
                  <div>
                    <dt>组织</dt>
                    <dd>{orgId ?? '未知'}</dd>
                  </div>
                </dl>
              </section>

              <section className="settings-group" aria-labelledby="about-env-title">
                <div className="settings-group-head">
                  <h2 id="about-env-title">运行环境</h2>
                </div>
                <dl className="settings-facts" aria-label="环境信息">
                  <div>
                    <dt>工作区</dt>
                    <dd>{workspaceKindLabel}</dd>
                  </div>
                  <div>
                    <dt>视口</dt>
                    <dd>
                      {window.innerWidth}×{window.innerHeight}
                    </dd>
                  </div>
                  <div>
                    <dt>主题</dt>
                    <dd>{theme === 'dark' ? '深色' : '浅色'}</dd>
                  </div>
                  <div>
                    <dt>性能模式</dt>
                    <dd>{lowPerf ? '已开启' : '已关闭'}</dd>
                  </div>
                  <div>
                    <dt>减少动态效果</dt>
                    <dd>{reducedMotion ? '已开启' : '已关闭'}</dd>
                  </div>
                  <div className="settings-fact--wide">
                    <dt>浏览器</dt>
                    <dd className="settings-diagnostic-ua">{navigator.userAgent || '未知'}</dd>
                  </div>
                </dl>
              </section>
            </div>

            <footer className="settings-pane-footer">
              <button
                type="button"
                className="settings-action"
                onClick={() => void copyDiagnostics()}
              >
                复制诊断信息
              </button>
              {copyState === 'copied' ? <span role="status">已复制诊断信息</span> : null}
              {copyState === 'error' ? <span role="alert">复制失败，请手动选择文本</span> : null}
            </footer>
          </section>
        ) : null}
      </div>
    </div>
  );
}
