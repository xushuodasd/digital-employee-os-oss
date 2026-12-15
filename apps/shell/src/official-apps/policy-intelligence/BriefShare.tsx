import { Share2 } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { api, ApiError, type ApiCollaborationRoom } from '../../api/client';
import type { RoomArtifactSharer } from '../collaboration/shareArtifact';

export default function BriefShare({
  token,
  orgId,
  workspaceId,
  runId,
  path,
  shareArtifact,
}: {
  token: string;
  orgId: string;
  workspaceId: string;
  runId: string;
  path: string;
  shareArtifact: RoomArtifactSharer;
}) {
  const [open, setOpen] = useState(false);
  const [rooms, setRooms] = useState<ApiCollaborationRoom[]>();
  const [roomId, setRoomId] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ text: string; error?: boolean }>();
  const request = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    void api
      .listCollaborationRooms(token, orgId, controller.signal)
      .then(({ rooms }) => {
        if (!controller.signal.aborted) setRooms(rooms);
      })
      .catch(() => {
        if (!controller.signal.aborted)
          setNotice({ text: '无法读取协作室，请关闭后重试。', error: true });
      });
    return () => controller.abort();
  }, [open, token, orgId]);

  useEffect(() => () => request.current?.abort(), []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const selected = rooms?.find((room) => room.id === roomId);
    if (request.current || !selected) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setNotice(undefined);
    try {
      await shareArtifact(selected.id, { workspaceId, runId, path }, controller.signal);
      if (controller.signal.aborted) return;
      setNotice({ text: `已分享到「${selected.name}」。` });
      setOpen(false);
    } catch (error) {
      if (!controller.signal.aborted) {
        const text =
          error instanceof ApiError && (error.status === 403 || error.status === 404)
            ? '房间或源简报已不可访问。请核对权限后重试。'
            : '分享失败，请重试。';
        setNotice({ text, error: true });
      }
    } finally {
      if (!controller.signal.aborted) {
        request.current = null;
        setBusy(false);
      }
    }
  }

  return (
    <div className="policy-brief-share">
      <button
        className="policy-button"
        type="button"
        aria-expanded={open}
        disabled={busy}
        onClick={() => {
          setOpen(!open);
          setRooms(undefined);
          setRoomId('');
          setNotice(undefined);
        }}
      >
        <Share2 size={14} aria-hidden="true" /> 分享到协作室
      </button>
      {open && (
        <form onSubmit={(event) => void submit(event)} className="policy-share-form">
          {!rooms && !notice && <p role="status">正在读取协作室…</p>}
          {rooms?.length === 0 && <p role="status">请先创建或加入一个协作室。</p>}
          {!!rooms?.length && (
            <>
              <label>
                目标房间
                <select
                  value={roomId}
                  disabled={busy}
                  onChange={(event) => setRoomId(event.target.value)}
                >
                  <option value="">请选择房间</option>
                  {rooms.map((room) => (
                    <option key={room.id} value={room.id}>
                      {room.name}
                    </option>
                  ))}
                </select>
              </label>
              <button
                className="policy-button policy-primary"
                type="submit"
                disabled={!roomId || busy}
              >
                {busy ? '正在分享…' : '确认分享'}
              </button>
            </>
          )}
        </form>
      )}
      {notice && (
        <p
          className="policy-notice"
          data-error={notice.error ?? false}
          role={notice.error ? 'alert' : 'status'}
        >
          {notice.text}
        </p>
      )}
    </div>
  );
}
