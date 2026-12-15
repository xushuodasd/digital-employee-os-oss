#!/usr/bin/env node
// LOCAL synthetic order-arrival pilot for one explicit event.
//
// This is an isolated demo helper, not production code and not a new route. An
// operator preseeded exactly one disabled csv-summary plan:
//
//   enabled: false
//   spec:    { sourcePath: "qiyao-local-order-events/<event UUID>.csv",
//              topic: "", recipient: "" }
//
// The client only reads that plan. It never creates or updates a plan. For the
// requested event it accepts exactly one synthetic CSV fixture from
// <spool>/<event UUID>.csv, uploads it create-only, enqueues a manual csv-summary
// run with the event UUID as Idempotency-Key plus the server's expectedPlan
// precondition, waits for the run, and writes one no-clobber receipt. Blank
// topic and recipient keep the run model-free and mail-free.
//
// Security properties:
//   - --origin must be the canonical literal http://127.0.0.1:<port>. Requests
//     use node:http.request with a module-owned Agent and never global fetch,
//     redirects, the global dispatcher, or proxy environment variables, so the
//     bearer token can only reach the owned loopback origin. The origin is
//     validated and URL-pinned again at the request boundary.
//   - The token comes only from DEOS_LOCAL_ORDER_DEMO_TOKEN and is never logged.
//   - Error messages never include response bodies or source bytes.
//   - The event file must be a regular, bounded, non-symlink file with the exact
//     static fixture bytes; it is never modified or deleted.
//   - Upload uses If-None-Match: *; an existing source must have identical bytes.
//   - The receipt is published with an atomic no-clobber hard link.

import { createHash, randomUUID } from 'node:crypto';
import { constants as fsConstants } from 'node:fs';
import { link, lstat, mkdir, open, readFile, unlink } from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import process from 'node:process';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';

const SPOOL_STATE_DIR = '.local-order-report';
export const SYNTHETIC_ORDER_CSV =
  [
    'order_id,sku,quantity,unit_price_cents,status,created_at',
    'LOCAL-0001,SKU-001,1,1025,pending,2026-12-05T01:00:00Z',
    'LOCAL-0002,SKU-002,2,1050,paid,2026-12-05T02:00:00Z',
    'LOCAL-0003,SKU-003,3,1075,pending,2026-12-05T03:00:00Z',
  ].join('\n') + '\n';

const SYNTHETIC_ORDER_BYTES = Buffer.from(SYNTHETIC_ORDER_CSV, 'utf8');
const MAX_EVENT_BYTES = 64 * 1024;
const PLAN_SKILL = 'csv-summary';
const PILOT_DIRECTORY = 'qiyao-local-order-events';
const RECEIPTS_DIR = 'receipts';
const LOCK_FILE = 'pilot.lock';
const RECEIPT_SCHEMA = 'deos.local-order-report.receipt/v1';
const REQUEST_TIMEOUT_MS = 15 * 1000;
const UPLOAD_TIMEOUT_MS = 30 * 1000;
const DEFAULT_POLL_INTERVAL_MS = 250;
const DEFAULT_MAX_RUN_MS = 2 * 60 * 1000;
const TERMINAL_RUN_STATUSES = new Set(['failed', 'canceled', 'needs_review']);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const LOOPBACK_ORIGIN_RE = /^http:\/\/127\.0\.0\.1:([1-9][0-9]{0,4})$/;
const BODYLESS_STATUSES = new Set([204, 205, 304]);
const ORIGIN_ERROR = '--origin must be exactly http://127.0.0.1:<port>';

// Module-owned transport. Every request passes this Agent explicitly, so a
// replaced http.globalAgent, global dispatcher, or HTTP(S)_PROXY env cannot
// reroute the bearer token. `proxyEnv: false` is explicit on Node versions whose
// Agent understands that option; older versions ignore the unknown option.
const transportAgent = new http.Agent({
  keepAlive: false,
  proxyEnv: false,
});

const USAGE = `Usage: node scripts/local-order-report.mjs \\
  --event-id <uuid> --spool <private-directory> \\
  --origin http://127.0.0.1:<port> --org <uuid> --workspace <uuid> \\
  (--once | --watch) [--sample]

The token is read from DEOS_LOCAL_ORDER_DEMO_TOKEN and is never printed.
--sample atomically delivers the one built-in synthetic order fixture.
This local pilot uses a preseeded disabled csv-summary plan, never calls a model
and never sends external notices.`;

class PilotError extends Error {
  constructor(message) {
    super(message);
    this.name = 'PilotError';
  }
}

class HttpStatusError extends PilotError {
  constructor(status) {
    super(`api request failed (HTTP ${status})`);
    this.name = 'HttpStatusError';
    this.status = status;
  }
}

class StopError extends Error {
  constructor() {
    super('stopped');
    this.name = 'StopError';
  }
}

function blank(value) {
  return (
    value === undefined || value === null || (typeof value === 'string' && value.trim() === '')
  );
}

function isUuid(value) {
  return typeof value === 'string' && UUID_RE.test(value);
}

function hasControlOrSpace(value) {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x20 || code === 0x7f) return true;
  }
  return false;
}

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

export function pilotSourcePath(eventId) {
  if (!isUuid(eventId)) throw new Error('event id is not a UUID');
  return `${PILOT_DIRECTORY}/${eventId}.csv`;
}

export function receiptPath(spool, eventId) {
  return path.join(spool, SPOOL_STATE_DIR, RECEIPTS_DIR, `${eventId}.json`);
}

function eventFilePath(spool, eventId) {
  return path.join(spool, `${eventId}.csv`);
}

function loopbackTarget(value) {
  if (typeof value !== 'string' || !LOOPBACK_ORIGIN_RE.test(value)) {
    throw new Error(ORIGIN_ERROR);
  }
  const port = Number(LOOPBACK_ORIGIN_RE.exec(value)[1]);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error(ORIGIN_ERROR);
  }

  // Pin the exact serialized origin. URL parsing must not add credentials, a
  // path, a default port elision, or any other spelling of the same host.
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error(ORIGIN_ERROR);
  }
  if (
    url.protocol !== 'http:' ||
    url.hostname !== '127.0.0.1' ||
    url.origin !== value ||
    url.port !== String(port) ||
    url.username !== '' ||
    url.password !== '' ||
    url.pathname !== '/' ||
    url.search !== '' ||
    url.hash !== ''
  ) {
    throw new Error(ORIGIN_ERROR);
  }
  return { origin: url.origin, hostname: '127.0.0.1', port };
}

function parseOrigin(value) {
  return loopbackTarget(value).origin;
}

function parseUuidFlag(name, value) {
  const normalized = typeof value === 'string' ? value.toLowerCase() : '';
  if (!UUID_RE.test(normalized)) throw new Error(`${name} must be a UUID`);
  return normalized;
}

function validateBearerToken(token) {
  if (typeof token !== 'string' || token.length === 0 || token.trim() !== token) {
    throw new Error('DEOS_LOCAL_ORDER_DEMO_TOKEN must be set to a bearer token');
  }
  if (token.length > 8192 || hasControlOrSpace(token)) {
    throw new Error('DEOS_LOCAL_ORDER_DEMO_TOKEN is not a valid bearer token');
  }
  return token;
}

function readDemoToken(env) {
  return validateBearerToken(env.DEOS_LOCAL_ORDER_DEMO_TOKEN);
}

function validateConfig(config) {
  if (!config || typeof config !== 'object' || Array.isArray(config)) {
    throw new Error('config is required');
  }
  if (config.mode !== 'once' && config.mode !== 'watch') {
    throw new Error('config.mode must be once or watch');
  }
  if (typeof config.spool !== 'string' || config.spool === '') {
    throw new Error('config.spool is required');
  }
  // runPilot is exported, so callers can bypass parseArgs. Refuse a raw invalid
  // origin before any network or filesystem work.
  loopbackTarget(config.origin);
  if (!isUuid(config.eventId)) throw new Error('config.eventId must be a UUID');
  if (!isUuid(config.orgId)) throw new Error('config.orgId must be a UUID');
  if (!isUuid(config.workspaceId)) throw new Error('config.workspaceId must be a UUID');
  validateBearerToken(config.token);
  if (config.sample !== undefined && typeof config.sample !== 'boolean') {
    throw new Error('config.sample must be a boolean');
  }
}

export function parseArgs(argv, env = process.env) {
  const values = {
    eventId: undefined,
    spool: undefined,
    origin: undefined,
    orgId: undefined,
    workspaceId: undefined,
    once: false,
    watch: false,
    sample: false,
    help: false,
  };

  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    const nextValue = () => {
      index += 1;
      if (index >= argv.length) throw new Error(`missing value for ${argument}`);
      return argv[index];
    };
    switch (argument) {
      case '--event-id':
        values.eventId = nextValue();
        break;
      case '--spool':
        values.spool = nextValue();
        break;
      case '--origin':
        values.origin = nextValue();
        break;
      case '--org':
        values.orgId = nextValue();
        break;
      case '--workspace':
        values.workspaceId = nextValue();
        break;
      case '--once':
        values.once = true;
        break;
      case '--watch':
        values.watch = true;
        break;
      case '--sample':
        values.sample = true;
        break;
      case '-h':
      case '--help':
        values.help = true;
        break;
      default:
        throw new Error(`unknown argument: ${argument}`);
    }
  }

  if (values.help) return { help: true };
  if (!values.eventId) throw new Error('--event-id is required');
  if (!values.spool) throw new Error('--spool is required');
  if (!values.origin) throw new Error('--origin is required');
  if (!values.orgId) throw new Error('--org is required');
  if (!values.workspaceId) throw new Error('--workspace is required');
  if (values.once === values.watch) throw new Error('choose exactly one of --once or --watch');

  return {
    eventId: parseUuidFlag('--event-id', values.eventId),
    spool: path.resolve(values.spool),
    origin: parseOrigin(values.origin),
    orgId: parseUuidFlag('--org', values.orgId),
    workspaceId: parseUuidFlag('--workspace', values.workspaceId),
    mode: values.once ? 'once' : 'watch',
    sample: values.sample,
    token: readDemoToken(env),
  };
}

async function cancelBody(response) {
  try {
    await response.body?.cancel();
  } catch {
    // The response is already closed or was never readable.
  }
}

function isAbortError(error) {
  return Boolean(
    error &&
    (error.name === 'AbortError' || error.name === 'TimeoutError' || error.code === 'ABORT_ERR'),
  );
}

function headerValue(headers, name) {
  const wanted = name.toLowerCase();
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === wanted) return headers[key];
  }
  return undefined;
}

function requestPath(value) {
  if (
    typeof value !== 'string' ||
    !value.startsWith('/') ||
    value.startsWith('//') ||
    hasControlOrSpace(value)
  ) {
    throw new PilotError('api request path is invalid');
  }
  return value;
}

class LoopbackResponse {
  constructor(incoming, method, release) {
    this.status = incoming.statusCode ?? 0;
    this.ok = this.status >= 200 && this.status < 300;
    this.headers = {
      get: (name) => {
        if (typeof name !== 'string') return null;
        const value = incoming.headers[name.toLowerCase()];
        return Array.isArray(value) ? value.join(', ') : (value ?? null);
      },
    };

    if (method === 'HEAD' || BODYLESS_STATUSES.has(this.status)) {
      // 204/205/304 (and HEAD) have no body; do not try to wrap or read one.
      // Resume so the parser completes and the non-keepalive socket is cleaned up.
      this.body = null;
      incoming.resume();
      release();
    } else {
      this.body = Readable.toWeb(incoming);
      incoming.once('end', release);
      incoming.once('close', release);
      incoming.once('error', release);
    }
  }

  async text() {
    if (!this.body) return '';
    const reader = this.body.getReader();
    const chunks = [];
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(Buffer.from(value));
      }
    } catch (error) {
      if (error instanceof PilotError || error instanceof StopError) throw error;
      throw new PilotError('api response body could not be read');
    }
    return Buffer.concat(chunks).toString('utf8');
  }
}

async function send(config, method, pathname, options = {}) {
  const { body, headers = {}, timeoutMs = REQUEST_TIMEOUT_MS, signal } = options;

  // Revalidate at the request boundary. runPilot is exported and receives a
  // caller-owned object, so pin the literal origin and token again for every
  // request instead of trusting an earlier check.
  const target = loopbackTarget(config?.origin);
  const token = validateBearerToken(config?.token);
  const urlPath = requestPath(pathname);
  if (typeof method !== 'string' || !/^[A-Z]+$/.test(method)) {
    throw new PilotError('api request method is invalid');
  }
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new PilotError('api request timeout is invalid');
  }
  if (signal?.aborted) throw new StopError();

  const requestHeaders = { ...headers, authorization: `Bearer ${token}` };
  if (body !== undefined && headerValue(requestHeaders, 'content-length') === undefined) {
    requestHeaders['content-length'] = String(
      Buffer.isBuffer(body) ? body.length : Buffer.byteLength(body),
    );
  }

  return await new Promise((resolve, reject) => {
    let request;
    let incoming;
    let settled = false;
    let timedOut = false;
    let released = false;

    // The timeout stays armed until the response body has ended, errored, or
    // been canceled, so a slow body cannot outlive the request deadline.
    const timer = setTimeout(() => {
      timedOut = true;
      const error = new PilotError('api request timed out');
      if (incoming) incoming.destroy(error);
      else request?.destroy(error);
    }, timeoutMs);

    const onAbort = () => {
      const error = new StopError();
      if (incoming) incoming.destroy(error);
      else request?.destroy(error);
    };

    const release = () => {
      if (released) return;
      released = true;
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
    };

    const fail = (error) => {
      if (settled) return;
      settled = true;
      release();
      reject(error);
    };

    if (signal) signal.addEventListener('abort', onAbort, { once: true });

    try {
      request = http.request(
        {
          protocol: 'http:',
          hostname: target.hostname,
          port: target.port,
          method,
          path: urlPath,
          headers: requestHeaders,
          // The explicit module-owned agent is the only transport. node:http
          // never follows redirects and never consults a proxy here.
          agent: transportAgent,
        },
        (response) => {
          incoming = response;
          // Observe late transport errors; the adapter forwards them to the
          // body reader instead of letting an unhandled 'error' crash.
          response.once('error', () => {});
          const adapter = new LoopbackResponse(response, method, release);
          settled = true;
          resolve(adapter);
        },
      );
    } catch {
      fail(new PilotError('api request failed'));
      return;
    }

    request.once('error', (error) => {
      if (settled) return;
      if (signal?.aborted) fail(new StopError());
      else if (timedOut || isAbortError(error)) fail(new PilotError('api request timed out'));
      else fail(new PilotError('api request failed'));
    });
    request.once('close', () => {
      if (settled || incoming) return;
      fail(
        signal?.aborted
          ? new StopError()
          : timedOut
            ? new PilotError('api request timed out')
            : new PilotError('api request failed'),
      );
    });

    request.end(body);
  });
}

async function requireAuthorized(response) {
  if (response.status !== 401) return;
  await cancelBody(response);
  throw new PilotError('api session expired');
}

async function requestJson(config, method, pathname, options = {}) {
  const { body, headers = {}, signal, timeoutMs } = options;
  const requestHeaders = { ...headers };
  let encodedBody;
  if (body !== undefined) {
    requestHeaders['content-type'] = 'application/json';
    encodedBody = JSON.stringify(body);
  }

  const response = await send(config, method, pathname, {
    body: encodedBody,
    headers: requestHeaders,
    signal,
    timeoutMs,
  });
  await requireAuthorized(response);
  if (!response.ok) {
    const status = response.status;
    await cancelBody(response);
    throw new HttpStatusError(status);
  }

  const text = await response.text();
  if (text === '') return null;
  try {
    return JSON.parse(text);
  } catch {
    throw new PilotError('api returned an invalid JSON response');
  }
}

async function readRemoteSource(config, pathname, signal) {
  const response = await send(config, 'GET', pathname, { signal });
  await requireAuthorized(response);
  if (!response.ok) {
    const status = response.status;
    await cancelBody(response);
    throw new HttpStatusError(status);
  }

  const declaredLength = Number(response.headers.get('content-length'));
  if (Number.isFinite(declaredLength) && declaredLength > MAX_EVENT_BYTES) {
    await cancelBody(response);
    throw new PilotError('remote source exceeds the size limit');
  }

  const reader = response.body?.getReader();
  if (!reader) throw new PilotError('remote source could not be read');
  const chunks = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_EVENT_BYTES) {
        await reader.cancel().catch(() => {});
        throw new PilotError('remote source exceeds the size limit');
      }
      chunks.push(Buffer.from(value));
    }
  } catch (error) {
    if (signal?.aborted) throw new StopError();
    if (error instanceof PilotError) throw error;
    throw new PilotError('remote source could not be read');
  }
  return Buffer.concat(chunks);
}

function plansPath(config) {
  return `/v1/orgs/${config.orgId}/workspaces/${config.workspaceId}/agent/plans`;
}

function runsPath(config) {
  return `/v1/orgs/${config.orgId}/workspaces/${config.workspaceId}/agent/runs`;
}

function runPath(config, runId) {
  return `${runsPath(config)}/${encodeURIComponent(runId)}`;
}

function contentPath(config, sourcePath) {
  return `/v1/orgs/${config.orgId}/workspaces/${config.workspaceId}/content?path=${encodeURIComponent(sourcePath)}`;
}

async function verifyWorkspace(config, signal, log) {
  const user = await requestJson(config, 'GET', '/v1/me', { signal });
  if (!user || typeof user !== 'object' || !isUuid(user.id) || user.orgId !== config.orgId) {
    throw new PilotError('authenticated account does not match the configured organization');
  }
  if (!blank(user.status) && user.status !== 'active') {
    throw new PilotError('authenticated account is not active');
  }

  const workspace = await requestJson(
    config,
    'GET',
    `/v1/orgs/${config.orgId}/workspaces/${config.workspaceId}`,
    { signal },
  );
  if (
    !workspace ||
    typeof workspace !== 'object' ||
    workspace.id !== config.workspaceId ||
    workspace.orgId !== config.orgId
  ) {
    throw new PilotError('workspace identity does not match the configured UUIDs');
  }
  if (workspace.kind !== 'personal' || workspace.ownerUserId !== user.id) {
    throw new PilotError('workspace is not an owned personal workspace');
  }
  log(`verified workspace ${config.workspaceId} on the loopback origin`);
}

async function readPilotPlan(config, signal) {
  const plans = await requestJson(config, 'GET', plansPath(config), { signal });
  if (!plans || !Array.isArray(plans.items)) {
    throw new PilotError('api returned an invalid plan list');
  }

  const plan = plans.items.find((item) => item && item.skill === PLAN_SKILL);
  if (!plan) throw new PilotError('csv-summary plan is missing from the workspace');
  if (plan.enabled !== false) throw new PilotError('csv-summary plan must be preseeded disabled');
  if (!blank(plan.orgId) && plan.orgId !== config.orgId) {
    throw new PilotError('csv-summary plan belongs to another organization');
  }
  if (!blank(plan.workspaceId) && plan.workspaceId !== config.workspaceId) {
    throw new PilotError('csv-summary plan belongs to another workspace');
  }

  const spec = plan.spec;
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) {
    throw new PilotError('csv-summary plan has an invalid spec');
  }
  if (spec.sourcePath !== pilotSourcePath(config.eventId)) {
    throw new PilotError('csv-summary plan does not point to this event source');
  }
  if (!blank(spec.topic) || !blank(spec.recipient)) {
    throw new PilotError('csv-summary plan must have a blank topic and recipient');
  }
}

function expectedRun(config) {
  return {
    orgId: config.orgId,
    workspaceId: config.workspaceId,
    eventId: config.eventId,
    sourcePath: pilotSourcePath(config.eventId),
  };
}

function validateRun(run, expected) {
  if (!run || typeof run !== 'object' || !isUuid(run.id)) {
    throw new PilotError('api did not return a valid run');
  }
  if (run.orgId !== expected.orgId || run.workspaceId !== expected.workspaceId) {
    throw new PilotError('run does not belong to the configured workspace');
  }
  if (run.skill !== PLAN_SKILL || run.trigger !== 'manual') {
    throw new PilotError('run is not a manual csv-summary run');
  }
  if (run.clientKey !== expected.eventId) {
    throw new PilotError('run idempotency key does not match the event');
  }
  const spec = run.spec;
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) {
    throw new PilotError('run is missing its frozen spec');
  }
  if (spec.sourcePath !== expected.sourcePath) {
    throw new PilotError('run source does not match the event source');
  }
  if (!blank(spec.topic) || !blank(spec.recipient)) {
    throw new PilotError('run spec must have a blank topic and recipient');
  }
}

function validateAcceptedRun(run) {
  if (run.status !== 'succeeded') {
    throw new PilotError('run did not succeed');
  }
  if (!blank(run.error)) throw new PilotError('succeeded run carries an error');
  const result = run.result;
  if (!result || typeof result !== 'object' || Array.isArray(result)) {
    throw new PilotError('succeeded run is missing its result');
  }
  if (result.path !== `agent-runs/${run.id}.md`) {
    throw new PilotError('run result path is not the deterministic artifact path');
  }
  const delivery = result.deliveryStatus ?? run.deliveryStatus;
  if (!blank(delivery) && delivery !== 'skipped') {
    throw new PilotError('run result reports an external delivery');
  }
}

async function ensureRemoteSource(config, event, signal, log) {
  const sourcePath = pilotSourcePath(config.eventId);
  const pathname = contentPath(config, sourcePath);
  const response = await send(config, 'POST', pathname, {
    body: event.bytes,
    headers: {
      'content-type': 'application/octet-stream',
      'if-none-match': '*',
    },
    timeoutMs: UPLOAD_TIMEOUT_MS,
    signal,
  });
  await requireAuthorized(response);

  if (response.status === 204) {
    await cancelBody(response);
    log(`event ${config.eventId}: source created (create-only)`);
    return;
  }

  if (response.status === 412) {
    await cancelBody(response);
    const remote = await readRemoteSource(config, pathname, signal);
    if (remote.length !== event.bytes.length || !remote.equals(event.bytes)) {
      throw new PilotError('remote source already exists with different bytes');
    }
    log(`event ${config.eventId}: source already present with matching bytes`);
    return;
  }

  const status = response.status;
  await cancelBody(response);
  throw new HttpStatusError(status);
}

async function enqueueRun(config, expected, signal) {
  const run = await requestJson(config, 'POST', runsPath(config), {
    body: {
      skill: PLAN_SKILL,
      expectedPlan: {
        enabled: false,
        spec: { sourcePath: expected.sourcePath },
      },
    },
    headers: { 'idempotency-key': expected.eventId },
    signal,
  });
  validateRun(run, expected);
  return run;
}

function sleep(milliseconds, signal) {
  if (!signal) return new Promise((resolve) => setTimeout(resolve, milliseconds));
  if (signal.aborted) return Promise.reject(new StopError());
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new StopError());
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, milliseconds);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

async function waitForRun(config, initialRun, expected, options) {
  const { signal, pollIntervalMs, maxRunMs } = options;
  const deadline = Date.now() + maxRunMs;
  let run = initialRun;

  for (;;) {
    validateRun(run, expected);
    if (run.status === 'succeeded') {
      validateAcceptedRun(run);
      return run;
    }
    if (TERMINAL_RUN_STATUSES.has(run.status)) {
      throw new PilotError('run ended in a terminal non-success state');
    }
    if (run.status !== 'queued' && run.status !== 'running') {
      throw new PilotError('run returned an unknown status');
    }
    if (Date.now() >= deadline) throw new PilotError('timed out waiting for the run');

    await sleep(pollIntervalMs, signal);
    try {
      run = await requestJson(config, 'GET', runPath(config, initialRun.id), { signal });
    } catch (error) {
      if (error instanceof HttpStatusError && (error.status === 404 || error.status >= 500)) {
        await sleep(pollIntervalMs, signal);
        continue;
      }
      throw error;
    }
  }
}

async function ensurePrivateDirectory(directory, label) {
  let stats;
  try {
    stats = await lstat(directory);
  } catch (error) {
    if (error.code !== 'ENOENT') throw new PilotError(`${label} cannot be inspected`);
  }

  if (!stats) {
    try {
      await mkdir(directory, { recursive: true, mode: 0o700 });
      stats = await lstat(directory);
    } catch {
      throw new PilotError(`${label} cannot be created`);
    }
  }

  if (stats.isSymbolicLink()) throw new PilotError(`${label} must not be a symbolic link`);
  if (!stats.isDirectory()) throw new PilotError(`${label} must be a real directory`);
  if (process.platform !== 'win32' && (stats.mode & 0o077) !== 0) {
    throw new PilotError(`${label} must be private (mode 0700)`);
  }
}

async function acquireLock(stateDir) {
  const lockPath = path.join(stateDir, LOCK_FILE);
  let handle;
  try {
    handle = await open(lockPath, 'wx', 0o600);
  } catch (error) {
    if (error.code === 'EEXIST') {
      throw new PilotError('another local order pilot is using this spool');
    }
    throw new PilotError('pilot lock cannot be created');
  }

  try {
    await handle.writeFile(
      `${JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() })}\n`,
    );
    await handle.sync();
  } catch {
    await handle.close().catch(() => {});
    await unlink(lockPath).catch(() => {});
    throw new PilotError('pilot lock cannot be written');
  }
  await handle.close().catch(() => {});

  return async () => {
    await unlink(lockPath).catch(() => {});
  };
}

async function waitForEventFile(filePath, signal, pollIntervalMs) {
  for (;;) {
    let stats;
    try {
      stats = await lstat(filePath);
    } catch (error) {
      if (error.code !== 'ENOENT') throw new PilotError('event file cannot be inspected');
    }
    if (stats) {
      if (stats.isSymbolicLink()) throw new PilotError('event file must not be a symbolic link');
      if (!stats.isFile()) throw new PilotError('event file must be a regular file');
      return;
    }
    await sleep(pollIntervalMs, signal);
  }
}

async function readEventFile(filePath) {
  let linkStats;
  try {
    linkStats = await lstat(filePath);
  } catch (error) {
    if (error.code === 'ENOENT') throw new PilotError('event file was not found in the spool');
    throw new PilotError('event file cannot be inspected');
  }
  if (linkStats.isSymbolicLink()) throw new PilotError('event file must not be a symbolic link');
  if (!linkStats.isFile()) throw new PilotError('event file must be a regular file');
  if (linkStats.size <= 0 || linkStats.size > MAX_EVENT_BYTES) {
    throw new PilotError('event file has an unsupported size');
  }

  const noFollow = process.platform === 'win32' ? 0 : (fsConstants.O_NOFOLLOW ?? 0);
  let handle;
  try {
    handle = await open(filePath, fsConstants.O_RDONLY | noFollow);
  } catch (error) {
    if (error.code === 'ENOENT') throw new PilotError('event file was not found in the spool');
    if (error.code === 'ELOOP') throw new PilotError('event file must not be a symbolic link');
    throw new PilotError('event file cannot be opened');
  }

  try {
    const before = await handle.stat();
    if (!before.isFile() || before.size <= 0 || before.size > MAX_EVENT_BYTES) {
      throw new PilotError('event file has an unsupported size');
    }
    if (
      linkStats.ino &&
      before.ino &&
      (linkStats.ino !== before.ino || linkStats.dev !== before.dev)
    ) {
      throw new PilotError('event file changed while it was opened');
    }

    const bytes = Buffer.alloc(before.size);
    let offset = 0;
    while (offset < before.size) {
      const { bytesRead } = await handle.read(bytes, offset, before.size - offset, offset);
      if (bytesRead === 0) break;
      offset += bytesRead;
    }
    const after = await handle.stat();
    if (offset !== before.size || after.size !== before.size || after.mtimeMs !== before.mtimeMs) {
      throw new PilotError('event file changed while it was read');
    }
    if (!bytes.equals(SYNTHETIC_ORDER_BYTES)) {
      throw new PilotError('event file is not the supported synthetic fixture');
    }
    return { bytes, sha256: sha256(bytes) };
  } catch (error) {
    if (error instanceof PilotError) throw error;
    throw new PilotError('event file cannot be read');
  } finally {
    await handle.close().catch(() => {});
  }
}

async function ensureSample(spool, eventId, log) {
  const finalPath = eventFilePath(spool, eventId);
  let existing = null;
  try {
    existing = await lstat(finalPath);
  } catch (error) {
    if (error.code !== 'ENOENT') throw new PilotError('sample file cannot be inspected');
  }

  if (existing) {
    if (existing.isSymbolicLink() || !existing.isFile()) {
      throw new PilotError('sample file path is not a regular file');
    }
    await readEventFile(finalPath);
    return;
  }

  const temporaryPath = path.join(spool, `.${eventId}.${randomUUID()}.partial`);
  let handle;
  try {
    handle = await open(temporaryPath, 'wx', 0o600);
    await handle.writeFile(SYNTHETIC_ORDER_BYTES);
    await handle.sync();
  } catch {
    if (handle) await handle.close().catch(() => {});
    await unlink(temporaryPath).catch(() => {});
    throw new PilotError('sample file cannot be written');
  }
  await handle.close().catch(() => {});

  try {
    await link(temporaryPath, finalPath);
  } catch (error) {
    if (error.code !== 'EEXIST') {
      await unlink(temporaryPath).catch(() => {});
      throw new PilotError('sample file cannot be published atomically');
    }
    try {
      await readEventFile(finalPath);
    } catch (inspectError) {
      await unlink(temporaryPath).catch(() => {});
      throw inspectError;
    }
  }
  await unlink(temporaryPath).catch(() => {});
  log(`event ${eventId}: sample fixture delivered atomically`);
}

async function readReceipt(receiptsDir, eventId) {
  const filePath = path.join(receiptsDir, `${eventId}.json`);
  let stats;
  try {
    stats = await lstat(filePath);
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw new PilotError('receipt cannot be inspected');
  }
  if (stats.isSymbolicLink() || !stats.isFile()) {
    throw new PilotError('receipt must be a regular file');
  }
  if (stats.size > 16 * 1024) throw new PilotError('receipt is too large');

  let receipt;
  try {
    receipt = JSON.parse(await readFile(filePath, 'utf8'));
  } catch {
    throw new PilotError('receipt is not valid JSON');
  }
  if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt)) {
    throw new PilotError('receipt shape is invalid');
  }
  return receipt;
}

function receiptMatches(receipt, config, event) {
  return (
    receipt.schema === RECEIPT_SCHEMA &&
    receipt.origin === config.origin &&
    receipt.orgId === config.orgId &&
    receipt.workspaceId === config.workspaceId &&
    receipt.eventId === config.eventId &&
    receipt.sourcePath === pilotSourcePath(config.eventId) &&
    receipt.sourceSha256 === event.sha256 &&
    receipt.sourceBytes === event.bytes.length &&
    isUuid(receipt.runId)
  );
}

async function verifyExistingReceipt(config, receiptsDir, event, signal, log) {
  const receipt = await readReceipt(receiptsDir, config.eventId);
  if (!receipt) return null;
  if (!receiptMatches(receipt, config, event)) {
    throw new PilotError('existing receipt does not match this event');
  }

  const expected = expectedRun(config);
  const run = await requestJson(config, 'GET', runPath(config, receipt.runId), { signal });
  validateRun(run, expected);
  validateAcceptedRun(run);
  const receiptSpec = receipt.runSpec;
  if (
    receipt.runStatus !== run.status ||
    receipt.resultPath !== run.result.path ||
    !receiptSpec ||
    typeof receiptSpec !== 'object' ||
    Array.isArray(receiptSpec) ||
    receiptSpec.sourcePath !== expected.sourcePath ||
    !blank(receiptSpec.topic) ||
    !blank(receiptSpec.recipient)
  ) {
    throw new PilotError('existing receipt does not match the remote run');
  }

  log(`event ${config.eventId}: receipt already present; verified run ${run.id}`);
  return run;
}

async function writeReceipt(receiptsDir, eventId, receipt) {
  const finalPath = path.join(receiptsDir, `${eventId}.json`);
  const temporaryPath = path.join(receiptsDir, `.${eventId}.${randomUUID()}.tmp`);
  let handle;
  try {
    handle = await open(temporaryPath, 'wx', 0o600);
    await handle.writeFile(`${JSON.stringify(receipt, null, 2)}\n`, 'utf8');
    await handle.sync();
  } catch {
    if (handle) await handle.close().catch(() => {});
    await unlink(temporaryPath).catch(() => {});
    throw new PilotError('receipt cannot be written');
  }
  await handle.close().catch(() => {});

  try {
    await link(temporaryPath, finalPath);
  } catch (error) {
    if (error.code === 'EEXIST') {
      const existing = await readReceipt(receiptsDir, eventId).catch(() => null);
      if (
        existing &&
        existing.sourceSha256 === receipt.sourceSha256 &&
        existing.runId === receipt.runId
      ) {
        return;
      }
      throw new PilotError('receipt already exists');
    }
    throw new PilotError('receipt cannot be published atomically');
  } finally {
    await unlink(temporaryPath).catch(() => {});
  }
}

async function processEvent(config, receiptsDir, signal, log, options) {
  const filePath = eventFilePath(config.spool, config.eventId);
  const event = await readEventFile(filePath);

  const existing = await verifyExistingReceipt(config, receiptsDir, event, signal, log);
  if (existing) return { accepted: false, reused: true, runId: existing.id };

  await readPilotPlan(config, signal);
  log(`event ${config.eventId}: using the preseeded disabled csv-summary plan`);

  await ensureRemoteSource(config, event, signal, log);
  const expected = expectedRun(config);
  const queued = await enqueueRun(config, expected, signal);
  log(`event ${config.eventId}: queued run ${queued.id}`);

  const accepted = await waitForRun(config, queued, expected, {
    signal,
    pollIntervalMs: options.pollIntervalMs,
    maxRunMs: options.maxRunMs,
  });

  const receipt = {
    schema: RECEIPT_SCHEMA,
    origin: config.origin,
    orgId: config.orgId,
    workspaceId: config.workspaceId,
    eventId: config.eventId,
    sourcePath: expected.sourcePath,
    sourceSha256: event.sha256,
    sourceBytes: event.bytes.length,
    runId: accepted.id,
    runSpec: accepted.spec,
    runStatus: accepted.status,
    resultPath: accepted.result.path,
    acceptedAt: new Date().toISOString(),
  };
  await writeReceipt(receiptsDir, config.eventId, receipt);
  log(`event ${config.eventId}: accepted run ${accepted.id}; receipt written`);
  return { accepted: true, reused: false, runId: accepted.id };
}

export async function runPilot(config, options = {}) {
  validateConfig(config);

  const {
    signal,
    log = () => {},
    pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
    maxRunMs = DEFAULT_MAX_RUN_MS,
  } = options;
  if (!Number.isFinite(pollIntervalMs) || pollIntervalMs <= 0) {
    throw new Error('pollIntervalMs must be positive');
  }
  if (!Number.isFinite(maxRunMs) || maxRunMs <= 0) {
    throw new Error('maxRunMs must be positive');
  }

  await ensurePrivateDirectory(config.spool, 'spool');
  const stateDir = path.join(config.spool, SPOOL_STATE_DIR);
  const receiptsDir = path.join(stateDir, RECEIPTS_DIR);
  await ensurePrivateDirectory(stateDir, 'spool state');
  await ensurePrivateDirectory(receiptsDir, 'receipt directory');

  const release = await acquireLock(stateDir);
  try {
    await verifyWorkspace(config, signal, log);
    if (config.sample) await ensureSample(config.spool, config.eventId, log);
    if (config.mode === 'watch') {
      await waitForEventFile(eventFilePath(config.spool, config.eventId), signal, pollIntervalMs);
    }
    return await processEvent(config, receiptsDir, signal, log, { pollIntervalMs, maxRunMs });
  } finally {
    await release();
  }
}

export async function main(argv = process.argv.slice(2), env = process.env) {
  const config = parseArgs(argv, env);
  if (config.help) {
    console.log(USAGE);
    return 0;
  }

  const log = (message) => console.log(`[local-order] ${message}`);
  const controller = new AbortController();
  const onInterrupt = () => controller.abort();
  process.once('SIGINT', onInterrupt);

  try {
    log(
      `starting ${config.mode} for event ${config.eventId} on the loopback origin; ` +
        'synthetic local pilot, no model calls, no external notices',
    );
    const outcome = await runPilot(config, { signal: controller.signal, log });
    log(
      outcome.reused
        ? `complete: receipt already present for run ${outcome.runId}`
        : `complete: accepted run ${outcome.runId}`,
    );
    return 0;
  } catch (error) {
    if (error instanceof StopError) {
      log('stopped; pending files were left in place');
      return 0;
    }
    const message = error instanceof Error ? error.message : 'unexpected failure';
    console.error(`[local-order] failed: ${message}`);
    return 1;
  } finally {
    process.off('SIGINT', onInterrupt);
  }
}

const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : '';
const modulePath = path.resolve(fileURLToPath(import.meta.url));
const isMain =
  invokedPath !== '' &&
  (process.platform === 'win32'
    ? invokedPath.toLowerCase() === modulePath.toLowerCase()
    : invokedPath === modulePath);

if (isMain) {
  main()
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error) => {
      const message = error instanceof Error ? error.message : 'unexpected failure';
      console.error(`[local-order] failed: ${message}`);
      process.exitCode = 1;
    });
}
