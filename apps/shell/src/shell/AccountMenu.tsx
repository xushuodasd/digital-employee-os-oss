import { useEffect, useLayoutEffect, useState } from 'react';
import { Download, Gauge, LogOut, Moon, ShieldCheck, Sun } from 'lucide-react';
import { api } from '../api/client';
import { isCurrentAccountSession, useSessionStore } from '../session/sessionStore';
import { canReadAudit, roleLabel } from '../session/roles';
import { useDesktopStore } from './desktopStore';

const ACTION_LABELS: Record<string, string> = {
  'app.install': '安装应用',
  'app.uninstall': '卸载应用',
  'app.upgrade': '更新应用',
  'app.review': '评价应用',
  'app.subscribe': '订阅应用',
  'app.subscription.cancel': '取消应用订阅',
  'app.grant': '应用授权',
  'bootstrap.provision': '开通账号',
  'approval.create': '创建审批',
  'approval.submit': '提交审批',
  'approval.approve': '通过审批',
  'approval.reject': '驳回审批',
  'approval.cancel': '撤回审批',
  'approval.policy.update': '更新审批策略',
  'browser.session.create': '创建浏览器会话',
  'browser.session.takeover': '真人接管浏览器',
  'browser.session.release': '释放浏览器接管',
  'browser.action': '下发浏览器动作',
  'browser.session.rate_limited': '会话创建被限流',
  'browser.action.rate_limited': '浏览器动作被限流',
  'device.pair': '设备配对',
  'device.revoke': '撤销设备',
  'device.task.create': '下发设备任务',
  'device.task.rate_limited': '设备任务被限流',
};

// 过滤下拉的候选项，覆盖当前所有会写审计的动作。
const ACTION_OPTIONS = Object.keys(ACTION_LABELS);

const RESOURCE_LABELS: Record<string, string> = {
  app: '应用',
  approval: '审批',
  browser_session: '浏览器会话',
  workbuddy_device: 'WorkBuddy 设备',
  browser: '浏览器',
};

function actionLabel(action: string): string {
  return ACTION_LABELS[action] ?? action;
}

function resourceLabel(resourceType: string): string {
  return RESOURCE_LABELS[resourceType] ?? resourceType;
}

function formatTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return value;
  }
  return new Intl.DateTimeFormat('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(date);
}

export function AccountMenu() {
  const open = useDesktopStore((state) => state.accountOpen);
  const setOpen = useDesktopStore((state) => state.setAccountOpen);
  const theme = useDesktopStore((state) => state.theme);
  const setTheme = useDesktopStore((state) => state.setTheme);
  const lowPerf = useDesktopStore((state) => state.lowPerf);
  const toggleLowPerf = useDesktopStore((state) => state.toggleLowPerf);
  const user = useSessionStore((state) => state.user);
  const audit = useSessionStore((state) => state.audit);
  const auditLoading = useSessionStore((state) => state.auditLoading);
  const auditError = useSessionStore((state) => state.auditError);
  const refreshAudit = useSessionStore((state) => state.refreshAudit);
  const signOut = useSessionStore((state) => state.signOut);
  const token = useSessionStore((state) => state.token);
  const [anchorBusy, setAnchorBusy] = useState(false);
  const [anchorError, setAnchorError] = useState<string | null>(null);
  const [filterAction, setFilterAction] = useState('');
  const [filterResource, setFilterResource] = useState('');
  const [position, setPosition] = useState<{
    right: number;
    bottom: number;
    maxHeight: number;
    width: number;
  } | null>(null);

  const canAudit = user ? canReadAudit(user.roles) : false;

  useLayoutEffect(() => {
    if (!open) {
      return;
    }
    const measure = () => {
      const button = document.querySelector<HTMLElement>('button[aria-label="账户菜单"]');
      const taskbar = document.querySelector<HTMLElement>('.taskbar');
      const taskbarRect = taskbar?.getBoundingClientRect();
      const buttonRect = button?.getBoundingClientRect();
      const rect =
        taskbarRect && taskbarRect.width > 0 && taskbarRect.height > 0 ? taskbarRect : buttonRect;
      if (!rect) {
        return;
      }
      const right = Math.max(8, Math.round(window.innerWidth - rect.right));
      setPosition({
        right,
        bottom: Math.max(8, Math.round(window.innerHeight - rect.top + 10)),
        maxHeight: Math.max(160, Math.round(rect.top - 24)),
        width: Math.max(160, Math.min(340, window.innerWidth - right - 8)),
      });
    };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [open]);

  const downloadAnchor = async () => {
    if (!token || !user || anchorBusy) {
      return;
    }
    setAnchorBusy(true);
    setAnchorError(null);
    try {
      const anchor = await api.auditAnchor(token, user.orgId);
      if (!isCurrentAccountSession(token, user)) return;
      const blob = new Blob([JSON.stringify(anchor, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `deos-audit-anchor-${user.orgId.slice(0, 8)}-${new Date()
        .toISOString()
        .slice(0, 10)}.json`;
      link.click();
      URL.revokeObjectURL(url);
    } catch (error) {
      setAnchorError(error instanceof Error ? error.message : '导出失败');
    } finally {
      setAnchorBusy(false);
    }
  };

  useEffect(() => {
    if (open && canAudit) {
      const { auditFilter } = useSessionStore.getState();
      setFilterAction(auditFilter.action ?? '');
      setFilterResource(auditFilter.resourceType ?? '');
      void refreshAudit(auditFilter);
    }
  }, [open, canAudit, refreshAudit]);

  const applyFilters = () => {
    void refreshAudit({
      action: filterAction || undefined,
      resourceType: filterResource || undefined,
    });
  };

  const resetFilters = () => {
    setFilterAction('');
    setFilterResource('');
    void refreshAudit();
  };

  if (!open || !user) {
    return null;
  }

  const initial = user.displayName.trim().slice(0, 1).toUpperCase() || 'D';

  return (
    <>
      <div className="popover-backdrop" onPointerDown={() => setOpen(false)} />
      <section
        className="account-menu fluent-account-panel"
        aria-label="账户菜单"
        onPointerDown={(event) => event.stopPropagation()}
        style={
          position
            ? {
                top: 'auto',
                right: position.right,
                bottom: position.bottom,
                width: position.width,
                maxHeight: position.maxHeight,
              }
            : undefined
        }
      >
        <header className="account-head fluent-account-head">
          <span className="account-avatar fluent-account-avatar">{initial}</span>
          <div>
            <strong>{user.displayName}</strong>
            <small>{user.email}</small>
          </div>
        </header>

        <div className="account-role fluent-account-role">{roleLabel(user.roles)}</div>

        <div className="account-appearance">
          <span className="account-label">外观</span>
          <div className="appearance-segment" role="group" aria-label="外观">
            <button
              type="button"
              aria-pressed={theme === 'light'}
              className={theme === 'light' ? 'is-active' : ''}
              onClick={() => setTheme('light')}
            >
              <Sun size={13} />
              浅色
            </button>
            <button
              type="button"
              aria-pressed={theme === 'dark'}
              className={theme === 'dark' ? 'is-active' : ''}
              onClick={() => setTheme('dark')}
            >
              <Moon size={13} />
              深色
            </button>
          </div>
          <button
            type="button"
            className={`appearance-row ${lowPerf ? 'is-active' : ''}`}
            aria-pressed={lowPerf}
            onClick={toggleLowPerf}
          >
            <span>
              <Gauge size={14} />
              性能模式
            </span>
            <small>{lowPerf ? '已开启' : '已关闭'}</small>
          </button>
        </div>

        {canAudit ? (
          <details className="account-audit">
            <summary>
              <span>
                <ShieldCheck size={14} />
                最近审计
              </span>
              <small>{auditLoading ? '加载中…' : '查看'}</small>
            </summary>
            {auditError ? <p className="account-empty">审计加载失败：{auditError}</p> : null}
            <div className="account-audit-filter">
              <select
                aria-label="按动作筛选审计"
                value={filterAction}
                onChange={(event) => setFilterAction(event.target.value)}
              >
                <option value="">全部动作</option>
                {ACTION_OPTIONS.map((action) => (
                  <option key={action} value={action}>
                    {actionLabel(action)}
                  </option>
                ))}
              </select>
              <select
                aria-label="按资源类型筛选审计"
                value={filterResource}
                onChange={(event) => setFilterResource(event.target.value)}
              >
                <option value="">全部资源</option>
                {Object.keys(RESOURCE_LABELS).map((resource) => (
                  <option key={resource} value={resource}>
                    {resourceLabel(resource)}
                  </option>
                ))}
              </select>
              <button type="button" className="account-audit-apply" onClick={applyFilters}>
                筛选
              </button>
              <button type="button" className="account-audit-apply" onClick={resetFilters}>
                重置
              </button>
            </div>
            {!auditError && !auditLoading && audit.length === 0 ? (
              <p className="account-empty">暂无审计记录</p>
            ) : null}
            <ul>
              {audit.slice(0, 20).map((entry) => (
                <li key={entry.id}>
                  <strong>{actionLabel(entry.action)}</strong>
                  <span>
                    {resourceLabel(entry.resourceType)} · {entry.resourceId}
                  </span>
                  <small>
                    {formatTime(entry.createdAt)}
                    {entry.ip ? ` · ${entry.ip}` : ''}
                    {entry.payloadHash ? ` · #${entry.payloadHash.slice(0, 8)}` : ''}
                  </small>
                </li>
              ))}
            </ul>
            {anchorError ? <p className="account-empty">锚点导出失败：{anchorError}</p> : null}
            <button
              type="button"
              className="account-anchor"
              disabled={anchorBusy}
              onClick={() => void downloadAnchor()}
            >
              <Download size={13} />
              {anchorBusy ? '导出中…' : '导出审计锚点'}
            </button>
          </details>
        ) : null}

        <button type="button" className="account-signout" onClick={() => signOut()}>
          <LogOut size={14} />
          退出登录
        </button>
      </section>
    </>
  );
}
