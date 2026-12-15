import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import test from 'node:test';
import { chromium, expect } from '@playwright/test';

const instance = process.env.DEOS_FORMAL_INSTANCE;
const web = new URL(process.env.DEOS_WORKSPACE_E2E_URL);
const node = new URL(process.env.DEOS_WORKSPACE_E2E_NODE_URL);
assert.match(
  instance,
  /^(?:(?:smoke|p1-base|p1-check)-[a-f0-9]{8,12}|qiyao-scheduled-[a-f0-9]{12})$/,
);
for (const target of [web, node]) {
  assert.equal(target.protocol, 'http:');
  assert.equal(target.hostname, '127.0.0.1');
  assert.ok(Number(target.port) >= 1024);
}

function docker(...args) {
  return execFileSync('docker.exe', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

const database = 'deos-formal-db-' + instance;
const nodeContainer = 'deos-formal-node-' + instance;
for (const [container, port] of [
  ['deos-formal-web-' + instance, web.port],
  [nodeContainer, node.port],
  [database],
]) {
  assert.equal(
    docker(
      'inspect',
      '--format',
      '{{index .Config.Labels "deos.formal.instance"}}',
      container,
    ).trim(),
    instance,
  );
  if (port) {
    assert.ok(docker('port', container).includes('127.0.0.1:' + port));
  }
}
const runtime = readFileSync(
  join(process.env.LOCALAPPDATA, 'DeosFormalRuntime', instance, 'runtime.env'),
  'utf8',
);
const internalToken = /^INTERNAL_API_TOKEN=([a-f0-9]+)$/im.exec(runtime)?.[1];
assert.equal(internalToken?.length, 64);

async function expectStatus(response, expected, label) {
  assert.equal(response.status, expected, label);
  return response;
}

function json(origin, path, method, value, headers = {}) {
  return fetch(new URL(path, origin), {
    method,
    headers: value ? { ...headers, 'content-type': 'application/json' } : headers,
    body: value ? JSON.stringify(value) : undefined,
    signal: AbortSignal.timeout(30_000),
  });
}

async function signIn(email, password) {
  const response = await json(web, '/v1/auth/login', 'POST', { email, password });
  await expectStatus(response, 200, 'isolated fixture sign-in');
  const { token, user } = await response.json();
  assert.match(user.id, /^[a-f0-9-]{36}$/);
  assert.match(user.orgId, /^[a-f0-9-]{36}$/);
  return {
    user,
    call: (path, method = 'GET', value) =>
      json(web, '/v1/orgs/' + user.orgId + path, method, value, {
        authorization: 'Bearer ' + token,
      }),
  };
}

function owner() {
  return signIn(process.env.DEOS_WORKSPACE_E2E_EMAIL, process.env.DEOS_WORKSPACE_E2E_PASSWORD);
}

async function waitFor(predicate, timeout, label) {
  const deadline = performance.now() + timeout;
  do {
    if (await predicate()) return;
    await pause(25);
  } while (performance.now() < deadline);
  assert.fail(label);
}

test(
  'revoking team membership disconnects the live Linux terminal',
  { timeout: 60_000 },
  async (t) => {
    const [admin, member] = await Promise.all([owner(), signIn('viewer@deos.local', 'viewer1234')]);
    assert.equal(admin.user.orgId, member.user.orgId);
    const created = await admin.call('/workspaces', 'POST', { kind: 'team' });
    await expectStatus(created, 201, 'create a new team workspace');
    const workspace = await created.json();
    const path = '/workspaces/' + workspace.id;
    t.after(async () => {
      await admin.call(path + '/stop', 'POST');
    });
    await expectStatus(
      await admin.call(path + '/members', 'POST', { userId: member.user.id, role: 'member' }),
      201,
      'grant membership',
    );
    await expectStatus(await admin.call(path + '/start', 'POST'), 200, 'start the team workspace');
    await waitFor(
      async () => {
        const response = await admin.call(path);
        return response.ok && (await response.json()).observedState === 'ready';
      },
      8_000,
      'the team workload is ready',
    );

    const terminalPath = path + '/terminal-sessions';
    const session = await expectStatus(
      await member.call(terminalPath, 'POST'),
      201,
      'create terminal',
    );
    const { token, websocketPath } = await session.json();
    const socketUrl = new URL(websocketPath, web);
    socketUrl.protocol = 'ws:';
    const socket = new WebSocket(socketUrl, ['deos.terminal.v1', token]);
    socket.binaryType = 'arraybuffer';
    let closedAt;
    let output = '';
    socket.addEventListener('close', () => {
      closedAt = performance.now();
    });
    socket.addEventListener('message', (event) => {
      if (event.data instanceof ArrayBuffer) output += Buffer.from(event.data).toString('utf8');
    });
    t.after(() => socket.close());
    await waitFor(() => socket.readyState === WebSocket.OPEN, 5_000, 'connect the team PTY');
    const marker = 'P1_TEAM_' + randomUUID().replaceAll('-', '');
    socket.send(
      Buffer.from(`printf '\\n%s%s=%s\\n' 'P1_TEAM_' '${marker.slice(8)}' "$(uname -s)"\n`),
    );
    await waitFor(() => output.includes(marker + '=Linux'), 5_000, 'read the actual Linux PTY');

    const revokingAt = performance.now();
    await expectStatus(
      await admin.call(path + '/members/' + member.user.id, 'DELETE'),
      204,
      'revoke the team membership',
    );
    await waitFor(
      () => closedAt !== undefined,
      1_000,
      'the live terminal closed after membership removal',
    );
    t.diagnostic(
      `WebSocket close observed ${Math.round(closedAt - revokingAt)} ms from revoke request`,
    );
    await expectStatus(
      await member.call(terminalPath, 'POST'),
      404,
      'member cannot open a new terminal',
    );
  },
);

function nodeRequest(path, method = 'GET', value) {
  return json(node, path, method, value, { 'X-Deos-Internal-Token': internalToken });
}

function projectKey(project, prefix, version = '', digest = '') {
  const identity = [project.org, project.workspace, project.app, version, digest].join('/');
  return prefix + createHash('sha256').update(identity).digest('hex').slice(0, 32);
}

function programSource(number) {
  return `from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
import fcntl
import json

lock = Path("/data/p1-writer.lock").open("a")
try:
    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    overlap = False
except BlockingIOError:
    overlap = True
value = Path("/data/value.txt")

class Handler(BaseHTTPRequestHandler):
    def reply(self, content, content_type):
        self.send_response(200)
        self.send_header("Content-Type", content_type)
        self.end_headers()
        self.wfile.write(content.encode())

    def do_GET(self):
        if self.path == "/value":
            content = value.read_text() if value.exists() else ""
            self.reply(json.dumps({"version": ${number}, "value": content, "overlap": overlap}), "application/json")
        else:
            self.reply('''<!doctype html><title>Local switch fixture</title>
<h1>Local switch fixture</h1><p>Version ${number}</p>
<form><label>Record <input id="record" required></label><button>Save record</button></form>
<p id="stored" role="status"></p>
<script>
const form = document.querySelector('form');
const record = document.querySelector('#record');
const stored = document.querySelector('#stored');
async function refresh() {
  const response = await fetch('/value');
  if (response.ok) stored.textContent = (await response.json()).value || 'Empty';
}
form.addEventListener('submit', async (event) => {
  event.preventDefault();
  await fetch('/value', { method: 'POST', body: record.value });
  await refresh();
});
void refresh();
</script>''', "text/html; charset=utf-8")

    def do_POST(self):
        content = self.rfile.read(int(self.headers["Content-Length"])).decode()
        value.write_text(content)
        self.reply("saved", "text/plain")

HTTPServer(("0.0.0.0", 8000), Handler).serve_forever()
`;
}

async function seedCandidate(project, id, number) {
  const source = programSource(number);
  const digest = createHash('sha256').update('main.py\0').update(source).update('\0').digest('hex');
  const volume = projectKey(project, 'qy-code-', id, digest);
  const query = new URLSearchParams({ orgId: project.org });
  await expectStatus(
    await nodeRequest('/v1/volumes', 'POST', {
      id: volume,
      orgId: project.org,
      byteLimit: 2 * 1024 * 1024,
      inodeLimit: 48,
    }),
    200,
    'provision immutable fixture source',
  );
  // These known fixture snapshots stand in for model output. Opening them still
  // runs the real program and checks its health and homepage at the node.
  for (const [path, content] of [
    ['main.py', source],
    ['.qiyao-program-checked', digest],
  ]) {
    query.set('path', path);
    const response = await fetch(new URL('/v1/volumes/' + volume + '/content?' + query, node), {
      method: 'PUT',
      headers: { 'X-Deos-Internal-Token': internalToken, 'If-None-Match': '*' },
      body: content,
    });
    await expectStatus(response, 204, 'seal fixture file');
  }
  const definition = JSON.stringify({
    version: 1,
    kind: 'linux-web-program',
    title: 'Local switch fixture',
    summary: 'Checks the formal volume during release changes',
    digest,
  });
  return `INSERT INTO personal_app_versions (id, app_id, org_id, owner_user_id, version_number, definition)
VALUES ('${id}', '${project.app}', '${project.org}', '${project.owner}', ${number}, '${definition}');`;
}

function seedDatabase(sql) {
  execFileSync(
    'docker.exe',
    ['exec', '-i', database, 'psql', '-X', '-v', 'ON_ERROR_STOP=1', '-U', 'deos', '-d', 'deos'],
    { input: 'BEGIN;\n' + sql + '\nCOMMIT;\n', encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] },
  );
}

// Dial the fixed loopback address while exercising the real session host at Caddy.
function requestFromProgramHost(host, path, headers, body) {
  return new Promise((resolve, reject) => {
    const options = {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        host,
        origin: 'http://' + host,
        ...headers,
        ...(body === undefined
          ? {}
          : {
              'content-type': 'text/plain',
              'content-length': Buffer.byteLength(body),
            }),
      },
      signal: AbortSignal.timeout(10_000),
    };
    const connection = httpRequest(new URL(path, web), options, async (response) => {
      try {
        const chunks = [];
        for await (const chunk of response) chunks.push(chunk);
        const buffer = Buffer.concat(chunks);
        resolve(
          new Response(buffer.length ? buffer : null, {
            status: response.statusCode,
            headers: response.headers,
          }),
        );
      } catch (error) {
        reject(error);
      }
    });
    connection.once('error', reject);
    connection.end(body);
  });
}

async function openProgram(admin, path, version, preview) {
  const response = await admin.call(path + '/versions/' + version + '/web-session', 'POST', {
    preview,
    // Direct HTTP workload/volume checks keep using browser mode; the product UI
    // no longer offers it, but the server still supports it for fixtures.
    mode: 'browser',
  });
  await expectStatus(response, 201, 'open the requested app version');
  const entry = new URL((await response.json()).entryUrl);
  assert.equal(entry.protocol, 'http:');
  assert.match(entry.hostname, /^ws-[a-f0-9-]{36}\.localhost$/);
  assert.equal(entry.port, web.port);
  const result = await requestFromProgramHost(entry.host, entry.pathname + entry.search);
  assert.equal(result.status, 302, 'redeem the app session');
  const cookie = result.headers.get('set-cookie')?.split(';', 1)[0];
  assert.ok(cookie?.startsWith('deos_web_session='));
  return (path, body) => requestFromProgramHost(entry.host, path, { cookie }, body);
}

function formalWriters(dataPath) {
  const command = ['exec', nodeContainer, '/opt/nerdctl/nerdctl'];
  const ids = docker(...command, 'ps', '-q')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (!ids.length) return [];
  const inspected = JSON.parse(docker(...command, 'inspect', ...ids));
  return inspected
    .filter((item) =>
      item.Mounts.some(
        (mount) => mount.Source === dataPath && mount.Destination === '/data' && mount.RW === true,
      ),
    )
    .map(({ Id, Name }) => ({ Id, Name }));
}

async function verifyProgramWindows(t, admin, path, versionId) {
  const browser = await chromium.launch({
    executablePath: process.env.DEOS_FORMAL_WORKSPACE_CHROMIUM_EXECUTABLE,
  });
  t.after(() => browser.close());
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(new URL('/console/os', web).href);
  await page.getByLabel('邮箱').fill(process.env.DEOS_WORKSPACE_E2E_EMAIL);
  await page.getByLabel('密码').fill(process.env.DEOS_WORKSPACE_E2E_PASSWORD);
  await page.getByRole('button', { name: '登录' }).click();
  await page.getByRole('button', { name: '启动台' }).click();
  await page
    .getByRole('region', { name: '启动台' })
    .getByRole('button', { name: /^我的应用 / })
    .click();

  const title = 'Local switch fixture';
  const catalog = page.getByRole('dialog', { name: '我的应用' });
  await catalog.getByRole('button', { name: title }).click();
  await catalog.getByRole('combobox', { name: '应用版本' }).selectOption(versionId);
  await catalog.getByRole('button', { name: '在窗口预览' }).click();
  const program = page.getByRole('dialog', { name: title });
  const frame = program.frameLocator(`iframe[title="${title}"]`);
  const status = frame.getByRole('status');
  await expect(status).toHaveText('Empty', { timeout: 25_000 });
  await frame.getByRole('textbox', { name: 'Record' }).fill('preview-only-from-chrome');
  await frame.getByRole('button', { name: 'Save record' }).click();
  await expect(status).toHaveText('preview-only-from-chrome');
  const pagesBefore = context.pages().length;
  const containment = await frame.locator('body').evaluate(() => {
    let opened = true;
    let topNavigation = 'allowed';
    try {
      opened = globalThis.open('about:blank', '_blank') !== null;
    } catch {
      opened = false;
    }
    try {
      globalThis.top.location.href = 'https://example.com/escape';
    } catch {
      topNavigation = 'blocked';
    }
    return { opened, topNavigation };
  });
  assert.equal(containment.opened, false, 'program content cannot open a new window');
  assert.equal(
    containment.topNavigation,
    'blocked',
    'program content cannot navigate the top page',
  );
  assert.equal(context.pages().length, pagesBefore, 'no popup page was created');
  assert.equal(new URL(page.url()).pathname, '/console/os', 'top page did not navigate');
  await program.getByRole('button', { name: '关闭' }).click();

  await catalog.getByRole('button', { name: '添加到我的应用' }).click();
  await catalog.getByRole('button', { name: '在窗口打开' }).click();
  await expect(status).toHaveText('Empty', { timeout: 25_000 });
  await frame.getByRole('textbox', { name: 'Record' }).fill('version-one-record');
  await frame.getByRole('button', { name: 'Save record' }).click();
  await expect(status).toHaveText('version-one-record');
  const firstOrigin = new URL(await program.locator('iframe').getAttribute('src')).origin;
  assert.notEqual(firstOrigin, web.origin);
  const layoutKey = `deos.desktop.v2:${admin.user.orgId}:${admin.user.id}`;
  await page.waitForFunction(
    ({ key, version }) => {
      const raw = globalThis.localStorage.getItem(key) ?? '';
      if (!raw || raw.includes('/__deos/enter') || raw.includes('ticket=')) return false;
      return JSON.parse(raw).windows?.some(
        (window) =>
          window.personalProgram?.versionId === version && !window.personalProgram.preview,
      );
    },
    { key: layoutKey, version: versionId },
  );
  await page.reload();
  await expect(status).toHaveText('version-one-record', { timeout: 25_000 });
  const freshOrigin = new URL(await program.locator('iframe').getAttribute('src')).origin;
  assert.notEqual(freshOrigin, firstOrigin, 'restored window issues a new isolated session');

  await page
    .getByRole('navigation', { name: '任务栏' })
    .getByRole('button', { name: '我的应用' })
    .click();
  await catalog.getByRole('button', { name: title }).click();
  await expect(catalog.getByRole('button', { name: '在窗口打开' })).toBeVisible();
  assert.equal(await catalog.getByRole('button', { name: '打开程序' }).count(), 0);
  assert.equal(await catalog.getByRole('button', { name: '预览程序' }).count(), 0);

  const foreign = await context.newPage();
  const wrongParent = new URL(web);
  wrongParent.hostname = 'localhost';
  await foreign.goto(wrongParent.href);
  const session = await expectStatus(
    await admin.call(path + '/versions/' + versionId + '/web-session', 'POST', {
      preview: false,
      mode: 'window',
    }),
    201,
    'issue a valid window ticket for a wrong-parent check',
  );
  const { entryUrl } = await session.json();
  const denied = foreign.waitForResponse((response) => response.url() === entryUrl);
  await foreign.evaluate((src) => {
    const frame = globalThis.document.createElement('iframe');
    frame.referrerPolicy = 'origin';
    frame.src = src;
    globalThis.document.body.append(frame);
  }, entryUrl);
  assert.equal((await denied).status(), 403, 'a foreign parent cannot redeem a valid ticket');
  await foreign.close();

  const embeddedHost = new URL(freshOrigin).host;
  const embeddedCookie = (await context.cookies()).find(
    (cookie) =>
      cookie.domain === new URL(freshOrigin).hostname && cookie.name === 'deos_web_session',
  );
  assert.ok(embeddedCookie?.httpOnly && embeddedCookie.secure && embeddedCookie.partitionKey);
  assert.equal(embeddedCookie.sameSite, 'None');
  await page.getByRole('button', { name: '账户菜单' }).click();
  await page.getByRole('button', { name: '退出登录' }).click();
  await expect(page.getByRole('heading', { name: '登录工作台' })).toBeVisible();
  const deniedFrame = await requestFromProgramHost(embeddedHost, '/', {
    cookie: `${embeddedCookie.name}=${embeddedCookie.value}`,
  });
  assert.equal(deniedFrame.status, 401, 'logout revoked the earlier window credential');
  t.diagnostic(
    'Chrome verified isolated preview writes, publish, window-only open, restored window, foreign parent rejection, and account logout',
  );
}

test(
  'only one live container writes the formal volume across version switch and rollback',
  {
    timeout: 210_000,
  },
  async (t) => {
    const admin = await owner();
    const readiness = await nodeRequest('/readyz');
    assert.equal((await readiness.json()).backend, 'nerdctl');
    const created = await admin.call('/workspaces', 'POST', { kind: 'personal' });
    assert.ok([200, 201].includes(created.status), 'obtain the personal workspace');
    const workspace = (await created.json()).id;
    assert.match(workspace, /^[a-f0-9-]{36}$/);
    const project = { org: admin.user.orgId, workspace, app: randomUUID(), owner: admin.user.id };
    const first = randomUUID();
    const second = randomUUID();
    const candidates = await Promise.all([
      seedCandidate(project, first, 1),
      seedCandidate(project, second, 2),
    ]);
    seedDatabase(`INSERT INTO personal_apps (id, org_id, owner_user_id, workspace_id, name)
VALUES ('${project.app}', '${project.org}', '${project.owner}', '${workspace}', 'Local switch fixture');
${candidates.join('\n')}`);
    const path = '/personal-apps/' + project.app;
    const publish = async (version, expected) =>
      expectStatus(
        await admin.call(path + '/release', 'PUT', {
          versionId: version,
          expectedVersionId: expected,
        }),
        200,
        'publish the requested app version',
      );
    const read = async (fetchProgram, version, value) => {
      const response = await expectStatus(
        await fetchProgram('/value'),
        200,
        'read persisted fixture data',
      );
      assert.deepEqual(await response.json(), { version, value, overlap: false });
    };
    const write = async (fetchProgram, value) =>
      expectStatus(await fetchProgram('/value', value), 200, 'write fixture data');

    await verifyProgramWindows(t, admin, path, first);
    const active = await openProgram(admin, path, first, false);
    await read(active, 1, 'version-one-record');
    const sanitizedData = await expectStatus(
      await nodeRequest('/v1/volumes/' + projectKey(project, 'qy-data-') + '?orgId=' + project.org),
      200,
      'resolve the stable application data volume',
    );
    const { path: dataPath } = await sanitizedData.json();
    const initialWriters = formalWriters(dataPath);
    assert.equal(
      initialWriters.length,
      1,
      'exactly one physical formal writer for the initial version',
    );

    const preview = await openProgram(admin, path, second, true);
    await read(preview, 2, '');
    await write(preview, 'preview-only');
    assert.deepEqual(
      formalWriters(dataPath),
      initialWriters,
      'preview does not mount the formal volume',
    );

    await publish(second, first);
    const [next, duplicate] = await Promise.all([
      openProgram(admin, path, second, false),
      openProgram(admin, path, second, false),
    ]);
    const secondWriters = formalWriters(dataPath);
    assert.equal(
      secondWriters.length,
      1,
      'only one running container mounts the formal volume after switch',
    );
    assert.notEqual(
      secondWriters[0].Id,
      initialWriters[0].Id,
      'the prior writing container exited',
    );
    await read(next, 2, 'version-one-record');
    await write(next, 'version-two-record');
    await read(duplicate, 2, 'version-two-record');
    await expectStatus(
      await active('/value'),
      409,
      'previous release session is no longer current',
    );

    await publish(first, second);
    const rolledBack = await openProgram(admin, path, first, false);
    const rollbackWriters = formalWriters(dataPath);
    assert.equal(rollbackWriters.length, 1, 'exactly one physical formal writer after rollback');
    assert.notEqual(
      rollbackWriters[0].Id,
      secondWriters[0].Id,
      'the replaced version exited after rollback',
    );
    await read(rolledBack, 1, 'version-two-record');
    docker('exec', nodeContainer, '/opt/nerdctl/nerdctl', 'stop', rollbackWriters[0].Id);
    const restarted = await openProgram(admin, path, first, false);
    await read(restarted, 1, 'version-two-record');
    t.diagnostic(
      'Preview was isolated, one nerdctl writer held the stable data volume, and rollback plus restart retained the latest formal value',
    );
  },
);
