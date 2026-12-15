import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { BookOpen, FileSearch, Plus, Search, Trash2 } from 'lucide-react';
import { api } from '../../api/client';
import { useSessionStore } from '../../session/sessionStore';
import { newId } from '../../shell/id';
import { useOfficialAppState } from '../useOfficialAppState';
import { bodyLimit, sourceLimit } from '../text-evidence/source';
import type { TextSource } from '../text-evidence/source';
import { askKnowledge, decodeKnowledge, type Knowledge } from './knowledge';
import HumanHandoff from './HumanHandoff';
import SharedPolicySources, { type SharedPolicyDenial } from './SharedPolicySources';
import { enterpriseQaId } from './manifest';
import {
  loadSharedPolicySource,
  loadSharedPolicySources,
  normalizeSharedPolicyRefs,
  sharedPolicyByteLimit,
  sharedPolicyLossMessage,
  sharedPolicyRefKey,
  type SharedPolicyAccessLoss,
  type SharedPolicyActor,
  type SharedPolicyRef,
  type SharedPolicyReader,
  type SharedPolicySource,
} from './roomPolicySources';
import './knowledge.css';

type KnowledgeState = ReturnType<typeof useOfficialAppState<Knowledge>>;
const samples: TextSource[] = [
  {
    id: 'sample-access',
    title: '示例 · 园区通行办法',
    body: '规定：访客通行证｜由接待人在工作台提交访客预约，审批后可领取。\n适用：访客通行证｜工作日到访，接待人需在岗。\n咨询：访客通行证｜园区前台分机 8012。',
  },
  {
    id: 'sample-equipment',
    title: '示例 · 办公设备借用',
    body: '规定：设备借用｜从行政工单选择设备借用并填写归还日期。\n适用：设备借用｜借期最长七天。\n咨询：设备借用｜行政服务台分机 8110。',
  },
];
const labels = { rule: '规定', condition: '适用条件', contact: '咨询路径' };
const revealMargin = 8;

function scrollerFor(node: HTMLElement | null) {
  return node?.closest<HTMLElement>('.enterprise-qa') ?? null;
}

/**
 * Reveals the heading and cited line by scrolling only the app's own scroll
 * container. Focusing with `preventScroll` plus this bounded scroll keeps the
 * desktop shell from moving, even when the preview opens below the fold.
 */
function revealInScroller(scroller: HTMLElement | null, nodes: (HTMLElement | null)[]) {
  const targets = nodes.filter((node): node is HTMLElement => Boolean(node));
  if (!scroller || !targets.length) return;
  const bounds = scroller.getBoundingClientRect();
  if (!bounds.height) return;
  const top = Math.min(...targets.map((node) => node.getBoundingClientRect().top));
  const bottom = Math.max(...targets.map((node) => node.getBoundingClientRect().bottom));
  const visibleTop = bounds.top + revealMargin;
  const visibleBottom = bounds.bottom - revealMargin;
  if (top >= visibleTop && bottom <= visibleBottom) return;
  const delta =
    bottom - top <= visibleBottom - visibleTop
      ? top < visibleTop
        ? top - visibleTop
        : bottom - visibleBottom
      : top - visibleTop;
  const max = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
  scroller.scrollTop = Math.min(max, Math.max(0, scroller.scrollTop + delta));
}

/**
 * A cited line can sit deep inside the source list's own scroll box, so the
 * app scroller alone never exposes it. Reveal the line inside that list first
 * (bounded to the list's scroll range), then reveal the preview in the app
 * scroller. If the heading and the cited line cannot both fit, the line wins.
 */
function revealCitation(node: HTMLElement | null) {
  if (!node) return;
  const heading = node.querySelector<HTMLElement>('h3');
  const line = node.querySelector<HTMLElement>('li[data-highlight]');
  const list = line?.closest<HTMLElement>('.eq-source ol') ?? null;
  if (list && list.scrollHeight > list.clientHeight) {
    revealInScroller(list, [line]);
  }
  const scroller = scrollerFor(node);
  if (!scroller) return;
  const targets = [heading, line].filter((item): item is HTMLElement => Boolean(item));
  if (!targets.length) return;
  const bounds = scroller.getBoundingClientRect();
  if (!bounds.height) return;
  const top = Math.min(...targets.map((item) => item.getBoundingClientRect().top));
  const bottom = Math.max(...targets.map((item) => item.getBoundingClientRect().bottom));
  const bothFit = bottom - top <= bounds.height - revealMargin * 2;
  revealInScroller(scroller, bothFit || !line ? targets : [line]);
}

type SharedTurn =
  | { status: 'loading'; actorKey: string; question: string }
  | {
      status: 'ready';
      actorKey: string;
      question: string;
      sources: SharedPolicySource[];
      losses: SharedPolicyAccessLoss[];
    };

type SharedPreview = {
  actorKey: string;
  refKey: string;
} & (
  | { status: 'loading' }
  | { status: 'ready'; source: SharedPolicySource; snippet: number | undefined }
  | { status: 'lost'; message: string }
);

function sharedActorKey(actor: SharedPolicyActor) {
  return `${actor.token}\u0000${actor.orgId}\u0000${actor.userId}`;
}

/**
 * The only artifact read adapter used by the app. It asks the API client for a
 * bounded byte stream and re-wraps the result in this realm so the loader's
 * `Uint8Array` guard is deterministic.
 */
const sharedReader: SharedPolicyReader = async ({ actor, ref, signal }) => {
  const bytes = await api.readBoundedCollaborationArtifact(
    actor.token,
    actor.orgId,
    ref.roomId,
    ref.artifactId,
    sharedPolicyByteLimit,
    signal,
  );
  return { kind: 'bytes', bytes: Uint8Array.from(bytes) };
};

/**
 * Locates the cited line in freshly re-read text. The search-time line number
 * can shift when a policy is edited, so the exact evidence text wins and the
 * old line number is only a bounded fallback.
 */
function locateSnippetLine(body: string, line: number, text: string) {
  const lines = body.split(/\r\n|\r|\n/);
  const evidence = text.trim();
  if (evidence) {
    const index = lines.findIndex((item) => item.trim() === evidence);
    if (index >= 0) return index + 1;
  }
  return line <= lines.length ? line : undefined;
}

/**
 * Only an authoritative ACL answer invalidates cached metadata. A temporary
 * provider/network failure or an unusable text format must not lock a room
 * out; those losses keep their generic message but leave the picker intact.
 */
function isSharedPolicyDenial(loss: SharedPolicyAccessLoss) {
  return loss.reason === 'forbidden' || loss.reason === 'missing';
}

export default function App() {
  const state = useOfficialAppState(enterpriseQaId, decodeKnowledge);
  return (
    <div className="enterprise-qa">
      {state.data && state.scopeKey !== null ? (
        <KnowledgeDesk key={state.scopeKey} initial={state.data} state={state} />
      ) : (
        <section className="eq-placeholder">
          <h1>企业知识问答助手</h1>
          {state.error ? (
            <div role="alert">
              {state.error.message}{' '}
              <button type="button" onClick={() => void state.reload()}>
                重新加载
              </button>
            </div>
          ) : (
            <p role="status">
              {state.status === 'unavailable' ? '当前账号无法访问知识库。' : '正在读取知识库…'}
            </p>
          )}
        </section>
      )}
    </div>
  );
}

function KnowledgeDesk({ state, initial }: { state: KnowledgeState; initial: Knowledge }) {
  const [draft, setDraft] = useState(initial);
  const [query, setQuery] = useState(initial.question);
  const [document, setDocument] = useState({ title: '', body: '' });
  const [documentError, setDocumentError] = useState('');
  const [selected, setSelected] = useState<TextSource>();
  const [selectedLine, setSelectedLine] = useState<number>();
  const [sharedRefs, setSharedRefs] = useState<SharedPolicyRef[]>([]);
  const [sharedTurn, setSharedTurn] = useState<SharedTurn>();
  const [sharedPreview, setSharedPreview] = useState<SharedPreview>();
  // Authoritative denials follow the actor that observed them. They mask
  // picker metadata until a fresh read or an explicit room reload succeeds.
  // A denied room drops its cached name/files even if the picker stays open.
  const [sharedDenied, setSharedDenied] = useState<{
    actorKey: string;
    refs: SharedPolicyRef[];
    rooms: string[];
  }>();
  const preview = useRef<HTMLElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const opener = useRef<HTMLButtonElement | null>(null);
  const wasOpen = useRef(false);
  const restoreOnClose = useRef(false);
  const searchRequest = useRef<AbortController | null>(null);
  const searchGeneration = useRef(0);
  const citationRequest = useRef<AbortController | null>(null);
  const citationGeneration = useRef(0);
  const sharedRefsRef = useRef<SharedPolicyRef[]>(sharedRefs);
  const sharedPreviewRef = useRef<SharedPreview | undefined>(undefined);

  const token = useSessionStore((value) => value.token);
  const sessionUser = useSessionStore((value) => value.user);
  const actor: SharedPolicyActor | null =
    token && sessionUser ? { token, orgId: sessionUser.orgId, userId: sessionUser.id } : null;
  const actorKey = actor ? sharedActorKey(actor) : '';
  const actorKeyRef = useRef(actorKey);
  const lastActorKey = useRef(actorKey);
  actorKeyRef.current = actorKey;
  sharedRefsRef.current = sharedRefs;
  sharedPreviewRef.current = sharedPreview;

  const answer = draft.question ? askKnowledge(draft.sources, draft.question) : null;
  const dirty = JSON.stringify(draft) !== JSON.stringify(state.data);
  const busy = state.status === 'saving' || state.status === 'loading';
  const conflict = state.status === 'conflict' || state.error?.phase === 'load';

  const activeRefKeys = new Set(sharedRefs.map(sharedPolicyRefKey));
  const readyTurn =
    sharedTurn?.status === 'ready' &&
    sharedTurn.actorKey === actorKey &&
    sharedTurn.question === draft.question
      ? sharedTurn
      : undefined;
  const loadingTurn =
    sharedTurn?.status === 'loading' &&
    sharedTurn.actorKey === actorKey &&
    sharedTurn.question === draft.question &&
    activeRefKeys.size > 0;
  // Only refs the user still has selected may contribute content or titles.
  const sharedSources = readyTurn
    ? readyTurn.sources.filter((source) => activeRefKeys.has(sharedPolicyRefKey(source.ref)))
    : [];
  const sharedLosses = readyTurn
    ? readyTurn.losses.filter((loss) =>
        Boolean(loss.ref && activeRefKeys.has(sharedPolicyRefKey(loss.ref))),
      )
    : [];
  const sharedAnswer =
    readyTurn && sharedSources.length ? askKnowledge(sharedSources, readyTurn.question) : null;
  const visiblePreview =
    sharedPreview && sharedPreview.actorKey === actorKey && activeRefKeys.has(sharedPreview.refKey)
      ? sharedPreview
      : undefined;
  const previewOpen = Boolean(selected || visiblePreview);
  // This mask is render-derived, so a denial or an in-flight citation read
  // hides the stale quote/title before the browser paints another frame.
  const deniedSharedKeys =
    sharedDenied?.actorKey === actorKey
      ? new Set(sharedDenied.refs.map(sharedPolicyRefKey))
      : new Set<string>();
  const deniedSharedRooms = sharedDenied?.actorKey === actorKey ? sharedDenied.rooms : [];
  const pendingSharedKey =
    sharedPreview?.status === 'loading' &&
    sharedPreview.actorKey === actorKey &&
    activeRefKeys.has(sharedPreview.refKey)
      ? sharedPreview.refKey
      : undefined;
  const blockedSharedKeys = new Set(deniedSharedKeys);
  if (pendingSharedKey) blockedSharedKeys.add(pendingSharedKey);
  // Denied refs have no current authorisation. Transient/pending reads still
  // count: only an authoritative denial removes a source from the decision.
  const authorizedSharedSources = sharedSources.filter(
    (source) => !deniedSharedKeys.has(sharedPolicyRefKey(source.ref)),
  );
  // One status for the question, derived from the same private sources plus
  // every currently authorised shared source. Evidence is still rendered in
  // its original provenance groups; only the decision is unified.
  const unifiedAnswer = draft.question
    ? askKnowledge([...draft.sources, ...authorizedSharedSources], draft.question)
    : null;
  const localHandoffReason: 'review' | 'unanswered' | null =
    unifiedAnswer?.status === 'review' && draft.question.trim()
      ? 'review'
      : unifiedAnswer?.status === 'unanswered' && draft.question.trim()
        ? 'unanswered'
        : null;

  // A new account or token never inherits another actor's refs, results or
  // preview, even before the app-state subscription remounts this desk.
  useEffect(() => {
    if (lastActorKey.current === actorKey) return;
    lastActorKey.current = actorKey;
    searchGeneration.current += 1;
    citationGeneration.current += 1;
    searchRequest.current?.abort();
    searchRequest.current = null;
    citationRequest.current?.abort();
    citationRequest.current = null;
    sharedRefsRef.current = [];
    setSharedRefs([]);
    setSharedTurn(undefined);
    setSharedPreview(undefined);
    setSharedDenied(undefined);
  }, [actorKey]);

  useEffect(
    () => () => {
      searchRequest.current?.abort();
      citationRequest.current?.abort();
    },
    [],
  );

  useLayoutEffect(() => {
    if (previewOpen) {
      wasOpen.current = true;
      const node = preview.current;
      node?.focus({ preventScroll: true });
      revealCitation(node);
      return;
    }
    if (!wasOpen.current) return;
    wasOpen.current = false;
    if (!restoreOnClose.current) return;
    restoreOnClose.current = false;
    const origin = opener.current;
    opener.current = null;
    if (origin?.isConnected) {
      origin.focus({ preventScroll: true });
      revealInScroller(scrollerFor(origin), [origin]);
      return;
    }
    const fallback = search.current;
    fallback?.focus({ preventScroll: true });
    revealInScroller(scrollerFor(fallback), [fallback]);
  }, [previewOpen, selected, selectedLine, visiblePreview]);

  function abortSharedSearch() {
    searchGeneration.current += 1;
    searchRequest.current?.abort();
    searchRequest.current = null;
  }

  function clearSharedPreview() {
    citationGeneration.current += 1;
    citationRequest.current?.abort();
    citationRequest.current = null;
    setSharedPreview(undefined);
  }

  function changeSharedRefs(next: SharedPolicyRef[]) {
    const normalized = normalizeSharedPolicyRefs(next);
    sharedRefsRef.current = normalized;
    setSharedRefs(normalized);
    abortSharedSearch();
    clearSharedPreview();
    setSharedTurn(undefined);
    restoreOnClose.current = false;
  }

  function discardSharedSource(refKey: string, loss: SharedPolicyAccessLoss) {
    setSharedTurn((current) => {
      if (!current || current.status !== 'ready') return current;
      const present = current.sources.some((source) => sharedPolicyRefKey(source.ref) === refKey);
      if (!present) return current;
      return {
        ...current,
        sources: current.sources.filter((source) => sharedPolicyRefKey(source.ref) !== refKey),
        losses: [
          ...current.losses.filter((item) => !item.ref || sharedPolicyRefKey(item.ref) !== refKey),
          loss,
        ],
      };
    });
  }

  /**
   * Records an authoritative denial for the current actor. A room-level loss
   * also masks every selected ref in that room because the room's own listing
   * failed; an artifact-level loss masks only the reported refs.
   */
  function denySharedRefs(
    losses: readonly SharedPolicyAccessLoss[],
    requestActorKey: string,
    roomIds: readonly string[] = [],
  ) {
    const rooms = new Set<string>(roomIds);
    for (const loss of losses) {
      if (isSharedPolicyDenial(loss) && loss.roomDenied && loss.ref) {
        rooms.add(loss.ref.roomId);
      }
    }
    const refs = losses
      .filter(isSharedPolicyDenial)
      .map((item) => item.ref)
      .filter((ref): ref is SharedPolicyRef => Boolean(ref));
    if (rooms.size) {
      for (const ref of normalizeSharedPolicyRefs(sharedRefsRef.current)) {
        if (rooms.has(ref.roomId)) {
          refs.push({ roomId: ref.roomId, artifactId: ref.artifactId });
        }
      }
    }
    if (!refs.length && !rooms.size) return;
    setSharedDenied((current) => {
      const base = current?.actorKey === requestActorKey ? current : undefined;
      const baseRefs = base?.refs ?? [];
      const baseRooms = base?.rooms ?? [];
      const seen = new Set(baseRefs.map(sharedPolicyRefKey));
      const nextRefs = [...baseRefs];
      for (const ref of refs) {
        const key = sharedPolicyRefKey(ref);
        if (seen.has(key)) continue;
        seen.add(key);
        nextRefs.push({ roomId: ref.roomId, artifactId: ref.artifactId });
      }
      const nextRooms = [...baseRooms];
      for (const roomId of rooms) {
        if (!nextRooms.includes(roomId)) nextRooms.push(roomId);
      }
      if (nextRefs.length === baseRefs.length && nextRooms.length === baseRooms.length) {
        return current;
      }
      return { actorKey: requestActorKey, refs: nextRefs, rooms: nextRooms };
    });
  }

  /** Fresh authorised metadata/re-read is the only way a denial mask clears. */
  function releaseSharedDenials(
    recovered: (ref: SharedPolicyRef) => boolean,
    roomRecovered: (roomId: string) => boolean = () => false,
  ) {
    const currentActorKey = actorKeyRef.current;
    setSharedDenied((current) => {
      if (!current || current.actorKey !== currentActorKey) return current;
      const refs = current.refs.filter((ref) => !recovered(ref));
      const rooms = current.rooms.filter((roomId) => !roomRecovered(roomId));
      if (refs.length === current.refs.length && rooms.length === current.rooms.length) {
        return current;
      }
      return refs.length || rooms.length ? { ...current, refs, rooms } : undefined;
    });
  }

  /**
   * An authoritative picker listing (403/404, or a selected ref missing from a
   * successful listing) invalidates the same refs' cached answer and preview.
   * A response from a superseded actor is discarded instead of masking the
   * current actor's content.
   */
  function handleSharedDenial(denial: SharedPolicyDenial) {
    if (denial.actorKey !== actorKeyRef.current) return;
    const rooms = denial.roomDenied ? [denial.roomId] : [];
    // A failed room listing revokes every selected ref in that room, not just
    // the refs the picker happened to report.
    const selectedInRoom = rooms.length
      ? normalizeSharedPolicyRefs(sharedRefsRef.current).filter((ref) => rooms.includes(ref.roomId))
      : [];
    const deniedRefs = normalizeSharedPolicyRefs([...denial.refs, ...selectedInRoom]);
    if (!deniedRefs.length && !rooms.length) return;
    const losses = deniedRefs.map((ref) => ({
      ref,
      reason: denial.reason,
      message: sharedPolicyLossMessage(denial.reason),
      ...(denial.roomDenied ? { roomDenied: true } : {}),
    }));
    denySharedRefs(losses, denial.actorKey, rooms);
    // A room-only loss has no selected refs, so the current answer/preview is
    // unaffected.
    if (!losses.length) return;
    const deniedKeys = new Set(deniedRefs.map(sharedPolicyRefKey));
    const openPreview = sharedPreviewRef.current;
    if (
      openPreview &&
      openPreview.actorKey === denial.actorKey &&
      deniedKeys.has(openPreview.refKey)
    ) {
      citationGeneration.current += 1;
      citationRequest.current?.abort();
      citationRequest.current = null;
    }
    // A search read started before this denial may still resolve with the old
    // authorisation. Invalidate it too so a late body cannot release the mask.
    abortSharedSearch();
    // Settle a search that was waiting on that now-invalid read. Surviving refs
    // keep their selection; only the denied ones get the generic safe loss.
    setSharedTurn((current) => {
      if (!current || current.actorKey !== denial.actorKey || current.status !== 'loading') {
        return current;
      }
      return {
        status: 'ready',
        actorKey: current.actorKey,
        question: current.question,
        sources: [],
        losses,
      };
    });
    for (const item of losses) discardSharedSource(sharedPolicyRefKey(item.ref), item);
    setSharedPreview((current) => {
      if (
        !current ||
        current.actorKey !== denial.actorKey ||
        !deniedKeys.has(current.refKey) ||
        current.status === 'lost'
      ) {
        return current;
      }
      // The focused preview stays in place, but its old title, body and
      // snippet are replaced by the safe reason and handoff.
      return {
        actorKey: current.actorKey,
        refKey: current.refKey,
        status: 'lost',
        message: sharedPolicyLossMessage(denial.reason),
      };
    });
  }

  function startSharedSearch(question: string) {
    const requestActor = actor;
    const requestActorKey = actorKey;
    const refs = normalizeSharedPolicyRefs(sharedRefsRef.current);
    abortSharedSearch();
    const generation = searchGeneration.current;
    if (!requestActor || !refs.length) {
      setSharedTurn(undefined);
      return;
    }
    const requestedKeys = new Set(refs.map(sharedPolicyRefKey));
    const controller = new AbortController();
    searchRequest.current = controller;
    setSharedTurn({ status: 'loading', actorKey: requestActorKey, question });
    void loadSharedPolicySources(requestActor, refs, {
      reader: sharedReader,
      signal: controller.signal,
    })
      .then((result) => {
        if (controller.signal.aborted || searchGeneration.current !== generation) return;
        if (actorKeyRef.current !== requestActorKey || result.status === 'aborted') return;
        const latestKeys = new Set(
          normalizeSharedPolicyRefs(sharedRefsRef.current).map(sharedPolicyRefKey),
        );
        // A selection change invalidates the whole turn; never publish a
        // partially matching answer for refs the user no longer selected.
        if (
          latestKeys.size !== requestedKeys.size ||
          [...requestedKeys].some((key) => !latestKeys.has(key))
        ) {
          return;
        }
        const recovered = new Set(result.sources.map((source) => sharedPolicyRefKey(source.ref)));
        // A room whose listing succeeded is authorised again even if one of
        // its selected artifacts then failed to read. Only a loss that
        // actually came after a successful listing proves this; a transient
        // listing failure does not.
        const recoveredRooms = new Set(result.sources.map((source) => source.ref.roomId));
        for (const item of result.losses) {
          if (item.ref && item.roomListed) recoveredRooms.add(item.ref.roomId);
        }
        releaseSharedDenials(
          (ref) => recovered.has(sharedPolicyRefKey(ref)),
          (roomId) => recoveredRooms.has(roomId),
        );
        denySharedRefs(result.losses, requestActorKey);
        setSharedTurn({
          status: 'ready',
          actorKey: requestActorKey,
          question,
          sources: result.sources,
          losses: result.losses,
        });
      })
      .catch(() => {
        if (controller.signal.aborted || searchGeneration.current !== generation) return;
        if (actorKeyRef.current !== requestActorKey) return;
        setSharedTurn({
          status: 'ready',
          actorKey: requestActorKey,
          question,
          sources: [],
          losses: [],
        });
      })
      .finally(() => {
        if (searchRequest.current === controller) searchRequest.current = null;
      });
  }

  function openSource(source: TextSource, line: number | undefined, origin: HTMLButtonElement) {
    opener.current = origin;
    restoreOnClose.current = false;
    clearSharedPreview();
    setSelected(source);
    setSelectedLine(line);
  }

  function closeSource() {
    restoreOnClose.current = true;
    setSelected(undefined);
    setSelectedLine(undefined);
  }

  function closeSharedPreview() {
    restoreOnClose.current = true;
    clearSharedPreview();
  }

  function openSharedCitation(
    source: SharedPolicySource,
    line: number,
    text: string,
    origin: HTMLButtonElement,
  ) {
    if (!actor) return;
    const refKey = sharedPolicyRefKey(source.ref);
    if (!sharedRefsRef.current.some((item) => sharedPolicyRefKey(item) === refKey)) return;
    opener.current = origin;
    restoreOnClose.current = false;
    setSelected(undefined);
    setSelectedLine(undefined);
    citationGeneration.current += 1;
    const generation = citationGeneration.current;
    citationRequest.current?.abort();
    const controller = new AbortController();
    citationRequest.current = controller;
    const requestActorKey = actorKey;
    const requestActor = actor;
    // No previous title or body survives while re-authorisation is pending.
    setSharedPreview({
      actorKey: requestActorKey,
      refKey,
      status: 'loading',
    });
    void loadSharedPolicySource(requestActor, source.ref, {
      reader: sharedReader,
      signal: controller.signal,
    })
      .then((result) => {
        if (controller.signal.aborted || citationGeneration.current !== generation) return;
        if (actorKeyRef.current !== requestActorKey || result.status === 'aborted') return;
        const stillSelected = sharedRefsRef.current.some(
          (item) => sharedPolicyRefKey(item) === refKey,
        );
        if (!stillSelected) return;
        if (result.status === 'ok') {
          // A successful re-read re-authorised this room's listing too.
          releaseSharedDenials(
            (item) => sharedPolicyRefKey(item) === refKey,
            (roomId) => roomId === source.ref.roomId,
          );
          setSharedPreview({
            actorKey: requestActorKey,
            refKey,
            status: 'ready',
            source: result.source,
            snippet: locateSnippetLine(result.source.body, line, text),
          });
          return;
        }
        setSharedPreview({
          actorKey: requestActorKey,
          refKey,
          status: 'lost',
          message: result.loss.message || sharedPolicyLossMessage('unavailable'),
        });
        denySharedRefs([{ ...result.loss, ref: result.loss.ref ?? source.ref }], requestActorKey);
        discardSharedSource(refKey, result.loss);
      })
      .catch(() => {
        if (controller.signal.aborted || citationGeneration.current !== generation) return;
        if (actorKeyRef.current !== requestActorKey) return;
        const loss: SharedPolicyAccessLoss = {
          ref: source.ref,
          reason: 'unavailable',
          message: sharedPolicyLossMessage('unavailable'),
        };
        setSharedPreview({
          actorKey: requestActorKey,
          refKey,
          status: 'lost',
          message: loss.message,
        });
        discardSharedSource(refKey, loss);
      })
      .finally(() => {
        if (citationRequest.current === controller) citationRequest.current = null;
      });
  }

  function ask(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const normalized = query.trim();
    if (!normalized) return;
    setDraft({ ...draft, question: normalized });
    opener.current = null;
    restoreOnClose.current = false;
    setSelected(undefined);
    setSelectedLine(undefined);
    clearSharedPreview();
    startSharedSearch(normalized);
  }

  function addDocument(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (draft.sources.length >= sourceLimit) return;
    if (!document.title.trim() || !document.body.trim()) {
      setDocumentError('请补齐制度标题和正文。');
      return;
    }
    setDraft({
      ...draft,
      sources: [
        ...draft.sources,
        { id: newId(), title: document.title.trim(), body: document.body },
      ],
    });
    setDocument({ title: '', body: '' });
    setDocumentError('');
  }

  function removeDocument(id: string) {
    if (selected?.id === id) {
      restoreOnClose.current = true;
      setSelected(undefined);
      setSelectedLine(undefined);
    }
    setDraft({ ...draft, sources: draft.sources.filter((item) => item.id !== id) });
  }

  async function reload() {
    const latest = await state.reload();
    if (!latest) return;
    setDraft(latest);
    setQuery(latest.question);
    opener.current = null;
    restoreOnClose.current = false;
    setSelected(undefined);
    setSelectedLine(undefined);
    abortSharedSearch();
    clearSharedPreview();
    setSharedTurn(undefined);
  }

  return (
    <>
      <header className="eq-header">
        <div>
          <h1>企业知识问答助手</h1>
          <p>从当前制度中查找原文和办理依据。</p>
        </div>
        <button
          type="button"
          disabled={busy || conflict || !dirty}
          onClick={() => void state.save(draft)}
        >
          保存知识库
        </button>
        <p role="status" className="eq-save">
          {busy ? '正在处理…' : dirty ? '有未保存的更改' : state.revision ? '知识库已保存' : ''}
        </p>
        {state.error && (
          <div role="alert" className="eq-save">
            {state.error.message}
            {conflict && (
              <button type="button" disabled={busy} onClick={() => void reload()}>
                采用已保存版本
              </button>
            )}
          </div>
        )}
      </header>
      <form className="eq-search" onSubmit={ask}>
        <label>
          查找制度依据
          <input
            ref={search}
            value={query}
            maxLength={280}
            onChange={(event) => setQuery(event.currentTarget.value)}
            placeholder="例如：访客通行证怎么办理？"
            required
          />
        </label>
        <button type="submit" className="eq-primary">
          <Search aria-hidden="true" size={16} /> 查找
        </button>
      </form>
      <div className="eq-layout">
        <section className="eq-response" aria-label="制度答复">
          <h2>
            <FileSearch size={20} aria-hidden="true" /> 制度答复
          </h2>
          {draft.question && <p className="eq-question">{draft.question}</p>}
          {!answer && <p>输入办理事项或制度关键词。可先添加制度或使用示例。</p>}
          {unifiedAnswer?.status === 'unanswered' && (
            <p role="status">没有找到直接相关的条款。请补充制度原文，或咨询制度维护人。</p>
          )}
          {unifiedAnswer?.status === 'review' && (
            <p role="status" className="eq-warning">
              相关条款存在多个版本或适用范围。请对照原文并向制度维护人确认。
            </p>
          )}
          {answer?.evidence.map((item) => {
            const source = draft.sources.find(({ id }) => id === item.sourceId);
            if (!source) return null;
            return (
              <article key={item.anchor} data-kind={item.kind}>
                <h3>{labels[item.kind]}</h3>
                <p>{item.value}</p>
                <button
                  type="button"
                  className="eq-cite"
                  onClick={(event) => openSource(source, item.line, event.currentTarget)}
                >
                  {source.title} · 第 {item.line} 行
                </button>
              </article>
            );
          })}
          {loadingTurn && <p role="status">正在按当前权限读取共享制度…</p>}
          {(sharedSources.length > 0 || sharedLosses.length > 0) && (
            <section className="eq-shared" aria-label="共享制度答复">
              <h3>共享制度答复</h3>
              {sharedAnswer?.evidence.map((item) => {
                const source = sharedSources.find(({ id }) => id === item.sourceId);
                if (!source) return null;
                const blocked = blockedSharedKeys.has(sharedPolicyRefKey(source.ref));
                return (
                  <article key={item.anchor} data-kind={item.kind} data-shared="true">
                    <h3>{labels[item.kind]}</h3>
                    <p>{blocked ? null : item.value}</p>
                    <button
                      type="button"
                      className="eq-cite"
                      data-shared="true"
                      onClick={(event) =>
                        openSharedCitation(source, item.line, item.text, event.currentTarget)
                      }
                    >
                      {blocked
                        ? `共享制度 · 第 ${item.line} 行`
                        : `${source.title} · 共享制度 · 第 ${item.line} 行`}
                    </button>
                  </article>
                );
              })}
              {sharedLosses.length > 0 && (
                <p role="status" className="eq-warning">
                  {[...new Set(sharedLosses.map((loss) => loss.message))].join(' ')}
                </p>
              )}
              <p className="eq-shared-note">
                共享制度内容仅用于本次查找，不会保存，也不会发送到模型或转人工消息。
              </p>
            </section>
          )}
          {localHandoffReason && (
            <HumanHandoff question={draft.question} reason={localHandoffReason} />
          )}
          {selected && (
            <section ref={preview} className="eq-source" aria-label="制度原文" tabIndex={-1}>
              <header>
                <h3>{selected.title}</h3>
                <button type="button" onClick={closeSource}>
                  关闭原文
                </button>
              </header>
              <ol>
                {selected.body.split(/\r\n|\n|\r/).map((line, index) => (
                  <li key={index} data-highlight={selectedLine === index + 1 || undefined}>
                    {line || ' '}
                  </li>
                ))}
              </ol>
            </section>
          )}
          {visiblePreview && (
            <section ref={preview} className="eq-source" aria-label="共享制度原文" tabIndex={-1}>
              <header>
                <h3>
                  {visiblePreview.status === 'ready' ? visiblePreview.source.title : '共享制度'}
                </h3>
                <button type="button" onClick={closeSharedPreview}>
                  关闭原文
                </button>
              </header>
              {visiblePreview.status === 'loading' && (
                <p role="status">正在按当前权限读取共享制度…</p>
              )}
              {visiblePreview.status === 'lost' && (
                <>
                  <p role="alert" className="eq-warning">
                    {visiblePreview.message}
                  </p>
                  {draft.question.trim() && !localHandoffReason && (
                    <HumanHandoff question={draft.question} reason="review" />
                  )}
                </>
              )}
              {visiblePreview.status === 'ready' && (
                <ol>
                  {visiblePreview.source.body.split(/\r\n|\n|\r/).map((line, index) => (
                    <li
                      key={index}
                      data-highlight={visiblePreview.snippet === index + 1 || undefined}
                    >
                      {line || ' '}
                    </li>
                  ))}
                </ol>
              )}
            </section>
          )}
        </section>
        <aside className="eq-library" aria-label="制度文档">
          <h2>
            <BookOpen size={19} aria-hidden="true" /> 制度文档
          </h2>
          {draft.sources.length ? (
            <ul>
              {draft.sources.map((item) => (
                <li key={item.id}>
                  <button
                    type="button"
                    className="eq-doc-title"
                    onClick={(event) => openSource(item, undefined, event.currentTarget)}
                  >
                    {item.title}
                  </button>
                  <button
                    type="button"
                    className="eq-delete"
                    aria-label={`移除 ${item.title}`}
                    onClick={() => removeDocument(item.id)}
                  >
                    <Trash2 size={15} aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <button type="button" onClick={() => setDraft({ ...draft, sources: samples })}>
              载入示例制度
            </button>
          )}
          {draft.sources.length < sourceLimit ? (
            <form onSubmit={addDocument}>
              <label>
                制度标题
                <input
                  value={document.title}
                  maxLength={80}
                  onChange={(event) =>
                    setDocument({ ...document, title: event.currentTarget.value })
                  }
                  required
                />
              </label>
              <label>
                制度正文
                <textarea
                  value={document.body}
                  maxLength={bodyLimit}
                  onChange={(event) =>
                    setDocument({ ...document, body: event.currentTarget.value })
                  }
                  rows={5}
                  required
                />
              </label>
              <p>
                可按「规定：事项｜内容」标注条款。适用条件和咨询路径可分别用「适用」和「咨询」标注。
              </p>
              {documentError && <p role="alert">{documentError}</p>}
              <button type="submit">
                <Plus size={16} aria-hidden="true" /> 添加制度
              </button>
            </form>
          ) : (
            <p>这份知识库已包含 {sourceLimit} 份制度。</p>
          )}
          <SharedPolicySources
            token={token}
            user={sessionUser}
            refs={sharedRefs}
            onChange={changeSharedRefs}
            disabled={busy}
            maskedRefKeys={[...blockedSharedKeys]}
            deniedRoomIds={deniedSharedRooms}
            onAuthorized={(roomId) =>
              releaseSharedDenials(
                (ref) => ref.roomId === roomId,
                (id) => id === roomId,
              )
            }
            onRoomsAuthorized={(roomIds) =>
              releaseSharedDenials(
                () => false,
                (id) => roomIds.includes(id),
              )
            }
            onDenied={handleSharedDenial}
          />
        </aside>
      </div>
    </>
  );
}
