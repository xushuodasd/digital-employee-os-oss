import { webcrypto } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createManualRunIntent,
  type ManualRunIntentBeginResult,
  type ManualRunIntentPlan,
  type ManualRunIntentScope,
} from './manualRunIntent';

type FailureReason = 'scope' | 'crypto' | 'storage' | 'malformed' | 'planChanged' | 'missing';
type Ready = Extract<ManualRunIntentBeginResult, { ok: true }>;

const scope: ManualRunIntentScope = {
  orgId: 'org-1',
  userId: 'user-1',
  workspaceId: 'workspace-1',
  skill: 'daily-brief',
};

const spec = {
  topic: '制造业减排',
  sourcePath: '/data/bids.csv',
  recipient: 'ops@example.com',
};

const plan: ManualRunIntentPlan = { enabled: true, spec };

function expectReady(result: ManualRunIntentBeginResult): Ready {
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error(result.message);
  return result;
}

function expectFailure(result: ManualRunIntentBeginResult, reason: FailureReason): void {
  expect(result.ok).toBe(false);
  if (result.ok) throw new Error('expected a failed begin');
  expect(result.reason).toBe(reason);
}

function onlyStorageKey(): string {
  expect(sessionStorage.length).toBe(1);
  const key = sessionStorage.key(0);
  if (key === null) throw new Error('expected a stored intent');
  return key;
}

function denyingStorage(): Storage {
  const deny = () => {
    throw new Error('storage denied');
  };
  return {
    getItem: deny,
    setItem: deny,
    removeItem: deny,
    clear: deny,
    key: deny,
    length: 0,
  } as unknown as Storage;
}

beforeEach(() => {
  sessionStorage.clear();
  if (!globalThis.crypto?.subtle || typeof globalThis.crypto.randomUUID !== 'function') {
    vi.stubGlobal('crypto', webcrypto);
  }
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('createManualRunIntent', () => {
  it('has no storage effects until an explicit begin', () => {
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    const removeItem = vi.spyOn(Storage.prototype, 'removeItem');

    const intents = createManualRunIntent(scope);

    expect(setItem).not.toHaveBeenCalled();
    expect(removeItem).not.toHaveBeenCalled();
    expect(intents.read()).toBeNull();
    expect(setItem).not.toHaveBeenCalled();
    expect(removeItem).not.toHaveBeenCalled();
  });

  it('recovers the same UUID from a reconstructed helper in the same page', async () => {
    const first = expectReady(await createManualRunIntent(scope).begin(plan));
    expect(first.recovered).toBe(false);
    expect(first.durable).toBe(true);

    const reloaded = createManualRunIntent(scope);
    expect(reloaded.read()).toEqual(first.intent);

    const resumed = expectReady(await reloaded.begin(plan));
    expect(resumed.intent.idempotencyKey).toBe(first.intent.idempotencyKey);
    expect(resumed.intent.fingerprint).toBe(first.intent.fingerprint);
    expect(resumed.recovered).toBe(true);
    expect(resumed.durable).toBe(true);
  });

  it('treats trimmed and missing plan fields as the server-normalized values', async () => {
    const first = expectReady(
      await createManualRunIntent(scope).begin({
        enabled: true,
        spec: {
          topic: '  制造业减排  ',
          sourcePath: ' /data/bids.csv ',
          recipient: ' ops@example.com ',
        },
      }),
    );
    expect(first.expectedPlan).toEqual({
      enabled: true,
      spec: { topic: '制造业减排', sourcePath: '/data/bids.csv', recipient: 'ops@example.com' },
    });

    const second = expectReady(await createManualRunIntent(scope).begin(plan));
    expect(second.intent.idempotencyKey).toBe(first.intent.idempotencyKey);
    expect(second.recovered).toBe(true);

    sessionStorage.clear();
    const bare = expectReady(await createManualRunIntent(scope).begin({ enabled: true }));
    const empty = expectReady(
      await createManualRunIntent(scope).begin({
        enabled: true,
        spec: { topic: '', sourcePath: '', recipient: '' },
      }),
    );
    expect(empty.intent.idempotencyKey).toBe(bare.intent.idempotencyKey);
    expect(empty.recovered).toBe(true);
  });

  it('keeps FEFF content while trimming the server White_Space around a saved path', async () => {
    const feff = String.fromCharCode(0xfeff);
    const feffPlan = {
      enabled: true,
      spec: {
        topic: feff,
        sourcePath: feff + ' /data/bids.csv\t',
        recipient: feff + ' ops@example.com',
      },
    };
    const first = expectReady(await createManualRunIntent(scope).begin(feffPlan));
    // U+FEFF is not in Go's White_Space set, so the topic remains nonblank
    // and the leading FEFF on the path is content, not padding.
    expect(first.expectedPlan).toEqual({
      enabled: true,
      spec: {
        topic: feff,
        sourcePath: feff + ' /data/bids.csv',
        recipient: feff + ' ops@example.com',
      },
    });

    // The same true inputs (FEFF kept, trailing Go whitespace removed) recover
    // the same fingerprint and intent.
    const resumed = expectReady(
      await createManualRunIntent(scope).begin({
        ...feffPlan,
        spec: { ...feffPlan.spec, sourcePath: feff + ' /data/bids.csv ' },
      }),
    );
    expect(resumed.intent.idempotencyKey).toBe(first.intent.idempotencyKey);
    expect(resumed.intent.fingerprint).toBe(first.intent.fingerprint);
    expect(resumed.recovered).toBe(true);

    // JavaScript's wider trim (which also drops FEFF) would be a different plan.
    expectFailure(
      await createManualRunIntent(scope).begin({
        enabled: true,
        spec: { topic: '', sourcePath: ' /data/bids.csv', recipient: ' ops@example.com' },
      }),
      'planChanged',
    );
  });

  const changes: Array<[string, ManualRunIntentPlan]> = [
    ['topic', { enabled: true, spec: { ...spec, topic: '循环经济' } }],
    ['sourcePath', { enabled: true, spec: { ...spec, sourcePath: '/data/other.csv' } }],
    ['recipient', { enabled: true, spec: { ...spec, recipient: 'other@example.com' } }],
    ['enabled', { enabled: false, spec }],
  ];

  it.each(changes)(
    'refuses to replace a pending intent when %s changes',
    async (_label, changed) => {
      const intents = createManualRunIntent(scope);
      const first = expectReady(await intents.begin(plan));
      const storageKey = onlyStorageKey();
      const storedBefore = sessionStorage.getItem(storageKey);

      expectFailure(await intents.begin(changed), 'planChanged');
      expect(intents.read()).toEqual(first.intent);
      expect(sessionStorage.getItem(storageKey)).toBe(storedBefore);

      // A different plan can start only after an explicit, key-guarded clear.
      expect(intents.clear(first.intent.idempotencyKey)).toBe(true);
      expect(intents.read()).toBeNull();
      const second = expectReady(await intents.begin(changed));
      expect(second.recovered).toBe(false);
      expect(second.intent.idempotencyKey).not.toBe(first.intent.idempotencyKey);
      expect(second.intent.fingerprint).not.toBe(first.intent.fingerprint);
      expect(intents.read()).toEqual(second.intent);
    },
  );

  it('starts a changed plan only after the pending key is explicitly cleared', async () => {
    const intents = createManualRunIntent(scope);
    const first = expectReady(await intents.begin(plan));
    const changed: ManualRunIntentPlan = {
      ...plan,
      spec: { ...spec, topic: '循环经济' },
    };

    expectFailure(await intents.begin(changed), 'planChanged');
    expect(intents.clear('00000000-0000-4000-8000-000000000000')).toBe(false);
    expectFailure(await intents.begin(changed), 'planChanged');
    expect(intents.read()).toEqual(first.intent);

    expect(intents.clear(first.intent.idempotencyKey)).toBe(true);
    const second = expectReady(await intents.begin(changed));
    expect(second.recovered).toBe(false);
    expect(second.intent.idempotencyKey).not.toBe(first.intent.idempotencyKey);
  });

  it('keeps the same intent when only schedule fields change', async () => {
    const scheduled: ManualRunIntentPlan & {
      time: string;
      timezone: string;
      weekdays: number[];
    } = { ...plan, time: '06:15', timezone: 'Europe/Paris', weekdays: [1, 3] };

    const intents = createManualRunIntent(scope);
    const first = expectReady(await intents.begin(plan));
    const second = expectReady(await intents.begin(scheduled));

    expect(second.intent.idempotencyKey).toBe(first.intent.idempotencyKey);
    expect(second.recovered).toBe(true);
  });

  it('isolates intents by org, user, workspace and skill', async () => {
    const first = expectReady(await createManualRunIntent(scope).begin(plan));
    const variants: Array<[string, ManualRunIntentScope]> = [
      ['org', { ...scope, orgId: 'org-2' }],
      ['user', { ...scope, userId: 'user-2' }],
      ['workspace', { ...scope, workspaceId: 'workspace-2' }],
      ['skill', { ...scope, skill: 'csv-summary' }],
    ];

    for (const [, variant] of variants) {
      const intents = createManualRunIntent(variant);
      expect(intents.read()).toBeNull();
      const other = expectReady(await intents.begin(plan));
      expect(other.recovered).toBe(false);
      expect(other.intent.idempotencyKey).not.toBe(first.intent.idempotencyKey);
    }
  });

  it('reads malformed storage as absent, clears nothing and fails closed on begin', async () => {
    const intents = createManualRunIntent(scope);
    const first = expectReady(await intents.begin(plan));
    const storageKey = onlyStorageKey();
    sessionStorage.setItem(storageKey, '{not-json');

    const reloaded = createManualRunIntent(scope);
    expect(reloaded.read()).toBeNull();
    expect(reloaded.clear(first.intent.idempotencyKey)).toBe(false);
    expect(sessionStorage.getItem(storageKey)).toBe('{not-json');
    expectFailure(await reloaded.begin(plan), 'malformed');
    expect(sessionStorage.getItem(storageKey)).toBe('{not-json');

    // A matching memory copy keeps the already-started mounted attempt alive.
    const resumed = expectReady(await intents.begin(plan));
    expect(resumed.intent.idempotencyKey).toBe(first.intent.idempotencyKey);
    expect(resumed.recovered).toBe(true);
    expect(resumed.durable).toBe(false);

    expectFailure(
      await intents.begin({ ...plan, spec: { ...spec, topic: 'circular' } }),
      'planChanged',
    );
  });

  it('rejects records with an invalid UUID or fingerprint shape', async () => {
    const first = expectReady(await createManualRunIntent(scope).begin(plan));
    const storageKey = onlyStorageKey();
    sessionStorage.setItem(
      storageKey,
      JSON.stringify({ idempotencyKey: 'not-a-uuid', fingerprint: 'f'.repeat(63) }),
    );

    const reloaded = createManualRunIntent(scope);
    expect(reloaded.read()).toBeNull();
    expectFailure(await reloaded.begin(plan), 'malformed');
    expect(reloaded.clear(first.intent.idempotencyKey)).toBe(false);
    expect(sessionStorage.getItem(storageKey)).not.toBeNull();
  });

  it('fails explicitly when storage is unavailable and nothing was started', async () => {
    vi.stubGlobal('sessionStorage', denyingStorage());
    const intents = createManualRunIntent(scope);

    expect(intents.read()).toBeNull();
    expectFailure(await intents.begin(plan), 'storage');
    expect(sessionStorage.length).toBe(0);
  });

  it('preserves an already-started intent in memory when storage is later denied', async () => {
    const intents = createManualRunIntent(scope);
    const first = expectReady(await intents.begin(plan));
    vi.stubGlobal('sessionStorage', denyingStorage());

    const resumed = expectReady(await intents.begin(plan));
    expect(resumed.intent.idempotencyKey).toBe(first.intent.idempotencyKey);
    expect(resumed.recovered).toBe(true);
    expect(resumed.durable).toBe(false);

    // A changed plan still cannot replace the in-memory intent silently.
    expectFailure(
      await intents.begin({ ...plan, spec: { ...spec, topic: '循环经济' } }),
      'planChanged',
    );

    // A new page cannot recover the pending intent, so it must not send.
    const freshPage = createManualRunIntent(scope);
    expect(freshPage.read()).toBeNull();
    expectFailure(await freshPage.begin(plan), 'storage');

    expect(intents.clear('00000000-0000-4000-8000-000000000000')).toBe(false);
    expect(intents.clear(first.intent.idempotencyKey)).toBe(true);
    expect(intents.read()).toBeNull();
  });

  it('fails explicitly without WebCrypto and writes nothing', async () => {
    vi.stubGlobal('crypto', {});
    expectFailure(await createManualRunIntent(scope).begin(plan), 'crypto');
    expect(sessionStorage.length).toBe(0);
  });

  it('keeps the pending intent when the durable record cannot be removed', async () => {
    const intents = createManualRunIntent(scope);
    const first = expectReady(await intents.begin(plan));
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
      throw new Error('storage denied');
    });

    expect(intents.clear(first.intent.idempotencyKey)).toBe(false);
    expect(intents.read()).toEqual(first.intent);
    expect(sessionStorage.length).toBe(1);

    const resumed = expectReady(await intents.begin(plan));
    expect(resumed.intent.idempotencyKey).toBe(first.intent.idempotencyKey);
    expect(resumed.recovered).toBe(true);
  });

  it('fails closed when a stored intent cannot be compared without WebCrypto', async () => {
    expectReady(await createManualRunIntent(scope).begin(plan));
    vi.stubGlobal('crypto', {});
    expectFailure(await createManualRunIntent(scope).begin(plan), 'crypto');
  });

  it('does not let a late clear remove a newer intent', async () => {
    const intents = createManualRunIntent(scope);
    const first = expectReady(await intents.begin(plan));
    expect(intents.clear(first.intent.idempotencyKey)).toBe(true);

    const changed = expectReady(
      await intents.begin({ ...plan, spec: { ...spec, topic: '循环经济' } }),
    );

    expect(intents.clear(first.intent.idempotencyKey)).toBe(false);
    expect(sessionStorage.length).toBe(1);
    expect(intents.read()).toEqual(changed.intent);

    expect(intents.clear(changed.intent.idempotencyKey)).toBe(true);
    expect(intents.read()).toBeNull();
    expect(sessionStorage.length).toBe(0);
  });

  it('serializes concurrent identical begins across controllers into one UUID', async () => {
    const left = createManualRunIntent(scope);
    const right = createManualRunIntent(scope);

    const [leftResult, rightResult] = await Promise.all([left.begin(plan), right.begin(plan)]);
    const leftReady = expectReady(leftResult);
    const rightReady = expectReady(rightResult);

    expect(rightReady.intent.idempotencyKey).toBe(leftReady.intent.idempotencyKey);
    expect(rightReady.intent.fingerprint).toBe(leftReady.intent.fingerprint);
    expect([leftReady.recovered, rightReady.recovered].sort()).toEqual([false, true]);

    const stored = JSON.parse(sessionStorage.getItem(onlyStorageKey()) as string) as {
      idempotencyKey: string;
      fingerprint: string;
    };
    expect(stored).toEqual(leftReady.intent);
  });

  it('does not let a concurrent mismatching begin overwrite the winner', async () => {
    const left = createManualRunIntent(scope);
    const right = createManualRunIntent(scope);
    const changed: ManualRunIntentPlan = {
      ...plan,
      spec: { ...spec, topic: '循环经济' },
    };

    const results = await Promise.all([left.begin(plan), right.begin(changed)]);
    const succeeded = results.filter((result): result is Ready => result.ok);
    const failed = results.filter((result) => !result.ok);
    const winner = succeeded[0];
    const loser = failed[0];

    expect(succeeded).toHaveLength(1);
    expect(failed).toHaveLength(1);
    if (!winner || !loser) throw new Error('expected one successful and one failed begin');
    expectFailure(loser, 'planChanged');

    const stored = JSON.parse(sessionStorage.getItem(onlyStorageKey()) as string) as {
      idempotencyKey: string;
      fingerprint: string;
    };
    expect(stored).toEqual(winner.intent);
    expect(sessionStorage.length).toBe(1);
  });

  it('persists only the idempotency UUID and an opaque fingerprint', async () => {
    const secrets = ['secret-topic-9z', 'secret-path-9z', 'secret-recipient-9z'];
    expectReady(
      await createManualRunIntent(scope).begin({
        enabled: true,
        spec: {
          topic: secrets[0],
          sourcePath: secrets[1],
          recipient: secrets[2],
        },
      }),
    );

    const raw = sessionStorage.getItem(onlyStorageKey());
    expect(raw).not.toBeNull();
    const record = JSON.parse(raw as string) as Record<string, unknown>;
    expect(Object.keys(record).sort()).toEqual(['fingerprint', 'idempotencyKey']);
    expect(String(record.fingerprint)).toMatch(/^[0-9a-f]{64}$/);

    for (const forbidden of [
      ...secrets,
      'token',
      'Bearer',
      'queued',
      'enabled',
      'spec',
      'topic',
      'sourcePath',
      'recipient',
    ]) {
      expect(raw).not.toContain(forbidden);
    }
  });

  it('compares normalized fields and rejects intents from other scopes', async () => {
    const intents = createManualRunIntent(scope);
    const first = expectReady(await intents.begin(plan));

    expect(await intents.compare(first.intent, plan)).toBe(true);
    expect(
      await intents.compare(first.intent, {
        enabled: true,
        spec: {
          topic: '  制造业减排 ',
          sourcePath: '/data/bids.csv',
          recipient: 'ops@example.com',
        },
      }),
    ).toBe(true);
    expect(
      await intents.compare(first.intent, {
        enabled: true,
        spec: { ...spec, topic: 'changed' },
      }),
    ).toBe(false);
    expect(await intents.compare(first.intent, { enabled: false, spec })).toBe(false);

    const foreign = createManualRunIntent({ ...scope, userId: 'user-2' });
    expect(await foreign.compare(first.intent, plan)).toBe(false);
    expect(await foreign.compare({ idempotencyKey: 'not-a-uuid', fingerprint: 'nope' }, plan)).toBe(
      false,
    );
  });

  it('explicitly resumes only the expected key and never mints a replacement', async () => {
    const intents = createManualRunIntent(scope);
    const first = expectReady(await intents.begin(plan));
    const resumed = expectReady(
      await intents.begin(plan, { expectedKey: first.intent.idempotencyKey }),
    );
    expect(resumed.intent).toEqual(first.intent);
    expect(resumed.recovered).toBe(true);

    expect(intents.clear(first.intent.idempotencyKey)).toBe(true);
    const second = expectReady(await intents.begin(plan));

    // A different stored key is a mismatch, not permission to replace it.
    expectFailure(
      await intents.begin(plan, { expectedKey: first.intent.idempotencyKey }),
      'missing',
    );
    expect(intents.read()).toEqual(second.intent);
    expect(sessionStorage.length).toBe(1);

    // A changed plan still fails closed while the named key is current.
    expectFailure(
      await intents.begin(
        { ...plan, spec: { ...spec, topic: '循环经济' } },
        { expectedKey: second.intent.idempotencyKey },
      ),
      'planChanged',
    );
    expect(intents.read()).toEqual(second.intent);

    // Nothing visible: explicit resume reports missing and mints nothing.
    sessionStorage.clear();
    expectFailure(
      await createManualRunIntent(scope).begin(plan, {
        expectedKey: second.intent.idempotencyKey,
      }),
      'missing',
    );
    expect(sessionStorage.length).toBe(0);
  });

  it('rejects a malformed expected key without writing storage', async () => {
    const intents = createManualRunIntent(scope);
    expectFailure(await intents.begin(plan, { expectedKey: 'not-a-uuid' }), 'missing');
    expect(intents.read()).toBeNull();
    expect(sessionStorage.length).toBe(0);
  });

  it('replaces exactly the expected old key and refuses other keys', async () => {
    const intents = createManualRunIntent(scope);
    const first = expectReady(await intents.begin(plan));
    const changed: ManualRunIntentPlan = {
      ...plan,
      spec: { ...spec, topic: '循环经济' },
    };

    const replaced = expectReady(await intents.replace(first.intent.idempotencyKey, changed));
    expect(replaced.recovered).toBe(false);
    expect(replaced.intent.idempotencyKey).not.toBe(first.intent.idempotencyKey);
    expect(replaced.expectedPlan.spec.topic).toBe('循环经济');
    expect(intents.read()).toEqual(replaced.intent);
    expect(sessionStorage.length).toBe(1);

    // The old key can no longer replace the newer record.
    expectFailure(await intents.replace(first.intent.idempotencyKey, plan), 'missing');
    expect(intents.read()).toEqual(replaced.intent);

    expect(intents.clear(replaced.intent.idempotencyKey)).toBe(true);
    expectFailure(await intents.replace(replaced.intent.idempotencyKey, plan), 'missing');
    expect(intents.read()).toBeNull();
    expect(sessionStorage.length).toBe(0);
  });

  it('keeps a replacement in memory when storage becomes unreadable', async () => {
    const intents = createManualRunIntent(scope);
    const first = expectReady(await intents.begin(plan));
    vi.stubGlobal('sessionStorage', denyingStorage());

    const replaced = expectReady(await intents.replace(first.intent.idempotencyKey, plan));
    expect(replaced.intent.idempotencyKey).not.toBe(first.intent.idempotencyKey);
    expect(replaced.durable).toBe(false);
    expect(intents.read()).toEqual(replaced.intent);
    // A different page cannot verify the old key and must not mint.
    expectFailure(
      await createManualRunIntent(scope).replace(first.intent.idempotencyKey, plan),
      'missing',
    );
  });

  it('fails closed for an incomplete scope', async () => {
    const intents = createManualRunIntent({ ...scope, workspaceId: '' });
    expect(intents.read()).toBeNull();
    expectFailure(await intents.begin(plan), 'scope');
  });
});
