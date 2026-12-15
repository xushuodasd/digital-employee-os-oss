/**
 * Durable hand-off for a manual cloud-agent enqueue.
 *
 * A manual run is persisted only after the caller has an idempotency key to
 * POST. The stored record is deliberately tiny: the exact idempotency UUID and
 * one SHA-256 fingerprint of the plan fields the server uses to decide whether
 * two manual requests mean the same run. No plan, token, prompt, result, status
 * or response metadata is written to storage.
 *
 * Caller contract:
 *
 * 1. On mount, optionally call `read()` (synchronous, side-effect free) to know
 *    whether a previous manual run is pending. Never POST from a mount effect.
 * 2. On a manual action, call `begin(plan)` before POSTing. A successful
 *    `begin` is the only state that may be sent. `result.expectedPlan` is the
 *    normalized `{ enabled, spec }` pair to pass to the backend guard when the
 *    SDK supports it.
 * 3. Reuse `result.intent.idempotencyKey` for the POST. If the response is lost,
 *    a later `begin(plan)` in this tab recovers the same UUID. Begins for the
 *    same scope are serialized across controller instances in this tab, so two
 *    concurrent identical begins always recover one UUID.
 * 4. If the pending intent belongs to a different plan, `begin` fails with
 *    `planChanged` and leaves the pending intent untouched. An explicit resume
 *    of a key already shown to the user passes `{ expectedKey }`: it only
 *    recovers that exact key and never mints on a missing/mismatched record.
 *    A user-confirmed replacement uses `replace(expectedOldKey, newPlan)`,
 *    which swaps the key atomically under the same lock.
 * 5. After a successful POST, call `clear(result.intent.idempotencyKey)`. It is
 *    guarded by key, so a late completion cannot remove a newer intent.
 *
 * `begin` fails explicitly instead of guessing when the accepted intent could
 * not be preserved or recovered across an app reload. Callers must not POST
 * after a failed `begin`.
 */

export type ManualRunIntentScope = {
  orgId: string;
  userId: string;
  workspaceId: string;
  skill: string;
};

export type ManualRunIntentPlan = {
  enabled: boolean;
  spec?: {
    topic?: string;
    sourcePath?: string;
    recipient?: string;
  } | null;
};

/** Server-normalized fields compared by the optional backend guard. */
export type ManualRunExpectedPlan = {
  enabled: boolean;
  spec: {
    topic: string;
    sourcePath: string;
    recipient: string;
  };
};

export type ManualRunIntent = {
  idempotencyKey: string;
  fingerprint: string;
};

export type ManualRunIntentBeginResult =
  | {
      ok: true;
      intent: ManualRunIntent;
      expectedPlan: ManualRunExpectedPlan;
      /** True when the UUID came from an earlier begin in this tab. */
      recovered: boolean;
      /** True when the intent survives an app reload in this tab. */
      durable: boolean;
    }
  | {
      ok: false;
      reason: 'scope' | 'crypto' | 'storage' | 'malformed' | 'planChanged' | 'missing';
      message: string;
    };

export type ManualRunIntentBeginOptions = {
  /**
   * Explicit resume: recover only this UUID. Never mint a replacement when the
   * record is absent, malformed, unreadable or holds a different key.
   */
  expectedKey?: string;
};

export type ManualRunIntentController = {
  /** Synchronous, read-only parse/validation of the pending intent. */
  read(): ManualRunIntent | null;
  /** Explicit async decision point; callers must POST only when `ok`. */
  begin(
    plan: ManualRunIntentPlan,
    options?: ManualRunIntentBeginOptions,
  ): Promise<ManualRunIntentBeginResult>;
  /** Atomically swap exactly `expectedOldKey` for a fresh key for `plan`. */
  replace(expectedOldKey: string, plan: ManualRunIntentPlan): Promise<ManualRunIntentBeginResult>;
  /** Re-check a recovered intent against normalized plan fields. */
  compare(intent: ManualRunIntent, plan: ManualRunIntentPlan): Promise<boolean>;
  /** Same-key guarded removal; a newer intent is left untouched. */
  clear(idempotencyKey: string): boolean;
};

const STORAGE_PREFIX = 'deos:manual-run-intent:v1:';
const LOCK_REGISTRY_KEY = Symbol.for('deos:manual-run-intent:locks:v1');
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FINGERPRINT_PATTERN = /^[0-9a-f]{64}$/;

const MISSING_SCOPE_MESSAGE = '缺少手动运行所需的组织、用户、工作区或技能。';
const CRYPTO_MESSAGE = '当前浏览器无法生成安全的运行标识，请使用受支持的安全页面后重试。';
const STORAGE_MESSAGE = '无法安全保存手动运行标识，请刷新页面后重试。';
const MALFORMED_MESSAGE = '上次手动运行的本地标识已损坏，请刷新页面或清除会话数据后重试。';
const PLAN_CHANGED_MESSAGE =
  '上次手动运行仍在等待结果，但计划已更改。请先确认并清除待处理的运行标识，再重新开始。';
const MISSING_INTENT_MESSAGE = '上次手动运行的本地标识已不存在，请刷新运行记录后重试。';

type StoredIntent =
  | { kind: 'valid'; intent: ManualRunIntent }
  | { kind: 'none' }
  | { kind: 'malformed' }
  | { kind: 'unavailable' };

export function createManualRunIntent(scope: ManualRunIntentScope): ManualRunIntentController {
  // Keep the key and the fingerprint salt pinned to the same scope even if a
  // caller mutates the object it passed in.
  const currentScope: ManualRunIntentScope = {
    orgId: scope.orgId,
    userId: scope.userId,
    workspaceId: scope.workspaceId,
    skill: scope.skill,
  };
  const storageKey = storageKeyFor(currentScope);
  let mountedIntent: ManualRunIntent | null = null;

  function readStored(): StoredIntent {
    const storage = sessionStorageOrNull();
    if (!storage) return { kind: 'unavailable' };
    let raw: string | null;
    try {
      raw = storage.getItem(storageKey);
    } catch {
      return { kind: 'unavailable' };
    }
    if (raw === null) return { kind: 'none' };
    const intent = parseStoredIntent(raw);
    return intent ? { kind: 'valid', intent } : { kind: 'malformed' };
  }

  async function fingerprintMatches(
    intent: ManualRunIntent,
    expectedPlan: ManualRunExpectedPlan,
  ): Promise<boolean | null> {
    const fingerprint = await fingerprintFor(currentScope, intent.idempotencyKey, expectedPlan);
    return fingerprint === null ? null : fingerprint === intent.fingerprint;
  }

  async function freshIntent(expectedPlan: ManualRunExpectedPlan): Promise<ManualRunIntent | null> {
    const idempotencyKey = newIdempotencyKey();
    if (!idempotencyKey) return null;
    const fingerprint = await fingerprintFor(currentScope, idempotencyKey, expectedPlan);
    if (!fingerprint) return null;
    return { idempotencyKey, fingerprint };
  }

  async function beginLocked(
    expectedPlan: ManualRunExpectedPlan,
    expectedKey: string | null,
    replace: boolean,
  ): Promise<ManualRunIntentBeginResult> {
    // Minted at most once per begin and reused if a concurrent writer
    // disappears while we evaluate it.
    let candidate: ManualRunIntent | null = null;

    for (;;) {
      const stored = readStored();

      if (stored.kind === 'valid') {
        if (expectedKey && stored.intent.idempotencyKey !== expectedKey) {
          return unavailable('missing', MISSING_INTENT_MESSAGE);
        }
        if (replace) {
          if (!candidate) {
            const minted = await freshIntent(expectedPlan);
            if (!minted) return unavailable('crypto', CRYPTO_MESSAGE);
            candidate = minted;
          }
          // Re-read after the digest: the CAS only succeeds while the exact
          // old key is still the current record.
          const current = readStored();
          if (current.kind !== 'valid' || current.intent.idempotencyKey !== expectedKey) {
            return unavailable('missing', MISSING_INTENT_MESSAGE);
          }
          const storage = sessionStorageOrNull();
          if (!storage) return unavailable('storage', STORAGE_MESSAGE);
          try {
            storage.setItem(storageKey, JSON.stringify(candidate));
          } catch {
            return unavailable('storage', STORAGE_MESSAGE);
          }
          mountedIntent = candidate;
          return {
            ok: true,
            intent: candidate,
            expectedPlan,
            recovered: false,
            durable: true,
          };
        }

        const matches = await fingerprintMatches(stored.intent, expectedPlan);
        if (matches === null) return unavailable('crypto', CRYPTO_MESSAGE);
        if (!matches) {
          // Never replace a pending intent for another plan: its POST may
          // still be in flight. The caller must clear the known key first.
          // Re-read first so a record that moved during the compare is
          // re-evaluated rather than misreported as a plan change.
          const current = readStored();
          if (
            current.kind === 'valid' &&
            current.intent.idempotencyKey === stored.intent.idempotencyKey &&
            current.intent.fingerprint === stored.intent.fingerprint
          ) {
            return unavailable('planChanged', PLAN_CHANGED_MESSAGE);
          }
          continue;
        }

        // Re-read after the asynchronous compare. If the record moved,
        // evaluate the newer record rather than assume this one survived.
        const current = readStored();
        if (
          current.kind === 'valid' &&
          current.intent.idempotencyKey === stored.intent.idempotencyKey &&
          current.intent.fingerprint === stored.intent.fingerprint
        ) {
          mountedIntent = current.intent;
          return {
            ok: true,
            intent: current.intent,
            expectedPlan,
            recovered: true,
            durable: true,
          };
        }
        continue;
      }

      if (stored.kind === 'unavailable' || stored.kind === 'malformed') {
        if (mountedIntent && (!expectedKey || mountedIntent.idempotencyKey === expectedKey)) {
          if (replace) {
            const minted = await freshIntent(expectedPlan);
            if (!minted) return unavailable('crypto', CRYPTO_MESSAGE);
            mountedIntent = minted;
            if (stored.kind === 'malformed') {
              const storage = sessionStorageOrNull();
              if (!storage) return unavailable('storage', STORAGE_MESSAGE);
              try {
                storage.setItem(storageKey, JSON.stringify(minted));
              } catch {
                return unavailable('storage', STORAGE_MESSAGE);
              }
            }
            return {
              ok: true,
              intent: minted,
              expectedPlan,
              recovered: false,
              durable: stored.kind === 'malformed',
            };
          }
          const matches = await fingerprintMatches(mountedIntent, expectedPlan);
          if (matches === null) return unavailable('crypto', CRYPTO_MESSAGE);
          if (!matches) return unavailable('planChanged', PLAN_CHANGED_MESSAGE);
          return {
            ok: true,
            intent: mountedIntent,
            expectedPlan,
            recovered: true,
            durable: false,
          };
        }
        if (expectedKey) return unavailable('missing', MISSING_INTENT_MESSAGE);
        return stored.kind === 'unavailable'
          ? unavailable('storage', STORAGE_MESSAGE)
          : unavailable('malformed', MALFORMED_MESSAGE);
      }

      // Nothing visible. An explicit resume or replacement must never mint a
      // substitute for the key the caller named.
      if (expectedKey) return unavailable('missing', MISSING_INTENT_MESSAGE);

      // Mint directly, then synchronously re-read and publish in the same turn
      // so no other controller can slip between.
      if (!candidate) {
        const minted = await freshIntent(expectedPlan);
        if (!minted) return unavailable('crypto', CRYPTO_MESSAGE);
        candidate = minted;
      }

      const final = readStored();
      if (final.kind === 'none') {
        const storage = sessionStorageOrNull();
        if (!storage) return unavailable('storage', STORAGE_MESSAGE);
        try {
          storage.setItem(storageKey, JSON.stringify(candidate));
        } catch {
          return unavailable('storage', STORAGE_MESSAGE);
        }
        mountedIntent = candidate;
        return {
          ok: true,
          intent: candidate,
          expectedPlan,
          recovered: false,
          durable: true,
        };
      }
      // A record appeared while we awaited the digest. Loop to adopt it
      // when it is equivalent to this plan, or refuse to overwrite it.
    }
  }

  return {
    read() {
      if (scopeProblem(currentScope)) return null;
      const stored = readStored();
      if (stored.kind === 'valid') return stored.intent;
      if (stored.kind === 'none') return null;
      // A started in-memory intent is still the same mounted operation when
      // storage later becomes unavailable or unreadable.
      return mountedIntent;
    },

    async begin(plan, options = {}) {
      const problem = scopeProblem(currentScope);
      if (problem) return unavailable('scope', problem);
      if (options.expectedKey !== undefined && !isUuid(options.expectedKey)) {
        return unavailable('missing', MISSING_INTENT_MESSAGE);
      }
      const expectedPlan = normalizePlan(plan);
      // Every controller for this storage identity in this tab serializes the
      // read -> compare -> publish sequence. Without this, two begins can both
      // observe "none", mint different UUIDs while awaiting SHA-256, and the
      // later write would drop the intent the earlier caller already accepted.
      return withIntentLock(storageKey, () =>
        beginLocked(expectedPlan, options.expectedKey ?? null, false),
      );
    },

    async replace(expectedOldKey, plan) {
      const problem = scopeProblem(currentScope);
      if (problem) return unavailable('scope', problem);
      if (!isUuid(expectedOldKey)) return unavailable('missing', MISSING_INTENT_MESSAGE);
      return withIntentLock(storageKey, () =>
        beginLocked(normalizePlan(plan), expectedOldKey, true),
      );
    },

    async compare(intent, plan) {
      if (scopeProblem(currentScope) || !isStoredIntent(intent)) return false;
      const fingerprint = await fingerprintFor(
        currentScope,
        intent.idempotencyKey,
        normalizePlan(plan),
      );
      return fingerprint !== null && fingerprint === intent.fingerprint;
    },

    clear(idempotencyKey) {
      if (typeof idempotencyKey !== 'string' || !idempotencyKey) return false;
      let cleared = false;
      const stored = readStored();
      if (stored.kind === 'valid' && stored.intent.idempotencyKey === idempotencyKey) {
        const storage = sessionStorageOrNull();
        // The durable record cannot be removed right now; report failure
        // instead of pretending the intent is gone.
        if (!storage) return false;
        try {
          storage.removeItem(storageKey);
          cleared = true;
        } catch {
          return false;
        }
      }
      if (mountedIntent?.idempotencyKey === idempotencyKey) {
        mountedIntent = null;
        cleared = true;
      }
      return cleared;
    },
  };
}

function unavailable(
  reason: 'scope' | 'crypto' | 'storage' | 'malformed' | 'planChanged' | 'missing',
  message: string,
): ManualRunIntentBeginResult {
  return { ok: false, reason, message };
}

function scopeProblem(scope: ManualRunIntentScope): string | null {
  const values = [scope.orgId, scope.userId, scope.workspaceId, scope.skill];
  return values.some((value) => typeof value !== 'string' || value.length === 0)
    ? MISSING_SCOPE_MESSAGE
    : null;
}

function storageKeyFor(scope: ManualRunIntentScope): string {
  return (
    STORAGE_PREFIX + JSON.stringify([scope.orgId, scope.userId, scope.workspaceId, scope.skill])
  );
}

type LockRegistry = Map<string, Promise<void>>;

/**
 * The lock registry is anchored on `globalThis` by a `Symbol.for` key so that
 * independently constructed controllers - including duplicate copies of this
 * module in the same tab - coordinate on the same storage identity.
 */
function lockRegistry(): LockRegistry {
  const host = globalThis as unknown as Record<PropertyKey, unknown>;
  const existing = host[LOCK_REGISTRY_KEY];
  if (existing instanceof Map) return existing as LockRegistry;
  const registry: LockRegistry = new Map();
  host[LOCK_REGISTRY_KEY] = registry;
  return registry;
}

async function withIntentLock<T>(storageKey: string, task: () => Promise<T>): Promise<T> {
  const registry = lockRegistry();
  const previous = registry.get(storageKey) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  // Chained tails always resolve; only the task's own result can reject.
  const tail = previous.then(
    () => gate,
    () => gate,
  );
  registry.set(storageKey, tail);
  await previous.catch(() => undefined);
  try {
    return await task();
  } finally {
    release();
    if (registry.get(storageKey) === tail) registry.delete(storageKey);
  }
}

function sessionStorageOrNull(): Storage | null {
  try {
    return globalThis.sessionStorage ?? null;
  } catch {
    return null;
  }
}

function parseStoredIntent(raw: string): ManualRunIntent | null {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (!isStoredIntent(record)) return null;
  return { idempotencyKey: record.idempotencyKey, fingerprint: record.fingerprint };
}

function isStoredIntent(value: unknown): value is ManualRunIntent {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return (
    isUuid(record.idempotencyKey) &&
    typeof record.fingerprint === 'string' &&
    FINGERPRINT_PATTERN.test(record.fingerprint)
  );
}

function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_PATTERN.test(value);
}

function normalizePlan(plan: ManualRunIntentPlan): ManualRunExpectedPlan {
  const spec = plan?.spec;
  return {
    enabled: plan?.enabled === true,
    spec: {
      topic: normalizedText(spec?.topic),
      sourcePath: normalizedText(spec?.sourcePath),
      recipient: normalizedText(spec?.recipient),
    },
  };
}

/**
 * Go's strings.TrimSpace uses the Unicode White_Space property. JavaScript's
 * String#trim also removes U+FEFF (the BOM), which Go treats as content, so a
 * saved field that legitimately contains FEFF must keep it here too.
 */
const GO_WHITE_SPACE_EDGES = /^[\p{White_Space}]+|[\p{White_Space}]+$/gu;

/** Trims exactly the characters Go's strings.TrimSpace trims. */
export function trimServerSpace(value: string): string {
  return value.replace(GO_WHITE_SPACE_EDGES, '');
}

/** Matches the server's normalization: Go-trimmed strings, undefined as empty. */
function normalizedText(value: unknown): string {
  return typeof value === 'string' ? trimServerSpace(value) : '';
}

function newIdempotencyKey(): string | null {
  try {
    const cryptoApi = globalThis.crypto;
    if (typeof cryptoApi?.randomUUID !== 'function') return null;
    return cryptoApi.randomUUID();
  } catch {
    return null;
  }
}

async function fingerprintFor(
  scope: ManualRunIntentScope,
  idempotencyKey: string,
  plan: ManualRunExpectedPlan,
): Promise<string | null> {
  try {
    const subtle = globalThis.crypto?.subtle;
    if (!subtle) return null;
    // Scope plus the intent UUID make the fingerprint unique to this intent.
    // Only the four server-normalized plan fields participate, so time,
    // timezone and weekday-only edits keep retrying the same run.
    const salt = JSON.stringify([
      scope.orgId,
      scope.userId,
      scope.workspaceId,
      scope.skill,
      idempotencyKey,
    ]);
    const planVector = JSON.stringify([
      plan.enabled,
      plan.spec.topic,
      plan.spec.sourcePath,
      plan.spec.recipient,
    ]);
    const digest = await subtle.digest(
      'SHA-256',
      new TextEncoder().encode(`${salt}\n${planVector}`),
    );
    return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join(
      '',
    );
  } catch {
    return null;
  }
}
