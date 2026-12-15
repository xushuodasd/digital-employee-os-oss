import { Fragment, useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  ChevronDown,
  ChartColumn,
  Download,
  ArrowRight,
  BadgeCheck,
  House,
  KeyRound,
  LogOut,
  Moon,
  ReceiptText,
  Settings2,
  ShieldCheck,
  Sun,
  UserRound,
  Wallet,
} from 'lucide-react';
import qiyaoMark from '../assets/qiyao-mark.svg';
import {
  api,
  type ApiBillingLedgerEntry,
  type ApiBillingWallet,
  type ApiPilotStatus,
  type ApiUser,
} from '../api/client';
import type { ModelCapability, ModelUnit } from '../api/modelOperations';
import { downloadCsv } from '../official-apps/tabular-import/csv';
import { isCurrentAccountSession, useSessionStore } from '../session/sessionStore';
import {
  filterLedgerEntries,
  formatMoney,
  formatQiyaoAmount,
  formatUnitPoints,
  ledgerCsvRows,
  ledgerLabels,
} from './billing';
import { ResourceNotice } from './ConsoleNotices';
import { mutationError } from './consoleMutationError';
import { ConsoleApiKeys } from './ConsoleApiKeys';
import { ConsoleDownload } from './ConsoleDownload';
import { ConsoleProfile } from './ConsoleProfile';
import { ConsoleUsage } from './ConsoleUsage';
import { CreditsOverview } from './CreditsOverview';
import { DesktopAuthorizationDialog } from './DesktopAuthorizationDialog';
import { ManualTopUp } from './ManualTopUp';
import { ModelAdaptersConsole } from './ModelAdaptersConsole';
import { capabilityLabels, unitLabels } from './modelOperationForm';
import { ModelOperationsConsole } from './ModelOperationsConsole';
import PublicStarfield from './PublicStarfield';
import { pilotStatusLabels, pilotTierLabels } from './pilot';
import { PilotConsole } from './PilotConsole';
import { PilotOperations } from './PilotOperations';
import { confirmPortalLeave, followPortalLink, replacePortalLocation } from './routes';
import { useBillingResource, type BillingResource } from './useBillingResource';
import './public-site.css';
import './model-console-frame.css';
import './console-usage.css';

const numberFormat = new Intl.NumberFormat('zh-CN');
const percentFormat = new Intl.NumberFormat('zh-CN', {
  style: 'percent',
  maximumFractionDigits: 2,
});
const dateFormat = new Intl.DateTimeFormat('zh-CN', {
  dateStyle: 'medium',
  timeStyle: 'short',
});

function WalletBalance({
  wallet,
  showShare = false,
  usePoints = false,
  pilot = false,
}: {
  wallet: Omit<ApiBillingWallet, 'updatedAt'>;
  showShare?: boolean;
  usePoints?: boolean;
  pilot?: boolean;
}) {
  const availablePercent =
    showShare && wallet.balanceMicros > 0
      ? Math.max(0, Math.min(100, (wallet.availableMicros / wallet.balanceMicros) * 100))
      : null;
  function format(micros: number, points?: number) {
    return usePoints
      ? formatQiyaoAmount(micros, wallet.currency, points)
      : formatMoney(micros, wallet.currency);
  }

  return (
    <div className="portal-console-wallet">
      <dl className="portal-console-balances portal-console-wallet-metrics">
        <div className="portal-console-balance-main">
          <dt>{usePoints ? '可用点数' : pilot ? '可用测试额度' : '可用余额'}</dt>
          <dd>{format(wallet.availableMicros, wallet.availablePoints)}</dd>
        </div>
        <div>
          <dt>总余额</dt>
          <dd>{format(wallet.balanceMicros, wallet.balancePoints)}</dd>
        </div>
        <div>
          <dt>任务冻结</dt>
          <dd>{format(wallet.reservedMicros, wallet.reservedPoints)}</dd>
        </div>
      </dl>
      {availablePercent !== null && (
        <div className="portal-console-wallet-scale">
          <p aria-hidden="true">可用 {percentFormat.format(availablePercent / 100)}</p>
          <div
            className="portal-console-meter"
            role="meter"
            aria-label="可用额度占个人额度的比例"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(availablePercent * 100) / 100}
          >
            <span style={{ inlineSize: `${availablePercent}%` }} />
          </div>
        </div>
      )}
    </div>
  );
}

type BillingProps = { token: string; orgId: string; canRead: boolean };
type PortalTheme = 'light' | 'dark';

function ConsoleSettings({
  theme,
  onThemeChange,
}: {
  theme: PortalTheme;
  onThemeChange: (next: PortalTheme) => void;
}) {
  return (
    <section
      className="portal-console-panel portal-console-settings"
      aria-labelledby="console-settings"
    >
      <header className="portal-console-settings-header">
        <h2 id="console-settings">外观</h2>
        <p>管理控制台外观偏好，设置会按账号保存并在下次登录时自动恢复。</p>
      </header>
      <section className="portal-console-settings-section" aria-label="主题">
        <h3>主题</h3>
        <div className="portal-console-settings-card">
          <div className="portal-console-setting-row">
            <div className="portal-console-setting-copy">
              <strong>外观模式</strong>
              <p>在浅色与深色主题间切换。</p>
            </div>
            <div className="portal-console-theme" role="group" aria-label="外观">
              <button
                type="button"
                aria-pressed={theme === 'light'}
                onClick={() => onThemeChange('light')}
              >
                <Sun size={14} aria-hidden="true" /> 浅色
              </button>
              <button
                type="button"
                aria-pressed={theme === 'dark'}
                onClick={() => onThemeChange('dark')}
              >
                <Moon size={14} aria-hidden="true" /> 深色
              </button>
            </div>
          </div>
        </div>
      </section>
      <p className="portal-console-settings-note">
        网页控制台与 WebOS 工作台分别保存外观偏好，互不影响。
      </p>
    </section>
  );
}

function workspaceKindLabel(kind: string) {
  return kind === 'team' ? '团队容器' : '个人容器';
}

function workspaceStateLabel(state: string) {
  switch (state) {
    case 'ready':
      return '运行中';
    case 'starting':
      return '启动中';
    case 'stopping':
      return '停止中';
    case 'error':
      return '异常';
    case 'stopped':
      return '已停止';
    default:
      return '状态未知';
  }
}

function workspaceStateTone(state: string) {
  switch (state) {
    case 'ready':
      return 'ready';
    case 'starting':
    case 'stopping':
      return 'pending';
    case 'error':
      return 'error';
    default:
      return 'stopped';
  }
}

export function ConsoleOsSystem({ token, orgId }: { token: string; orgId: string }) {
  const [revision, setRevision] = useState(0);
  const reload = () => setRevision((current) => current + 1);
  const load = useCallback(() => api.listWorkspaces(token, orgId), [token, orgId]);
  const workspaces = useBillingResource(load, revision);
  const items = workspaces.status === 'ready' ? workspaces.data.items : [];
  const [pending, setPending] = useState<'start' | 'stop' | null>(null);
  const activeRequest = useRef(false);
  const [error, setError] = useState('');
  const transitioning = items.some(
    (item) => item.observedState === 'starting' || item.observedState === 'stopping',
  );
  useEffect(() => {
    if (!transitioning || pending) return;
    const timer = window.setTimeout(() => setRevision((current) => current + 1), 1500);
    return () => window.clearTimeout(timer);
  }, [transitioning, pending, revision]);

  async function changeState(action: 'start' | 'stop', workspaceId?: string) {
    if (activeRequest.current) return;
    activeRequest.current = true;
    setPending(action);
    setError('');
    try {
      const id = workspaceId ?? (await api.ensureWorkspace(token, orgId)).id;
      if (useSessionStore.getState().token !== token) return;
      if (action === 'start') await api.startWorkspace(token, orgId, id);
      else await api.stopWorkspace(token, orgId, id);
    } catch (failure) {
      if (useSessionStore.getState().token === token) {
        setError(mutationError(failure, token, '容器操作未完成，请核对当前状态后重试。'));
      }
    } finally {
      activeRequest.current = false;
      setPending(null);
      reload();
    }
  }

  const personal = items.find((item) => item.kind === 'personal');
  const running = items.filter((item) => item.observedState === 'ready').length;
  const unhealthy = items.filter((item) => item.observedState === 'error').length;
  const runtimeConfigured =
    workspaces.status === 'ready' ? workspaces.data.runtimeConfigured !== false : true;

  if (workspaces.status === 'ready' && !runtimeConfigured) {
    return (
      <section className="portal-console-panel" aria-labelledby="os-system-title">
        <h2 id="os-system-title">系统容器</h2>
        <p>工作区未启用</p>
        <p className="portal-console-muted">管理员尚未配置工作区节点</p>
      </section>
    );
  }

  return (
    <section className="portal-console-panel" aria-labelledby="os-system-title">
      <h2 id="os-system-title">系统容器</h2>
      {error && <p role="alert">{error}</p>}
      {workspaces.status === 'ready' && !personal && (
        <button
          className="portal-console-button"
          disabled={!!pending}
          onClick={() => void changeState('start')}
        >
          {pending ? '启动中…' : '启动个人容器'}
        </button>
      )}
      {items.length === 0 && (
        <a className="portal-console-button" href="/console/os" onClick={followPortalLink}>
          进入七曜 OS <ArrowRight size={15} aria-hidden="true" />
        </a>
      )}
      {workspaces.status === 'ready' ? (
        <>
          <dl className="portal-console-os-metrics">
            <div>
              <dt>容器总数</dt>
              <dd>{numberFormat.format(items.length)}</dd>
            </div>
            <div>
              <dt>运行中</dt>
              <dd>{numberFormat.format(running)}</dd>
            </div>
            <div>
              <dt>异常</dt>
              <dd>{numberFormat.format(unhealthy)}</dd>
            </div>
          </dl>
          <ul className="portal-console-os-entries" aria-label="容器入口">
            {items.map((item) => {
              const tone = workspaceStateTone(item.observedState);
              const locked = !!pending || tone === 'pending';
              return (
                <li key={item.id}>
                  <div className={`portal-console-os-entry portal-console-os-entry--${tone}`}>
                    <div className="portal-console-os-entry-cover" aria-hidden="true">
                      <div className="portal-console-os-entry-orbit" />
                      <img
                        className="portal-console-os-entry-mark"
                        src={qiyaoMark}
                        alt=""
                        width="44"
                        height="44"
                      />
                      <span className={`portal-console-os-state portal-console-os-state--${tone}`}>
                        {workspaceStateLabel(item.observedState)}
                      </span>
                    </div>
                    <div className="portal-console-os-entry-foot">
                      <div>
                        <h3>{workspaceKindLabel(item.kind)}</h3>
                        <p>{item.lastError || workspaceStateLabel(item.observedState)}</p>
                      </div>
                      <div className="portal-console-actions">
                        {item.kind === 'personal' && (
                          <>
                            <button
                              className="portal-console-button"
                              disabled={locked || item.observedState === 'ready'}
                              onClick={() => void changeState('start', item.id)}
                            >
                              {pending === 'start' ? '启动中…' : '启动'}
                            </button>
                            <button
                              className="portal-console-button"
                              disabled={locked || item.observedState === 'stopped'}
                              onClick={() => void changeState('stop', item.id)}
                            >
                              {pending === 'stop' ? '停止中…' : '停止'}
                            </button>
                          </>
                        )}
                        <a
                          className="portal-console-os-entry-cta"
                          href="/console/os"
                          onClick={followPortalLink}
                        >
                          进入七曜 OS <ArrowRight size={15} aria-hidden="true" />
                        </a>
                      </div>
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        </>
      ) : (
        <ResourceNotice status={workspaces.status} topic="系统容器" onRetry={reload} />
      )}
    </section>
  );
}

function LedgerDetails({
  entry,
  showUpstream,
  id,
}: {
  entry: ApiBillingLedgerEntry;
  showUpstream: boolean;
  id: string;
}) {
  const usage = Object.entries(entry.usageUnits ?? {});
  const prices = entry.customerPrices ?? [];
  const upstreamCost =
    showUpstream && entry.upstreamCostKnown ? entry.upstreamCostMicros : undefined;
  return (
    <dl className="portal-ledger-detail" id={id}>
      <div>
        <dt>请求编号</dt>
        <dd>{entry.requestId}</dd>
      </div>
      {entry.pricingRevision !== undefined && (
        <div>
          <dt>价格版本</dt>
          <dd>{entry.pricingRevision}</dd>
        </div>
      )}
      {usage.map(([unit, amount]) => (
        <div key={unit}>
          <dt>{unitLabels[unit as ModelUnit] ?? unit}</dt>
          <dd>{numberFormat.format(amount)}</dd>
        </div>
      ))}
      {prices.map((price) => (
        <div key={price.unit}>
          <dt>客户单价</dt>
          <dd>
            {formatUnitPoints(price.pointsMicros / 1_000_000)} /{' '}
            {unitLabels[price.unit as ModelUnit] ?? price.unit}
          </dd>
        </div>
      ))}
      {upstreamCost !== undefined && (
        <div>
          <dt>上游成本</dt>
          <dd>
            {formatMoney(upstreamCost, entry.currency)}
            {entry.upstreamOriginalCostMicros !== undefined &&
              entry.upstreamCurrency &&
              `（原币 ${formatMoney(entry.upstreamOriginalCostMicros, entry.upstreamCurrency)}）`}
          </dd>
        </div>
      )}
      {showUpstream && entry.routeId && (
        <div>
          <dt>实际链路</dt>
          <dd>{entry.routeId}</dd>
        </div>
      )}
    </dl>
  );
}

function LedgerEmpty({ filtered = false }: { filtered?: boolean }) {
  return (
    <div className="portal-console-empty portal-ledger-empty" role="status">
      <ReceiptText size={21} aria-hidden="true" />
      <p>{filtered ? '本页没有符合条件的账单。' : '暂无账单记录。'}</p>
    </div>
  );
}

function Ledger({
  items,
  usePoints,
  showUpstream,
  onExport,
}: {
  items: ApiBillingLedgerEntry[];
  usePoints: boolean;
  showUpstream: boolean;
  onExport: (entries: ApiBillingLedgerEntry[]) => void;
}) {
  const [filter, setFilter] = useState('');
  const [day, setDay] = useState('');
  const [type, setType] = useState('');
  const [expandedId, setExpandedId] = useState<number | null>(null);
  const matching = filterLedgerEntries(items, { query: filter, day, type });
  if (items.length === 0) {
    return <LedgerEmpty />;
  }
  return (
    <>
      <div className="portal-ledger-filter-bar">
        <div className="portal-console-field-row portal-ledger-filters">
          <label className="portal-console-field">
            搜索本页模型、能力或请求编号
            <input
              type="search"
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
            />
          </label>
          <label className="portal-console-field">
            账单日期
            <input type="date" value={day} onChange={(event) => setDay(event.target.value)} />
          </label>
          <label className="portal-console-field">
            账单类型
            <select value={type} onChange={(event) => setType(event.target.value)}>
              <option value="">全部类型</option>
              {Object.entries(ledgerLabels).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
        </div>
        <button
          className="portal-console-button portal-ledger-export"
          type="button"
          disabled={matching.length === 0}
          onClick={() => onExport(matching)}
        >
          <Download size={15} aria-hidden="true" />
          导出本页筛选结果
        </button>
      </div>
      {matching.length === 0 ? (
        <LedgerEmpty filtered />
      ) : (
        <div
          className="portal-console-table-wrap"
          role="region"
          aria-label="最近账单表格"
          tabIndex={0}
        >
          <table className="portal-console-table" role="table">
            <colgroup>
              <col className="portal-ledger-col-time" />
              <col className="portal-ledger-col-type" />
              <col />
              <col className="portal-ledger-col-amount" />
              <col className="portal-ledger-col-balance" />
              <col className="portal-ledger-col-toggle" />
            </colgroup>
            <thead role="rowgroup">
              <tr role="row">
                <th scope="col" role="columnheader">
                  时间
                </th>
                <th scope="col" role="columnheader">
                  类型
                </th>
                <th scope="col" role="columnheader">
                  模型
                </th>
                <th scope="col" role="columnheader">
                  {usePoints ? '点数' : '金额'}
                </th>
                <th scope="col" role="columnheader">
                  变动后余额
                </th>
                <th scope="col" role="columnheader" className="portal-ledger-toggle-cell">
                  <span className="portal-ledger-sr">详情</span>
                </th>
              </tr>
            </thead>
            <tbody role="rowgroup">
              {matching.map((entry) => {
                const expanded = expandedId === entry.id;
                const detailId = `ledger-detail-${entry.id}`;
                return (
                  <Fragment key={entry.id}>
                    <tr role="row">
                      <td className="portal-ledger-time" role="cell">
                        <time dateTime={entry.createdAt}>
                          {dateFormat.format(new Date(entry.createdAt))}
                        </time>
                      </td>
                      <td className="portal-ledger-type" role="cell">
                        <span>{ledgerLabels[entry.entryType]}</span>
                      </td>
                      <td className="portal-ledger-model" role="cell">
                        <span className="portal-ledger-mobile-label" aria-hidden="true">
                          模型{' '}
                        </span>
                        <span className="portal-ledger-model-name" title={entry.requestId}>
                          {entry.model || '—'}
                        </span>
                        {entry.capability && (
                          <small>
                            {capabilityLabels[entry.capability as ModelCapability] ??
                              entry.capability}
                          </small>
                        )}
                      </td>
                      <td
                        className={`portal-console-number portal-ledger-amount${
                          entry.amountMicros > 0 ? ' is-credit' : ''
                        }`}
                        role="cell"
                      >
                        {entry.amountMicros > 0 ? '+' : ''}
                        {usePoints
                          ? formatQiyaoAmount(
                              entry.amountMicros,
                              entry.currency,
                              entry.amountPoints,
                            )
                          : formatMoney(entry.amountMicros, entry.currency)}
                      </td>
                      <td className="portal-console-number portal-ledger-balance" role="cell">
                        <span className="portal-ledger-mobile-label" aria-hidden="true">
                          变动后余额{' '}
                        </span>
                        {usePoints
                          ? formatQiyaoAmount(
                              entry.balanceAfterMicros,
                              entry.currency,
                              entry.balanceAfterPoints,
                            )
                          : formatMoney(entry.balanceAfterMicros, entry.currency)}
                      </td>
                      <td className="portal-ledger-toggle-cell" role="cell">
                        {entry.requestId ? (
                          <button
                            className="portal-ledger-toggle"
                            type="button"
                            aria-expanded={expanded}
                            aria-controls={expanded ? detailId : undefined}
                            aria-label={expanded ? '收起请求详情' : '展开请求详情'}
                            onClick={() => setExpandedId(expanded ? null : entry.id)}
                          >
                            <ChevronDown size={14} aria-hidden="true" />
                          </button>
                        ) : null}
                      </td>
                    </tr>
                    {expanded && entry.requestId && (
                      <tr className="portal-ledger-detail-row" role="row">
                        <td colSpan={6} role="cell">
                          <LedgerDetails entry={entry} showUpstream={showUpstream} id={detailId} />
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

function ConsoleCredits({
  token,
  orgId,
  canRead,
  canWrite,
  userId,
  showUpstream,
  pilot,
  reloadPilot,
}: BillingProps & {
  canWrite: boolean;
  userId: string;
  showUpstream: boolean;
  pilot: BillingResource<ApiPilotStatus>;
  reloadPilot: () => void;
}) {
  const [revision, setRevision] = useState(0);
  const [ledgerOffset, setLedgerOffset] = useState(0);
  const reload = () => setRevision((current) => current + 1);
  function retryBalance() {
    reload();
    reloadPilot();
  }

  const loadWallet = useCallback(() => api.billingWallet(token, orgId), [token, orgId]);
  const loadLedger = useCallback(
    () => api.billingLedger(token, orgId, 20, ledgerOffset),
    [token, orgId, ledgerOffset],
  );
  const loadSummary = useCallback(() => api.billingSummary(token, orgId, 30), [token, orgId]);
  const wallet = useBillingResource(canRead ? loadWallet : null, revision);
  const ledger = useBillingResource(canRead ? loadLedger : null, revision);
  const summary = useBillingResource(canRead ? loadSummary : null, revision);
  const enrollment =
    pilot.status === 'ready' &&
    (pilot.data.enforced || pilot.data.managed || pilot.data.status !== 'uninvited')
      ? pilot.data
      : null;
  const balance = enrollment?.wallet ?? (wallet.status === 'ready' ? wallet.data : null);
  const usePoints = balance?.availablePoints !== undefined;
  const balanceStatus =
    wallet.status === 'ready' || pilot.status === 'loading'
      ? 'loading'
      : !canRead && pilot.status === 'error'
        ? 'error'
        : wallet.status;

  function exportLedger(entries: ApiBillingLedgerEntry[]) {
    if (ledger.status !== 'ready') return;
    if (!isCurrentAccountSession(token, { id: userId, orgId })) return;
    downloadCsv('最近账单-本页筛选.csv', ledgerCsvRows(entries, usePoints));
  }

  return (
    <>
      <section
        className="portal-console-panel portal-console-metric-panel portal-console-credit-panel"
        aria-labelledby="credits-balance"
      >
        <h2 id="credits-balance">
          <Wallet size={17} aria-hidden="true" /> 个人额度
        </h2>
        {balance ? (
          <WalletBalance
            wallet={balance}
            showShare
            pilot={Boolean(enrollment)}
            usePoints={usePoints}
          />
        ) : (
          <ResourceNotice status={balanceStatus} topic="个人额度" onRetry={retryBalance} />
        )}
        {enrollment && (
          <div className="portal-console-current-pass">
            <div>
              <h3>当前通行证</h3>
              <p className="portal-console-muted">
                {enrollment.tier && <>{pilotTierLabels[enrollment.tier]} · </>}
                {pilotStatusLabels[enrollment.status]}
              </p>
            </div>
            <a
              className="portal-console-button"
              href={
                enrollment.canRequestCredit ? '/console/pilot#request-credit' : '/console/pilot'
              }
              onClick={followPortalLink}
            >
              {enrollment.canRequestCredit ? '申请加额' : '查看通行证'}
            </a>
          </div>
        )}
      </section>
      {canRead && summary.status === 'ready' && <CreditsOverview summary={summary.data} />}
      {canRead && summary.status !== 'ready' && (
        <section className="portal-console-panel" aria-labelledby="credits-usage">
          <h2 id="credits-usage">
            <Activity size={17} aria-hidden="true" /> 用量概览
          </h2>
          <ResourceNotice status={summary.status} topic="用量概览" onRetry={reload} />
        </section>
      )}
      {!enrollment && canWrite && pilot.status === 'ready' && (
        <ManualTopUp token={token} orgId={orgId} userId={userId} onUpdated={reload} />
      )}
      <section className="portal-console-panel portal-ledger" aria-labelledby="credits-ledger">
        <h2 id="credits-ledger">
          <ReceiptText size={17} aria-hidden="true" /> 最近账单
        </h2>
        {ledger.status === 'ready' ? (
          <>
            <Ledger
              items={ledger.data.items}
              usePoints={usePoints}
              showUpstream={showUpstream}
              onExport={exportLedger}
            />
            {(ledgerOffset > 0 || ledger.data.items.length === ledger.data.limit) && (
              <div
                className="portal-console-actions portal-ledger-pagination"
                aria-label="账单分页"
              >
                <button
                  className="portal-console-button"
                  type="button"
                  disabled={ledgerOffset === 0}
                  onClick={() => setLedgerOffset(Math.max(0, ledgerOffset - ledger.data.limit))}
                >
                  上一页
                </button>
                <button
                  className="portal-console-button"
                  type="button"
                  disabled={ledger.data.items.length < ledger.data.limit}
                  onClick={() => setLedgerOffset(ledgerOffset + ledger.data.limit)}
                >
                  下一页
                </button>
              </div>
            )}
          </>
        ) : (
          <ResourceNotice status={ledger.status} topic="账单" onRetry={reload} />
        )}
      </section>
    </>
  );
}

function hasBillingPermission(user: ApiUser, permission: 'billing.read' | 'billing.write') {
  if (user.permissions) {
    return user.permissions.includes(permission);
  }
  if (permission === 'billing.read') {
    // Older sessions can still let the server resolve the user's effective read permissions.
    return true;
  }
  return user.roles.some((role) => ['owner', 'admin', 'secadmin'].includes(role));
}

export default function PortalConsole({
  pathname,
  desktopAuthorization,
}: {
  pathname: string;
  desktopAuthorization: string | null;
}) {
  const token = useSessionStore((state) => state.token);
  const user = useSessionStore((state) => state.user);
  if (!token || !user) return null;

  return (
    <SignedInConsole
      key={`${user.orgId}/${user.id}`}
      pathname={pathname}
      desktopAuthorization={desktopAuthorization}
      token={token}
      user={user}
    />
  );
}

const consoleTabs = [
  { path: '/account', label: '个人资料', title: '个人信息', icon: UserRound, group: 'account' },
  {
    path: '/console/credits',
    label: '使用与额度',
    title: '使用与额度',
    icon: Wallet,
    group: 'account',
  },
  {
    path: '/console/usage',
    label: '使用统计',
    title: '使用统计',
    icon: ChartColumn,
    group: 'account',
  },
  {
    path: '/console/pilot',
    label: '内测通行证',
    title: '内测通行证',
    icon: BadgeCheck,
    group: 'account',
  },
  {
    path: '/console/settings',
    label: '设置',
    title: '偏好设置',
    icon: Settings2,
    group: 'account',
  },
  {
    path: '/console/os-system',
    label: '七曜OS系统',
    title: '七曜 OS 系统',
    icon: House,
    group: 'workspace',
  },
  {
    path: '/console/api-keys',
    label: 'API 密钥',
    title: 'API 密钥',
    icon: KeyRound,
    group: 'workspace',
  },
  {
    path: '/console/download',
    label: '下载桌面端',
    title: '下载七曜桌面端',
    icon: Download,
    group: 'workspace',
  },
  {
    path: '/console/models',
    label: '模型配置',
    title: '模型配置',
    icon: Settings2,
    group: 'management',
  },
  {
    path: '/console/pilot/manage',
    label: '内测运营',
    title: '内测运营',
    icon: ShieldCheck,
    group: 'management',
  },
] as const;

const consoleGroups = [
  { key: 'account', label: '账户' },
  { key: 'workspace', label: '工作区' },
  { key: 'management', label: '管理' },
] as const;

function loadPortalTheme(key: string): PortalTheme {
  try {
    return window.localStorage.getItem(key) === 'light' ? 'light' : 'dark';
  } catch {
    return 'dark';
  }
}

function SignedInConsole({
  pathname,
  desktopAuthorization,
  token,
  user,
}: {
  pathname: string;
  desktopAuthorization: string | null;
  token: string;
  user: ApiUser;
}) {
  const signOut = useSessionStore((state) => state.signOut);
  const themeKey = `deos.portal.theme.v1:${JSON.stringify([user.orgId, user.id])}`;
  const [theme, setTheme] = useState(() => loadPortalTheme(themeKey));
  const content = useRef<HTMLElement>(null);
  const [modelRevision, setModelRevision] = useState(0);
  const [operationsRevision, setOperationsRevision] = useState(0);
  const [pilotRevision, setPilotRevision] = useState(0);
  const loadPilot = useCallback(() => api.pilotStatus(token, user.orgId), [token, user.orgId]);
  const pilot = useBillingResource(loadPilot, `${pathname}:${pilotRevision}`);
  const reloadPilot = () => setPilotRevision((revision) => revision + 1);
  const loadModels = useCallback(() => api.modelAdapters(token), [token]);
  const loadOperations = useCallback(() => api.modelOperations(token), [token]);
  const models = useBillingResource(loadModels, modelRevision);
  const shouldLoadOperations =
    pathname === '/console/models' || models.status === 'error' || models.status === 'forbidden';
  const operations = useBillingResource(
    shouldLoadOperations ? loadOperations : null,
    operationsRevision,
  );
  const canManageModels = models.status === 'ready' || operations.status === 'ready';
  const canManagePilot = pilot.status === 'ready' && pilot.data.canOperate;
  const visibleTabs = consoleTabs.filter(({ path }) => {
    if (path === '/console/models') return canManageModels;
    if (path === '/console/pilot/manage') return canManagePilot;
    return true;
  });
  const canRead = hasBillingPermission(user, 'billing.read');
  const tab = consoleTabs.find(({ path }) => path === pathname);

  useEffect(() => {
    if (!tab) return;
    const previousTitle = document.title;
    document.title = `${tab.title}｜七曜`;
    return () => {
      document.title = previousTitle;
    };
  }, [tab]);

  if (!tab) {
    replacePortalLocation('/console/os-system');
    return null;
  }

  const isProfile = tab.path === '/account';
  const isDownloadPage = tab.path === '/console/download';
  const isModelsPage = tab.path === '/console/models';
  const operationsReady = operations.status === 'ready';
  const modelAdapters =
    isModelsPage && models.status !== 'forbidden' ? (
      <ModelAdaptersConsole
        token={token}
        resource={models}
        reload={() => setModelRevision((revision) => revision + 1)}
      />
    ) : null;
  const wideContent =
    tab.path === '/console/credits' ||
    tab.path === '/console/usage' ||
    tab.path === '/console/api-keys';
  const consoleClass = isProfile
    ? 'portal-console--profile'
    : wideContent
      ? 'portal-console--data'
      : '';

  function leaveAccount() {
    if (!confirmPortalLeave()) return;
    signOut();
    if (isProfile) replacePortalLocation('/');
  }

  function updateTheme(next: PortalTheme) {
    setTheme(next);
    try {
      window.localStorage.setItem(themeKey, next);
    } catch {
      // The current page can still change appearance when browser storage is unavailable.
    }
  }

  return (
    <div
      className={['portal-console', consoleClass].filter(Boolean).join(' ')}
      data-theme={theme}
      data-console-page={isModelsPage ? 'models' : isDownloadPage ? 'download' : undefined}
    >
      {theme === 'dark' && !isModelsPage ? (
        <div className="portal-console-starfield" aria-hidden="true">
          <PublicStarfield />
        </div>
      ) : null}
      <a className="portal-console-skip" href="#portal-console-main">
        跳到主要内容
      </a>
      <aside className="portal-console-sidebar">
        <header className="portal-console-brand-area">
          <a
            href="/"
            className="portal-console-brand"
            aria-label="七曜首页"
            onClick={followPortalLink}
          >
            <img src={qiyaoMark} alt="" width="23" height="23" /> 七曜
          </a>
          <span className="portal-console-context">用户中心</span>
        </header>
        <nav className="portal-console-nav" aria-label="控制台导航">
          {consoleGroups.map(({ key, label }) => {
            const links = visibleTabs.filter(({ group }) => group === key);
            if (links.length === 0) return null;
            const labelId = `portal-console-nav-${key}`;
            return (
              <div
                key={key}
                className="portal-console-nav-group"
                role="group"
                aria-labelledby={labelId}
              >
                <p id={labelId} className="portal-console-nav-label">
                  {label}
                </p>
                {links.map(({ path, label: linkLabel, icon: Icon }) => (
                  <a
                    key={path}
                    href={path}
                    aria-current={path === tab.path ? 'page' : undefined}
                    onClick={followPortalLink}
                  >
                    <Icon size={16} aria-hidden="true" /> {linkLabel}
                  </a>
                ))}
              </div>
            );
          })}
        </nav>
        <footer className="portal-console-account">
          <a
            href="/account"
            className="portal-console-identity"
            aria-label="打开个人资料"
            onClick={followPortalLink}
          >
            <span className="portal-console-account-icon" aria-hidden="true">
              <UserRound size={14} />
            </span>
            <span>{user.displayName?.trim() || '个人资料'}</span>
          </a>
          <button
            className="portal-console-logout"
            type="button"
            aria-label="退出登录"
            title="退出登录"
            onClick={leaveAccount}
          >
            <LogOut size={16} aria-hidden="true" />
          </button>
        </footer>
      </aside>
      <main ref={content} className="portal-console-main" id="portal-console-main" tabIndex={-1}>
        {!isDownloadPage && !(isModelsPage && operationsReady) && (
          <header className="portal-console-heading">
            <div className="portal-console-heading-copy">
              <h1>{tab.title}</h1>
              {tab.path === '/console/credits' && <p>查看个人可用额度和模型用量。</p>}
              {tab.path === '/console/usage' && <p>查看模型调用的花费、请求和 Token 分布。</p>}
              {tab.path === '/console/api-keys' && <p>管理个人工作区的 AI 访问密钥。</p>}
              {tab.path === '/console/pilot' && <p>兑换邀请码，查看通行证状态与测试额度。</p>}
            </div>
          </header>
        )}
        {isProfile && <ConsoleProfile user={user} />}
        {tab.path === '/console/download' && <ConsoleDownload />}
        {tab.path === '/console/credits' && (
          <ConsoleCredits
            token={token}
            orgId={user.orgId}
            userId={user.id}
            canRead={canRead}
            canWrite={hasBillingPermission(user, 'billing.write')}
            showUpstream={canManageModels}
            pilot={pilot}
            reloadPilot={reloadPilot}
          />
        )}
        {tab.path === '/console/usage' && (
          <ConsoleUsage token={token} orgId={user.orgId} canRead={canRead} />
        )}
        {tab.path === '/console/api-keys' && <ConsoleApiKeys token={token} orgId={user.orgId} />}
        {tab.path === '/console/pilot' && (
          <PilotConsole
            token={token}
            orgId={user.orgId}
            status={pilot}
            revision={pilotRevision}
            reload={reloadPilot}
          />
        )}
        {isModelsPage && (
          <>
            {(operations.status !== 'forbidden' || models.status !== 'ready') && (
              <ModelOperationsConsole
                token={token}
                resource={operations}
                reload={() => setOperationsRevision((revision) => revision + 1)}
                adapters={operationsReady ? modelAdapters : undefined}
              />
            )}
            {!operationsReady && modelAdapters}
          </>
        )}
        {tab.path === '/console/pilot/manage' &&
          (canManagePilot ? (
            <PilotOperations token={token} orgId={user.orgId} />
          ) : (
            <ResourceNotice
              status={pilot.status === 'ready' ? 'forbidden' : pilot.status}
              topic="内测运营"
              onRetry={reloadPilot}
            />
          ))}
        {tab.path === '/console/os-system' && <ConsoleOsSystem token={token} orgId={user.orgId} />}
        {tab.path === '/console/settings' && (
          <ConsoleSettings theme={theme} onThemeChange={updateTheme} />
        )}
      </main>
      {isProfile && desktopAuthorization !== null && (
        <DesktopAuthorizationDialog
          key={desktopAuthorization}
          query={desktopAuthorization}
          onDismiss={() => {
            replacePortalLocation('/account');
            content.current?.focus();
          }}
          onSessionExpired={() => signOut('登录已过期，请重新登录')}
        />
      )}
    </div>
  );
}
