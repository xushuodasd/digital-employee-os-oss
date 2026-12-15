/**
 * Read-only shared policy sources for the enterprise Q&A app.
 *
 * This module is deliberately separate from the saved knowledge base. It keeps
 * only opaque references ({ roomId, artifactId }) in app state. Content is
 * re-read through the normal ACL-checked collaboration artifact endpoints on
 * every search and every citation open, so a stale in-memory copy can never
 * keep working after access is revoked.
 *
 * Guarantees:
 * - Only artifacts whose authorised metadata exposes a plain `.txt`/`.md`
 *   filename are eligible. Source paths and any URL-looking names are ignored.
 * - Content is treated as plain text. Nothing here resolves links, follows
 *   external references, or reads arbitrary paths.
 * - Content comes from an injected, bounded text/byte reader. The helper never
 *   asks the API client for an unbounded blob. Both the byte cap and the
 *   UTF-16 evidence cap are enforced here (oversized content is rejected
 *   rather than truncated), decoding is fatal UTF-8, and the caller's abort
 *   signal is passed through and observed.
 * - Failures are reported as typed, localised reasons; provider messages are
 *   never passed through.
 */

import {
  api,
  ApiError,
  type ApiCollaborationArtifact,
  type ApiCollaborationRoom,
} from '../../api/client';
import { bodyLimit, type TextSource } from '../text-evidence/source';

export const sharedPolicyRefLimit = 5;

/**
 * A UTF-8 policy file can use at most three bytes per UTF-16 code unit for the
 * BMP text that the evidence limit counts. This keeps the download bounded
 * before any decoding happens (6500 * 3 + 3 = 19503 bytes).
 */
export const sharedPolicyByteLimit = bodyLimit * 3 + 3;

export type SharedPolicyActor = { token: string; orgId: string; userId: string };
export type SharedPolicyRef = { roomId: string; artifactId: string };

/** Metadata-only projection used by the picker and loaders. */
export type SharedPolicyArtifact = { id: string; name: string };

/** In-memory only. Callers must not persist this alongside saved app data. */
export type SharedPolicySource = TextSource & { ref: SharedPolicyRef };

export type SharedPolicyLossReason =
  | 'signed-out'
  | 'expired'
  | 'forbidden'
  | 'missing'
  | 'unavailable'
  | 'unsupported'
  | 'too-large'
  | 'stale';

export type SharedPolicyAccessLoss = {
  ref: SharedPolicyRef | null;
  reason: SharedPolicyLossReason;
  /** Safe, user-facing text authored here rather than a provider message. */
  message: string;
  /**
   * Set only when the room's authoritative artifact listing failed with
   * 403/404. That revokes the whole room for the current actor. A selected
   * artifact missing from an otherwise successful listing, or a direct
   * content-read failure, is artifact-scoped and must leave the room usable.
   */
  roomDenied?: boolean;
  /**
   * Set when this run did obtain a successful room artifact listing, even if
   * the selected file itself could not be read. A caller may use it to release
   * a prior room-level denial; a failed or transient listing leaves it unset.
   */
  roomListed?: boolean;
};

const lossMessages: Record<SharedPolicyLossReason, string> = {
  'signed-out': '登录已过期，请重新登录。',
  expired: '登录已过期，请重新登录。',
  forbidden: '当前账号无权读取所选共享文件。',
  missing: '所选共享文件已不可用，请重新选择。',
  unavailable: '无法读取共享文件，请重试。',
  unsupported: '所选共享文件不是可用的纯文本制度。',
  'too-large': '所选共享文件超过可读取的大小限制。',
  stale: '请求已取消。',
};

export function sharedPolicyLossMessage(reason: SharedPolicyLossReason) {
  return lossMessages[reason];
}

/** Typed failure from the listing helpers. `message` is always local text. */
export class SharedPolicySourceError extends Error {
  constructor(readonly reason: SharedPolicyLossReason) {
    super(sharedPolicyLossMessage(reason));
    this.name = 'SharedPolicySourceError';
  }
}

/**
 * Bounded payload returned by the artifact read adapter. Adapters may hand
 * back either already-decoded text or raw UTF-8 bytes; the helper validates
 * both against the shared limits before exposing a `TextSource`.
 */
export type SharedPolicyReadPayload =
  { kind: 'text'; text: string } | { kind: 'bytes'; bytes: Uint8Array };

/**
 * Owned adapter dependency. Each call must issue exactly one authorised API
 * request for `ref`, stop buffering at `sharedPolicyByteLimit`, and observe
 * `signal` (timeout/abort semantics live in the adapter). The API client's
 * unbounded `downloadCollaborationArtifact(...).blob()` path must not be used.
 */
export type SharedPolicyReader = (input: {
  actor: SharedPolicyActor;
  ref: SharedPolicyRef;
  signal?: AbortSignal;
}) => Promise<SharedPolicyReadPayload>;

export type SharedPolicyLoadOptions = {
  reader: SharedPolicyReader;
  signal?: AbortSignal;
};

const unsafeId = /[\u0000-\u001f\u007f/\\]/;
const urlScheme = /^[a-z][a-z0-9+.-]*:/i;
const unsafeName = /[\u0000-\u001f\u007f/\\]/;

function safeId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 200 &&
    !unsafeId.test(value) &&
    !value.includes('..') &&
    !urlScheme.test(value)
  );
}

export function isSharedPolicyRef(value: unknown): value is SharedPolicyRef {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const candidate = value as Partial<SharedPolicyRef>;
  return safeId(candidate.roomId) && safeId(candidate.artifactId);
}

export function isSharedPolicyRoom(value: unknown): value is ApiCollaborationRoom {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const candidate = value as Partial<ApiCollaborationRoom>;
  return (
    safeId(candidate.id) &&
    typeof candidate.name === 'string' &&
    candidate.name.trim().length > 0 &&
    candidate.name.length <= 120
  );
}

/**
 * Eligible shared artifacts are addressed only by their authorised metadata:
 * a safe identifier plus a bounded `.txt`/`.md` display name. `sourcePath` and
 * any other provider field are never used to locate content.
 */
export function isSharedPolicyArtifact(value: unknown): value is SharedPolicyArtifact {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const candidate = value as Partial<ApiCollaborationArtifact>;
  const { id, name } = candidate;
  if (!safeId(id) || typeof name !== 'string') return false;
  const title = name.trim();
  return (
    title.length > 0 &&
    title.length <= 80 &&
    !unsafeName.test(title) &&
    !title.includes('..') &&
    !title.startsWith('.') &&
    !urlScheme.test(title) &&
    /\.(?:txt|md)$/i.test(title)
  );
}

export function sharedPolicyRefKey(ref: SharedPolicyRef) {
  return `${ref.roomId}\u0000${ref.artifactId}`;
}

/**
 * Stable, namespaced source identifier. Collaboration artifact ids are
 * globally unique UUIDs, so a 36-character id yields the fixed 43-character
 * `shared-<artifactId>` value required by the `TextSource` id contract
 * (`[a-zA-Z0-9_-]{1,64}`). The API still verifies the ref pair is room-bound
 * before a read; the identifier is not a capability.
 */
export function sharedPolicySourceId(ref: SharedPolicyRef) {
  return `shared-${ref.artifactId}`;
}

/** Deduplicates and bounds an untrusted ref list while preserving order. */
export function normalizeSharedPolicyRefs(
  values: readonly unknown[],
  limit = sharedPolicyRefLimit,
): SharedPolicyRef[] {
  const result: SharedPolicyRef[] = [];
  const seen = new Set<string>();
  if (!Array.isArray(values) || limit <= 0) return result;
  for (const value of values) {
    if (result.length >= limit) break;
    if (!isSharedPolicyRef(value)) continue;
    const key = sharedPolicyRefKey(value);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push({ roomId: value.roomId, artifactId: value.artifactId });
  }
  return result;
}

function validActor(actor: SharedPolicyActor | null | undefined): actor is SharedPolicyActor {
  return Boolean(
    actor &&
    typeof actor.token === 'string' &&
    actor.token.length > 0 &&
    typeof actor.orgId === 'string' &&
    actor.orgId.length > 0 &&
    typeof actor.userId === 'string' &&
    actor.userId.length > 0,
  );
}

function loss(reason: SharedPolicyLossReason, ref: SharedPolicyRef | null): SharedPolicyAccessLoss {
  return { ref, reason, message: sharedPolicyLossMessage(reason) };
}

/** Single mapping from provider failures to local reasons. */
function reasonFor(error: unknown): SharedPolicyLossReason {
  if (error instanceof SharedPolicySourceError) return error.reason;
  if (error instanceof ApiError) {
    if (error.status === 401) return 'expired';
    if (error.status === 403) return 'forbidden';
    if (error.status === 404) return 'missing';
  }
  return 'unavailable';
}

function sourceError(error: unknown): SharedPolicySourceError {
  return error instanceof SharedPolicySourceError
    ? error
    : new SharedPolicySourceError(reasonFor(error));
}

function lossFor(error: unknown, ref: SharedPolicyRef | null): SharedPolicyAccessLoss {
  return loss(reasonFor(error), ref);
}

/** Lists only rooms the signed-in account is a member of. */
export async function listSharedPolicyRooms(
  actor: SharedPolicyActor,
  signal?: AbortSignal,
): Promise<ApiCollaborationRoom[]> {
  if (!validActor(actor)) throw new SharedPolicySourceError('signed-out');
  try {
    const { rooms } = await api.listCollaborationRooms(actor.token, actor.orgId, signal);
    if (signal?.aborted) throw new SharedPolicySourceError('stale');
    if (!Array.isArray(rooms)) throw new SharedPolicySourceError('unavailable');
    return rooms.filter(isSharedPolicyRoom);
  } catch (error) {
    throw signal?.aborted ? new SharedPolicySourceError('stale') : sourceError(error);
  }
}

/**
 * Lists eligible shared text artifacts for one authorised room. Metadata is
 * the sole source of display titles.
 */
export async function listSharedPolicyArtifacts(
  actor: SharedPolicyActor,
  roomId: string,
  signal?: AbortSignal,
): Promise<SharedPolicyArtifact[]> {
  if (!validActor(actor)) throw new SharedPolicySourceError('signed-out');
  if (!safeId(roomId)) throw new SharedPolicySourceError('missing');
  try {
    const { artifacts } = await api.listCollaborationArtifacts(
      actor.token,
      actor.orgId,
      roomId,
      signal,
    );
    if (signal?.aborted) throw new SharedPolicySourceError('stale');
    if (!Array.isArray(artifacts)) throw new SharedPolicySourceError('unavailable');
    // Project away provider paths/links; only authorised id and title survive.
    const eligible: SharedPolicyArtifact[] = [];
    for (const artifact of artifacts) {
      if (isSharedPolicyArtifact(artifact)) {
        eligible.push({ id: artifact.id, name: artifact.name.trim() });
      }
    }
    return eligible;
  } catch (error) {
    throw signal?.aborted ? new SharedPolicySourceError('stale') : sourceError(error);
  }
}

function normalizeSharedPolicyText(input: string) {
  const text = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
  if (!text.trim()) return null;
  const normalized = text.replace(/\r\n?/g, '\n');
  // Never expose a partial policy. A truncated body would produce citations
  // that look complete while silently omitting the rest of the document.
  if (normalized.length > bodyLimit) throw new SharedPolicySourceError('too-large');
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(normalized)) return null;
  return normalized;
}

function boundedBody(payload: SharedPolicyReadPayload): string {
  if (!payload || typeof payload !== 'object') {
    throw new SharedPolicySourceError('unsupported');
  }
  let text: string;
  if (payload.kind === 'text') {
    if (typeof payload.text !== 'string') throw new SharedPolicySourceError('unsupported');
    text = payload.text;
  } else if (payload.kind === 'bytes') {
    if (!(payload.bytes instanceof Uint8Array)) {
      throw new SharedPolicySourceError('unsupported');
    }
    if (payload.bytes.byteLength > sharedPolicyByteLimit) {
      throw new SharedPolicySourceError('too-large');
    }
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(payload.bytes);
    } catch {
      throw new SharedPolicySourceError('unsupported');
    }
  } else {
    throw new SharedPolicySourceError('unsupported');
  }

  const body = normalizeSharedPolicyText(text);
  if (!body) throw new SharedPolicySourceError('unsupported');
  return body;
}

async function readSharedPolicyArtifact(
  actor: SharedPolicyActor,
  ref: SharedPolicyRef,
  title: string,
  reader: SharedPolicyReader,
  signal?: AbortSignal,
): Promise<SharedPolicySource> {
  if (signal?.aborted) throw new SharedPolicySourceError('stale');
  let payload: SharedPolicyReadPayload;
  try {
    payload = await reader({ actor, ref, signal });
  } catch (error) {
    throw signal?.aborted ? new SharedPolicySourceError('stale') : sourceError(error);
  }
  if (signal?.aborted) throw new SharedPolicySourceError('stale');

  return {
    id: sharedPolicySourceId(ref),
    title,
    body: boundedBody(payload),
    ref: { roomId: ref.roomId, artifactId: ref.artifactId },
  };
}

export type SharedPolicySourceResult =
  | { status: 'ok'; source: SharedPolicySource }
  | { status: 'lost'; loss: SharedPolicyAccessLoss }
  | { status: 'aborted' };

/**
 * Re-reads one selected artifact. The app calls this every time it opens a
 * citation. It does not enumerate every room for a single quote: the room's
 * artifact endpoint re-authorises the current actor and proves the artifact is
 * still bound to that room.
 */
export async function loadSharedPolicySource(
  actor: SharedPolicyActor,
  ref: SharedPolicyRef,
  options: SharedPolicyLoadOptions,
): Promise<SharedPolicySourceResult> {
  if (options.signal?.aborted) return { status: 'aborted' };
  const requested: SharedPolicyRef | null = isSharedPolicyRef(ref)
    ? { roomId: ref.roomId, artifactId: ref.artifactId }
    : null;
  if (!requested) return { status: 'lost', loss: loss('missing', null) };

  const result = await loadSharedPolicySources(actor, [requested], options);
  if (result.status === 'aborted') return result;
  const source = result.sources[0];
  if (source) return { status: 'ok', source };

  const key = sharedPolicyRefKey(requested);
  const found = result.losses.find((item) => item.ref && sharedPolicyRefKey(item.ref) === key);
  return { status: 'lost', loss: found ?? loss('unavailable', requested) };
}

export type SharedPolicySourcesResult =
  | {
      status: 'ok';
      sources: SharedPolicySource[];
      /** One entry per selected ref that could not be read this time. */
      losses: SharedPolicyAccessLoss[];
    }
  | { status: 'aborted' };

/**
 * Re-reads a bounded selection for a search. Results are in selection order;
 * refs that lose access are omitted and reported in `losses`.
 *
 * Refs are grouped by room so each group is re-authorised with one current
 * `listArtifacts` call. Every ref then gets exactly one bounded read through
 * the injected reader. Nothing is cached between calls.
 *
 * The returned sources are ephemeral. Callers must keep them out of saved
 * `Knowledge`/question state and workspace exports; only the refs may live in
 * the app's unsaved UI state.
 */
export async function loadSharedPolicySources(
  actor: SharedPolicyActor,
  refs: readonly SharedPolicyRef[],
  options: SharedPolicyLoadOptions,
): Promise<SharedPolicySourcesResult> {
  const { reader, signal } = options;
  if (signal?.aborted) return { status: 'aborted' };

  const selected = normalizeSharedPolicyRefs(refs);
  if (!selected.length) return { status: 'ok', sources: [], losses: [] };
  if (!validActor(actor)) {
    return {
      status: 'ok',
      sources: [],
      losses: selected.map((ref) => loss('signed-out', ref)),
    };
  }

  const sourceByKey = new Map<string, SharedPolicySource>();
  const lossByKey = new Map<string, SharedPolicyAccessLoss>();

  const groups = new Map<string, SharedPolicyRef[]>();
  for (const ref of selected) {
    const group = groups.get(ref.roomId);
    if (group) group.push(ref);
    else groups.set(ref.roomId, [ref]);
  }

  await Promise.all(
    [...groups].map(async ([roomId, roomRefs]) => {
      let artifacts: SharedPolicyArtifact[];
      try {
        artifacts = await listSharedPolicyArtifacts(actor, roomId, signal);
      } catch (error) {
        if (signal?.aborted) return;
        const mapped = lossFor(error, null);
        // The listing itself failed authoritatively, so the actor lost the
        // room, not just one selected file. Only 403/404 is authoritative;
        // transient/unavailable failures keep the room listed.
        const roomDenied = mapped.reason === 'forbidden' || mapped.reason === 'missing';
        for (const ref of roomRefs) {
          lossByKey.set(sharedPolicyRefKey(ref), {
            ...mapped,
            ref,
            roomDenied,
            roomListed: false,
          });
        }
        return;
      }
      if (signal?.aborted) return;

      const byId = new Map(artifacts.map((artifact) => [artifact.id, artifact] as const));
      await Promise.all(
        roomRefs.map(async (ref) => {
          const artifact = byId.get(ref.artifactId);
          if (!artifact) {
            lossByKey.set(sharedPolicyRefKey(ref), {
              ...loss('missing', ref),
              roomListed: true,
            });
            return;
          }
          try {
            // Exactly one bounded read per ref, on every search/citation.
            const source = await readSharedPolicyArtifact(
              actor,
              ref,
              artifact.name.trim(),
              reader,
              signal,
            );
            sourceByKey.set(sharedPolicyRefKey(ref), source);
          } catch (error) {
            lossByKey.set(sharedPolicyRefKey(ref), {
              ...lossFor(error, ref),
              roomListed: true,
            });
          }
        }),
      );
    }),
  );

  if (signal?.aborted) return { status: 'aborted' };

  return {
    status: 'ok',
    sources: selected.flatMap((ref) => {
      const source = sourceByKey.get(sharedPolicyRefKey(ref));
      return source ? [source] : [];
    }),
    losses: selected.flatMap((ref) => {
      const item = lossByKey.get(sharedPolicyRefKey(ref));
      return item ? [item] : [];
    }),
  };
}
