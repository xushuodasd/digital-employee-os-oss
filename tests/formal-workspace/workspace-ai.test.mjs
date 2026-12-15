// Real Linux workspace acceptance for AI access. This file is a node:test
// suite, not a Playwright spec: playwright.formal-workspace.config.ts ignores
// *.test.mjs so the browser suites cannot pick it up accidentally.
//
// Run it against an extracted formal instance whose control plane and node run
// with the workspace AI proxy enabled:
//
//   DEOS_FORMAL_INSTANCE=smoke-<12 hex> \
//   DEOS_WORKSPACE_E2E_URL=http://127.0.0.1:<web port> \
//   DEOS_WORKSPACE_E2E_NODE_URL=http://127.0.0.1:<node port> \
//   DEOS_WORKSPACE_E2E_EMAIL=... DEOS_WORKSPACE_E2E_PASSWORD=... \
//   node --test tests/formal-workspace/workspace-ai.test.mjs
//
// Without DEOS_FORMAL_INSTANCE the suite registers one skipped test instead of
// crashing on import. It never calls a paid model: only /ai/v1/models and
// synthetic program source are exercised.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import test from 'node:test';

const instance = process.env.DEOS_FORMAL_INSTANCE;

if (!instance) {
  test(
    'workspace AI access in a real program container (skipped: DEOS_FORMAL_INSTANCE is not set)',
    { skip: true },
    () => {},
  );
} else {
  runWorkspaceAI();
}

function required(name) {
  const value = process.env[name];
  assert.ok(value, `${name} is required for the workspace AI acceptance`);
  return value;
}

function runWorkspaceAI() {
  assert.match(
    instance,
    /^(?:(?:smoke|p1-base|p1-check)-[a-f0-9]{8,12}|qiyao-scheduled-[a-f0-9]{12})$/,
  );
  const web = new URL(required('DEOS_WORKSPACE_E2E_URL'));
  const node = new URL(required('DEOS_WORKSPACE_E2E_NODE_URL'));
  for (const target of [web, node]) {
    assert.equal(target.protocol, 'http:');
    assert.equal(target.hostname, '127.0.0.1');
    assert.ok(Number(target.port) >= 1024);
  }

  function docker(...args) {
    return execFileSync('docker.exe', args, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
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

  // Container-level nerdctl commands on the node. The program image is the
  // Python Web program fixture, so it has python3 but not curl.
  const nerdctl = (...args) => docker('exec', nodeContainer, '/opt/nerdctl/nerdctl', ...args);
  const nerdctlExec = (id, ...args) =>
    execFileSync(
      'docker.exe',
      ['exec', nodeContainer, '/opt/nerdctl/nerdctl', 'exec', id, ...args],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30_000 },
    );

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

  async function owner() {
    return signIn(required('DEOS_WORKSPACE_E2E_EMAIL'), required('DEOS_WORKSPACE_E2E_PASSWORD'));
  }

  async function waitFor(predicate, timeout, label) {
    const deadline = performance.now() + timeout;
    do {
      if (await predicate()) return;
      await pause(50);
    } while (performance.now() < deadline);
    assert.fail(label);
  }

  function nodeRequest(path, method = 'GET', value) {
    return json(node, path, method, value, { 'X-Deos-Internal-Token': internalToken });
  }

  function projectKey(project, prefix, version = '', digest = '') {
    const identity = [project.org, project.workspace, project.app, version, digest].join('/');
    return prefix + createHash('sha256').update(identity).digest('hex').slice(0, 32);
  }

  // Synthetic program source stands in for model output. It serves a visible
  // homepage marker and an explicit /healthz, like the program check expects.
  function programSource() {
    return `from http.server import BaseHTTPRequestHandler, HTTPServer

MARKER = "WORKSPACE_AI_ACCEPTANCE"

class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path == "/healthz":
            body = b"ok"
            content_type = "text/plain"
        else:
            body = ("<!doctype html><title>AI acceptance fixture</title>"
                    "<h1 id=\\"marker\\">" + MARKER + "</h1>").encode()
            content_type = "text/html; charset=utf-8"
        self.send_response(200)
        self.send_header("Content-Type", content_type)
        self.end_headers()
        self.wfile.write(body)

HTTPServer(("0.0.0.0", 8000), Handler).serve_forever()
`;
  }

  async function seedCandidate(project, id, number) {
    const source = programSource();
    const digest = createHash('sha256')
      .update('main.py\0')
      .update(source)
      .update('\0')
      .digest('hex');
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
      title: 'AI acceptance fixture',
      summary: 'Checks injected workspace AI access in a real container',
      digest,
    });
    return `INSERT INTO personal_app_versions (id, app_id, org_id, owner_user_id, version_number, definition)
VALUES ('${id}', '${project.app}', '${project.org}', '${project.owner}', ${number}, '${definition}');`;
  }

  function seedDatabase(sql) {
    execFileSync(
      'docker.exe',
      ['exec', '-i', database, 'psql', '-X', '-v', 'ON_ERROR_STOP=1', '-U', 'deos', '-d', 'deos'],
      {
        input: 'BEGIN;\n' + sql + '\nCOMMIT;\n',
        encoding: 'utf8',
        stdio: ['pipe', 'pipe', 'pipe'],
      },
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

  async function openProgram(admin, path, version) {
    const response = await admin.call(path + '/versions/' + version + '/web-session', 'POST', {
      preview: false,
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
    return (programPath) => requestFromProgramHost(entry.host, programPath, { cookie });
  }

  function runningProgramContainers(appId) {
    const ids = nerdctl('ps', '-q').trim().split(/\s+/).filter(Boolean);
    if (!ids.length) return [];
    const inspected = JSON.parse(nerdctl('inspect', ...ids));
    return inspected.filter(
      (item) =>
        item.State?.Running === true &&
        (item.Config?.Env ?? []).includes('DEOS_PROGRAM_ID=' + appId),
    );
  }

  function envValue(env, name) {
    const prefix = name + '=';
    const value = env.find((entry) => entry.startsWith(prefix))?.slice(prefix.length);
    assert.ok(
      value,
      `program container is missing ${name}; configure the workspace AI proxy and make the node advertise PROGRAM_AI_EGRESS`,
    );
    return value;
  }

  // Reads the token from the container environment. The inspect output used
  // for the shape check above does carry it, but this script only prints the
  // status and model count; the token is never logged or put in a failure
  // message.
  const modelsScript = `import json
import os
import urllib.error
import urllib.request

opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
request = urllib.request.Request(
    os.environ["DEOS_AI_BASE_URL"].rstrip("/") + "/models",
    headers={"Authorization": "Bearer " + os.environ["DEOS_AI_API_KEY"]},
)
try:
    with opener.open(request, timeout=10) as response:
        payload = json.loads(response.read().decode())
        print("STATUS=%d" % response.status)
        print("MODELS=%d" % len(payload.get("data") or []))
except urllib.error.HTTPError as error:
    print("STATUS=%d" % error.code)
except Exception as error:
    print("ERROR=%s" % type(error).__name__)
`;

  // A literal address avoids DNS ambiguity; the isolated program network only
  // admits the AI proxy rule, so any TCP connection here must fail.
  const egressScript = `import socket

try:
    connection = socket.create_connection(("1.1.1.1", 80), timeout=5)
    connection.close()
    print("EGRESS_ALLOWED")
except OSError as error:
    print("EGRESS_BLOCKED=%s" % type(error).__name__)
`;

  function modelsCall(containerId) {
    const output = nerdctlExec(containerId, 'python3', '-c', modelsScript);
    const status = Number(/^STATUS=(\d+)$/m.exec(output)?.[1]);
    const models = Number(/^MODELS=(\d+)$/m.exec(output)?.[1] ?? NaN);
    return { output, status, models };
  }

  test(
    'a real program container gets AI access only to the workspace proxy',
    { timeout: 180_000 },
    async (t) => {
      const admin = await owner();
      const readiness = await nodeRequest('/readyz');
      assert.equal((await readiness.json()).backend, 'nerdctl');
      const created = await admin.call('/workspaces', 'POST', { kind: 'personal' });
      assert.ok([200, 201].includes(created.status), 'obtain the personal workspace');
      const workspace = (await created.json()).id;
      assert.match(workspace, /^[a-f0-9-]{36}$/);
      await expectStatus(
        await admin.call('/workspaces/' + workspace + '/start', 'POST'),
        200,
        'start the personal workspace',
      );
      let workspaceWorkloadId;
      await waitFor(
        async () => {
          const reply = await admin.call('/workspaces/' + workspace);
          if (reply.status !== 200) return false;
          const current = await reply.json();
          workspaceWorkloadId = current.workloadId;
          return (
            current.observedState === 'ready' && /^[a-f0-9-]{36}$/.test(workspaceWorkloadId ?? '')
          );
        },
        60_000,
        'the personal workspace is ready on the node',
      );

      const project = { org: admin.user.orgId, workspace, app: randomUUID(), owner: admin.user.id };
      const version = randomUUID();
      const candidate = await seedCandidate(project, version, 1);
      seedDatabase(`INSERT INTO personal_apps (id, org_id, owner_user_id, workspace_id, name)
VALUES ('${project.app}', '${project.org}', '${project.owner}', '${workspace}', 'AI acceptance fixture');
${candidate}`);
      const path = '/personal-apps/' + project.app;
      await expectStatus(
        await admin.call(path + '/release', 'PUT', { versionId: version, expectedVersionId: '' }),
        200,
        'publish the acceptance fixture',
      );

      const fetchProgram = await openProgram(admin, path, version);
      const health = await expectStatus(
        await fetchProgram('/healthz'),
        200,
        'the program health check answers through the window entry',
      );
      assert.equal(await health.text(), 'ok');
      const homepage = await expectStatus(
        await fetchProgram('/'),
        200,
        'the program homepage answers through the window entry',
      );
      assert.match(await homepage.text(), /WORKSPACE_AI_ACCEPTANCE/);

      let container;
      await waitFor(
        () => {
          const [found] = runningProgramContainers(project.app);
          container = found;
          return found !== undefined;
        },
        15_000,
        'the published program container is running on the node',
      );
      assert.equal(
        runningProgramContainers(project.app).length,
        1,
        'exactly one published program container is running',
      );

      const env = container.Config?.Env ?? [];
      const baseURL = envValue(env, 'DEOS_AI_BASE_URL');
      assert.match(baseURL, /^http:\/\/(?:\d{1,3}\.){3}\d{1,3}:\d+\/ai\/v1$/);
      const apiKey = envValue(env, 'DEOS_AI_API_KEY');
      // Assert with a boolean so a failure never echoes the secret value.
      assert.ok(/^dwk_[A-Za-z0-9_-]{43}$/.test(apiKey), 'the injected key is a workspace AI token');
      assert.equal(envValue(env, 'DEOS_PROGRAM_ID'), project.app);
      const expectedModel = process.env.DEOS_FORMAL_AI_MODEL;
      const modelEntry = env.find((entry) => entry.startsWith('DEOS_AI_MODEL='));
      if (expectedModel !== undefined) {
        assert.equal(envValue(env, 'DEOS_AI_MODEL'), expectedModel);
      } else if (modelEntry !== undefined) {
        assert.ok(
          modelEntry.slice('DEOS_AI_MODEL='.length).length > 0,
          'DEOS_AI_MODEL is present but empty',
        );
      }

      // The interactive workspace container itself must also receive the AI
      // environment, and must not be confused with a program container.
      const workspaceContainer = JSON.parse(nerdctl('inspect', 'deos-' + workspaceWorkloadId))[0];
      const workspaceEnv = workspaceContainer.Config?.Env ?? [];
      const workspaceBaseURL = envValue(workspaceEnv, 'DEOS_AI_BASE_URL');
      assert.match(
        workspaceBaseURL,
        /^http:\/\/(?:\d{1,3}\.){3}\d{1,3}:\d+\/ai\/v1$/,
        'the workspace container AI base URL is the literal proxy address',
      );
      const workspaceAPIKey = envValue(workspaceEnv, 'DEOS_AI_API_KEY');
      assert.ok(
        /^dwk_[A-Za-z0-9_-]{43}$/.test(workspaceAPIKey),
        'the workspace container carries a workspace AI token',
      );
      assert.equal(
        workspaceAPIKey,
        apiKey,
        'the workspace and program containers share the default workspace token',
      );
      assert.ok(
        !workspaceEnv.some((entry) => entry.startsWith('DEOS_PROGRAM_ID=')),
        'the workspace container must not carry DEOS_PROGRAM_ID',
      );
      if (expectedModel !== undefined) {
        assert.equal(envValue(workspaceEnv, 'DEOS_AI_MODEL'), expectedModel);
      } else if (workspaceEnv.some((entry) => entry.startsWith('DEOS_AI_MODEL='))) {
        assert.ok(
          envValue(workspaceEnv, 'DEOS_AI_MODEL').length > 0,
          'DEOS_AI_MODEL is present but empty in the workspace container',
        );
      }

      const first = modelsCall(container.Id);
      assert.equal(first.status, 200, 'GET /ai/v1/models through the injected environment');
      assert.ok(
        first.models > 0,
        'GET /ai/v1/models returned a non-empty OpenAI model list (the local gateway must publish official chat models)',
      );

      const egress = nerdctlExec(container.Id, 'python3', '-c', egressScript);
      assert.match(
        egress,
        /^EGRESS_BLOCKED=/m,
        'a connection to a non-AI external address must time out or be refused',
      );
      assert.doesNotMatch(egress, /^EGRESS_ALLOWED$/m);

      const keys = await expectStatus(
        await admin.call('/workspaces/' + workspace + '/ai-keys'),
        200,
        'list the workspace AI keys',
      );
      const defaultKey = (await keys.json()).items?.find(
        (item) => item.name === 'default' && item.status === 'active',
      );
      assert.ok(defaultKey, 'the program token belongs to an active workspace default key');
      assert.equal(defaultKey.workspaceId, workspace);
      await expectStatus(
        await admin.call('/workspaces/' + workspace + '/ai-keys/' + defaultKey.id, 'DELETE'),
        204,
        'revoke the default workspace AI key',
      );

      const revoked = modelsCall(container.Id);
      assert.equal(revoked.status, 401, 'the revoked key no longer authenticates');

      const [stillRunning] = runningProgramContainers(project.app);
      assert.equal(stillRunning?.Id, container.Id, 'the program keeps running after revocation');
      await expectStatus(
        await fetchProgram('/healthz'),
        200,
        'the program still serves its health check after revocation',
      );

      t.diagnostic(
        `Program container ${container.Id.slice(0, 12)} injected ${baseURL}; workspace container ${workspaceContainer.Id.slice(0, 12)} injected ${workspaceBaseURL} without DEOS_PROGRAM_ID; models=${first.models}; external egress blocked; revoked key returned ${revoked.status} while the container stayed running`,
      );
    },
  );
}
