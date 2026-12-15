import { execFileSync } from 'node:child_process';
import { expect, test } from '@playwright/test';
import type {
  ApiTerminalSession,
  ApiWorkspace,
  ApiWorkspaceRuntimePolicyView,
  LoginResult,
} from '../../apps/shell/src/api/client';
import { signInWebOS } from './webos-fixture';

const instance = process.env.DEOS_FORMAL_INSTANCE;
const nonce = 'workspace-idle-acceptance';
const appPort = 8080;

function localDocker() {
  const run = (...args: string[]) =>
    execFileSync('docker.exe', args, { encoding: 'utf8', timeout: 15_000 }).trim();
  const endpoint =
    process.env.DOCKER_HOST && !process.env.DOCKER_CONTEXT
      ? process.env.DOCKER_HOST
      : run(
          'context',
          'inspect',
          '--format',
          '{{ (index .Endpoints "docker").Host }}',
          '--',
          run('context', 'show'),
        );
  expect(endpoint).toMatch(/^npipe:\/\/\/\/\.\/pipe\/[\w.-]+$/);
  return (...args: string[]) => run('--host', endpoint, ...args);
}

test('active Linux terminal and WebSocket postpone idle stop and reopening preserves the volume', async ({
  baseURL,
  page,
  request,
}) => {
  test.skip(!instance, 'Run against a disposable formal Linux instance.');
  test.setTimeout(150_000);
  expect(instance).toMatch(/^(?:smoke|qiyao-scheduled)-[a-f0-9]{12}$/);
  const nodeURL = process.env.DEOS_WORKSPACE_E2E_NODE_URL;
  if (!baseURL || !nodeURL) throw new Error('Formal WebOS and node URLs are required.');
  const web = new URL(baseURL);
  const node = new URL(nodeURL);
  const docker = localDocker();
  for (const [url, role] of [
    [web, 'web'],
    [node, 'node'],
  ] as const) {
    expect(url.protocol).toBe('http:');
    expect(url.hostname).toBe('127.0.0.1');
    const container = `deos-formal-${role}-${instance}`;
    expect(
      docker('inspect', '--format', '{{index .Config.Labels "deos.formal.instance"}}', container),
    ).toBe(instance);
    expect(docker('port', container)).toContain(`127.0.0.1:${url.port}`);
  }
  const database = `deos-formal-db-${instance}`;
  expect(
    docker('inspect', '--format', '{{index .Config.Labels "deos.formal.instance"}}', database),
  ).toBe(instance);
  expect(await (await request.get(new URL('/readyz', node).href)).json()).toMatchObject({
    status: 'ready',
    backend: 'nerdctl',
  });
  await test.step('save and reopen the personal idle setting in WebOS', async () => {
    await signInWebOS(page);
    const settings = page.getByRole('dialog', { name: '系统设置', exact: true });
    const open = () =>
      page
        .getByRole('navigation', { name: '桌面快捷方式' })
        .getByRole('button', { name: '打开系统设置', exact: true })
        .press('Enter');
    await open();
    await settings.getByRole('button', { name: '容器', exact: true }).click();
    const policy = settings.getByRole('region', { name: '运行策略' });
    const idle = policy.getByRole('checkbox', { name: '自动停止空闲工作区' });
    if (!(await idle.isChecked())) await idle.check();
    const field = policy.getByLabel('空闲秒数');
    const duration = (await field.inputValue()) === '121' ? '122' : '121';
    await field.fill(duration);
    await policy.getByRole('button', { name: '保存策略' }).click();
    await expect(policy.getByText('已保存运行策略')).toBeVisible();
    await settings.getByRole('button', { name: '关闭', exact: true }).click();
    await expect(settings).toBeHidden();
    await open();
    await settings.getByRole('button', { name: '容器', exact: true }).click();
    await expect(policy.getByLabel('空闲秒数')).toHaveValue(duration);
  });
  const login = await request.post('/v1/auth/login', {
    data: { email: 'demo@deos.local', password: 'demo1234' },
  });
  expect(login.status()).toBe(200);
  const { user, token } = (await login.json()) as LoginResult;
  const root = `/v1/orgs/${user.orgId}/workspaces`;
  const call = (path: string, method = 'GET', data?: object) =>
    request.fetch(path, { method, data, headers: { Authorization: `Bearer ${token}` } });
  const created = await call(root, 'POST', { kind: 'team' });
  expect(created.status()).toBe(201);
  const started = (await created.json()) as ApiWorkspace;
  const path = `${root}/${started.id}`;
  expect((await call(`${path}/terminal-sessions`, 'POST')).status()).toBe(409);
  expect(started.id).toMatch(/^[a-f0-9-]{36}$/);
  const pg = (sql: string) =>
    docker(
      'exec',
      database,
      'psql',
      '-XAtq',
      '-v',
      'ON_ERROR_STOP=1',
      '-U',
      'deos',
      '-d',
      'deos',
      '-c',
      sql,
    );
  const policyPath = `${path}/runtime-policy`;
  const currentPolicy = await call(policyPath);
  expect(currentPolicy.status()).toBe(200);
  const previous = (await currentPolicy.json()) as ApiWorkspaceRuntimePolicyView;
  expect(previous).toMatchObject({
    canManage: true,
    idleAvailable: true,
    idleTimeoutSeconds: null,
    networkMode: 'deployment',
  });
  const savedPolicy = await call(policyPath, 'PUT', {
    idleTimeoutSeconds: 2,
    networkMode: previous.networkMode,
    revision: previous.revision,
  });
  expect(savedPolicy.status()).toBe(200);
  expect(await savedPolicy.json()).toMatchObject({
    idleTimeoutSeconds: 2,
    revision: previous.revision + 1,
  });
  const current = async () => (await (await call(path)).json()) as ApiWorkspace;
  const lastActivity = () =>
    pg(`SELECT last_activity_at FROM workspaces WHERE id = '${started.id}'`);
  const running = (workloadId?: string) =>
    docker(
      'exec',
      `deos-formal-node-${instance}`,
      '/opt/nerdctl/nerdctl',
      'ps',
      '--format',
      '{{.Names}}',
    )
      .split(/\r?\n/)
      .includes(`deos-${workloadId}`);

  async function terminal() {
    const reply = await call(`${path}/terminal-sessions`, 'POST');
    expect(reply.status(), 'open a terminal from a sleeping workspace').toBe(201);
    const ticket = (await reply.json()) as ApiTerminalSession;
    const socketURL = new URL(ticket.websocketPath, web);
    expect(socketURL.origin).toBe(web.origin);
    socketURL.protocol = 'ws:';
    const socket = new WebSocket(socketURL, ['deos.terminal.v1', ticket.token]);
    const state = { output: '' };
    socket.binaryType = 'arraybuffer';
    socket.addEventListener('message', (event) => {
      if (event.data instanceof ArrayBuffer) {
        state.output = (state.output + Buffer.from(event.data).toString('utf8')).slice(-16_384);
      }
    });
    await expect.poll(() => socket.readyState, { timeout: 10_000 }).toBe(WebSocket.OPEN);
    return { socket, state };
  }

  const first = await terminal();
  let ready: ApiWorkspace;
  try {
    first.socket.send(
      Buffer.from(
        `printf 'persisted\\n' > /workspace/${nonce}; printf '\\n%s%s\\n' FORMAL_IDLE_ TERMINAL_READY\n`,
      ),
    );
    await expect.poll(() => first.state.output).toContain('FORMAL_IDLE_TERMINAL_READY');
    ready = await current();
    expect(ready).toMatchObject({
      desiredState: 'running',
      observedState: 'ready',
      generation: started.generation + 1,
    });
    expect(running(ready.workloadId)).toBe(true);
    const terminalActivity = lastActivity();
    await expect.poll(lastActivity, { timeout: 16_000 }).not.toBe(terminalActivity);
    expect((await current()).generation).toBe(ready.generation);
  } finally {
    first.socket.close();
  }

  await expect
    .poll(async () => (await current()).observedState, { timeout: 15_000 })
    .toBe('stopped');
  expect(running(ready.workloadId)).toBe(false);
  const reopened = await terminal();
  try {
    reopened.socket.send(
      Buffer.from(
        [
          `printf '\\n%s%s=%s\\n' FORMAL_IDLE_ FILE "$(cat /workspace/${nonce})"`,
          `nohup ttyd --interface 0.0.0.0 --port ${appPort} --writable /bin/sh -c 'printf "%s%s\\n" FORMAL_IDLE_ WEB_READY; exec cat' >/tmp/idle-app.log 2>&1 </dev/null &`,
          `for i in $(seq 1 60); do wget -qO- http://127.0.0.1:${appPort}/token >/dev/null 2>&1 && { printf '\\n%s%s\\n' FORMAL_IDLE_ APP_SERVING; break; }; sleep 0.1; done`,
          '',
        ].join('\n'),
      ),
    );
    await expect.poll(() => reopened.state.output).toContain('FORMAL_IDLE_FILE=persisted');
    await expect.poll(() => reopened.state.output).toContain('FORMAL_IDLE_APP_SERVING');
    expect(await current()).toMatchObject({
      workloadId: ready.workloadId,
      volumeId: ready.volumeId,
      generation: ready.generation + 2,
    });
    expect((await call(`${path}/web-apps`, 'POST', { port: appPort })).status()).toBe(201);
    const session = await call(`${path}/web-sessions`, 'POST', { port: appPort });
    expect(session.status()).toBe(201);
    const entry = new URL((await session.json()).entryUrl);
    expect(entry.hostname).toMatch(/^ws-[a-f0-9-]{36}\.localhost$/);
    expect(entry.port).toBe(web.port);
    let appOutput = '';
    page.on('websocket', (socket) => {
      if (new URL(socket.url()).hostname === entry.hostname) {
        socket.on('framereceived', ({ payload }) => (appOutput += payload.toString()));
      }
    });
    expect((await page.goto(entry.href))?.status()).toBe(200);
    await expect.poll(() => appOutput).toContain('FORMAL_IDLE_WEB_READY');
    reopened.socket.close();
    await expect.poll(() => reopened.socket.readyState).toBe(WebSocket.CLOSED);
    await expect
      .poll(() =>
        pg(
          `SELECT count(*) FROM workspace_activity_leases WHERE workspace_id = '${started.id}' AND kind = 'terminal'`,
        ),
      )
      .toBe('0');
    const webActivity = lastActivity();
    await expect.poll(lastActivity, { timeout: 16_000 }).not.toBe(webActivity);
    expect((await current()).observedState).toBe('ready');
  } finally {
    reopened.socket.close();
    await page.close();
  }
  await expect
    .poll(async () => (await current()).observedState, { timeout: 75_000 })
    .toBe('stopped');
  expect(running(ready.workloadId)).toBe(false);
  expect(await current()).toMatchObject({
    workloadId: ready.workloadId,
    volumeId: ready.volumeId,
    generation: ready.generation + 3,
  });
});
