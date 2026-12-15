/**
 * Optional read-only picker for policy artifacts shared in collaboration
 * rooms. The root app owns the selection; this component only exchanges
 * opaque refs. It never downloads file content, so no form of the artifact is
 * shown before the app performs its own search-time re-read.
 *
 * Scope rules:
 * - A title is shown only when it comes from the current account's metadata
 *   for the currently fetched room. There is no merged, permanent label
 *   cache; switching room, closing, an access failure, or an identity change
 *   drops the old titles immediately at render.
 * - A room-level listing failure (403/404) drops the cached room name and all
 *   of its files right away. A single missing artifact or a transient failure
 *   never hides an otherwise authorised room.
 * - Selected refs from any other room keep a generic label until their
 *   metadata is re-authorised by fetching that room again.
 *
 * Integration contract:
 * - Pass the current session token and user/org, the ephemeral refs, and an
 *   onChange handler. Do not add refs to the saved `Knowledge` payload.
 * - On search call `loadSharedPolicySources(actor, refs, { reader, signal })`.
 * - On every citation open call `loadSharedPolicySource(actor, ref, { reader, signal })`.
 * - Pass `maskedRefKeys` while a citation is being re-authorised or after the
 *   app observed an authoritative denial. Matching cached titles and room
 *   labels render as generic text until metadata is authorised again.
 * - Pass `deniedRoomIds` for authoritative room-level losses. Their cached
 *   name and files are filtered at render even while the picker stays open.
 * - `onAuthorized(roomId)` fires only after a successful current artifact
 *   listing, so the app can release denial masks for that room.
 * - `onRoomsAuthorized(roomIds)` fires after a successful fresh room listing
 *   so the app can release room-level denials that the membership snapshot
 *   proves accessible again.
 * - `onDenied` fires only for an authoritative (403/404) metadata result: the
 *   room listing failed, or the successful listing no longer contains a
 *   selected ref. `roomDenied` distinguishes a lost room from a lost file.
 *   The app uses it to invalidate the same refs' answers and previews.
 *   Transient failures never trigger it.
 */

import { FileSearch, ShieldCheck } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { ApiCollaborationRoom } from '../../api/client';
import {
  listSharedPolicyArtifacts,
  listSharedPolicyRooms,
  normalizeSharedPolicyRefs,
  sharedPolicyLossMessage,
  sharedPolicyRefKey,
  sharedPolicyRefLimit,
  SharedPolicySourceError,
  type SharedPolicyArtifact,
  type SharedPolicyRef,
} from './roomPolicySources';

export type {
  SharedPolicyAccessLoss,
  SharedPolicyActor,
  SharedPolicyArtifact,
  SharedPolicyLoadOptions,
  SharedPolicyLossReason,
  SharedPolicyReadPayload,
  SharedPolicyReader,
  SharedPolicyRef,
  SharedPolicySource,
} from './roomPolicySources';

/** Authoritative metadata loss, scoped to one actor/room. */
export type SharedPolicyDenial = {
  actorKey: string;
  roomId: string;
  refs: SharedPolicyRef[];
  reason: 'forbidden' | 'missing';
  /**
   * True when the room's artifact listing itself was denied, which revokes
   * the whole room. False when only a selected artifact disappeared from an
   * otherwise authorised listing.
   */
  roomDenied: boolean;
};

export type SharedPolicySourcesProps = {
  token: string | null | undefined;
  user: { id: string; orgId: string } | null | undefined;
  refs: readonly SharedPolicyRef[];
  onChange: (refs: SharedPolicyRef[]) => void;
  disabled?: boolean;
  /**
   * Refs whose cached metadata must not be rendered: a citation re-check is
   * in flight or the app observed an authoritative denial. The rows stay
   * interactive, but titles and room labels fall back to generic text.
   */
  maskedRefKeys?: readonly string[];
  /**
   * Rooms whose authoritative artifact listing was denied. Their cached name
   * and files are never rendered while denied, even if an older listing is
   * still in memory. A fresh room listing releases the denial.
   */
  deniedRoomIds?: readonly string[];
  /** A fresh artifact listing for this room proves the room is authorised. */
  onAuthorized?: (roomId: string) => void;
  /**
   * A fresh room listing succeeded. Rooms in this authoritative membership
   * snapshot may release a previous room-level denial.
   */
  onRoomsAuthorized?: (roomIds: readonly string[]) => void;
  /** Authoritative 403/404 metadata loss for selected refs in this room. */
  onDenied?: (denial: SharedPolicyDenial) => void;
};

/** Fetched metadata is valid only for the authenticated actor and room. */
type RoomsScope = { actorKey: string; items: ApiCollaborationRoom[] };
type ArtifactsScope = {
  actorKey: string;
  roomId: string;
  items: SharedPolicyArtifact[];
};
type Loading = 'rooms' | 'artifacts' | null;

function noticeText(error: unknown, scope: 'rooms' | 'artifacts') {
  const fallback = scope === 'rooms' ? '无法读取协作室，请重试。' : '无法读取共享文件，请重试。';
  if (!(error instanceof SharedPolicySourceError)) return fallback;
  switch (error.reason) {
    case 'expired':
    case 'signed-out':
      return sharedPolicyLossMessage(error.reason);
    case 'forbidden':
      return scope === 'rooms'
        ? '当前账号无权访问协作室。'
        : '当前账号无权读取该协作室的共享文件。';
    case 'missing':
      return '协作室已不可用。';
    case 'stale':
      return sharedPolicyLossMessage('stale');
    default:
      return fallback;
  }
}

export function SharedPolicySources({
  token,
  user,
  refs,
  onChange,
  disabled = false,
  maskedRefKeys,
  deniedRoomIds,
  onAuthorized,
  onRoomsAuthorized,
  onDenied,
}: SharedPolicySourcesProps) {
  const orgId = user?.orgId ?? '';
  const userId = user?.id ?? '';
  const accountKey = user ? `${orgId}\u0000${userId}` : '';
  const signedIn = Boolean(token && orgId && userId);
  const actorKey = signedIn ? `${token}\u0000${accountKey}` : '';

  const [open, setOpen] = useState(false);
  const [roomId, setRoomId] = useState('');
  const [roomsScope, setRoomsScope] = useState<RoomsScope>();
  const [artifactsScope, setArtifactsScope] = useState<ArtifactsScope>();
  const [notice, setNotice] = useState('');
  const [loading, setLoading] = useState<Loading>(null);
  // Room-level denials observed by this picker's own artifact listing. The
  // parent also passes its authoritative denials through `deniedRoomIds`;
  // both are scoped to the current account (the scope reset below clears
  // these) and are released by a fresh listing.
  const [localDeniedRoomIds, setLocalDeniedRoomIds] = useState<string[]>([]);

  // Render-time identity boundary. Discarding the prior account's state during
  // render means no stale title can survive even one passive-effect tick.
  const [scopeAccountKey, setScopeAccountKey] = useState(accountKey);
  if (scopeAccountKey !== accountKey) {
    setScopeAccountKey(accountKey);
    setOpen(false);
    setRoomId('');
    setRoomsScope(undefined);
    setArtifactsScope(undefined);
    setNotice('');
    setLoading(null);
    setLocalDeniedRoomIds([]);
  }

  const refsRef = useRef(refs);
  const onChangeRef = useRef(onChange);
  const onAuthorizedRef = useRef(onAuthorized);
  const onRoomsAuthorizedRef = useRef(onRoomsAuthorized);
  const onDeniedRef = useRef(onDenied);
  const lastAccount = useRef(accountKey);
  // Invalidates responses from a channel that has been superseded (room
  // switch, close, or identity change) even if abort races the settle.
  const requestId = useRef(0);
  // The actor the current props belong to. A settled response from any other
  // actor is discarded rather than applied to the new scope.
  const actorKeyRef = useRef(actorKey);
  actorKeyRef.current = actorKey;

  useEffect(() => {
    refsRef.current = refs;
    onChangeRef.current = onChange;
    onAuthorizedRef.current = onAuthorized;
    onRoomsAuthorizedRef.current = onRoomsAuthorized;
    onDeniedRef.current = onDenied;
  });

  // A new identity never inherits another account's selection.
  useEffect(() => {
    if (lastAccount.current === accountKey) return;
    lastAccount.current = accountKey;
    requestId.current += 1;
    if (refsRef.current.length > 0) onChangeRef.current([]);
  }, [accountKey]);

  // A rotated token re-authorises the same account. Cached room denials are
  // actor-scoped, so they must not outlive the actor that observed them.
  const lastActorKey = useRef(actorKey);
  useEffect(() => {
    if (lastActorKey.current === actorKey) return;
    lastActorKey.current = actorKey;
    setLocalDeniedRoomIds([]);
  }, [actorKey]);

  // Denials from the parent and from this picker's own listing are merged and
  // scoped to the current actor. With a room selected only that room's status
  // re-drives the fetch effect; with no room selected any denial change
  // forces a fresh no-store membership listing, fencing older responses.
  const deniedRoomSet = new Set<string>(deniedRoomIds ?? []);
  for (const id of localDeniedRoomIds) deniedRoomSet.add(id);
  const currentRoomDenied = Boolean(roomId && deniedRoomSet.has(roomId));
  const deniedRoomSignature = [...deniedRoomSet].sort().join('\u0000');
  const denialEffectKey = roomId ? String(currentRoomDenied) : deniedRoomSignature;

  // One active channel at a time: reopening/room switching/identity changes
  // abort the previous request through the cleanup below.
  useEffect(() => {
    if (!open || !token || !orgId || !userId) return;
    // A denied room authorises nothing, even if an older artifact listing is
    // still in memory. Invalidate it and wait for a fresh authorisation.
    if (currentRoomDenied) {
      requestId.current += 1;
      setArtifactsScope(undefined);
      setLoading(null);
      return;
    }
    const actor = { token, orgId, userId };
    const controller = new AbortController();
    const currentRequest = ++requestId.current;
    setNotice('');

    if (!roomId) {
      setRoomsScope(undefined);
      setArtifactsScope(undefined);
      setLoading('rooms');
      void listSharedPolicyRooms(actor, controller.signal)
        .then((items) => {
          if (controller.signal.aborted || requestId.current !== currentRequest) return;
          if (actorKeyRef.current !== actorKey) return;
          setRoomsScope({ actorKey, items });
          setLoading(null);
          // A fresh membership listing is authoritative: rooms it contains
          // are accessible again, so release their room-level denials.
          const present = new Set(items.map((room) => room.id));
          setLocalDeniedRoomIds((current) => {
            const next = current.filter((id) => !present.has(id));
            return next.length === current.length ? current : next;
          });
          onRoomsAuthorizedRef.current?.(items.map((room) => room.id));
        })
        .catch((error: unknown) => {
          if (controller.signal.aborted || requestId.current !== currentRequest) return;
          if (actorKeyRef.current !== actorKey) return;
          setRoomsScope(undefined);
          setLoading(null);
          setNotice(noticeText(error, 'rooms'));
        });
    } else {
      // Drop the previous room's titles before the new authorisation result.
      setArtifactsScope(undefined);
      setLoading('artifacts');
      void listSharedPolicyArtifacts(actor, roomId, controller.signal)
        .then((items) => {
          if (controller.signal.aborted || requestId.current !== currentRequest) return;
          if (actorKeyRef.current !== actorKey) return;
          setArtifactsScope({ actorKey, roomId, items });
          setLoading(null);
          setLocalDeniedRoomIds((current) =>
            current.includes(roomId) ? current.filter((id) => id !== roomId) : current,
          );
          // A successful current listing is authoritative for this room, so
          // the app may drop denial masks for its refs.
          onAuthorizedRef.current?.(roomId);
          // A selected ref this listing no longer contains is authoritatively
          // missing; invalidate it just like a failed artifact read.
          const present = new Set(items.map((item) => item.id));
          const missing = normalizeSharedPolicyRefs(refsRef.current).filter(
            (item) => item.roomId === roomId && !present.has(item.artifactId),
          );
          if (missing.length) {
            onDeniedRef.current?.({
              actorKey,
              roomId,
              refs: missing,
              reason: 'missing',
              roomDenied: false,
            });
          }
        })
        .catch((error: unknown) => {
          if (controller.signal.aborted || requestId.current !== currentRequest) return;
          if (actorKeyRef.current !== actorKey) return;
          setArtifactsScope(undefined);
          setLoading(null);
          setNotice(noticeText(error, 'artifacts'));
          // Only an authoritative 403/404 invalidates cached answer content.
          // Expiry and transient failures keep the previous authorisation.
          if (
            error instanceof SharedPolicySourceError &&
            (error.reason === 'forbidden' || error.reason === 'missing')
          ) {
            // The listing itself failed, so the whole room is gone for this
            // actor. A transient failure never reaches this branch.
            setLocalDeniedRoomIds((current) =>
              current.includes(roomId) ? current : [...current, roomId],
            );
            const denied = normalizeSharedPolicyRefs(refsRef.current).filter(
              (item) => item.roomId === roomId,
            );
            onDeniedRef.current?.({
              actorKey,
              roomId,
              refs: denied,
              reason: error.reason,
              roomDenied: true,
            });
          }
        });
    }

    return () => controller.abort();
  }, [open, token, orgId, userId, actorKey, roomId, currentRoomDenied, denialEffectKey]);

  // Synchronous scope guard: only metadata fetched for the current actor and
  // room may produce titles. Denied rooms never contribute a name or file,
  // even while an older listing is still in memory.
  const scopedRooms = roomsScope?.actorKey === actorKey ? roomsScope.items : undefined;
  const rooms = scopedRooms?.filter((room) => !deniedRoomSet.has(room.id));
  const activeRoomId = roomId && !deniedRoomSet.has(roomId) ? roomId : '';
  const artifacts =
    activeRoomId && artifactsScope?.actorKey === actorKey && artifactsScope.roomId === roomId
      ? artifactsScope.items
      : undefined;
  const maskedKeys = new Set(maskedRefKeys ?? []);

  const selected = normalizeSharedPolicyRefs(refs);
  const selectedKeys = new Set(selected.map(sharedPolicyRefKey));
  const roomById = new Map((rooms ?? []).map((room) => [room.id, room] as const));
  const titleByKey = new Map<string, string>();
  if (artifacts) {
    for (const artifact of artifacts) {
      const key = sharedPolicyRefKey({ roomId: activeRoomId, artifactId: artifact.id });
      if (!maskedKeys.has(key)) titleByKey.set(key, artifact.name.trim());
    }
  }

  function toggleArtifact(artifact: SharedPolicyArtifact) {
    if (!signedIn || disabled || !activeRoomId) return;
    const ref = { roomId: activeRoomId, artifactId: artifact.id };
    const key = sharedPolicyRefKey(ref);
    const present = selected.some((item) => sharedPolicyRefKey(item) === key);

    if (present) {
      onChange(selected.filter((item) => sharedPolicyRefKey(item) !== key));
      return;
    }
    if (selected.length >= sharedPolicyRefLimit) return;
    onChange([...selected, ref]);
    setNotice('');
  }

  function remove(ref: SharedPolicyRef) {
    const key = sharedPolicyRefKey(ref);
    onChange(selected.filter((item) => sharedPolicyRefKey(item) !== key));
  }

  function close() {
    requestId.current += 1;
    setOpen(false);
    setRoomId('');
    setRoomsScope(undefined);
    setArtifactsScope(undefined);
    setNotice('');
    setLoading(null);
    setLocalDeniedRoomIds([]);
  }

  if (!signedIn) return null;

  return (
    <section className={open ? 'eq-handoff' : undefined} aria-label="共享制度来源">
      <button
        type="button"
        className="eq-handoff-open"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => {
          if (open) close();
          else setOpen(true);
        }}
      >
        <FileSearch size={16} aria-hidden="true" /> 引用共享制度
      </button>
      {open && (
        <div className="eq-handoff-form">
          <header>
            <h3>协作室共享制度</h3>
            <p>
              只读引用，最多 {sharedPolicyRefLimit} 份 .txt 或 .md
              文件。文件内容不会保存，也不会发送到模型或协作室。
            </p>
          </header>
          <p className="eq-handoff-scope">
            <ShieldCheck size={15} aria-hidden="true" />
            仅使用当前账号可访问的协作室。每次查找和打开引用时都会重新校验权限。
          </p>

          {selected.length > 0 && (
            <section aria-label="已选共享文件">
              <strong>
                已选 {selected.length}/{sharedPolicyRefLimit}
              </strong>
              <ul>
                {selected.map((ref) => {
                  const key = sharedPolicyRefKey(ref);
                  const masked = maskedKeys.has(key);
                  const title = masked ? undefined : titleByKey.get(key);
                  const room = roomById.get(ref.roomId);
                  const roomLabel = masked
                    ? '共享文件'
                    : (room?.name ?? (rooms ? '协作室已不可访问' : '共享文件'));
                  return (
                    <li key={key}>
                      <div>{title ?? '已选共享文件'}</div>
                      <small>{roomLabel}</small>
                      <div>
                        <button type="button" disabled={disabled} onClick={() => remove(ref)}>
                          移除
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </section>
          )}

          {loading === 'rooms' && <p role="status">正在读取可用协作室…</p>}
          {rooms?.length === 0 && (
            <p role="status">暂无可用的协作室。请先在「人机协作室」创建或加入房间。</p>
          )}
          {!!rooms?.length && (
            <label>
              浏览协作室
              <select
                value={activeRoomId}
                disabled={disabled}
                onChange={(event) => {
                  setRoomId(event.currentTarget.value);
                  setNotice('');
                }}
              >
                <option value="">请选择协作室</option>
                {rooms.map((room) => (
                  <option key={room.id} value={room.id}>
                    {room.name}
                  </option>
                ))}
              </select>
            </label>
          )}

          {activeRoomId && loading === 'artifacts' && <p role="status">正在读取共享文件…</p>}
          {activeRoomId && artifacts?.length === 0 && (
            <p role="status">该协作室暂无 .txt 或 .md 共享文件。</p>
          )}
          {activeRoomId && !!artifacts?.length && (
            <fieldset style={{ border: 0, margin: 0, padding: 0, display: 'grid', gap: 6 }}>
              <legend style={{ fontWeight: 650, marginBottom: 4 }}>选择文本制度</legend>
              {artifacts.map((artifact) => {
                const key = sharedPolicyRefKey({ roomId: activeRoomId, artifactId: artifact.id });
                const checked = selectedKeys.has(key);
                const atLimit = !checked && selected.length >= sharedPolicyRefLimit;
                return (
                  <label key={artifact.id} className="eq-handoff-review">
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={disabled || atLimit}
                      onChange={() => toggleArtifact(artifact)}
                    />
                    <span>{maskedKeys.has(key) ? '共享文件' : artifact.name.trim()}</span>
                  </label>
                );
              })}
            </fieldset>
          )}

          {notice && (
            <p className="eq-handoff-notice" role="alert" data-error="true">
              {notice}
            </p>
          )}
        </div>
      )}
    </section>
  );
}

export default SharedPolicySources;
