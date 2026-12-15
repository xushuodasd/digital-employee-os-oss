import { useRef, useState, type FormEvent } from 'react';
import { api, ApiError } from '../api/client';
import { useSessionStore } from '../session/sessionStore';
import { newId } from '../shell/id';
import { formatMoney, parseTopUpMicros } from './billing';

type TopUpIntent = { amountMicros: number; key: string };

function readPending(key: string): TopUpIntent | null {
  try {
    const pending = JSON.parse(sessionStorage.getItem(key) ?? 'null') as TopUpIntent | null;
    if (
      pending &&
      typeof pending.key === 'string' &&
      pending.key &&
      typeof pending.amountMicros === 'number' &&
      parseTopUpMicros(String(pending.amountMicros / 1_000_000)) === pending.amountMicros
    ) {
      return pending;
    }
  } catch {
    // The current tab can still submit and retry when session storage is unavailable.
  }
  return null;
}

function writePending(key: string, intent: TopUpIntent) {
  try {
    sessionStorage.setItem(key, JSON.stringify(intent));
  } catch {
    // Keep the pending intent in React state for the current visit.
  }
}

function clearPending(key: string, completed: TopUpIntent) {
  const stored = readPending(key);
  if (stored?.key !== completed.key || stored.amountMicros !== completed.amountMicros) return;

  try {
    sessionStorage.removeItem(key);
  } catch {
    // The server still recognizes a retry of the completed intent.
  }
}

type Props = { token: string; orgId: string; userId: string; onUpdated: () => void };

export function ManualTopUp({ token, orgId, userId, onUpdated }: Props) {
  const storageKey = `deos.billing.pending-top-up:${orgId}:${userId}`;
  const [pending, setPending] = useState(() => readPending(storageKey));
  const [amount, setAmount] = useState('');
  const [confirmation, setConfirmation] = useState<number | null>(null);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [forbidden, setForbidden] = useState(false);
  const [saving, setSaving] = useState(false);
  const requestInFlight = useRef(false);
  const amountToConfirm = pending?.amountMicros ?? confirmation;

  function reviewAmount(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const micros = parseTopUpMicros(amount);
    setSuccess('');
    if (micros === null) {
      setError('请输入 0.01 至 1,000,000 元之间的金额，最多保留两位小数。');
      return;
    }
    setError('');
    setConfirmation(micros);
  }

  async function confirm() {
    if (requestInFlight.current || amountToConfirm === null) return;
    const intent = pending ?? { amountMicros: amountToConfirm, key: newId() };
    requestInFlight.current = true;
    writePending(storageKey, intent);
    setPending(intent);
    setConfirmation(null);
    setSaving(true);
    setError('');
    try {
      await api.topUpBillingWallet(token, orgId, intent.amountMicros, intent.key);
      clearPending(storageKey, intent);
      setPending(null);
      setAmount('');
      setSuccess(`已加款 ${formatMoney(intent.amountMicros, 'CNY')}。`);
      onUpdated();
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        if (useSessionStore.getState().token === token) {
          useSessionStore.getState().signOut('登录已过期，请重新登录');
        }
      } else if (error instanceof ApiError && [400, 403, 404, 409].includes(error.status)) {
        clearPending(storageKey, intent);
        setPending(null);
        setForbidden(error.status === 403);
        setError(
          error.status === 403 ? '当前账号没有人工加款权限。' : '未能加款，请核对金额后重试。',
        );
      } else {
        setError('暂时无法确认加款结果。请重试同一笔操作。');
      }
    } finally {
      requestInFlight.current = false;
      setSaving(false);
    }
  }

  return (
    <section className="portal-console-panel" aria-labelledby="manual-top-up">
      <h2 id="manual-top-up">人工加款</h2>
      <p className="portal-console-muted">为当前组织增加余额。请先确认线下收款已完成。</p>
      {error ? (
        <p className="portal-console-error" role="alert">
          {error}
        </p>
      ) : null}
      {success ? (
        <p className="portal-console-success" role="status">
          {success}
        </p>
      ) : null}
      {amountToConfirm !== null ? (
        <div className="portal-top-up-confirm">
          <p>
            {pending ? '待确认结果的加款' : '确认加款金额'}{' '}
            <strong>{formatMoney(amountToConfirm, 'CNY')}</strong>
          </p>
          <div className="portal-console-actions">
            <button
              className="portal-console-button is-primary"
              type="button"
              disabled={saving}
              onClick={() => void confirm()}
            >
              {saving ? '正在入账…' : pending ? '重试这笔加款' : '确认加款'}
            </button>
            {!pending ? (
              <button
                className="portal-console-button"
                type="button"
                onClick={() => setConfirmation(null)}
              >
                返回修改
              </button>
            ) : null}
          </div>
        </div>
      ) : !forbidden ? (
        <form className="portal-top-up-form" onSubmit={reviewAmount}>
          <label htmlFor="top-up-amount">加款金额（元）</label>
          <div className="portal-console-actions">
            <input
              id="top-up-amount"
              inputMode="decimal"
              value={amount}
              onChange={(event) => setAmount(event.target.value)}
              placeholder="0.00"
              required
            />
            <button className="portal-console-button is-primary" type="submit">
              核对金额
            </button>
          </div>
        </form>
      ) : null}
    </section>
  );
}
