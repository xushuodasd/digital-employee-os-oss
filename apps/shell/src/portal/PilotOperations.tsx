import { useCallback, useState, type FormEvent } from 'react';
import {
  api,
  type ApiPilotCreditRequest,
  type ApiPilotDecision,
  type ApiPilotTier,
} from '../api/client';
import {
  formatMoney,
  formatPoints,
  formatQiyaoAmount,
  microsPerPoint,
  parsePointsMicros,
  parseTopUpMicros,
} from './billing';
import { mutationError } from './consoleMutationError';
import { FormFeedback, ResourceNotice } from './ConsoleNotices';
import { pilotDate, pilotGrantDefaults, pilotInviteLabels, pilotTierLabels } from './pilot';
import { useBillingResource } from './useBillingResource';

type Scope = { token: string; orgId: string };

const uuidPattern = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;

function CreditReview({
  item,
  token,
  orgId,
  onDecided,
}: Scope & { item: ApiPilotCreditRequest; onDecided: (message: string) => void }) {
  const [decision, setDecision] = useState<ApiPilotDecision['decision']>('approve');
  const review = item.review;
  const usePoints = review?.wallet.availablePoints !== undefined;
  const requestedAmount = String(item.requestedMicros / (usePoints ? microsPerPoint : 1_000_000));
  const [amount, setAmount] = useState(requestedAmount);
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const format = usePoints ? formatQiyaoAmount : formatMoney;

  async function submitDecision(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;

    let body: ApiPilotDecision;
    if (decision === 'approve') {
      const approvedMicros =
        amount === requestedAmount
          ? item.requestedMicros
          : (usePoints ? parsePointsMicros : parseTopUpMicros)(amount);
      if (!approvedMicros || approvedMicros > item.requestedMicros) {
        setError('请填写大于零且在申请额度以内的批准金额。');
        return;
      }
      body = { decision: 'approve', amountMicros: approvedMicros };
    } else {
      const note = reason.trim();
      if (!note) {
        setError('请填写驳回原因。');
        return;
      }
      body = { decision: 'reject', reason: note };
    }

    setSaving(true);
    setError('');
    try {
      await api.decidePilotCredit(token, orgId, item.id, body);
      onDecided(body.decision === 'approve' ? '已批准，测试额度已记入组织钱包。' : '已驳回申请。');
    } catch (failure) {
      setError(
        mutationError(failure, token, '暂时无法处理此申请，请核对金额或刷新审核列表后重试。'),
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <li className="portal-console-form">
      <div className="portal-console-record-heading">
        <strong>申请 {format(item.requestedMicros, 'CNY')}</strong>
        <time dateTime={item.createdAt}>{pilotDate(item.createdAt)}</time>
      </div>
      <p>申请人 · {item.applicantId}</p>
      <p>用途 · {item.reason}</p>
      {review && (
        <dl className="portal-console-balances">
          <div>
            <dt>可用 · 冻结</dt>
            <dd>
              {format(
                review.wallet.availableMicros,
                review.wallet.currency,
                review.wallet.availablePoints,
              )}{' '}
              ·{' '}
              {format(
                review.wallet.reservedMicros,
                review.wallet.currency,
                review.wallet.reservedPoints,
              )}
            </dd>
          </div>
          <div>
            <dt>近 7 天用量</dt>
            <dd>{format(review.spentLast7DaysMicros, review.wallet.currency)}</dd>
          </div>
          <div>
            <dt>本轮已发额度</dt>
            <dd>{format(review.grantedMicros, review.wallet.currency)}</dd>
          </div>
          <div>
            <dt>内测到期</dt>
            <dd>
              <time dateTime={review.expiresAt}>{pilotDate(review.expiresAt)}</time>
            </dd>
          </div>
        </dl>
      )}
      <form className="portal-console-form" onSubmit={submitDecision}>
        <div className="portal-console-field-row">
          <label className="portal-console-field">
            审核决定
            <select
              value={decision}
              disabled={saving}
              onChange={(event) =>
                setDecision(event.target.value === 'reject' ? 'reject' : 'approve')
              }
            >
              <option value="approve">批准</option>
              <option value="reject">驳回</option>
            </select>
          </label>
          {decision === 'approve' ? (
            <label className="portal-console-field">
              {usePoints ? '批准额度（点）' : '批准额度（元）'}
              <input
                inputMode={usePoints ? 'numeric' : 'decimal'}
                required
                value={amount}
                disabled={saving}
                onChange={(event) => setAmount(event.target.value)}
              />
            </label>
          ) : (
            <label className="portal-console-field">
              驳回原因
              <input
                required
                maxLength={500}
                value={reason}
                disabled={saving}
                onChange={(event) => setReason(event.target.value)}
              />
            </label>
          )}
        </div>
        <button className="portal-console-button is-primary" type="submit" disabled={saving}>
          {saving ? '正在处理…' : decision === 'approve' ? '批准并发放' : '确认驳回'}
        </button>
        <FormFeedback error={error} />
      </form>
    </li>
  );
}

function OrganizationOperations({ token, orgId }: Scope) {
  const [revision, setRevision] = useState(0);
  const [userId, setUserId] = useState('');
  const [tier, setTier] = useState<ApiPilotTier>('trial');
  const [grant, setGrant] = useState(String(pilotGrantDefaults.trial));
  const [issued, setIssued] = useState<Awaited<ReturnType<typeof api.issuePilotInvite>> | null>(
    null,
  );
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState('');
  const listInvites = useCallback(() => api.pilotInvites(token, orgId), [token, orgId]);
  const listRequests = useCallback(() => api.pilotCreditRequests(token, orgId), [token, orgId]);
  const invites = useBillingResource(listInvites, revision);
  const requests = useBillingResource(listRequests, revision);
  const pending =
    requests.status === 'ready'
      ? requests.data.items.filter((item) => item.status === 'pending')
      : [];
  const reload = () => setRevision((previous) => previous + 1);

  async function issue(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    if (!uuidPattern.test(userId.trim())) {
      setError('请输入目标账号的用户 ID（UUID）。');
      return;
    }
    const grantPoints = Number(grant);
    if (
      !/^\d+$/.test(grant.trim()) ||
      !Number.isSafeInteger(grantPoints * microsPerPoint) ||
      grantPoints < 1
    ) {
      setError('请输入有效范围内的正整数点数。');
      return;
    }
    setBusy('issue');
    setError('');
    setNotice('');
    try {
      const invite = await api.issuePilotInvite(token, orgId, {
        userId: userId.trim(),
        tier,
        ...(grantPoints !== pilotGrantDefaults[tier] ? { grantPoints } : {}),
      });
      setIssued(invite);
      setUserId('');
      reload();
    } catch (failure) {
      setError(mutationError(failure, token, '签发失败，请核对账号所属组织和通行证档位。'));
    } finally {
      setBusy('');
    }
  }

  async function revoke(inviteId: string) {
    if (busy) return;
    setBusy(inviteId);
    setError('');
    setNotice('');
    try {
      await api.revokePilotInvite(token, orgId, inviteId);
      setNotice('邀请码已撤销。');
      setIssued((previous) => (previous?.id === inviteId ? null : previous));
      reload();
    } catch (failure) {
      setError(mutationError(failure, token, '暂时无法撤销，请刷新邀请码列表后重试。'));
    } finally {
      setBusy('');
    }
  }

  return (
    <>
      <section className="portal-console-panel" aria-labelledby="pilot-issue-heading">
        <h2 id="pilot-issue-heading">签发邀请码</h2>
        <form className="portal-console-form" onSubmit={issue}>
          <div className="portal-console-field-row">
            <label className="portal-console-field">
              目标用户 ID
              <input
                required
                value={userId}
                disabled={Boolean(busy)}
                onChange={(event) => setUserId(event.target.value)}
              />
            </label>
            <label className="portal-console-field">
              通行证
              <select
                value={tier}
                disabled={Boolean(busy)}
                onChange={(event) => {
                  const next = event.target.value as ApiPilotTier;
                  setTier(next);
                  setGrant(String(pilotGrantDefaults[next]));
                }}
              >
                {Object.entries(pilotTierLabels).map(([key, label]) => (
                  <option value={key} key={key}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <label className="portal-console-field">
              首笔点数
              <input
                required
                inputMode="numeric"
                value={grant}
                disabled={Boolean(busy)}
                onChange={(event) => setGrant(event.target.value)}
              />
            </label>
          </div>
          <p className="portal-console-muted">团队首位成员兑换时将点数发放至团队钱包。</p>
          <button
            className="portal-console-button is-primary"
            type="submit"
            disabled={Boolean(busy)}
          >
            {busy === 'issue' ? '正在签发…' : '签发邀请码'}
          </button>
        </form>
        <FormFeedback error={error} success={notice} />
        {issued && (
          <div className="portal-console-form">
            <label className="portal-console-field">
              本次签发的邀请码
              <input readOnly value={issued.code} onFocus={(event) => event.target.select()} />
            </label>
            <p className="portal-console-muted">
              请复制并发给受邀人。邀请码仅在签发时显示，有效至{' '}
              <time dateTime={issued.expiresAt}>{pilotDate(issued.expiresAt)}</time>。
            </p>
            <p>首笔点数 {formatPoints(issued.grantPoints ?? pilotGrantDefaults[issued.tier])}</p>
            <button className="portal-console-button" type="button" onClick={() => setIssued(null)}>
              收起邀请码
            </button>
          </div>
        )}
      </section>
      <section className="portal-console-panel" aria-labelledby="pilot-invites-heading">
        <h2 id="pilot-invites-heading">邀请码记录</h2>
        {invites.status !== 'ready' ? (
          <ResourceNotice status={invites.status} topic="邀请码记录" onRetry={reload} />
        ) : invites.data.items.length === 0 ? (
          <p className="portal-console-muted">这个组织还没有签发邀请码。</p>
        ) : (
          <ul className="portal-console-records">
            {invites.data.items.map((invite) => (
              <li key={invite.id}>
                <div className="portal-console-record-heading">
                  <strong>
                    {pilotTierLabels[invite.tier]} · {pilotInviteLabels[invite.status]}
                  </strong>
                  <time dateTime={invite.expiresAt}>{pilotDate(invite.expiresAt)}</time>
                </div>
                <p>受邀用户 · {invite.userId}</p>
                <p>
                  首笔点数 {formatPoints(invite.grantPoints ?? pilotGrantDefaults[invite.tier])}
                </p>
                {invite.issuedBy && <p>签发人 {invite.issuedBy}</p>}
                {invite.status === 'issued' && (
                  <button
                    className="portal-console-button"
                    type="button"
                    disabled={Boolean(busy)}
                    onClick={() => void revoke(invite.id)}
                  >
                    {busy === invite.id ? '正在撤销…' : '撤销邀请码'}
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
      <section className="portal-console-panel" aria-labelledby="pilot-review-heading">
        <div className="portal-console-record-heading">
          <h2 id="pilot-review-heading">加额待审</h2>
          <button className="portal-console-button" type="button" onClick={reload}>
            刷新待审
          </button>
        </div>
        {requests.status !== 'ready' ? (
          <ResourceNotice status={requests.status} topic="加额待审" onRetry={reload} />
        ) : pending.length === 0 ? (
          <p className="portal-console-muted">这个组织暂无待审申请。</p>
        ) : (
          <ul className="portal-console-records">
            {pending.map((item) => (
              <CreditReview
                token={token}
                orgId={orgId}
                item={item}
                key={item.id}
                onDecided={(message) => {
                  setNotice(message);
                  reload();
                }}
              />
            ))}
          </ul>
        )}
      </section>
    </>
  );
}

export function PilotOperations({ token, orgId }: Scope) {
  const [target, setTarget] = useState(orgId);
  const [selectedOrg, setSelectedOrg] = useState(orgId);
  const [error, setError] = useState('');

  function selectOrganization(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = target.trim().toLowerCase();
    if (!uuidPattern.test(value)) {
      setError('请输入目标组织的 ID（UUID）。');
      return;
    }
    setError('');
    setSelectedOrg(value);
  }

  return (
    <>
      <section className="portal-console-panel" aria-labelledby="ops-org-heading">
        <h2 id="ops-org-heading">目标组织</h2>
        <p className="portal-console-muted">当前处理的组织 · {selectedOrg}</p>
        <form className="portal-console-form" onSubmit={selectOrganization}>
          <label className="portal-console-field">
            组织 ID
            <input value={target} required onChange={(event) => setTarget(event.target.value)} />
          </label>
          <button className="portal-console-button" type="submit">
            打开组织
          </button>
        </form>
        <FormFeedback error={error} />
      </section>
      <OrganizationOperations key={selectedOrg} orgId={selectedOrg} token={token} />
    </>
  );
}
