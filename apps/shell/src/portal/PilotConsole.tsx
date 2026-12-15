import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { BadgeCheck, Clock, RefreshCw, Ticket } from 'lucide-react';
import { api, ApiError, type ApiPilotCreditRequest, type ApiPilotStatus } from '../api/client';
import { newId } from '../shell/id';
import { formatMoney, formatQiyaoAmount, parsePointsMicros, parseTopUpMicros } from './billing';
import { mutationError } from './consoleMutationError';
import { FormFeedback, ResourceNotice } from './ConsoleNotices';
import { pilotDate, pilotRequestLabels, pilotStatusLabels, pilotTierLabels } from './pilot';
import { useBillingResource, type BillingResource } from './useBillingResource';

type Scope = { token: string; orgId: string };

function RedeemInvite({ token, orgId, onRedeemed }: Scope & { onRedeemed: () => void }) {
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  async function redeem(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || !code.trim()) return;
    setSaving(true);
    setError('');
    try {
      await api.redeemPilotInvite(token, orgId, code.trim());
      setCode('');
      onRedeemed();
    } catch (failure) {
      const badInvite =
        failure instanceof ApiError && [400, 404, 409, 410].includes(failure.status);
      setError(
        mutationError(
          failure,
          token,
          badInvite
            ? '邀请码无法兑换，请核对当前账号和邀请码，或联系邀请方。'
            : '暂时无法确认兑换结果。请用同一个邀请码重试。',
        ),
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="portal-console-panel portal-pilot-redeem" aria-labelledby="redeem-pilot">
      <div className="portal-pilot-redeem-head">
        <span className="portal-pilot-redeem-icon" aria-hidden="true">
          <Ticket size={20} strokeWidth={1.7} />
        </span>
        <div className="portal-pilot-redeem-copy">
          <h2 id="redeem-pilot">兑换邀请码</h2>
          <p className="portal-console-muted">输入邀请内测时收到的邀请码，即可开通通行证。</p>
        </div>
      </div>
      <form className="portal-console-form portal-pilot-redeem-form" onSubmit={redeem}>
        <label className="portal-console-field">
          邀请码
          <input
            autoComplete="off"
            spellCheck={false}
            maxLength={160}
            required
            placeholder="粘贴或输入邀请码"
            value={code}
            disabled={saving}
            onChange={(event) => setCode(event.target.value)}
          />
        </label>
        <button className="portal-console-button is-primary" type="submit" disabled={saving}>
          {saving ? '正在兑换…' : '开通内测'}
        </button>
      </form>
      <FormFeedback error={error} />
    </section>
  );
}

function CreditApplication({
  token,
  orgId,
  limit,
  usePoints,
  onRequested,
}: Scope & { limit: number; usePoints: boolean; onRequested: () => void }) {
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const intent = useRef<{ amountMicros: number; reason: string; key: string } | null>(null);

  async function apply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    const amountMicros = (usePoints ? parsePointsMicros : parseTopUpMicros)(amount);
    const purpose = reason.trim();
    if (!amountMicros || amountMicros > limit || !purpose) {
      setError(
        usePoints
          ? '请输入上限以内的整数点数，并填写用途。'
          : '请输入上限以内的金额，最多两位小数，并填写用途。',
      );
      return;
    }
    if (intent.current?.amountMicros !== amountMicros || intent.current.reason !== purpose) {
      intent.current = { amountMicros, reason: purpose, key: newId() };
    }
    setSaving(true);
    setError('');
    try {
      await api.requestPilotCredit(
        token,
        orgId,
        { amountMicros, reason: purpose },
        intent.current.key,
      );
      intent.current = null;
      setAmount('');
      setReason('');
      onRequested();
    } catch (failure) {
      const code = failure instanceof ApiError ? failure.code : '';
      setError(
        mutationError(
          failure,
          token,
          code === 'PILOT_CREDIT_NOT_NEEDED'
            ? '当前额度仍可使用。任务因余额不足而受阻时可申请加额。'
            : failure instanceof ApiError && failure.status === 409
              ? '暂时无法提交，请刷新页面核对待审申请和剩余额度。'
              : '申请提交失败，请重试。',
        ),
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <form className="portal-console-form" onSubmit={apply}>
      <p className="portal-console-muted">
        单次最多可申请 {(usePoints ? formatQiyaoAmount : formatMoney)(limit, 'CNY')}。
      </p>
      <label className="portal-console-field">
        {usePoints ? '申请额度（点）' : '申请额度（元）'}
        <input
          inputMode={usePoints ? 'numeric' : 'decimal'}
          required
          value={amount}
          disabled={saving}
          onChange={(event) => setAmount(event.target.value)}
        />
      </label>
      <label className="portal-console-field">
        用途
        <textarea
          required
          rows={3}
          maxLength={500}
          value={reason}
          disabled={saving}
          onChange={(event) => setReason(event.target.value)}
        />
      </label>
      <button className="portal-console-button is-primary" type="submit" disabled={saving}>
        {saving ? '正在提交…' : '提交申请'}
      </button>
      <FormFeedback error={error} />
    </form>
  );
}

function CreditHistory({
  items,
  usePoints,
}: {
  items: ApiPilotCreditRequest[];
  usePoints: boolean;
}) {
  const format = usePoints ? formatQiyaoAmount : formatMoney;
  return (
    <section className="portal-console-panel" aria-labelledby="credit-history">
      <h2 id="credit-history">加额记录</h2>
      {items.length === 0 ? (
        <p className="portal-console-muted">还没有加额申请。</p>
      ) : (
        <ul className="portal-console-records">
          {items.map((item) => (
            <li key={item.id}>
              <div className="portal-console-record-heading">
                <strong>{pilotRequestLabels[item.status]}</strong>
                <time dateTime={item.createdAt}>{pilotDate(item.createdAt)}</time>
              </div>
              <p>
                申请 {format(item.requestedMicros, 'CNY')} · {item.reason}
              </p>
              {item.approvedMicros !== undefined && item.approvedMicros > 0 && (
                <p>到账 {format(item.approvedMicros, 'CNY')}</p>
              )}
              {item.decisionReason && <p>审核意见 · {item.decisionReason}</p>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

const pilotHints: Record<ApiPilotStatus['status'], string> = {
  uninvited: '输入内测邀请码即可开通通行证。',
  invited: '已收到邀请，兑换邀请码即可开通通行证。',
  active: '通行证已生效，可查看测试额度与席位。',
  expired: '内测已到期，新的云任务将暂停。',
};

function Enrollment({
  enrollment,
  onRefresh,
}: {
  enrollment: ApiPilotStatus;
  onRefresh: () => void;
}) {
  const usePoints = enrollment.wallet?.availablePoints !== undefined;
  const format = usePoints ? formatQiyaoAmount : formatMoney;
  const hasDetails = Boolean(
    enrollment.tier || enrollment.expiresAt || enrollment.seatLimit || enrollment.wallet,
  );
  return (
    <section
      className="portal-console-panel portal-pilot-pass"
      data-status={enrollment.status}
      aria-labelledby="pilot-status"
    >
      <div className="portal-pilot-pass-head">
        <span className="portal-pilot-pass-emblem" aria-hidden="true">
          <BadgeCheck size={26} strokeWidth={1.6} />
        </span>
        <div className="portal-pilot-pass-title">
          <p className="portal-pilot-pass-kicker">Pilot Access</p>
          <h2 id="pilot-status">内测资格</h2>
        </div>
        <span className="portal-pilot-pass-badge">{pilotStatusLabels[enrollment.status]}</span>
      </div>
      <p className="portal-pilot-pass-hint">{pilotHints[enrollment.status]}</p>
      {hasDetails && (
        <dl className="portal-pilot-pass-metrics">
          {enrollment.tier && (
            <div>
              <dt>通行证</dt>
              <dd>{pilotTierLabels[enrollment.tier]}</dd>
            </div>
          )}
          {enrollment.expiresAt && (
            <div>
              <dt>到期时间</dt>
              <dd>
                <time dateTime={enrollment.expiresAt}>{pilotDate(enrollment.expiresAt)}</time>
              </dd>
            </div>
          )}
          {enrollment.seatLimit && (
            <div>
              <dt>席位上限</dt>
              <dd>{enrollment.seatLimit} 人</dd>
            </div>
          )}
          {enrollment.wallet && (
            <>
              <div>
                <dt>{usePoints ? '可用点数' : '可用测试额度'}</dt>
                <dd>
                  {format(
                    enrollment.wallet.availableMicros,
                    enrollment.wallet.currency,
                    enrollment.wallet.availablePoints,
                  )}
                </dd>
              </div>
              <div>
                <dt>{usePoints ? '冻结点数' : '任务冻结额度'}</dt>
                <dd>
                  {format(
                    enrollment.wallet.reservedMicros,
                    enrollment.wallet.currency,
                    enrollment.wallet.reservedPoints,
                  )}
                </dd>
              </div>
            </>
          )}
        </dl>
      )}
      <div className="portal-pilot-pass-foot">
        <span className="portal-pilot-pass-note">
          <Clock size={14} aria-hidden="true" />
          状态由服务端确认
        </span>
        <button className="portal-console-button" type="button" onClick={onRefresh}>
          <RefreshCw size={14} aria-hidden="true" />
          刷新状态
        </button>
      </div>
    </section>
  );
}

export function PilotConsole({
  token,
  orgId,
  status,
  revision,
  reload,
}: Scope & {
  status: BillingResource<ApiPilotStatus>;
  revision: number;
  reload: () => void;
}) {
  const [notice, setNotice] = useState('');
  const enrollment = status.status === 'ready' ? status.data : undefined;
  const loadRequests = useCallback(() => api.pilotCreditRequests(token, orgId), [token, orgId]);
  const requests = useBillingResource(
    enrollment?.canViewCreditRequests ? loadRequests : null,
    revision,
  );
  const refreshed = (message: string) => {
    setNotice(message);
    reload();
  };

  useEffect(() => {
    if (enrollment && window.location.hash === '#request-credit') {
      document.getElementById('request-credit')?.scrollIntoView?.();
    }
  }, [enrollment]);

  if (!enrollment) {
    return (
      <div className="portal-pilot">
        <section className="portal-console-panel">
          <FormFeedback error="" success={notice} />
          <ResourceNotice
            topic="内测资格"
            status={status.status === 'ready' ? 'error' : status.status}
            onRetry={reload}
          />
        </section>
      </div>
    );
  }

  const pending =
    requests.status === 'ready' && requests.data.items.some((item) => item.status === 'pending');
  const limit = Math.min(enrollment.requestLimitMicros ?? 0, enrollment.remainingCreditMicros ?? 0);
  const usePoints =
    enrollment.wallet?.availablePoints !== undefined || enrollment.requestLimitPoints !== undefined;

  return (
    <div className="portal-pilot">
      <FormFeedback error="" success={notice} />
      <div className="portal-pilot-layout">
        <Enrollment enrollment={enrollment} onRefresh={reload} />
        {(enrollment.status === 'uninvited' || enrollment.status === 'invited') && (
          <RedeemInvite
            token={token}
            orgId={orgId}
            onRedeemed={() => refreshed('内测通行证已开通。')}
          />
        )}
        {enrollment.status === 'active' && (
          <section className="portal-console-panel" aria-labelledby="request-credit">
            <h2 id="request-credit">申请加额</h2>
            {pending ? (
              <p className="portal-console-muted">组织有一笔加额申请正在审核。</p>
            ) : enrollment.canRequestCredit && limit > 0 ? (
              <CreditApplication
                token={token}
                orgId={orgId}
                limit={limit}
                usePoints={usePoints}
                onRequested={() => refreshed('加额申请已提交。')}
              />
            ) : enrollment.canViewCreditRequests ? (
              <p className="portal-console-muted">
                {limit > 0
                  ? '当前额度仍可使用。任务因余额不足而受阻时可申请加额。'
                  : '本轮可申请额度已用完。'}
              </p>
            ) : enrollment.tier === 'team' ? (
              <p className="portal-console-muted">请联系团队管理员提交加额申请。</p>
            ) : null}
          </section>
        )}
        {enrollment.canViewCreditRequests &&
          (requests.status === 'ready' ? (
            <CreditHistory items={requests.data.items} usePoints={usePoints} />
          ) : (
            <section className="portal-console-panel">
              <ResourceNotice topic="加额记录" status={requests.status} onRetry={reload} />
            </section>
          ))}
      </div>
    </div>
  );
}
