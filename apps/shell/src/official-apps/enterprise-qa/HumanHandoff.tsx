import { Handshake, ShieldCheck } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { api, ApiError, type ApiCollaborationRoom } from '../../api/client';
import { useSessionStore } from '../../session/sessionStore';
import { newId } from '../../shell/id';
import { composeHandoff, handoffReasonText, type HandoffReason } from './escalation';

type Notice = { text: string; error?: boolean; scope: 'rooms' | 'send' | 'sent' };
type Identity = { token: string; orgId: string; userId: string };

function errorText(error: unknown, action: 'rooms' | 'send') {
  if (error instanceof ApiError) {
    if (error.status === 401) {
      return action === 'rooms'
        ? '登录已过期，请重新登录。'
        : '登录已过期，请重新登录。消息未发送。';
    }
    if (error.status === 403 || error.status === 404) {
      return action === 'rooms'
        ? '当前账号无权访问协作室。'
        : '当前账号无权访问所选协作室，消息未发送。内容已保留。';
    }
    if (error.status === 0) {
      return action === 'rooms'
        ? '无法连接协作室，请重试。'
        : '无法连接协作室，无法确认消息是否已发送，请先到协作室核对。内容已保留。';
    }
  }
  return action === 'rooms'
    ? '无法读取协作室，请重试。'
    : '无法确认消息是否已发送，请先到协作室核对后再重试。内容已保留。';
}

export default function HumanHandoff({
  question,
  reason,
}: {
  question: string;
  reason: HandoffReason;
}) {
  const token = useSessionStore((state) => state.token);
  const user = useSessionStore((state) => state.user);
  const identity: Identity | null =
    token && user ? { token, orgId: user.orgId, userId: user.id } : null;
  const [open, setOpen] = useState(false);
  const [rooms, setRooms] = useState<ApiCollaborationRoom[]>();
  const [roomId, setRoomId] = useState('');
  const [reviewed, setReviewed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice>();
  const [sentKey, setSentKey] = useState('');
  const loadRequest = useRef<AbortController | null>(null);
  const sendRequest = useRef<AbortController | null>(null);
  // Reuse the clientId for the same draft so retrying an unknown network
  // result cannot create a duplicate message.
  const idempotency = useRef<{ key: string; clientId: string } | null>(null);
  const identityScope = identity
    ? JSON.stringify([identity.token, identity.orgId, identity.userId])
    : null;
  // The scope the visible draft belongs to. Seeding it with the first render
  // keeps mount from discarding a handoff the user opened immediately; only a
  // real token/user/org switch invalidates the draft.
  const draftScope = useRef(identityScope);

  const body = composeHandoff(question, reason);
  const selected = rooms?.find((room) => room.id === roomId);
  const requestKey = identity
    ? JSON.stringify([identity.orgId, identity.userId, roomId, reason, question.trim()])
    : '';
  const sent = Boolean(requestKey && sentKey === requestKey);
  const orgId = user?.orgId;

  useLayoutEffect(() => {
    if (draftScope.current === identityScope) return;
    draftScope.current = identityScope;
    loadRequest.current?.abort();
    loadRequest.current = null;
    sendRequest.current?.abort();
    sendRequest.current = null;
    setOpen(false);
    setBusy(false);
    setRooms(undefined);
    setRoomId('');
    setReviewed(false);
    setNotice(undefined);
    setSentKey('');
    idempotency.current = null;
  }, [identityScope]);

  useEffect(() => {
    setReviewed(false);
    setNotice((current) => (current?.scope === 'rooms' ? current : undefined));
  }, [question, reason]);

  useEffect(() => {
    if (!open || !token || !orgId) return;
    const controller = new AbortController();
    loadRequest.current = controller;
    setRooms(undefined);
    setNotice(undefined);
    void api
      .listCollaborationRooms(token, orgId, controller.signal)
      .then(({ rooms }) => {
        if (!controller.signal.aborted) setRooms(rooms);
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) {
          setNotice({ text: errorText(error, 'rooms'), error: true, scope: 'rooms' });
        }
      })
      .finally(() => {
        if (loadRequest.current === controller) loadRequest.current = null;
      });
    return () => controller.abort();
  }, [open, token, orgId]);

  useEffect(
    () => () => {
      loadRequest.current?.abort();
      sendRequest.current?.abort();
    },
    [],
  );

  function toggle() {
    if (!identity) return;
    setOpen((value) => !value);
    setRooms(undefined);
    setRoomId('');
    setReviewed(false);
    setNotice(undefined);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (sendRequest.current || !identity || !selected || !reviewed || !body.trim() || sent) return;
    const key = requestKey;
    const previous = idempotency.current;
    const pending = previous?.key === key ? previous : { key, clientId: newId() };
    idempotency.current = pending;
    const controller = new AbortController();
    sendRequest.current = controller;
    setBusy(true);
    setNotice(undefined);
    try {
      await api.postCollaborationMessage(
        identity.token,
        identity.orgId,
        selected.id,
        { body, clientId: pending.clientId },
        controller.signal,
      );
      if (controller.signal.aborted) return;
      idempotency.current = null;
      setSentKey(key);
      setNotice({
        text: `已转人工：消息已发送到「${selected.name}」，可在该协作室跟进。`,
        scope: 'sent',
      });
    } catch (error) {
      if (!controller.signal.aborted) {
        setNotice({ text: errorText(error, 'send'), error: true, scope: 'send' });
      }
    } finally {
      if (!controller.signal.aborted) {
        sendRequest.current = null;
        setBusy(false);
      }
    }
  }

  if (!identity) return null;

  return (
    <section className="eq-handoff" aria-label="转人工">
      <button
        type="button"
        className="eq-handoff-open"
        aria-expanded={open}
        disabled={busy}
        onClick={toggle}
      >
        <Handshake size={16} aria-hidden="true" /> 转人工
      </button>
      {open && (
        <form className="eq-handoff-form" onSubmit={(event) => void submit(event)}>
          <header>
            <h3>转人工协助</h3>
            <p>原因：{handoffReasonText[reason]}</p>
          </header>
          <p className="eq-handoff-scope">
            <ShieldCheck size={15} aria-hidden="true" />
            权限：仅使用所选协作室的消息发送权限。发送内容仅包含问题和转办原因。请先核对预览。
          </p>
          {!rooms && !notice && <p role="status">正在读取可用协作室…</p>}
          {rooms?.length === 0 && (
            <p role="status">暂无可用的协作室。请先在「人机协作室」创建或加入房间。</p>
          )}
          {!!rooms?.length && (
            <>
              <label>
                目标协作室
                <select
                  value={roomId}
                  disabled={busy}
                  onChange={(event) => {
                    setRoomId(event.target.value);
                    setReviewed(false);
                    setNotice(undefined);
                  }}
                >
                  <option value="">请选择房间</option>
                  {rooms.map((room) => (
                    <option key={room.id} value={room.id}>
                      {room.name}
                    </option>
                  ))}
                </select>
              </label>
              <section className="eq-handoff-preview" aria-label="转人工消息预览">
                <strong>发送内容预览</strong>
                <pre>{body}</pre>
                <small>
                  目标：{selected?.name ?? '请选择协作室'}。问题中如有个人或机密信息，请先修改。
                </small>
              </section>
              <label className="eq-handoff-review">
                <input
                  type="checkbox"
                  checked={reviewed}
                  disabled={busy || sent || !selected}
                  onChange={(event) => {
                    setReviewed(event.currentTarget.checked);
                    setNotice(undefined);
                  }}
                />
                <span>我已核对，消息仅含问题与转人工原因，不含制度原文或文件正文。</span>
              </label>
              <button
                type="submit"
                className="eq-primary"
                disabled={busy || sent || !selected || !reviewed}
              >
                {sent ? '已转人工' : busy ? '正在发送…' : '确认发送'}
              </button>
            </>
          )}
          {notice && (
            <p
              className="eq-handoff-notice"
              role={notice.error ? 'alert' : 'status'}
              data-error={notice.error || undefined}
            >
              {notice.text}
            </p>
          )}
        </form>
      )}
    </section>
  );
}
