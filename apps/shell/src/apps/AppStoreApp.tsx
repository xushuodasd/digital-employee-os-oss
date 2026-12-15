import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpCircle,
  Check,
  ChevronLeft,
  Clock,
  Database,
  ExternalLink,
  Package,
  Play,
  Search,
  ShieldCheck,
  Star,
  Store,
  X,
} from 'lucide-react';
import { api, ApiError, type ApiApp, type ApiAppDetail, type ApiAppReview } from '../api/client';
import { useSessionStore } from '../session/sessionStore';
import {
  isDemoApp,
  isKnownApp,
  isOfficialBuiltinApp,
  officialAppGrant,
} from '../shell/appRegistry';
import { AppArtwork, type AppArtworkSize } from '../shell/AppArtwork';
import { launchApp, launchRemoteApp } from '../shell/launcher';
import { useDesktopStore } from '../shell/desktopStore';

const CATEGORY_LABELS: Record<string, string> = {
  sales: '销售增长',
  operations: '协作',
  content: '内容汇报',
  ai: 'AI',
  market: '平台',
};

const PLAN_LABELS: Record<string, string> = {
  free: '免费',
  trial: '试用',
  paid: '付费',
};

function categoryLabel(category: string): string {
  return CATEGORY_LABELS[category] ?? category;
}

// 应用市场是内置入口，不出现在可下载目录；远程应用保持可发现，已下线的原生应用不展示。
function isCatalogApp(app: ApiApp): boolean {
  return app.id !== 'app-store' && (isKnownApp(app.id) || app.distribution === 'remote');
}

function planLabel(app: Pick<ApiApp, 'plan' | 'priceCents' | 'trialDays'>): string {
  if (app.plan === 'paid') {
    return `¥${(app.priceCents / 100).toFixed(0)}/月`;
  }
  if (app.plan === 'trial' && app.trialDays > 0) {
    return `${app.trialDays} 天试用`;
  }
  return PLAN_LABELS[app.plan] ?? '免费';
}

function formatDate(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return value;
  }
  return new Intl.DateTimeFormat('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

function messageOf(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 402) {
      return '钱包余额不足，请先在使用与额度页面充值。';
    }
    if (error.status === 403) {
      return '当前角色没有该操作权限';
    }
    if (error.status === 409) {
      return '应用已是最新版本';
    }
  }
  return error instanceof Error ? error.message : '请求失败，请稍后重试';
}

function daysUntil(value: string): number {
  const diff = new Date(value).getTime() - Date.now();
  return Math.ceil(diff / (24 * 60 * 60 * 1000));
}

type AppStoreAppProps = {
  active?: boolean;
};

// 触屏或窄视图下如果直接聚焦搜索框会弹出软键盘；稳定的标题既不会打断
// 指针操作，也能让下一次 Tab 自然落到搜索框。
function prefersHeadingEntry(): boolean {
  if (typeof window === 'undefined') {
    return true;
  }
  const coarsePointer =
    typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
  return coarsePointer || window.innerWidth <= 600;
}

// 判断当前核心版本是否满足应用清单声明的最低版本；空值视为不限制。
function supportsCore(current: string | null, required?: string): boolean {
  if (!required) {
    return true;
  }
  const parse = (value: string) => value.split('.').map((part) => Number.parseInt(part, 10) || 0);
  const need = parse(required);
  const have = parse(current ?? '0.0.0');
  for (let i = 0; i < Math.max(need.length, have.length); i += 1) {
    const left = need[i] ?? 0;
    const right = have[i] ?? 0;
    if (left !== right) {
      return right > left;
    }
  }
  return true;
}

function withEffectiveSubscriptionStatus(detail: ApiAppDetail): ApiAppDetail {
  const { subscriptionStatus, priceCents, currentPeriodEnd } = detail;
  if (
    isOfficialBuiltinApp(detail) &&
    priceCents > 0 &&
    (subscriptionStatus === 'active' ||
      subscriptionStatus === 'trialing' ||
      subscriptionStatus === 'canceled') &&
    Date.parse(currentPeriodEnd ?? '') <= Date.now()
  ) {
    return { ...detail, subscriptionStatus: 'expired' };
  }
  return detail;
}

function subscriptionText(detail: ApiAppDetail): string {
  const end = detail.currentPeriodEnd ?? detail.trialEndsAt;
  const expiringSoon = end ? daysUntil(end) <= 3 : false;
  switch (detail.subscriptionStatus) {
    case 'active':
      if (end) {
        return expiringSoon ? `将于 ${formatDate(end)} 自动续费` : `已订阅至 ${formatDate(end)}`;
      }
      return '已订阅';
    case 'trialing':
      if (end) {
        return expiringSoon ? `试用将于 ${formatDate(end)} 结束` : `试用至 ${formatDate(end)}`;
      }
      return '试用中';
    case 'canceled':
      return end ? `已取消，可用至 ${formatDate(end)}` : '已取消续订';
    case 'expired':
      return '订阅已到期';
    default:
      return detail.plan === 'paid'
        ? '未订阅'
        : `已安装 v${detail.installedVersion || detail.version}`;
  }
}

function Stars({ value, size = 13 }: { value: number; size?: number }) {
  return (
    <span className="store-stars" aria-label={`评分 ${value.toFixed(1)}`}>
      {[1, 2, 3, 4, 5].map((item) => (
        <Star
          key={item}
          size={size}
          className={item <= Math.round(value) ? 'is-filled' : ''}
          strokeWidth={1.6}
        />
      ))}
    </span>
  );
}

function AppIcon({
  app,
  variant = 'store',
}: {
  app: Pick<ApiApp, 'id'>;
  variant?: AppArtworkSize;
}) {
  return <AppArtwork appId={app.id} size={variant} />;
}

function ReviewItem({ review }: { review: ApiAppReview }) {
  return (
    <li className="store-review">
      <span className="store-avatar">{review.userName.slice(0, 1).toUpperCase()}</span>
      <div>
        <strong>{review.userName}</strong>
        <Stars value={review.rating} size={12} />
        {review.comment ? <p>{review.comment}</p> : null}
        <small>{formatDate(review.updatedAt)}</small>
      </div>
    </li>
  );
}

export default function AppStoreApp({ active = false }: AppStoreAppProps) {
  const token = useSessionStore((state) => state.token);
  const user = useSessionStore((state) => state.user);
  const catalogApps = useSessionStore((state) => state.apps);
  const apps = useMemo(() => catalogApps.filter(isCatalogApp), [catalogApps]);
  const coreVersion = useSessionStore((state) => state.coreVersion);
  const appsLoading = useSessionStore((state) => state.appsLoading);
  const appsError = useSessionStore((state) => state.appsError);
  const installing = useSessionStore((state) => state.installing);
  const uninstalling = useSessionStore((state) => state.uninstalling);
  const loadApps = useSessionStore((state) => state.loadApps);
  const appStoreTarget = useDesktopStore((state) => state.appStoreTarget);
  const clearAppStoreTarget = useDesktopStore((state) => state.clearAppStoreTarget);
  // 命令面板、通知中心等浮层打开时，即使本窗口仍是前台，也不能抢它们的焦点。
  const overlayOpen = useDesktopStore(
    (state) =>
      state.commandOpen ||
      state.launchpadOpen ||
      state.notificationsOpen ||
      state.accountOpen ||
      state.overviewOpen,
  );

  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('all');
  const [selectedId, setSelectedId] = useState('');
  const [detailState, setDetail] = useState<ApiAppDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirmUninstall, setConfirmUninstall] = useState(false);
  const [confirmUninstallId, setConfirmUninstallId] = useState('');
  const [browseMessage, setBrowseMessage] = useState<{
    kind: 'error' | 'notice';
    text: string;
  } | null>(null);
  const [rating, setRating] = useState(5);
  const [comment, setComment] = useState('');
  const [platformMode, setPlatformMode] = useState(false);
  const [platformApps, setPlatformApps] = useState<ApiApp[]>([]);
  const [platformSelected, setPlatformSelected] = useState('');
  const [platformBusy, setPlatformBusy] = useState<string | null>(null);

  const browseRef = useRef<HTMLElement | null>(null);
  const browseHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const backButtonRef = useRef<HTMLButtonElement | null>(null);
  const detailRef = useRef<HTMLElement | null>(null);
  const cardRefs = useRef(new Map<string, HTMLButtonElement>());
  const returnFocusId = useRef('');
  const browseScrollTop = useRef(0);
  const viewRef = useRef<'browse' | 'detail'>('browse');
  const activeDetailId = useRef('');
  const platformViewRef = useRef(false);
  // 打开浏览页只安排一次焦点，重试成功后再安排一次；处理完即清空，
  // 普通筛选和后续渲染不会再次抢走用户焦点。
  const focusIntent = useRef<'initial' | 'retry' | null>('initial');
  const pendingSearchFocus = useRef(false);

  useEffect(() => {
    platformViewRef.current = platformMode;
  }, [platformMode]);

  const isPlatform = Boolean(user?.roles.includes('platform'));

  // 浏览页不自动打开详情；选中的应用只在详情视图内生效。
  const selectedApp = apps.find((app) => app.id === selectedId) ?? null;
  const selectedAppId = selectedApp?.id ?? '';
  const detail =
    detailState && detailState.id === selectedAppId
      ? withEffectiveSubscriptionStatus(detailState)
      : null;

  useEffect(() => {
    activeDetailId.current = selectedAppId;
  }, [selectedAppId]);

  // 只有本窗口前台可见时才移动焦点，避免从其他窗口抢走用户正在操作的位置。
  const focusBrowseHeading = useCallback(() => {
    if (
      !active ||
      overlayOpen ||
      platformMode ||
      selectedAppId ||
      document.visibilityState === 'hidden'
    ) {
      return;
    }
    browseHeadingRef.current?.focus({ preventScroll: true });
  }, [active, overlayOpen, platformMode, selectedAppId]);

  const canManage = Boolean(
    user?.roles.some((role) => role === 'owner' || role === 'admin' || role === 'sysadmin'),
  );
  const canBill = Boolean(
    user?.roles.some((role) => role === 'owner' || role === 'admin' || role === 'secadmin'),
  );
  const canManageSubscription = Boolean(
    user?.roles.some((role) => role === 'owner' || role === 'admin'),
  );

  const detailRequest = useRef(0);

  const loadDetail = useCallback(async () => {
    const request = ++detailRequest.current;
    if (!token || !user || !selectedAppId || platformMode) {
      setDetail(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const next = await api.appDetail(token, user.orgId, selectedAppId);
      if (request !== detailRequest.current) {
        return;
      }
      setDetail(next);
    } catch (cause) {
      if (request !== detailRequest.current) {
        return;
      }
      setDetail(null);
      setError(messageOf(cause));
    } finally {
      if (request === detailRequest.current) {
        setLoading(false);
      }
    }
  }, [token, user, selectedAppId, platformMode]);

  // 变更完成后刷新详情时使用当前选择的加载器，避免挂起的旧请求覆盖新选择。
  const loadDetailRef = useRef(loadDetail);
  useEffect(() => {
    loadDetailRef.current = loadDetail;
  }, [loadDetail]);

  const platformRequest = useRef(0);

  const loadPlatformApps = useCallback(async () => {
    if (!token || !isPlatform) {
      return;
    }
    const request = ++platformRequest.current;
    try {
      const { items } = await api.platformApps(token);
      if (request !== platformRequest.current) {
        return;
      }
      const visible = items.filter(isCatalogApp);
      setPlatformApps(visible);
      setPlatformSelected((current) =>
        visible.some((app) => app.id === current) ? current : (visible[0]?.id ?? ''),
      );
    } catch (cause) {
      if (request !== platformRequest.current) {
        return;
      }
      setError(messageOf(cause));
    }
  }, [token, isPlatform]);

  useEffect(() => {
    if (platformMode) {
      void loadPlatformApps();
    } else {
      // 离开平台视图后，尚在途的目录响应不能再写入当前视图。
      platformRequest.current += 1;
    }
  }, [platformMode, loadPlatformApps]);

  useEffect(() => {
    void loadDetail();
  }, [loadDetail]);

  // 目录刷新后若当前应用已不存在，回到浏览页，避免详情停留在失效条目。
  useEffect(() => {
    if (!selectedId || appsLoading || appsError) {
      return;
    }
    if (!apps.some((app) => app.id === selectedId)) {
      setSelectedId('');
    }
  }, [apps, appsError, appsLoading, selectedId]);

  // 进入详情时聚焦返回控件；回到浏览页时恢复滚动位置与卡片焦点。
  useEffect(() => {
    if (selectedAppId) {
      if (viewRef.current === 'detail') {
        return;
      }
      viewRef.current = 'detail';
      const frame = requestAnimationFrame(() => backButtonRef.current?.focus());
      return () => cancelAnimationFrame(frame);
    }
    if (viewRef.current !== 'detail') {
      return;
    }
    viewRef.current = 'browse';
    const targetId = returnFocusId.current;
    returnFocusId.current = '';
    const frame = requestAnimationFrame(() => {
      if (browseRef.current) {
        browseRef.current.scrollTop = browseScrollTop.current;
      }
      if (targetId) {
        cardRefs.current.get(targetId)?.focus({ preventScroll: true });
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [selectedAppId]);

  useEffect(() => {
    setNotice(null);
    setRating(5);
    setComment('');
    setConfirmUninstall(false);
  }, [selectedId]);

  const installedCount = useMemo(() => apps.filter((app) => app.installed).length, [apps]);

  const categories = useMemo(() => {
    const seen = new Set<string>();
    for (const app of apps) {
      if (app.category !== 'market') {
        seen.add(app.category);
      }
    }
    return ['all', ...(installedCount > 0 ? ['installed'] : []), ...Array.from(seen)];
  }, [apps, installedCount]);

  useEffect(() => {
    if (category !== 'all' && !categories.includes(category)) {
      setCategory('all');
    }
  }, [categories, category]);

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return apps
      .filter((app) => {
        if (category === 'installed' && !app.installed) {
          return false;
        }
        if (category !== 'all' && category !== 'installed' && app.category !== category) {
          return false;
        }
        return `${app.name} ${app.tagline ?? ''} ${app.summary ?? ''} ${app.category}`
          .toLowerCase()
          .includes(needle);
      })
      .sort((left, right) => Number(isDemoApp(left.id)) - Number(isDemoApp(right.id)));
  }, [apps, category, query]);

  const retryCatalog = () => {
    focusIntent.current = 'retry';
    // 显式重试时先落在标题上：重试按钮移除后焦点仍有稳定去处，
    // 目录回来后再按需进入搜索或保留标题。
    focusBrowseHeading();
    void loadApps();
  };

  const resetFilters = () => {
    setQuery('');
    setCategory('all');
    searchRef.current?.focus();
  };

  const openApp = (appId: string) => {
    browseScrollTop.current = browseRef.current?.scrollTop ?? 0;
    returnFocusId.current = appId;
    setError(null);
    setNotice(null);
    setConfirmUninstallId('');
    setBrowseMessage(null);
    setLoading(true);
    setSelectedId(appId);
  };

  const openInstalled = (app: ApiApp) => {
    if (app.distribution === 'remote') {
      void launchRemoteApp(app);
      return;
    }
    if (isKnownApp(app.id)) {
      void launchApp(app.id);
      return;
    }
    openApp(app.id);
  };

  const installFromList = async (app: ApiApp) => {
    if (!canManage || installing) {
      return;
    }
    setBrowseMessage(null);
    const outcome = await useSessionStore.getState().installApp(app.id);
    if (outcome.ok) {
      setBrowseMessage({ kind: 'notice', text: `${app.name} 已安装，可从启动台或任务栏打开。` });
      await loadApps();
    } else {
      setBrowseMessage({ kind: 'error', text: outcome.message });
    }
  };

  const uninstallFromList = async (app: ApiApp) => {
    if (!canManage || uninstalling) {
      return;
    }
    setBrowseMessage(null);
    const outcome = await useSessionStore.getState().uninstallApp(app.id);
    if (outcome.ok) {
      setConfirmUninstallId('');
      setBrowseMessage({ kind: 'notice', text: `${app.name} 已卸载，应用数据保留。` });
      await loadApps();
    } else {
      setBrowseMessage({ kind: 'error', text: outcome.message });
    }
  };

  // 桌面首次使用推荐和未安装快捷方式只请求一个准确的目录条目。
  // 等真实目录可用后再定位详情；不在这里安装或授权。
  useEffect(() => {
    if (!appStoreTarget) return;
    if (appsLoading) return;
    if (appsError) {
      clearAppStoreTarget();
      return;
    }
    // 目录还没有到达时保留目标，避免把“尚未加载”误判成“不在目录中”。
    if (apps.length === 0) return;
    const target = apps.find((app) => app.id === appStoreTarget);
    if (!target) {
      clearAppStoreTarget();
      return;
    }
    if (platformMode) {
      setPlatformMode(false);
    }
    browseScrollTop.current = browseRef.current?.scrollTop ?? 0;
    returnFocusId.current = target.id;
    setError(null);
    setNotice(null);
    if (selectedId !== target.id) {
      setLoading(true);
      setSelectedId(target.id);
    }
    clearAppStoreTarget();
  }, [appStoreTarget, apps, appsError, appsLoading, clearAppStoreTarget, platformMode, selectedId]);

  const backToMarket = () => {
    setSelectedId('');
    setDetail(null);
    setError(null);
    setNotice(null);
  };

  // 详情 GET 失败后原地重试：先把焦点放到稳定的详情区域，重试按钮在加载时
  // 卸载也不会把焦点丢回 document.body；请求仍复用 loadDetail 的序号栅栏与
  // 当前应用选择，选择离开后旧响应不会提交，也不会去抢其他窗口的焦点。
  const retryDetail = () => {
    if (active && !overlayOpen && document.visibilityState !== 'hidden') {
      detailRef.current?.focus({ preventScroll: true });
    }
    void loadDetail();
  };

  const togglePlatformMode = () => {
    if (!platformMode) {
      setSelectedId('');
      setDetail(null);
    }
    setPlatformMode(!platformMode);
    setError(null);
    setNotice(null);
  };

  const install = async () => {
    if (!detail || busy) {
      return;
    }
    const appId = detail.id;
    setBusy(true);
    setNotice(null);
    const payable = detail.plan === 'paid' && detail.priceCents > 0;
    const outcome = await useSessionStore.getState().installApp(appId, { subscribe: payable });
    if (outcome.ok) {
      if (activeDetailId.current === appId) {
        setNotice(
          payable
            ? `${detail.name} 已订阅并安装，可在启动台或任务栏打开。`
            : `${detail.name} 已安装，可从启动台或任务栏打开。`,
        );
      }
      if (!selectedApp || !isOfficialBuiltinApp(selectedApp)) await loadApps();
      await loadDetailRef.current();
    } else if (activeDetailId.current === appId) {
      setError(outcome.message);
    }
    setBusy(false);
  };

  const uninstall = async () => {
    if (!detail || busy) {
      return;
    }
    const appId = detail.id;
    setBusy(true);
    setNotice(null);
    setError(null);
    const outcome = await useSessionStore.getState().uninstallApp(appId);
    if (outcome.ok) {
      if (activeDetailId.current === appId) {
        setNotice(`${detail.name} 已卸载，应用数据保留，可随时重新安装。`);
        setConfirmUninstall(false);
      }
      await loadApps();
      await loadDetailRef.current();
    } else if (activeDetailId.current === appId) {
      setError(outcome.message);
    }
    setBusy(false);
  };

  const subscribe = async () => {
    if (!detail || !token || !user || busy) {
      return;
    }
    const appId = detail.id;
    setBusy(true);
    setNotice(null);
    setError(null);
    try {
      const install = await api.subscribeApp(token, user.orgId, appId);
      if (activeDetailId.current === appId) {
        setNotice(
          `${detail.name} 已订阅${
            install.currentPeriodEnd ? `，有效期至 ${formatDate(install.currentPeriodEnd)}` : ''
          }。`,
        );
      }
      await loadApps();
      await loadDetailRef.current();
    } catch (cause) {
      if (activeDetailId.current === appId) {
        setError(messageOf(cause));
      }
    } finally {
      setBusy(false);
    }
  };

  const cancelSubscription = async () => {
    if (!detail || !token || !user || busy) {
      return;
    }
    const appId = detail.id;
    setBusy(true);
    setNotice(null);
    setError(null);
    try {
      await api.cancelAppSubscription(token, user.orgId, appId);
      if (activeDetailId.current === appId) {
        setNotice(`${detail.name} 已取消续订，当前周期结束前仍可使用。`);
      }
      await loadApps();
      await loadDetailRef.current();
    } catch (cause) {
      if (activeDetailId.current === appId) {
        setError(messageOf(cause));
      }
    } finally {
      setBusy(false);
    }
  };

  const refundSubscription = async () => {
    if (!detail || !token || !user || busy) {
      return;
    }
    const appId = detail.id;
    setBusy(true);
    setNotice(null);
    setError(null);
    try {
      await api.refundAppSubscription(token, user.orgId, appId);
      if (activeDetailId.current === appId) {
        setNotice(`${detail.name} 已按未使用时间退款，订阅立即结束。`);
      }
      await loadApps();
      await loadDetailRef.current();
    } catch (cause) {
      if (activeDetailId.current !== appId) {
        return;
      }
      if (cause instanceof ApiError && cause.status === 409) {
        setError('订阅已结束，无法重复退款。');
      } else if (cause instanceof ApiError && cause.status === 400) {
        setError('试用订阅没有可退费用，可直接取消订阅。');
      } else {
        setError(messageOf(cause));
      }
    } finally {
      setBusy(false);
    }
  };

  const upgrade = async () => {
    if (!detail || !token || !user || busy) {
      return;
    }
    const appId = detail.id;
    setBusy(true);
    setNotice(null);
    setError(null);
    try {
      await api.upgradeApp(token, user.orgId, appId, detail.permissions);
      if (activeDetailId.current === appId) {
        setNotice(`${detail.name} 已更新到 v${detail.version}。`);
      }
      await loadApps();
      await loadDetailRef.current();
    } catch (cause) {
      if (activeDetailId.current === appId) {
        setError(messageOf(cause));
      }
    } finally {
      setBusy(false);
    }
  };

  const submitReview = async () => {
    if (!detail || !token || !user || busy) {
      return;
    }
    setBusy(true);
    setNotice(null);
    setError(null);
    const appId = detail.id;
    try {
      await api.reviewApp(token, user.orgId, appId, { rating, comment: comment.trim() });
      if (activeDetailId.current === appId) {
        setNotice('评价已保存。');
        setComment('');
      }
      await loadDetailRef.current();
    } catch (cause) {
      if (activeDetailId.current === appId) {
        setError(messageOf(cause));
      }
    } finally {
      setBusy(false);
    }
  };

  const togglePlatformStatus = async (app: ApiApp) => {
    if (!token || platformBusy) {
      return;
    }
    const next = app.status === 'hidden' ? 'published' : 'hidden';
    setPlatformBusy(app.id);
    setNotice(null);
    setError(null);
    try {
      await api.setAppStatus(token, app.id, next);
      if (platformViewRef.current) {
        setNotice(`${app.name} 已${next === 'hidden' ? '下架' : '重新上架'}。`);
      }
      await loadPlatformApps();
      await loadApps();
    } catch (cause) {
      if (platformViewRef.current) {
        setError(messageOf(cause));
      }
    } finally {
      setPlatformBusy(null);
    }
  };

  const platformApp = platformApps.find((app) => app.id === platformSelected) ?? null;
  const compatible = detail ? supportsCore(coreVersion, detail.minCoreVersion) : true;
  const officialAppId = selectedApp ? officialAppGrant(selectedApp)?.id : undefined;
  const openOfficial = officialAppId ? (
    <button
      type="button"
      className={detail?.updateAvailable ? 'ghost-action' : 'primary-action'}
      data-open-app-target={officialAppId}
      onClick={() => {
        void launchApp(officialAppId);
        if (selectedApp && !officialAppGrant(selectedApp)) {
          void loadApps().then(() => loadDetailRef.current());
        }
      }}
    >
      <Play size={15} /> 打开
    </button>
  ) : null;
  const showFilters = categories.length > 2;
  const showSearch = apps.length > 0 && !appsError;

  // 打开浏览页或显式重试时只安排一次入口焦点：先落到稳定标题；目录恢复
  // 可用后再按需进入搜索。意图与待办处理完即清空，后续筛选和渲染不会
  // 再次抢占焦点。
  useEffect(() => {
    const intent = focusIntent.current;
    if (intent) {
      // 定向打开详情、详情页和平台视图各自管理焦点，不在这里重复抢占。
      if (appStoreTarget || overlayOpen || platformMode || selectedAppId) {
        focusIntent.current = null;
      } else if (!active || document.visibilityState === 'hidden') {
        focusIntent.current = null;
      } else {
        focusIntent.current = null;
        // 目录仍在加载或失败时，标题是搜索框出现前的稳定落点。
        pendingSearchFocus.current = intent === 'retry' || appsLoading || Boolean(appsError);
        focusBrowseHeading();
      }
    }
    if (!pendingSearchFocus.current || !active || overlayOpen || appsLoading || appsError) {
      return;
    }
    pendingSearchFocus.current = false;
    const heading = browseHeadingRef.current;
    // 触屏/窄视图保留标题，避免指针操作后弹出软键盘；用户已离开标题时
    // 也不把焦点抢回来。
    if (heading && document.activeElement === heading && showSearch && !prefersHeadingEntry()) {
      searchRef.current?.focus({ preventScroll: true });
    }
  }, [
    active,
    appStoreTarget,
    appsError,
    appsLoading,
    focusBrowseHeading,
    overlayOpen,
    platformMode,
    selectedAppId,
    showSearch,
  ]);

  if (platformMode) {
    return (
      <div className="store-app">
        <header className="store-header store-header--platform">
          <div className="store-header-text">
            <h2>平台管理</h2>
            <p>管理应用在租户目录中的可见性</p>
          </div>
          <button
            type="button"
            className="store-back"
            disabled={platformBusy !== null}
            onClick={togglePlatformMode}
          >
            <ChevronLeft size={16} aria-hidden="true" />
            返回应用市场
          </button>
        </header>

        <main className="store-platform" aria-label="平台目录">
          <div className="store-platform-inner">
            <div className="store-platform-list" aria-label="平台应用列表">
              {platformApps.map((app) => (
                <button
                  key={app.id}
                  type="button"
                  className={`store-platform-item ${platformSelected === app.id ? 'is-active' : ''}`}
                  disabled={platformBusy !== null}
                  onClick={() => setPlatformSelected(app.id)}
                >
                  <AppIcon app={app} variant="small" />
                  <span className="store-platform-item-body">
                    <strong>{app.name}</strong>
                    <small>
                      {categoryLabel(app.category)} · v{app.version}
                    </small>
                    <em className={`store-status is-${app.status ?? 'published'}`}>
                      {app.status === 'hidden' ? '已下架' : '已上架'}
                    </em>
                  </span>
                </button>
              ))}
            </div>

            <div className="store-platform-detail">
              {error ? (
                <p className="store-error" role="alert">
                  {error}
                </p>
              ) : null}
              {notice ? (
                <p className="store-notice" role="status">
                  {notice}
                </p>
              ) : null}

              {platformApp ? (
                <>
                  <header className="store-hero">
                    <AppIcon app={platformApp} variant="hero" />
                    <div className="store-hero-text">
                      <div className="store-hero-title">
                        <h1>{platformApp.name}</h1>
                        <span className={`store-status is-${platformApp.status ?? 'published'}`}>
                          {platformApp.status === 'hidden' ? '已下架' : '已上架'}
                        </span>
                      </div>
                      <p>{platformApp.tagline || '管理应用在租户目录中的可见性'}</p>
                      <div className="store-hero-meta">
                        <span>{platformApp.publisher}</span>
                        <span>v{platformApp.version}</span>
                        <span>{categoryLabel(platformApp.category)}</span>
                      </div>
                    </div>
                  </header>

                  <div className="store-facts">
                    <span>当前状态：{platformApp.status === 'hidden' ? '已下架' : '已上架'}</span>
                    <span>定价：{planLabel(platformApp)}</span>
                    <span>权限：{platformApp.permissions.length} 项</span>
                  </div>

                  <section className="store-section">
                    <h3>目录状态</h3>
                    <p className="store-description">
                      下架后新租户目录不可见且无法安装；已安装租户仍可打开应用，便于保留数据与迁移。
                    </p>
                    <div className="store-platform-actions">
                      <button
                        type="button"
                        className={
                          platformApp.status === 'hidden' ? 'primary-action' : 'ghost-action'
                        }
                        disabled={platformBusy === platformApp.id}
                        onClick={() => void togglePlatformStatus(platformApp)}
                      >
                        {platformBusy === platformApp.id
                          ? '处理中…'
                          : platformApp.status === 'hidden'
                            ? '重新上架'
                            : '下架应用'}
                      </button>
                    </div>
                  </section>

                  <section className="store-section">
                    <h3>影响范围</h3>
                    <ul className="store-impact">
                      <li>未安装该应用的租户：目录隐藏，安装与升级被阻止。</li>
                      <li>已安装该应用的租户：启动台与任务栏保持可用。</li>
                      <li>平台操作会写入平台组织审计链，便于追溯。</li>
                    </ul>
                  </section>
                </>
              ) : (
                <p className="store-empty">暂无应用</p>
              )}
            </div>
          </div>
        </main>
      </div>
    );
  }

  if (selectedApp) {
    return (
      <div className="store-app">
        <div className="store-detail-bar">
          <button
            ref={backButtonRef}
            type="button"
            className="store-back"
            disabled={busy}
            onClick={backToMarket}
          >
            <ChevronLeft size={16} aria-hidden="true" />
            返回应用市场
          </button>
          {isPlatform ? (
            <button
              type="button"
              className="store-platform-toggle"
              disabled={busy}
              onClick={togglePlatformMode}
            >
              平台管理
            </button>
          ) : null}
        </div>

        <main ref={detailRef} className="store-detail" aria-label="应用详情" tabIndex={-1}>
          {error && detail ? (
            <p className="store-error" role="alert">
              {error}
            </p>
          ) : null}
          {notice ? (
            <p className="store-notice" role="status">
              {notice}
            </p>
          ) : null}
          {loading && !detail ? (
            <div className="store-state" role="status">
              <p>正在加载应用详情…</p>
            </div>
          ) : null}
          {!loading && !detail && error ? (
            <div className="store-state">
              <p className="store-error" role="alert">
                {error}
              </p>
              <button type="button" className="ghost-action" onClick={retryDetail}>
                重新加载详情
              </button>
            </div>
          ) : null}
          {!loading && !detail && !error ? (
            <div className="store-state">
              <p>应用详情暂不可用。</p>
            </div>
          ) : null}

          {detail ? (
            <>
              <header className="store-hero">
                <AppIcon app={detail} variant="hero" />
                <div className="store-hero-text">
                  <div className="store-hero-title">
                    <h1>{detail.name}</h1>
                    <span className={`store-plan is-${detail.plan}`}>{planLabel(detail)}</span>
                  </div>
                  <p>{detail.tagline}</p>
                  <div className="store-hero-meta">
                    <span>{detail.publisher}</span>
                    <span>v{detail.version}</span>
                    <span className="store-rating">
                      <Stars value={detail.ratingAvg} />
                      {detail.ratingCount > 0 ? (
                        <small>
                          {detail.ratingAvg.toFixed(1)} · {detail.ratingCount} 条评价
                        </small>
                      ) : (
                        <small>暂无评价</small>
                      )}
                    </span>
                  </div>
                </div>
                <div className="store-action">
                  {detail.updateAvailable ? (
                    <button
                      type="button"
                      className="primary-action"
                      disabled={!canManage || busy}
                      onClick={() => void upgrade()}
                    >
                      <ArrowUpCircle size={15} />
                      更新到 v{detail.version}
                    </button>
                  ) : !detail.installed ? (
                    <button
                      type="button"
                      className="primary-action"
                      disabled={
                        !canManage ||
                        !compatible ||
                        (!canBill && detail.plan === 'paid' && detail.priceCents > 0) ||
                        busy
                      }
                      onClick={() => void install()}
                    >
                      {busy
                        ? '处理中…'
                        : !compatible
                          ? `需要核心 v${detail.minCoreVersion}`
                          : detail.plan === 'paid' && detail.priceCents > 0
                            ? `安装并订阅 ${planLabel(detail)}`
                            : detail.trialDays > 0
                              ? `开始 ${detail.trialDays} 天试用`
                              : '安装'}
                    </button>
                  ) : detail.plan === 'paid' &&
                    detail.priceCents > 0 &&
                    detail.subscriptionStatus !== 'active' &&
                    !officialAppId ? (
                    <button
                      type="button"
                      className="primary-action"
                      disabled={!canBill || busy}
                      onClick={() => void subscribe()}
                    >
                      {busy
                        ? '处理中…'
                        : detail.subscriptionStatus === 'canceled' ||
                            detail.subscriptionStatus === 'expired'
                          ? `续订 ${planLabel(detail)}`
                          : `订阅 ${planLabel(detail)}`}
                    </button>
                  ) : detail.distribution === 'remote' ? (
                    <button
                      type="button"
                      className="primary-action"
                      onClick={() => void launchRemoteApp(detail)}
                    >
                      <ExternalLink size={15} /> 打开
                    </button>
                  ) : (
                    (openOfficial ?? (
                      <button type="button" className="store-installed" disabled>
                        <Check size={15} /> 已安装
                      </button>
                    ))
                  )}
                  {detail.updateAvailable ? openOfficial : null}
                  <small>
                    {!compatible
                      ? `当前核心 v${coreVersion ?? '—'} 低于要求的 v${detail.minCoreVersion}`
                      : detail.installed
                        ? subscriptionText(detail)
                        : detail.plan === 'paid' && detail.priceCents > 0 && !canBill
                          ? '订阅需要计费权限'
                          : canManage
                            ? '安装即授权下方权限'
                            : '仅管理员可安装'}
                  </small>
                </div>
              </header>

              <div className="store-facts">
                <span>
                  <ShieldCheck size={14} /> {detail.permissions.length} 项权限
                </span>
                <span>
                  <Database size={14} /> {detail.dataAccess?.length ?? 0} 类数据
                </span>
                <span>
                  <Package size={14} /> {detail.distribution === 'remote' ? '远程包' : '内置包'} ·
                  核心 ≥ v{detail.minCoreVersion || '0.0.0'}
                </span>
                <span>
                  <Clock size={14} /> {detail.sla || 'SLA 未声明'}
                </span>
              </div>

              <section className="store-section">
                <h3>它能替你做什么</h3>
                <div className="store-highlights">
                  {(detail.highlights ?? []).map((item, index) => (
                    <article key={item}>
                      <span>{String(index + 1).padStart(2, '0')}</span>
                      <p>{item}</p>
                    </article>
                  ))}
                </div>
              </section>

              <section className="store-section">
                <h3>怎么工作</h3>
                <ol className="store-steps">
                  {(detail.steps ?? []).map((step) => (
                    <li key={step.title}>
                      <strong>{step.title}</strong>
                      <p>{step.detail}</p>
                    </li>
                  ))}
                </ol>
              </section>

              <div className="store-columns">
                <section className="store-section">
                  <h3>权限与数据</h3>
                  <p className="store-description">{detail.description || detail.summary}</p>
                  <h4>申请权限</h4>
                  <ul className="store-tags">
                    {detail.permissions.map((permission) => (
                      <li key={permission}>{permission}</li>
                    ))}
                  </ul>
                  <h4>读取的数据</h4>
                  <ul className="store-tags">
                    {(detail.dataAccess ?? []).map((item) => (
                      <li key={item}>{item}</li>
                    ))}
                  </ul>
                </section>

                <section className="store-section">
                  <h3>定价与版本</h3>
                  <div className="store-price">
                    <strong>{planLabel(detail)}</strong>
                    <span>
                      {detail.plan === 'paid' ? '按月计费，可随时停用' : '包含在当前租户套餐内'}
                    </span>
                  </div>
                  {detail.installed && detail.plan === 'paid' && detail.priceCents > 0 ? (
                    <div className="store-subscription">
                      <span>{subscriptionText(detail)}</span>
                      <div>
                        {detail.subscriptionStatus !== 'active' ? (
                          <button
                            type="button"
                            className="ghost-action"
                            disabled={!canBill || busy}
                            onClick={() => void subscribe()}
                          >
                            {detail.subscriptionStatus === 'canceled' ||
                            detail.subscriptionStatus === 'expired'
                              ? '续订'
                              : '订阅'}{' '}
                            {planLabel(detail)}
                          </button>
                        ) : null}
                        {detail.subscriptionStatus === 'active' ||
                        detail.subscriptionStatus === 'trialing' ? (
                          <button
                            type="button"
                            className="store-link"
                            disabled={!canManageSubscription || busy}
                            onClick={() => void cancelSubscription()}
                          >
                            取消订阅
                          </button>
                        ) : null}
                        {detail.subscriptionStatus === 'active' ||
                        detail.subscriptionStatus === 'canceled' ? (
                          <button
                            type="button"
                            className="store-link"
                            disabled={!canManageSubscription || busy}
                            onClick={() => void refundSubscription()}
                          >
                            退款并结束
                          </button>
                        ) : null}
                      </div>
                    </div>
                  ) : null}
                  {detail.installed && detail.id !== 'app-store' ? (
                    <div className="store-subscription">
                      {confirmUninstall ? (
                        <>
                          <span>卸载后将从桌面移除，应用数据保留。</span>
                          <div>
                            <button
                              type="button"
                              className="ghost-action"
                              disabled={!canManage || busy}
                              onClick={() => void uninstall()}
                            >
                              确认卸载
                            </button>
                            <button
                              type="button"
                              className="store-link"
                              disabled={busy}
                              onClick={() => setConfirmUninstall(false)}
                            >
                              取消
                            </button>
                          </div>
                        </>
                      ) : (
                        <div>
                          <button
                            type="button"
                            className="store-link"
                            disabled={!canManage || busy}
                            onClick={() => setConfirmUninstall(true)}
                          >
                            卸载应用
                          </button>
                        </div>
                      )}
                    </div>
                  ) : null}
                  <ul className="store-versions">
                    {(detail.versions ?? []).map((version) => (
                      <li key={version.version}>
                        <div>
                          <strong>v{version.version}</strong>
                          <small>{formatDate(version.releasedAt)}</small>
                        </div>
                        <p>{version.changelog}</p>
                      </li>
                    ))}
                  </ul>
                </section>
              </div>

              <section className="store-section">
                <div className="store-section-title">
                  <h3>评价</h3>
                  <span>
                    <Stars value={detail.ratingAvg} />
                    {detail.ratingCount > 0 ? `${detail.ratingAvg.toFixed(1)} / 5` : '暂无评价'}
                  </span>
                </div>

                {detail.canReview ? (
                  <div className="store-review-form">
                    <div className="store-review-stars" role="group" aria-label="选择评分">
                      {[1, 2, 3, 4, 5].map((item) => (
                        <button
                          key={item}
                          type="button"
                          aria-label={`${item} 星`}
                          className={item <= rating ? 'is-active' : ''}
                          onClick={() => setRating(item)}
                        >
                          <Star size={16} />
                        </button>
                      ))}
                    </div>
                    <textarea
                      rows={2}
                      maxLength={500}
                      value={comment}
                      onChange={(event) => setComment(event.target.value)}
                      placeholder="写下你的使用体验（可选）"
                      aria-label="评价内容"
                    />
                    <button
                      type="button"
                      className="ghost-action"
                      disabled={busy}
                      onClick={() => void submitReview()}
                    >
                      发布评价
                    </button>
                  </div>
                ) : (
                  <p className="store-description">当前角色可查看评价，不能发布。</p>
                )}

                <ul className="store-reviews" aria-label="应用评价">
                  {(detail.reviews ?? []).map((review) => (
                    <ReviewItem key={review.id} review={review} />
                  ))}
                  {detail.reviews?.length === 0 ? (
                    <li className="store-empty">还没有评价</li>
                  ) : null}
                </ul>
              </section>
            </>
          ) : null}
        </main>
      </div>
    );
  }

  const installedVisible = filtered.filter((app) => app.installed);
  const otherVisible = filtered.filter((app) => !app.installed);

  const selectCategory = (next: string) => {
    setCategory(next);
    setConfirmUninstallId('');
    setBrowseMessage(null);
  };

  const renderStoreCard = (app: ApiApp) => {
    const payable = app.plan === 'paid' && app.priceCents > 0;
    const compatibleApp = supportsCore(coreVersion, app.minCoreVersion);
    const isInstalling = installing === app.id;
    const confirming = confirmUninstallId === app.id;
    return (
      <div key={app.id} className="store-app-card">
        <button
          type="button"
          className="store-app-card-main"
          ref={(element) => {
            if (element) {
              cardRefs.current.set(app.id, element);
            } else {
              cardRefs.current.delete(app.id);
            }
          }}
          onClick={() => openApp(app.id)}
        >
          <AppIcon app={app} />
          <span className="store-app-card-body">
            <span className="store-app-card-title">
              <strong>{app.name}</strong>
              {app.updateAvailable ? (
                <span className="store-card-status is-update">可更新</span>
              ) : app.installed ? (
                <span className="store-card-status">已安装</span>
              ) : null}
            </span>
            {app.tagline || app.summary ? (
              <span className="store-app-card-desc">{app.tagline || app.summary}</span>
            ) : null}
            <span className="store-app-card-meta">
              <em>{planLabel(app)}</em>
              {app.ratingCount > 0 ? (
                <span className="store-card-rating">
                  <Star size={11} aria-hidden="true" />
                  {app.ratingAvg.toFixed(1)}
                </span>
              ) : null}
            </span>
          </span>
        </button>
        <div className="store-card-actions">
          {confirming ? (
            <>
              <button
                type="button"
                className="store-card-btn is-danger"
                disabled={uninstalling === app.id}
                onClick={() => void uninstallFromList(app)}
              >
                确认
              </button>
              <button
                type="button"
                className="store-card-btn is-ghost"
                disabled={uninstalling === app.id}
                onClick={() => setConfirmUninstallId('')}
              >
                取消
              </button>
            </>
          ) : app.installed ? (
            <>
              <button
                type="button"
                className="store-card-btn is-primary"
                onClick={() => openInstalled(app)}
              >
                打开
              </button>
              <button
                type="button"
                className="store-card-btn is-ghost"
                disabled={!canManage || uninstalling === app.id}
                onClick={() => setConfirmUninstallId(app.id)}
              >
                卸载
              </button>
            </>
          ) : payable ? (
            <button type="button" className="store-card-btn" onClick={() => openApp(app.id)}>
              查看
            </button>
          ) : (
            <button
              type="button"
              className="store-card-btn"
              disabled={!canManage || Boolean(installing) || !compatibleApp}
              title={
                !canManage
                  ? '仅管理员可安装'
                  : !compatibleApp
                    ? `需要核心 v${app.minCoreVersion}`
                    : undefined
              }
              onClick={() => void installFromList(app)}
            >
              {isInstalling ? '安装中…' : '安装'}
            </button>
          )}
        </div>
      </div>
    );
  };

  return (
    <div className="store-app">
      <header
        className={`store-header store-header--browse ${apps.length > 0 ? 'is-populated' : ''}`}
      >
        <h2 ref={browseHeadingRef} tabIndex={-1} className="visually-hidden">
          应用市场
        </h2>
        {showFilters ? (
          <div className="store-chips" role="group" aria-label="应用分类">
            {categories.map((item) => (
              <button
                key={item}
                type="button"
                className={category === item ? 'is-active' : ''}
                aria-pressed={category === item}
                onClick={() => selectCategory(item)}
              >
                {item === 'all' ? '全部' : item === 'installed' ? '已安装' : categoryLabel(item)}
                {item === 'installed' ? (
                  <span className="store-chip-count">{installedCount}</span>
                ) : null}
              </button>
            ))}
          </div>
        ) : null}
        {showSearch || isPlatform ? (
          <div className="store-header-tools">
            {showSearch ? (
              <div className="store-search">
                <Search size={15} aria-hidden="true" />
                <input
                  ref={searchRef}
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder="搜索应用或能力"
                  aria-label="搜索应用"
                  autoComplete="off"
                />
                {query ? (
                  <button
                    type="button"
                    className="store-search-clear"
                    aria-label="清除搜索"
                    onClick={() => {
                      setQuery('');
                      searchRef.current?.focus();
                    }}
                  >
                    <X size={14} aria-hidden="true" />
                  </button>
                ) : null}
              </div>
            ) : null}
            {isPlatform ? (
              <button type="button" className="store-platform-toggle" onClick={togglePlatformMode}>
                平台管理
              </button>
            ) : null}
          </div>
        ) : null}
      </header>

      <main ref={browseRef} className="store-browse" aria-label="应用目录">
        {browseMessage ? (
          <p
            className={browseMessage.kind === 'error' ? 'store-error' : 'store-notice'}
            role={browseMessage.kind === 'error' ? 'alert' : 'status'}
          >
            {browseMessage.text}
          </p>
        ) : null}
        {appsError ? (
          <div className="store-state" role="alert">
            <p className="store-error">{appsError}</p>
            <button
              type="button"
              className="ghost-action"
              disabled={appsLoading}
              onClick={retryCatalog}
            >
              重新加载
            </button>
          </div>
        ) : appsLoading ? (
          <div className="store-state" role="status">
            <p>正在同步应用目录…</p>
          </div>
        ) : apps.length === 0 ? (
          <div className="store-empty-state">
            <span className="store-empty-tile" aria-hidden="true">
              <Store size={28} strokeWidth={1.5} />
            </span>
            <h3>暂无可下载的应用</h3>
            <p>应用上架后会显示在这里。</p>
          </div>
        ) : (
          <>
            {filtered.length > 0 ? (
              category === 'all' ? (
                <>
                  {installedVisible.length > 0 ? (
                    <section className="store-group" aria-label="已安装的应用">
                      <div className="store-group-head">
                        <h3>已安装</h3>
                      </div>
                      <div className="store-grid">{installedVisible.map(renderStoreCard)}</div>
                    </section>
                  ) : null}
                  {otherVisible.length > 0 ? (
                    <section className="store-group" aria-label="更多应用">
                      {installedVisible.length > 0 ? (
                        <div className="store-group-head">
                          <h3>更多应用</h3>
                        </div>
                      ) : null}
                      <div className="store-grid">{otherVisible.map(renderStoreCard)}</div>
                    </section>
                  ) : null}
                </>
              ) : (
                <div className="store-grid" aria-label="应用列表">
                  {filtered.map(renderStoreCard)}
                </div>
              )
            ) : category === 'installed' ? (
              <div className="store-no-match" role="status">
                <p>还没有已安装的应用</p>
                <button
                  type="button"
                  className="ghost-action"
                  onClick={() => selectCategory('all')}
                >
                  查看全部
                </button>
              </div>
            ) : (
              <div className="store-no-match" role="status">
                <p>没有找到匹配的应用</p>
                <button type="button" className="ghost-action" onClick={resetFilters}>
                  清除筛选
                </button>
              </div>
            )}
          </>
        )}
      </main>
    </div>
  );
}
