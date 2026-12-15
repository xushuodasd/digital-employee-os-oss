import {
  ArrowDownToLine,
  FileText,
  MessagesSquare,
  Plus,
  RefreshCw,
  Send,
  UserRoundPlus,
} from 'lucide-react';
import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import {
  api,
  ApiError,
  type ApiCollaborationArtifact,
  type ApiCollaborationMember,
  type ApiCollaborationMessage,
  type ApiCollaborationRoom,
  type ApiMember,
} from '../../api/client';
import { useSessionStore } from '../../session/sessionStore';
import { loadPreview, saveBlobDownload } from '../../shell/documentPreview';
import { newId } from '../../shell/id';
import XunxingMarkdown from '../../shell/XunxingMarkdown';
import { createRoomArtifactSharer, type RoomArtifactSharer } from './shareArtifact';
import WorkspaceFilePicker from './WorkspaceFilePicker';
import './collaboration.css';

type Identity = { token: string; orgId: string; userId: string };
type RoomSnapshot = {
  members: ApiCollaborationMember[];
  messages: ApiCollaborationMessage[];
  nextBefore: string;
  artifacts: ApiCollaborationArtifact[];
};

const dateFormatter = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'short' });
const roomUnavailable = '你已无法访问该房间。';
const skillNames: Record<string, string> = {
  'daily-brief': '政策简报',
  'csv-summary': '表格摘要',
};

function errorText(error: unknown, fallback: string) {
  if (error instanceof ApiError) {
    if (error.status === 401) return '登录已过期，请重新登录。';
    if (error.status === 0) return '无法连接控制面，请检查网络后重试。';
    if (error.status === 507) return '房间存储空间不足。';
    if (error.status === 413) return '共享文件不能超过 32 MiB。';
  }
  return fallback;
}

export default function Collaboration() {
  const status = useSessionStore((state) => state.status);
  const token = useSessionStore((state) => state.token);
  const user = useSessionStore((state) => state.user);
  return (
    <main className="collaboration">
      <header className="collaboration-banner">
        <MessagesSquare aria-hidden="true" size={22} strokeWidth={1.5} />
        <h1>人机协作室</h1>
      </header>
      {status === 'signedIn' && token && user ? (
        <Rooms
          key={JSON.stringify([user.orgId, user.id, token])}
          token={token}
          orgId={user.orgId}
          userId={user.id}
        />
      ) : (
        <p className="collaboration-notice" role="status">
          {status === 'checking' ? '正在核对登录状态…' : '登录后即可打开协作室。'}
        </p>
      )}
    </main>
  );
}

function Rooms({ token, orgId, userId }: Identity) {
  const [shareArtifact] = useState(() => createRoomArtifactSharer(token, orgId));
  const [rooms, setRooms] = useState<ApiCollaborationRoom[]>();
  const [selectedId, setSelectedId] = useState('');
  const [name, setName] = useState('');
  const [notice, setNotice] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [creating, setCreating] = useState(false);
  const createRequest = useRef<AbortController | null>(null);
  const selected = rooms?.find((room) => room.id === selectedId) ?? rooms?.[0];

  useEffect(() => {
    const controller = new AbortController();
    void api
      .listCollaborationRooms(token, orgId, controller.signal)
      .then(({ rooms }) => {
        if (!controller.signal.aborted) setRooms(rooms);
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setNotice(errorText(error, '无法读取房间列表，请重试。'));
      });
    return () => controller.abort();
  }, [token, orgId, attempt]);

  useEffect(() => () => createRequest.current?.abort(), []);

  const removeUnavailable = useCallback((roomId: string) => {
    setRooms((current) => current?.filter((room) => room.id !== roomId));
    setNotice(roomUnavailable);
    setAttempt((value) => value + 1);
  }, []);

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const nextName = name.trim();
    if (!nextName || !rooms || createRequest.current) return;
    const controller = new AbortController();
    createRequest.current = controller;
    setCreating(true);
    setNotice('');
    try {
      const { room } = await api.createCollaborationRoom(token, orgId, nextName, controller.signal);
      if (controller.signal.aborted) return;
      setRooms((current) => [
        room,
        ...(current ?? []).filter((existing) => existing.id !== room.id),
      ]);
      setSelectedId(room.id);
      setName('');
    } catch (error) {
      if (!controller.signal.aborted) setNotice(errorText(error, '无法创建房间，请重试。'));
    } finally {
      if (!controller.signal.aborted) {
        createRequest.current = null;
        setCreating(false);
      }
    }
  }

  return (
    <div className="collaboration-layout">
      <aside className="collaboration-sidebar">
        <div className="collaboration-section-bar">
          <h2>我的房间</h2>
          <button
            type="button"
            className="collaboration-icon"
            aria-label="刷新房间列表"
            title="刷新房间列表"
            disabled={creating}
            onClick={() => {
              setNotice('');
              setRooms(undefined);
              setAttempt((value) => value + 1);
            }}
          >
            <RefreshCw size={15} aria-hidden="true" />
          </button>
        </div>
        {notice && (
          <p className="collaboration-notice" role="alert">
            {notice}
          </p>
        )}
        {!rooms && !notice && (
          <p className="collaboration-empty" role="status">
            正在读取房间…
          </p>
        )}
        <nav aria-label="我的房间">
          <ul className="collaboration-room-list">
            {rooms?.map((room) => (
              <li key={room.id}>
                <button
                  type="button"
                  aria-current={selected?.id === room.id ? 'true' : undefined}
                  onClick={() => {
                    setNotice('');
                    setSelectedId(room.id);
                  }}
                >
                  <MessagesSquare size={16} aria-hidden="true" />
                  <span>{room.name}</span>
                </button>
              </li>
            ))}
          </ul>
        </nav>
        <form
          className="collaboration-form collaboration-create"
          onSubmit={(event) => void create(event)}
        >
          <label>
            房间名称
            <input
              value={name}
              maxLength={100}
              required
              onChange={(event) => setName(event.target.value)}
            />
          </label>
          <button
            type="submit"
            className="collaboration-primary"
            disabled={!rooms || creating || !name.trim()}
          >
            <Plus size={15} aria-hidden="true" /> {creating ? '正在创建…' : '创建房间'}
          </button>
        </form>
      </aside>
      {selected ? (
        <Room
          key={selected.id}
          room={selected}
          {...{ token, orgId, userId }}
          removeUnavailable={removeUnavailable}
          shareArtifact={shareArtifact}
        />
      ) : (
        rooms && (
          <section className="collaboration-no-room">
            <MessagesSquare size={32} aria-hidden="true" strokeWidth={1.3} />
            <h2>暂无协作室</h2>
            <p>创建一个房间，或请同组织的房主邀请你加入。</p>
          </section>
        )
      )}
    </div>
  );
}

function Room({
  room,
  token,
  orgId,
  userId,
  removeUnavailable,
  shareArtifact,
}: Identity & {
  room: ApiCollaborationRoom;
  removeUnavailable: (roomId: string) => void;
  shareArtifact: RoomArtifactSharer;
}) {
  const roomId = room.id;
  const canManage = room.ownerId === userId;
  const threadHeading = useId();
  const [snapshot, setSnapshot] = useState<RoomSnapshot>();
  const [attempt, setAttempt] = useState(0);
  const [notice, setNotice] = useState('');
  const [refreshing, setRefreshing] = useState(true);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [invite, setInvite] = useState(false);
  const [pickedMember, setPickedMember] = useState('');
  const [directory, setDirectory] = useState<ApiMember[]>();
  const [directoryError, setDirectoryError] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [preview, setPreview] = useState<{ artifact: ApiCollaborationArtifact; text: string }>();
  const command = useRef<AbortController | null>(null);
  const sendKey = useRef<{ body: string; clientId: string } | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    const signal = controller.signal;
    void Promise.all([
      api.listCollaborationMembers(token, orgId, roomId, signal),
      api.listCollaborationMessages(token, orgId, roomId, undefined, signal),
      api.listCollaborationArtifacts(token, orgId, roomId, signal),
    ])
      .then(([roster, thread, attachments]) => {
        if (signal.aborted) return;
        setSnapshot({ ...roster, ...thread, ...attachments });
        setRefreshing(false);
      })
      .catch((error: unknown) => {
        if (signal.aborted) return;
        if (
          error instanceof ApiError &&
          (error.status === 404 || error.status === 403 || error.status === 401)
        ) {
          removeUnavailable(roomId);
          return;
        }
        setNotice(errorText(error, '无法读取房间内容，请刷新后重试。'));
        setRefreshing(false);
      });
    return () => controller.abort();
  }, [token, orgId, roomId, attempt, removeUnavailable]);

  useEffect(() => () => command.current?.abort(), []);

  useEffect(() => {
    if (!invite) return;
    const controller = new AbortController();
    void api
      .members(token, orgId, controller.signal)
      .then(({ items }) => {
        if (!controller.signal.aborted)
          setDirectory(items.filter((member) => member.status === 'active'));
      })
      .catch(() => {
        if (!controller.signal.aborted) setDirectoryError(true);
      });
    return () => controller.abort();
  }, [invite, token, orgId]);

  function refresh() {
    setNotice('');
    setRefreshing(true);
    setAttempt((value) => value + 1);
  }

  async function perform(run: (signal: AbortSignal) => Promise<void>, fallback: string) {
    if (command.current) return;
    const controller = new AbortController();
    const signal = controller.signal;
    command.current = controller;
    setBusy(true);
    setNotice('');
    try {
      await run(signal);
    } catch (error) {
      if (!signal.aborted) {
        if (error instanceof ApiError) {
          if (error.status === 401 || error.code === 'COLLABORATION_ROOM_NOT_FOUND') {
            removeUnavailable(roomId);
            return;
          }
          if (error.status === 404 && error.code === 'COLLABORATION_ARTIFACT_NOT_FOUND') {
            setPreview(undefined);
            refresh();
          }
        }
        setNotice(errorText(error, fallback));
      }
    } finally {
      if (!signal.aborted) {
        command.current = null;
        setBusy(false);
      }
    }
  }

  function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const body = draft.trim();
    if (!body) return;
    sendKey.current =
      sendKey.current?.body === body ? sendKey.current : { body, clientId: newId() };
    const input = sendKey.current;
    void perform(async (signal) => {
      const { message } = await api.postCollaborationMessage(token, orgId, roomId, input, signal);
      if (signal.aborted) return;
      sendKey.current = null;
      setDraft('');
      setSnapshot(
        (current) =>
          current && {
            ...current,
            messages: [...current.messages.filter((prior) => prior.id !== message.id), message],
          },
      );
    }, '消息未发送。请刷新房间或重试。');
  }

  function loadOlder() {
    if (!snapshot?.nextBefore) return;
    const cursor = snapshot.nextBefore;
    void perform(async (signal) => {
      const page = await api.listCollaborationMessages(token, orgId, roomId, cursor, signal);
      if (!signal.aborted) {
        setSnapshot(
          (current) =>
            current && {
              ...current,
              nextBefore: page.nextBefore,
              messages: [...page.messages, ...current.messages],
            },
        );
      }
    }, '无法读取早期消息，请重试。');
  }

  function changeMembership(subject: string, add: boolean) {
    void perform(
      async (signal) => {
        await api.setCollaborationMember(token, orgId, roomId, subject, add, signal);
        if (signal.aborted) return;
        setInvite(false);
        setPickedMember('');
        refresh();
      },
      add ? '无法添加该成员，请刷新房间后重试。' : '无法移除该成员，请重试。',
    );
  }

  function share(workspaceId: string, path: string) {
    void perform(async (signal) => {
      const { artifact } = await shareArtifact(roomId, { workspaceId, path }, signal);
      if (signal.aborted) return;
      setSnapshot(
        (current) =>
          current && {
            ...current,
            artifacts: [
              artifact,
              ...current.artifacts.filter((previous) => previous.id !== artifact.id),
            ],
          },
      );
      setSharing(false);
    }, '无法分享所选文件。请核对工作区和房间权限后重试。');
  }

  function read(artifact: ApiCollaborationArtifact, download: boolean) {
    void perform(async (signal) => {
      const blob = await api.downloadCollaborationArtifact(
        token,
        orgId,
        roomId,
        artifact.id,
        signal,
      );
      if (signal.aborted) return;
      if (download) saveBlobDownload(blob, artifact.name);
      else {
        const result = await loadPreview(
          /\.m(?:d|arkdown)$/i.test(artifact.name) ? 'markdown' : 'text',
          blob,
        );
        if (!signal.aborted && (result.kind === 'markdown' || result.kind === 'text')) {
          setPreview({ artifact, text: result.text });
        }
      }
    }, '无法读取房间文件。请刷新房间或下载原文件。');
  }

  const memberNames = new Map(
    snapshot?.members.map((member) => [member.userId, member.displayName]),
  );
  const choices = directory?.filter((member) => !memberNames.has(member.id));
  const disabled = refreshing || busy;
  return (
    <div className="collaboration-room">
      <header className="collaboration-room-bar">
        <h2>{room.name}</h2>
        <button
          type="button"
          className="collaboration-icon"
          aria-label="刷新房间"
          title="刷新房间"
          disabled={disabled}
          onClick={refresh}
        >
          <RefreshCw size={16} aria-hidden="true" />
        </button>
      </header>
      {notice && (
        <p className="collaboration-notice" role="alert">
          {notice}
        </p>
      )}
      {refreshing && !snapshot && (
        <p className="collaboration-empty" role="status">
          正在读取讨论和共享文件…
        </p>
      )}
      {snapshot && (
        <div className="collaboration-content">
          <section className="collaboration-thread" aria-labelledby={threadHeading}>
            <div className="collaboration-section-bar">
              <h3 id={threadHeading}>讨论</h3>
            </div>
            {snapshot.nextBefore && (
              <button
                className="collaboration-secondary"
                type="button"
                disabled={disabled}
                onClick={loadOlder}
              >
                加载早期消息
              </button>
            )}
            {snapshot.messages.length === 0 && (
              <p className="collaboration-empty">发送第一条消息，开始讨论。</p>
            )}
            <ol className="collaboration-thread-items">
              {snapshot.messages.map((message) => (
                <li key={message.id}>
                  <div className="collaboration-message-meta">
                    <strong>{memberNames.get(message.authorId) ?? '曾加入的成员'}</strong>
                    <time dateTime={message.createdAt}>
                      {dateFormatter.format(new Date(message.createdAt))}
                    </time>
                  </div>
                  <p>{message.body}</p>
                </li>
              ))}
            </ol>
            <form className="collaboration-form collaboration-compose" onSubmit={send}>
              <label>
                发送消息
                <textarea
                  rows={3}
                  value={draft}
                  maxLength={4000}
                  disabled={disabled}
                  onChange={(event) => setDraft(event.target.value)}
                />
              </label>
              <button
                className="collaboration-primary"
                type="submit"
                disabled={disabled || !draft.trim()}
              >
                <Send size={14} aria-hidden="true" />
                发送
              </button>
            </form>
          </section>
          <aside className="collaboration-context">
            <section aria-label="房间成员">
              <div className="collaboration-section-bar">
                <h3>
                  成员 <small>{snapshot.members.length}</small>
                </h3>
                {canManage && (
                  <button
                    type="button"
                    className="collaboration-icon"
                    aria-label="添加成员"
                    title="添加成员"
                    aria-expanded={invite}
                    disabled={disabled}
                    onClick={() => {
                      setDirectory(undefined);
                      setDirectoryError(false);
                      setInvite(!invite);
                    }}
                  >
                    <UserRoundPlus size={17} aria-hidden="true" />
                  </button>
                )}
              </div>
              <ul className="collaboration-members">
                {snapshot.members.map((member) => (
                  <li key={member.userId}>
                    <span>{member.displayName}</span>
                    {member.userId === room.ownerId ? (
                      <small>房主</small>
                    ) : (
                      canManage && (
                        <button
                          type="button"
                          className="collaboration-secondary"
                          disabled={disabled}
                          aria-label={`移除 ${member.displayName}`}
                          onClick={() => changeMembership(member.userId, false)}
                        >
                          移除
                        </button>
                      )
                    )}
                  </li>
                ))}
              </ul>
              {invite && (
                <form
                  className="collaboration-form"
                  onSubmit={(event) => {
                    event.preventDefault();
                    if (pickedMember) changeMembership(pickedMember, true);
                  }}
                >
                  {directoryError && <p role="alert">无法读取组织成员。请关闭后重试。</p>}
                  {choices?.length === 0 && <p role="status">该组织的活跃成员已加入。</p>}
                  <label>
                    组织成员
                    <select
                      value={pickedMember}
                      disabled={!choices?.length || disabled}
                      onChange={(event) => setPickedMember(event.target.value)}
                    >
                      <option value="">
                        {!directory && !directoryError ? '正在读取成员…' : '请选择成员'}
                      </option>
                      {choices?.map((member) => (
                        <option key={member.id} value={member.id}>
                          {member.displayName}
                        </option>
                      ))}
                    </select>
                  </label>
                  <button
                    type="submit"
                    className="collaboration-primary"
                    disabled={disabled || !pickedMember}
                  >
                    确认添加
                  </button>
                </form>
              )}
            </section>
            <section aria-label="共享产物">
              <div className="collaboration-section-bar">
                <h3>
                  共享产物 <small>{snapshot.artifacts.length}</small>
                </h3>
                <button
                  className="collaboration-icon"
                  type="button"
                  aria-label="分享工作区文件"
                  title="分享工作区文件"
                  disabled={disabled}
                  aria-expanded={sharing}
                  onClick={() => setSharing(!sharing)}
                >
                  <Plus size={18} aria-hidden="true" />
                </button>
              </div>
              {sharing && <WorkspaceFilePicker {...{ token, orgId, disabled, share }} />}
              {snapshot.artifacts.length === 0 && (
                <p className="collaboration-empty">房间还没有共享文件。</p>
              )}
              <ul className="collaboration-artifacts">
                {snapshot.artifacts.map((artifact) => (
                  <li key={artifact.id}>
                    <FileText size={18} strokeWidth={1.5} aria-hidden="true" />
                    <div>
                      <strong>{artifact.name}</strong>
                      <small title={artifact.sourceRunId}>
                        {artifact.sourceSkill
                          ? (skillNames[artifact.sourceSkill] ?? artifact.sourceSkill)
                          : '工作区文件'}
                      </small>
                      <small title={artifact.sourcePath}>{artifact.sourcePath}</small>
                      {artifact.sourceAuthorId && (
                        <small>
                          来源作者：
                          {memberNames.get(artifact.sourceAuthorId) ?? artifact.sourceAuthorId}
                        </small>
                      )}
                      <div className="collaboration-file-actions">
                        {/\.(md|markdown|txt|csv|json)$/i.test(artifact.name) && (
                          <button
                            className="collaboration-secondary"
                            type="button"
                            aria-label={`查看 ${artifact.name}`}
                            disabled={disabled}
                            onClick={() => read(artifact, false)}
                          >
                            查看
                          </button>
                        )}
                        <button
                          className="collaboration-icon"
                          type="button"
                          aria-label={`下载 ${artifact.name}`}
                          title="下载文件"
                          disabled={disabled}
                          onClick={() => read(artifact, true)}
                        >
                          <ArrowDownToLine size={16} aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          </aside>
          {preview && (
            <section className="collaboration-preview" aria-label="房间文件预览">
              <div className="collaboration-section-bar">
                <h3>{preview.artifact.name}</h3>
                <button
                  type="button"
                  className="collaboration-secondary"
                  onClick={() => setPreview(undefined)}
                >
                  关闭预览
                </button>
              </div>
              {/\.m(?:d|arkdown)$/i.test(preview.artifact.name) ? (
                <XunxingMarkdown source={preview.text} />
              ) : (
                <pre>{preview.text}</pre>
              )}
            </section>
          )}
        </div>
      )}
    </div>
  );
}
