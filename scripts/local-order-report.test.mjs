import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { chmod, lstat, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import {
  SYNTHETIC_ORDER_CSV,
  parseArgs,
  pilotSourcePath,
  receiptPath,
  runPilot,
} from './local-order-report.mjs';

const TOKEN = 'fixture-local-order-demo-token';
const EVENT_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ORG = '11111111-1111-4111-8111-111111111111';
const WORKSPACE = '22222222-2222-4222-8222-222222222222';
const USER = '33333333-3333-4333-8333-333333333333';
const NOW = '2026-12-05T00:00:00.000Z';

function digest(text) {
  return createHash('sha256').update(text).digest('hex');
}

function jsonResponse(response, status, value) {
  const body = Buffer.from(JSON.stringify(value));
  response.writeHead(status, {
    'content-type': 'application/json',
    'content-length': body.length,
  });
  response.end(body);
}

async function readRequestBody(request) {
  const chunks = [];
  let total = 0;
  for await (const chunk of request) {
    total += chunk.length;
    if (total > 1024 * 1024) throw new Error('fixture request body is too large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function startFake(t, options = {}) {
  const planSourcePath = options.planSourcePath ?? pilotSourcePath(EVENT_ID);
  const fake = {
    requests: [],
    socketAddresses: [],
    remote: new Map(options.remoteFiles ?? []),
    plans: [
      {
        id: randomUUID(),
        orgId: ORG,
        workspaceId: WORKSPACE,
        skill: 'csv-summary',
        enabled: false,
        time: '00:00',
        timezone: 'UTC',
        spec: { sourcePath: planSourcePath },
        createdAt: NOW,
        updatedAt: NOW,
      },
    ],
    runs: new Map(),
    runsByKey: new Map(),
    runConflict: options.runConflict ?? false,
    pollsBeforeSucceeded: options.pollsBeforeSucceeded ?? 0,
    user: {
      id: USER,
      orgId: ORG,
      status: 'active',
      ...(options.userOverrides ?? {}),
    },
    workspace: {
      id: WORKSPACE,
      orgId: ORG,
      kind: 'personal',
      ownerUserId: USER,
      ...(options.workspaceOverrides ?? {}),
    },
  };

  const server = http.createServer(async (request, response) => {
    try {
      const url = new URL(request.url, 'http://127.0.0.1');
      const pathname = url.pathname;
      const body = await readRequestBody(request);
      fake.requests.push({
        method: request.method,
        pathname,
        queryPath: url.searchParams.get('path'),
        ifNoneMatch: request.headers['if-none-match'],
        idempotencyKey: request.headers['idempotency-key'],
        body,
      });
      options.onRequest?.({ method: request.method, pathname }, fake);

      if (request.headers.authorization !== `Bearer ${TOKEN}`) {
        response.writeHead(401).end();
        return;
      }

      const base = `/v1/orgs/${ORG}/workspaces/${WORKSPACE}`;

      if (request.method === 'GET' && pathname === '/v1/me') {
        jsonResponse(response, 200, fake.user);
        return;
      }
      if (request.method === 'GET' && pathname === base) {
        jsonResponse(response, 200, fake.workspace);
        return;
      }
      if (request.method === 'GET' && pathname === `${base}/agent/plans`) {
        jsonResponse(response, 200, { items: fake.plans });
        return;
      }
      if (request.method === 'PUT' && pathname.startsWith(`${base}/agent/plans/`)) {
        response.writeHead(405).end();
        return;
      }
      if (request.method === 'POST' && pathname === `${base}/agent/runs`) {
        if (fake.runConflict) {
          response.writeHead(409).end();
          return;
        }
        const key = request.headers['idempotency-key'];
        let input;
        try {
          input = JSON.parse(body.toString('utf8'));
        } catch {
          response.writeHead(400).end();
          return;
        }
        if (
          !key ||
          input.skill !== 'csv-summary' ||
          input.expectedPlan?.enabled !== false ||
          input.expectedPlan?.spec?.sourcePath !== planSourcePath
        ) {
          response.writeHead(422).end();
          return;
        }
        let run = fake.runsByKey.get(key);
        if (!run) {
          run = {
            id: randomUUID(),
            orgId: ORG,
            workspaceId: WORKSPACE,
            ownerId: USER,
            skill: 'csv-summary',
            trigger: 'manual',
            status: 'queued',
            spec: { sourcePath: planSourcePath },
            clientKey: key,
            attempts: 0,
            polls: 0,
          };
          fake.runs.set(run.id, run);
          fake.runsByKey.set(key, run);
        }
        jsonResponse(response, 202, run);
        return;
      }
      if (request.method === 'GET' && pathname.startsWith(`${base}/agent/runs/`)) {
        const runId = pathname.slice(`${base}/agent/runs/`.length);
        const run = fake.runs.get(runId);
        if (!run) {
          response.writeHead(404).end();
          return;
        }
        run.polls += 1;
        if (run.status === 'queued' || run.status === 'running') {
          if (run.polls <= fake.pollsBeforeSucceeded) {
            run.status = 'running';
          } else {
            run.status = 'succeeded';
            run.result = { path: `agent-runs/${run.id}.md`, deliveryStatus: 'skipped' };
          }
        }
        jsonResponse(response, 200, run);
        return;
      }
      if (request.method === 'GET' && pathname === `${base}/content`) {
        const target = url.searchParams.get('path');
        const bytes = fake.remote.get(target);
        if (!bytes) {
          response.writeHead(404).end();
          return;
        }
        response.writeHead(200, {
          'content-type': 'application/octet-stream',
          'content-length': bytes.length,
        });
        response.end(bytes);
        return;
      }
      if (request.method === 'POST' && pathname === `${base}/content`) {
        const target = url.searchParams.get('path');
        if (!target) {
          response.writeHead(400).end();
          return;
        }
        if (fake.remote.has(target)) {
          response.writeHead(412).end();
          return;
        }
        fake.remote.set(target, body);
        response.writeHead(204).end();
        return;
      }

      response.writeHead(404).end();
    } catch {
      try {
        response.writeHead(500).end();
      } catch {
        // The response is already closed.
      }
    }
  });
  server.keepAliveTimeout = 1;
  server.on('connection', (socket) => {
    fake.socketAddresses.push(socket.remoteAddress);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  fake.origin = `http://127.0.0.1:${server.address().port}`;
  t.after(
    () =>
      new Promise((resolve, reject) => {
        server.closeAllConnections?.();
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  );
  return fake;
}

async function makeSpool(t) {
  const spool = await mkdtemp(path.join(tmpdir(), 'deos-local-order-test-'));
  if (process.platform !== 'win32') await chmod(spool, 0o700);
  t.after(() => rm(spool, { recursive: true, force: true }));
  return spool;
}

async function deliverEvent(spool, csv = SYNTHETIC_ORDER_CSV) {
  const partialPath = path.join(spool, `.${EVENT_ID}.${randomUUID()}.partial`);
  await writeFile(partialPath, Buffer.from(csv, 'utf8'), { mode: 0o600 });
  await rename(partialPath, path.join(spool, `${EVENT_ID}.csv`));
}

function configArgs(fake, spool, mode, extra = []) {
  return [
    '--origin',
    fake.origin,
    '--org',
    ORG,
    '--workspace',
    WORKSPACE,
    '--spool',
    spool,
    '--event-id',
    EVENT_ID,
    mode === 'watch' ? '--watch' : '--once',
    ...extra,
  ];
}

function makeConfig(fake, spool, mode, extra = []) {
  return parseArgs(configArgs(fake, spool, mode, extra), {
    DEOS_LOCAL_ORDER_DEMO_TOKEN: TOKEN,
  });
}

function rawConfig(fake, spool, overrides = {}) {
  return {
    eventId: EVENT_ID,
    spool,
    origin: fake.origin,
    orgId: ORG,
    workspaceId: WORKSPACE,
    mode: 'once',
    sample: false,
    token: TOKEN,
    ...overrides,
  };
}

async function runOnce(fake, spool, extra = []) {
  const logs = [];
  const outcome = await runPilot(makeConfig(fake, spool, 'once', extra), {
    log: (message) => logs.push(message),
    pollIntervalMs: 5,
    maxRunMs: 2000,
  });
  return { outcome, logs };
}

function countRequests(fake, method, suffix) {
  return fake.requests.filter(
    (request) => request.method === method && request.pathname.endsWith(suffix),
  ).length;
}

test('watch waits for the atomically delivered fixture and accepts exactly one run', async (t) => {
  const fake = await startFake(t, { pollsBeforeSucceeded: 1 });
  const spool = await makeSpool(t);
  const config = makeConfig(fake, spool, 'watch');
  const logs = [];

  const delivery = new Promise((resolve, reject) => {
    setTimeout(() => deliverEvent(spool).then(resolve, reject), 50);
  });
  const [outcome] = await Promise.all([
    runPilot(config, {
      log: (message) => logs.push(message),
      pollIntervalMs: 10,
      maxRunMs: 2000,
    }),
    delivery,
  ]);

  assert.equal(outcome.accepted, true);
  assert.equal(outcome.reused, false);

  const runPosts = fake.requests.filter(
    (request) => request.method === 'POST' && request.pathname.endsWith('/agent/runs'),
  );
  assert.equal(runPosts.length, 1);
  assert.equal(runPosts[0].idempotencyKey, EVENT_ID);
  assert.deepEqual(JSON.parse(runPosts[0].body.toString('utf8')), {
    skill: 'csv-summary',
    expectedPlan: {
      enabled: false,
      spec: { sourcePath: pilotSourcePath(EVENT_ID) },
    },
  });

  const contentPosts = fake.requests.filter(
    (request) => request.method === 'POST' && request.pathname.endsWith('/content'),
  );
  assert.equal(contentPosts.length, 1);
  assert.equal(contentPosts[0].ifNoneMatch, '*');
  assert.equal(contentPosts[0].queryPath, pilotSourcePath(EVENT_ID));
  assert.deepEqual(contentPosts[0].body, Buffer.from(SYNTHETIC_ORDER_CSV, 'utf8'));

  assert.equal(countRequests(fake, 'PUT', '/agent/plans/csv-summary'), 0);
  assert.equal(fake.runs.size, 1);
  const [run] = [...fake.runs.values()];
  assert.equal(run.status, 'succeeded');
  assert.ok(run.polls >= 2);

  const receipt = JSON.parse(await readFile(receiptPath(spool, EVENT_ID), 'utf8'));
  assert.equal(receipt.schema, 'deos.local-order-report.receipt/v1');
  assert.equal(receipt.origin, fake.origin);
  assert.equal(receipt.orgId, ORG);
  assert.equal(receipt.workspaceId, WORKSPACE);
  assert.equal(receipt.eventId, EVENT_ID);
  assert.equal(receipt.sourcePath, pilotSourcePath(EVENT_ID));
  assert.equal(receipt.sourceSha256, digest(SYNTHETIC_ORDER_CSV));
  assert.equal(receipt.sourceBytes, Buffer.byteLength(SYNTHETIC_ORDER_CSV));
  assert.equal(receipt.runId, run.id);
  assert.deepEqual(receipt.runSpec, { sourcePath: pilotSourcePath(EVENT_ID) });
  assert.equal(receipt.runStatus, 'succeeded');
  assert.equal(receipt.resultPath, `agent-runs/${run.id}.md`);

  assert.deepEqual(
    await readFile(path.join(spool, `${EVENT_ID}.csv`)),
    Buffer.from(SYNTHETIC_ORDER_CSV, 'utf8'),
  );
  const joined = logs.join('\n');
  assert.ok(!joined.includes(TOKEN));
  assert.ok(!joined.includes('order_id'));
  assert.ok(!JSON.stringify(receipt).includes(TOKEN));
  assert.ok(!JSON.stringify(receipt).includes('order_id'));
});

test('an identical replay is skipped and changed local bytes are rejected', async (t) => {
  const fake = await startFake(t);
  const spool = await makeSpool(t);

  const first = await runOnce(fake, spool, ['--sample']);
  assert.equal(first.outcome.accepted, true);
  assert.deepEqual(
    await readFile(path.join(spool, `${EVENT_ID}.csv`)),
    Buffer.from(SYNTHETIC_ORDER_CSV, 'utf8'),
  );

  const beforeReplay = fake.requests.length;
  const replay = await runOnce(fake, spool);
  assert.equal(replay.outcome.accepted, false);
  assert.equal(replay.outcome.reused, true);
  assert.equal(replay.outcome.runId, [...fake.runs.values()][0].id);

  const replayRequests = fake.requests.slice(beforeReplay);
  assert.equal(replayRequests.filter((request) => request.method === 'POST').length, 0);
  assert.equal(
    replayRequests.filter(
      (request) => request.method === 'GET' && request.pathname.includes('/agent/runs/'),
    ).length,
    1,
  );
  assert.equal(fake.runs.size, 1);
  assert.equal(countRequests(fake, 'PUT', '/agent/plans/csv-summary'), 0);

  const receiptBefore = await readFile(receiptPath(spool, EVENT_ID), 'utf8');
  const changed = SYNTHETIC_ORDER_CSV.replace('LOCAL-0001', 'LOCAL-9999');
  await writeFile(path.join(spool, `${EVENT_ID}.csv`), Buffer.from(changed, 'utf8'));

  await assert.rejects(runOnce(fake, spool), /not the supported synthetic fixture/);

  assert.equal(fake.runs.size, 1);
  assert.equal(countRequests(fake, 'POST', '/content'), 1);
  assert.equal(countRequests(fake, 'POST', '/agent/runs'), 1);
  assert.equal(await readFile(receiptPath(spool, EVENT_ID), 'utf8'), receiptBefore);
  assert.deepEqual(
    await readFile(path.join(spool, `${EVENT_ID}.csv`)),
    Buffer.from(changed, 'utf8'),
  );
});

test('a stale plan rejection fails without a plan write or fallback request', async (t) => {
  const fake = await startFake(t, { runConflict: true });
  const spool = await makeSpool(t);
  await deliverEvent(spool);

  await assert.rejects(runOnce(fake, spool), /HTTP 409/);

  const runPosts = fake.requests.filter(
    (request) => request.method === 'POST' && request.pathname.endsWith('/agent/runs'),
  );
  assert.equal(runPosts.length, 1);
  assert.deepEqual(JSON.parse(runPosts[0].body.toString('utf8')), {
    skill: 'csv-summary',
    expectedPlan: {
      enabled: false,
      spec: { sourcePath: pilotSourcePath(EVENT_ID) },
    },
  });
  assert.equal(countRequests(fake, 'PUT', '/agent/plans/csv-summary'), 0);
  assert.equal(fake.runs.size, 0);
  await assert.rejects(lstat(receiptPath(spool, EVENT_ID)), { code: 'ENOENT' });
  assert.deepEqual(
    await readFile(path.join(spool, `${EVENT_ID}.csv`)),
    Buffer.from(SYNTHETIC_ORDER_CSV, 'utf8'),
  );
});

test('an unrelated workspace or unsafe origin is rejected before any write', async (t) => {
  const env = { DEOS_LOCAL_ORDER_DEMO_TOKEN: TOKEN };
  const valid = [
    '--origin',
    'http://127.0.0.1:21381',
    '--org',
    ORG,
    '--workspace',
    WORKSPACE,
    '--spool',
    './spool',
    '--event-id',
    EVENT_ID,
    '--once',
  ];
  const unsafeOrigins = [
    'http://localhost:21381',
    'https://127.0.0.1:21381',
    'http://127.0.0.1',
    'http://127.0.0.1:0',
    'http://127.0.0.1:80',
    'http://127.0.0.1:080',
    'http://127.0.0.1:65536',
    'http://127.0.0.1:21381/',
    'http://127.0.0.1:21381/path',
    'http://user:pass@127.0.0.1:21381',
    'http://0.0.0.0:21381',
    'http://[::1]:21381',
  ];
  for (const origin of unsafeOrigins) {
    const args = [...valid];
    args[1] = origin;
    assert.throws(() => parseArgs(args, env), /--origin must be exactly/, origin);
  }

  const parsed = parseArgs([...valid, '--sample'], env);
  assert.equal(parsed.eventId, EVENT_ID);
  assert.equal(parsed.origin, 'http://127.0.0.1:21381');
  assert.equal(parsed.mode, 'once');
  assert.equal(parsed.sample, true);
  assert.throws(() => parseArgs(valid, {}), /DEOS_LOCAL_ORDER_DEMO_TOKEN/);

  const fake = await startFake(t, { workspaceOverrides: { id: randomUUID() } });
  const spool = await makeSpool(t);
  await deliverEvent(spool);

  await assert.rejects(runOnce(fake, spool), /workspace identity/);
  assert.equal(fake.requests.filter((request) => request.method === 'POST').length, 0);
  assert.equal(countRequests(fake, 'PUT', '/agent/plans/csv-summary'), 0);
  await assert.rejects(lstat(receiptPath(spool, EVENT_ID)), { code: 'ENOENT' });
  assert.deepEqual(
    await readFile(path.join(spool, `${EVENT_ID}.csv`)),
    Buffer.from(SYNTHETIC_ORDER_CSV, 'utf8'),
  );
});

test('programmatic config is rejected before any network or spool work', async (t) => {
  const fake = await startFake(t);
  const spool = await makeSpool(t);

  const invalidOrigins = [
    'http://localhost:21381',
    'https://127.0.0.1:21381',
    'http://127.0.0.1',
    'http://127.0.0.1:0',
    'http://127.0.0.1:80',
    'http://127.0.0.1:080',
    'http://127.0.0.1:65536',
    'http://127.0.0.1:21381/',
    'http://127.0.0.1:21381/path',
    'http://127.0.0.1:21381?query=1',
    'http://127.0.0.1:21381#fragment',
    'http://user:pass@127.0.0.1:21381',
    'http://0.0.0.0:21381',
    'http://[::1]:21381',
    'http://127.0.0.1:21381:21381',
    'HTTP://127.0.0.1:21381',
  ];
  const cases = [
    ...invalidOrigins.map((origin) => [
      rawConfig(fake, spool, { origin }),
      /--origin must be exactly/,
    ]),
    [rawConfig(fake, spool, { eventId: 'not-a-uuid' }), /config\.eventId must be a UUID/],
    [rawConfig(fake, spool, { orgId: 'not-a-uuid' }), /config\.orgId must be a UUID/],
    [rawConfig(fake, spool, { workspaceId: 'not-a-uuid' }), /config\.workspaceId must be a UUID/],
    [rawConfig(fake, spool, { spool: '' }), /config\.spool is required/],
    [rawConfig(fake, spool, { mode: 'sometimes' }), /config\.mode must be once or watch/],
    [rawConfig(fake, spool, { token: undefined }), /DEOS_LOCAL_ORDER_DEMO_TOKEN/],
    [rawConfig(fake, spool, { token: ' leading-space' }), /DEOS_LOCAL_ORDER_DEMO_TOKEN/],
    [rawConfig(fake, spool, { token: 'bad\u0000token' }), /DEOS_LOCAL_ORDER_DEMO_TOKEN/],
    [rawConfig(fake, spool, { token: 'x'.repeat(8193) }), /DEOS_LOCAL_ORDER_DEMO_TOKEN/],
    [null, /config is required/],
    [[], /config is required/],
  ];

  for (const [config, pattern] of cases) {
    await assert.rejects(runPilot(config, { pollIntervalMs: 5, maxRunMs: 2000 }), pattern);
    assert.equal(fake.requests.length, 0);
  }

  await assert.rejects(lstat(path.join(spool, '.local-order-report')), { code: 'ENOENT' });
});

test('the request boundary revalidates and pins the origin after config mutation', async (t) => {
  let config;
  const fake = await startFake(t, {
    onRequest: () => {
      if (config) config.origin = 'http://localhost:1';
    },
  });
  const spool = await makeSpool(t);
  config = makeConfig(fake, spool, 'once');
  await deliverEvent(spool);

  await assert.rejects(
    runPilot(config, { pollIntervalMs: 5, maxRunMs: 2000 }),
    /--origin must be exactly/,
  );
  assert.equal(fake.requests.length, 1);
  assert.equal(fake.requests[0].pathname, '/v1/me');
  assert.equal(fake.requests.filter((request) => request.method === 'POST').length, 0);
});

test('transport stays direct on loopback despite proxy env and global fetch', async (t) => {
  const fake = await startFake(t);
  const spool = await makeSpool(t);
  await deliverEvent(spool);

  const proxyConnections = [];
  const proxy = http.createServer((request, response) => {
    proxyConnections.push(request.url ?? '');
    response.writeHead(502).end();
  });
  proxy.on('connection', (socket) => {
    proxyConnections.push(socket.remoteAddress ?? '');
  });
  await new Promise((resolve) => proxy.listen(0, '127.0.0.1', resolve));
  t.after(
    () =>
      new Promise((resolve, reject) => {
        proxy.closeAllConnections?.();
        proxy.close((error) => (error ? reject(error) : resolve()));
      }),
  );
  const proxyOrigin = `http://127.0.0.1:${proxy.address().port}`;

  const envNames = [
    'HTTP_PROXY',
    'http_proxy',
    'HTTPS_PROXY',
    'https_proxy',
    'ALL_PROXY',
    'all_proxy',
    'NO_PROXY',
    'no_proxy',
    'NODE_USE_ENV_PROXY',
  ];
  const savedEnv = new Map(envNames.map((name) => [name, process.env[name]]));
  const proxyEnvNames = [
    'HTTP_PROXY',
    'http_proxy',
    'HTTPS_PROXY',
    'https_proxy',
    'ALL_PROXY',
    'all_proxy',
  ];

  const originalFetch = globalThis.fetch;
  const originalGlobalAgent = http.globalAgent;
  let fetchCalls = 0;
  const globalAgentConnections = [];

  try {
    for (const name of proxyEnvNames) process.env[name] = proxyOrigin;
    process.env.NO_PROXY = '';
    process.env.no_proxy = '';
    process.env.NODE_USE_ENV_PROXY = '1';

    globalThis.fetch = () => {
      fetchCalls += 1;
      return Promise.reject(new Error('global fetch must not be used'));
    };

    http.globalAgent = new http.Agent({
      keepAlive: false,
      createConnection(options, callback) {
        globalAgentConnections.push({ host: options.host, port: options.port });
        return originalGlobalAgent.createConnection(options, callback);
      },
    });

    const { outcome } = await runOnce(fake, spool);
    assert.equal(outcome.accepted, true);
    assert.equal(fetchCalls, 0);
    assert.equal(globalAgentConnections.length, 0);
    assert.equal(proxyConnections.length, 0);
    assert.ok(fake.requests.length > 0);
    assert.ok(
      fake.socketAddresses.every(
        (address) => address === '127.0.0.1' || address === '::ffff:127.0.0.1',
      ),
    );
  } finally {
    globalThis.fetch = originalFetch;
    http.globalAgent = originalGlobalAgent;
    for (const [name, value] of savedEnv) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});
