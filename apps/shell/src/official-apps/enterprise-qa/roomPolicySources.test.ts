import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ApiError,
  type ApiCollaborationArtifact,
  type ApiCollaborationRoom,
} from '../../api/client';
import { bodyLimit } from '../text-evidence/source';
import {
  isSharedPolicyArtifact,
  isSharedPolicyRef,
  loadSharedPolicySource,
  loadSharedPolicySources,
  normalizeSharedPolicyRefs,
  sharedPolicyByteLimit,
  sharedPolicyRefKey,
  sharedPolicyRefLimit,
  sharedPolicySourceId,
  type SharedPolicyActor,
  type SharedPolicyReadPayload,
  type SharedPolicyReader,
  type SharedPolicyRef,
} from './roomPolicySources';

const createdAt = '2026-12-04T01:00:00Z';
const actor: SharedPolicyActor = {
  token: 'token-owner-org-a',
  orgId: 'org-a',
  userId: 'owner',
};

function uuid(index: number) {
  return `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
}

const artifactId = uuid(1);
const room: ApiCollaborationRoom = {
  id: 'room-1',
  name: '制度协作室',
  ownerId: 'owner',
  createdAt,
};
const artifact: ApiCollaborationArtifact = {
  id: artifactId,
  name: '通行办法.txt',
  sourceWorkspaceId: 'ws-1',
  sourcePath: 'private/never-used.txt',
  sharedBy: 'owner',
  createdAt,
};
const ref: SharedPolicyRef = { roomId: 'room-1', artifactId };
const defaultText = '规定：访客通行证｜需提前一天申请。';

/**
 * The jsdom environment's `TextEncoder` may return a `Uint8Array` from another
 * JS realm, which fails the injected reader's local `instanceof Uint8Array`
 * check. Re-wrap the encoded bytes with the test realm's constructor while
 * preserving the exact byte content and length.
 */
function encodedBytes(text: string) {
  return Uint8Array.from(new TextEncoder().encode(text));
}

type MockOptions = {
  rooms?: ApiCollaborationRoom[];
  roomsStatus?: number;
  artifactsByRoom?: Record<string, ApiCollaborationArtifact[]>;
  artifactsStatusByRoom?: Record<string, number>;
};

function installFetch(options: MockOptions = {}) {
  const calls: Array<{ path: string; method: string }> = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'https://os.example.test');
    calls.push({ path: url.pathname, method: init?.method ?? 'GET' });
    const match = /^\/v1\/orgs\/[^/]+\/collaboration-rooms(?:\/([^/]+)\/artifacts)?$/.exec(
      url.pathname,
    );
    if (!match) throw new Error(`Unexpected ${url.pathname}`);
    const roomId = match[1];
    if (!roomId) {
      return options.roomsStatus
        ? Response.json({ code: 'FORBIDDEN' }, { status: options.roomsStatus })
        : Response.json({ rooms: options.rooms ?? [room] });
    }
    const status = options.artifactsStatusByRoom?.[roomId];
    if (status) return Response.json({ code: 'FORBIDDEN' }, { status });
    const artifacts = options.artifactsByRoom?.[roomId] ?? (roomId === room.id ? [artifact] : []);
    return Response.json({ artifacts });
  });
  vi.stubGlobal('fetch', fetchMock);
  return { calls, fetchMock };
}

function artifactsCalls(calls: Array<{ path: string }>) {
  return calls.filter((call) => call.path.endsWith('/artifacts'));
}

type ReaderScript =
  | SharedPolicyReadPayload
  | ((ref: SharedPolicyRef) => SharedPolicyReadPayload | Promise<SharedPolicyReadPayload>);

function installReader(script: ReaderScript = { kind: 'text', text: defaultText }) {
  const calls: Array<{ actor: SharedPolicyActor; ref: SharedPolicyRef }> = [];
  const reader: SharedPolicyReader = async ({ actor: readActor, ref: readRef }) => {
    calls.push({ actor: readActor, ref: readRef });
    return typeof script === 'function' ? script(readRef) : script;
  };
  return { reader, calls };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('shared policy references', () => {
  it('derives a stable 43-character namespaced source id from the UUID artifact id', () => {
    const id = sharedPolicySourceId(ref);
    expect(id).toBe(`shared-${artifactId}`);
    expect(id).toHaveLength(43);
    expect(id).toMatch(/^shared-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(sharedPolicySourceId({ ...ref })).toBe(id);
    expect(sharedPolicySourceId({ roomId: 'room-1', artifactId: uuid(2) })).not.toBe(id);
  });

  it('deduplicates, validates and bounds refs at five', () => {
    const values = [
      ref,
      ref,
      { roomId: 'room-1', artifactId: uuid(2) },
      { roomId: 'room-1', artifactId: uuid(3) },
      { roomId: 'room-1', artifactId: uuid(4) },
      { roomId: 'room-1', artifactId: uuid(5) },
      { roomId: 'room-1', artifactId: uuid(6) },
      { roomId: '../escape', artifactId: uuid(7) },
      { roomId: 'https://example.test', artifactId: uuid(8) },
      { roomId: 'room-1', artifactId: '' },
    ];
    const selected = normalizeSharedPolicyRefs(values);
    expect(selected).toHaveLength(sharedPolicyRefLimit);
    expect(selected.map(sharedPolicyRefKey)).toEqual([
      sharedPolicyRefKey(ref),
      sharedPolicyRefKey({ roomId: 'room-1', artifactId: uuid(2) }),
      sharedPolicyRefKey({ roomId: 'room-1', artifactId: uuid(3) }),
      sharedPolicyRefKey({ roomId: 'room-1', artifactId: uuid(4) }),
      sharedPolicyRefKey({ roomId: 'room-1', artifactId: uuid(5) }),
    ]);
    expect(isSharedPolicyRef(values[7])).toBe(false);
    expect(isSharedPolicyRef(values[8])).toBe(false);
  });

  it('accepts only safe .txt/.md metadata names', () => {
    expect(isSharedPolicyArtifact(artifact)).toBe(true);
    expect(isSharedPolicyArtifact({ ...artifact, name: '流程说明.md' })).toBe(true);
    expect(isSharedPolicyArtifact({ ...artifact, name: '说明.pdf' })).toBe(false);
    expect(isSharedPolicyArtifact({ ...artifact, name: '../说明.txt' })).toBe(false);
    expect(isSharedPolicyArtifact({ ...artifact, name: 'sub/说明.txt' })).toBe(false);
    const urlName = { ...artifact, name: 'https://example.test/说明.txt' };
    expect(isSharedPolicyArtifact(urlName)).toBe(false);
    expect(isSharedPolicyArtifact({ ...artifact, name: '.hidden.txt' })).toBe(false);
    expect(isSharedPolicyArtifact({ ...artifact, id: '../artifact' })).toBe(false);
  });
});

describe('shared policy reads', () => {
  it('uses metadata titles and re-reads through the injected reader every time', async () => {
    const { calls } = installFetch();
    const { reader, calls: reads } = installReader();

    const first = await loadSharedPolicySource(actor, ref, { reader });
    expect(first.status).toBe('ok');
    if (first.status === 'ok') {
      expect(first.source.title).toBe('通行办法.txt');
      expect(first.source.title).not.toContain('private/never-used.txt');
      expect(first.source.body).toContain('需提前一天申请');
      expect(first.source.id).toBe(sharedPolicySourceId(ref));
      expect(first.source.ref).toEqual(ref);
    }

    const second = await loadSharedPolicySource(actor, ref, { reader });
    expect(second.status).toBe('ok');
    expect(reads).toHaveLength(2);
    expect(reads[0]).toEqual({ actor, ref });
    expect(calls.every((call) => call.method === 'GET')).toBe(true);
    expect(calls.some((call) => call.path.endsWith('/content'))).toBe(false);
  });

  it('does not enumerate every room for a single citation', async () => {
    const { calls } = installFetch();
    const { reader, calls: reads } = installReader();

    await loadSharedPolicySource(actor, ref, { reader });

    expect(reads).toHaveLength(1);
    // One room-artifact re-authorisation for the quoted ref, no room listing.
    expect(calls).toHaveLength(1);
    expect(calls[0]?.path).toBe('/v1/orgs/org-a/collaboration-rooms/room-1/artifacts');
  });

  it('refuses a denied artifact list without reading content', async () => {
    const { calls } = installFetch({ artifactsStatusByRoom: { 'room-1': 403 } });
    const { reader, calls: reads } = installReader();
    const result = await loadSharedPolicySource(actor, ref, { reader });
    expect(result.status).toBe('lost');
    if (result.status === 'lost') {
      expect(result.loss.reason).toBe('forbidden');
      expect(result.loss.message).toBe('当前账号无权读取所选共享文件。');
      expect(result.loss.message).not.toContain('FORBIDDEN');
      expect(result.loss.ref).toEqual(ref);
    }
    expect(reads).toHaveLength(0);
    expect(artifactsCalls(calls)).toHaveLength(1);
  });

  it('refuses a room the API no longer authorises without listing all rooms', async () => {
    const otherRef: SharedPolicyRef = { roomId: 'room-2', artifactId: uuid(2) };
    const { calls } = installFetch({ artifactsStatusByRoom: { 'room-2': 403 } });
    const { reader, calls: reads } = installReader();

    const result = await loadSharedPolicySource(actor, otherRef, { reader });

    expect(result.status).toBe('lost');
    if (result.status === 'lost') expect(result.loss.reason).toBe('forbidden');
    expect(reads).toHaveLength(0);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.path).toBe('/v1/orgs/org-a/collaboration-rooms/room-2/artifacts');
  });

  it('reports a deleted artifact as missing rather than using stale metadata', async () => {
    installFetch({ artifactsByRoom: { 'room-1': [] } });
    const { reader, calls: reads } = installReader();
    const result = await loadSharedPolicySource(actor, ref, { reader });
    expect(result.status).toBe('lost');
    if (result.status === 'lost') expect(result.loss.reason).toBe('missing');
    expect(reads).toHaveLength(0);
  });

  it('maps a reader provider failure without exposing provider text', async () => {
    installFetch();
    const { reader } = installReader(() => {
      throw new ApiError(404, 'NOT_FOUND', 'provider detail');
    });
    const result = await loadSharedPolicySource(actor, ref, { reader });
    expect(result.status).toBe('lost');
    if (result.status === 'lost') {
      expect(result.loss.reason).toBe('missing');
      expect(result.loss.message).not.toContain('provider detail');
    }
  });

  it('bounds oversized byte payloads before decoding', async () => {
    installFetch();
    const { reader } = installReader({
      kind: 'bytes',
      bytes: new Uint8Array(sharedPolicyByteLimit + 1),
    });
    const result = await loadSharedPolicySource(actor, ref, { reader });
    expect(result.status).toBe('lost');
    if (result.status === 'lost') expect(result.loss.reason).toBe('too-large');
  });

  it('rejects decoded text one character over the shared evidence limit', async () => {
    installFetch();

    const { reader: byteReader } = installReader({
      kind: 'bytes',
      bytes: encodedBytes('a'.repeat(bodyLimit + 1)),
    });
    const byteResult = await loadSharedPolicySources(actor, [ref], { reader: byteReader });
    expect(byteResult.status).toBe('ok');
    if (byteResult.status === 'ok') {
      expect(byteResult.sources).toHaveLength(0);
      expect(byteResult.losses).toHaveLength(1);
      expect(byteResult.losses[0]).toMatchObject({ ref, reason: 'too-large' });
    }

    const { reader: textReader } = installReader({
      kind: 'text',
      text: 'b'.repeat(bodyLimit + 1),
    });
    const textResult = await loadSharedPolicySources(actor, [ref], { reader: textReader });
    expect(textResult.status).toBe('ok');
    if (textResult.status === 'ok') {
      expect(textResult.sources).toHaveLength(0);
      expect(textResult.losses).toHaveLength(1);
      expect(textResult.losses[0]).toMatchObject({ ref, reason: 'too-large' });
    }
  });

  it('accepts realistic text exactly at the shared evidence limit', async () => {
    installFetch();
    const policyLine = '规定：访客通行证需提前一天申请。';
    const exactBody = policyLine
      .repeat(Math.ceil(bodyLimit / policyLine.length))
      .slice(0, bodyLimit);
    expect(exactBody).toHaveLength(bodyLimit);

    const { reader: byteReader } = installReader({
      kind: 'bytes',
      bytes: encodedBytes(exactBody),
    });
    const byteResult = await loadSharedPolicySource(actor, ref, { reader: byteReader });
    expect(byteResult.status).toBe('ok');
    if (byteResult.status === 'ok') {
      expect(byteResult.source.body).toBe(exactBody);
      expect(byteResult.source.body).toHaveLength(bodyLimit);
    }

    const { reader: textReader } = installReader({ kind: 'text', text: exactBody });
    const textResult = await loadSharedPolicySource(actor, ref, { reader: textReader });
    expect(textResult.status).toBe('ok');
    if (textResult.status === 'ok') {
      expect(textResult.source.body).toBe(exactBody);
      expect(textResult.source.body).toHaveLength(bodyLimit);
    }
  });

  it('rejects invalid UTF-8 and binary control bytes', async () => {
    installFetch();
    const { reader: invalidReader } = installReader({
      kind: 'bytes',
      bytes: new Uint8Array([0xc3, 0x28]),
    });
    const invalid = await loadSharedPolicySource(actor, ref, { reader: invalidReader });
    expect(invalid.status).toBe('lost');
    if (invalid.status === 'lost') expect(invalid.loss.reason).toBe('unsupported');

    const { reader: binaryReader } = installReader({
      kind: 'bytes',
      bytes: new Uint8Array([0x61, 0x00, 0x62]),
    });
    const binary = await loadSharedPolicySource(actor, ref, { reader: binaryReader });
    expect(binary.status).toBe('lost');
    if (binary.status === 'lost') expect(binary.loss.reason).toBe('unsupported');
  });

  it('rejects an unexpected reader payload instead of treating it as text', async () => {
    installFetch();
    const reader = (async () => ({
      kind: 'blob',
      blob: new Blob(['x']),
    })) as unknown as SharedPolicyReader;
    const result = await loadSharedPolicySource(actor, ref, { reader });
    expect(result.status).toBe('lost');
    if (result.status === 'lost') expect(result.loss.reason).toBe('unsupported');
  });

  it('drops in-flight same-account reads when the caller aborts', async () => {
    installFetch();
    let release!: (payload: SharedPolicyReadPayload) => void;
    let started!: () => void;
    const reading = new Promise<void>((resolve) => {
      started = () => resolve();
    });
    const reader: SharedPolicyReader = () => {
      started();
      return new Promise<SharedPolicyReadPayload>((resolve) => {
        release = resolve;
      });
    };
    const controller = new AbortController();
    const task = loadSharedPolicySource(actor, ref, { reader, signal: controller.signal });
    await reading;
    controller.abort();
    release({ kind: 'text', text: defaultText });

    await expect(task).resolves.toEqual({ status: 'aborted' });
  });

  it('returns readable refs and explicit access losses in selection order', async () => {
    const secondArtifact = { ...artifact, id: uuid(2), name: '流程.md' };
    installFetch({
      artifactsByRoom: { 'room-1': [artifact, secondArtifact], 'room-2': [] },
      artifactsStatusByRoom: { 'room-2': 403 },
    });
    const { reader, calls: reads } = installReader();
    const refs: SharedPolicyRef[] = [
      ref,
      { roomId: 'room-2', artifactId: uuid(2) },
      { roomId: 'room-1', artifactId: uuid(2) },
    ];
    const result = await loadSharedPolicySources(actor, refs, { reader });
    expect(result.status).toBe('ok');
    if (result.status === 'ok') {
      expect(result.sources.map((source) => source.ref)).toEqual([
        ref,
        { roomId: 'room-1', artifactId: uuid(2) },
      ]);
      expect(result.losses).toHaveLength(1);
      expect(result.losses[0]?.ref).toEqual({ roomId: 'room-2', artifactId: uuid(2) });
      expect(result.losses[0]?.reason).toBe('forbidden');
    }
    expect(reads).toHaveLength(2);
  });

  it('groups a batch by room and re-authorises each current room once', async () => {
    const secondArtifact = { ...artifact, id: uuid(2), name: '流程.md' };
    const thirdArtifact = { ...artifact, id: uuid(3), name: '考勤.md' };
    const { calls } = installFetch({
      artifactsByRoom: {
        'room-1': [artifact, secondArtifact],
        'room-2': [thirdArtifact],
      },
    });
    const { reader, calls: reads } = installReader((readRef) => ({
      kind: 'text',
      text: `正文 ${readRef.artifactId}`,
    }));
    const refs: SharedPolicyRef[] = [
      ref,
      { roomId: 'room-1', artifactId: uuid(2) },
      { roomId: 'room-2', artifactId: uuid(3) },
    ];

    const result = await loadSharedPolicySources(actor, refs, { reader });

    expect(result.status).toBe('ok');
    if (result.status === 'ok') expect(result.sources).toHaveLength(3);
    expect(reads).toHaveLength(3);
    expect(
      artifactsCalls(calls).filter(
        (call) => call.path === '/v1/orgs/org-a/collaboration-rooms/room-1/artifacts',
      ),
    ).toHaveLength(1);
    expect(
      artifactsCalls(calls).filter(
        (call) => call.path === '/v1/orgs/org-a/collaboration-rooms/room-2/artifacts',
      ),
    ).toHaveLength(1);
  });

  it('bounds a search read to at most five refs', async () => {
    const artifacts = Array.from({ length: 6 }, (_, index) => ({
      ...artifact,
      id: uuid(index + 1),
      name: `制度-${index + 1}.txt`,
    }));
    installFetch({
      artifactsByRoom: {
        'room-1': artifacts,
      },
    });
    const { reader, calls: reads } = installReader();
    const refs = artifacts.map((item) => ({ roomId: 'room-1', artifactId: item.id }));

    const result = await loadSharedPolicySources(actor, refs, { reader });

    expect(result.status).toBe('ok');
    if (result.status === 'ok') expect(result.sources).toHaveLength(sharedPolicyRefLimit);
    expect(reads).toHaveLength(sharedPolicyRefLimit);
  });

  it('does not cache content between searches', async () => {
    installFetch();
    const { reader, calls: reads } = installReader();
    await loadSharedPolicySources(actor, [ref], { reader });
    await loadSharedPolicySources(actor, [ref], { reader });
    expect(reads).toHaveLength(2);
  });

  it('returns signed-out losses without any request when the actor is incomplete', async () => {
    const { calls } = installFetch();
    const { reader, calls: reads } = installReader();
    const result = await loadSharedPolicySources(
      { token: '', orgId: 'org-a', userId: 'owner' },
      [ref],
      { reader },
    );
    expect(result.status).toBe('ok');
    if (result.status === 'ok') {
      expect(result.losses[0]?.reason).toBe('signed-out');
      expect(result.sources).toHaveLength(0);
    }
    expect(reads).toHaveLength(0);
    expect(calls).toHaveLength(0);
  });

  it('rejects a malformed ref without listing or reading', async () => {
    const { calls } = installFetch();
    const { reader, calls: reads } = installReader();
    const result = await loadSharedPolicySource(
      actor,
      { roomId: '../escape', artifactId } as SharedPolicyRef,
      { reader },
    );
    expect(result.status).toBe('lost');
    if (result.status === 'lost') expect(result.loss.reason).toBe('missing');
    expect(reads).toHaveLength(0);
    expect(calls).toHaveLength(0);
  });
});
