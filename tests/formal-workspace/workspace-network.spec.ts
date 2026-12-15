import { execFileSync, spawnSync } from 'node:child_process';
import { expect, test } from '@playwright/test';
import type {
  ApiWorkspace,
  ApiWorkspaceRuntimePolicy,
  ApiWorkspaceRuntimePolicyView,
  ApiWorkspaceWebSession,
  LoginResult,
} from '../../apps/shell/src/api/client';
import { signInWebOS } from './webos-fixture';

const instance = process.env.DEOS_FORMAL_NETWORK_INSTANCE;
const marker = 'workspace-network-policy-proof';

test('WebOS narrows real Linux egress while preserving workspace data and inbound Web access', async ({
  baseURL,
  page,
  request,
}) => {
  test.skip(!instance, 'Use the isolated workspace network fixture.');
  expect(instance).toMatch(/^smoke-[a-f0-9]{12}$/);
  const nodeURL = process.env.DEOS_WORKSPACE_E2E_NODE_URL;
  if (!baseURL || !nodeURL) throw new Error('Formal WebOS and node URLs are required.');
  const cli = (...args: string[]) =>
    execFileSync('docker.exe', args, { encoding: 'utf8', timeout: 15_000 }).trim();
  const endpoint =
    process.env.DOCKER_HOST && !process.env.DOCKER_CONTEXT
      ? process.env.DOCKER_HOST
      : cli(
          'context',
          'inspect',
          '--format',
          '{{ (index .Endpoints "docker").Host }}',
          '--',
          cli('context', 'show'),
        );
  expect(endpoint).toMatch(/^npipe:\/\/\/\/\.\/pipe\/[\w.-]+$/);
  const docker = (...args: string[]) => cli('--host', endpoint, ...args);
  const node = `deos-formal-node-${instance}`;
  const network = `deos-formal-net-${instance}`;
  const label = '{{index .Config.Labels "deos.formal.instance"}}';
  for (const [url, container] of [
    [baseURL, `deos-formal-web-${instance}`],
    [nodeURL, node],
  ] as const) {
    const origin = new URL(url);
    expect(origin.protocol).toBe('http:');
    expect(origin.hostname).toBe('127.0.0.1');
    expect(docker('inspect', '--format', label, container)).toBe(instance);
    expect(docker('port', container)).toContain(`127.0.0.1:${origin.port}`);
  }
  expect(await (await request.get(new URL('/readyz', nodeURL).href)).json()).toMatchObject({
    status: 'ready',
    backend: 'nerdctl',
  });

  function fixture(kind: 'private' | 'public') {
    const name = `deos-formal-egress-${kind}-${instance}`;
    expect(docker('inspect', '--format', label, name)).toBe(instance);
    expect(
      docker('network', 'inspect', '--format', '{{index .Labels "deos.formal.instance"}}', network),
    ).toBe(instance);
    const interfaceAddress = docker(
      'inspect',
      '--format',
      `{{ (index .NetworkSettings.Networks "${network}").IPAddress }}`,
      name,
    );
    expect(interfaceAddress).toMatch(/^10\.\d+\.\d+\.\d+$/);
    const address =
      kind === 'private'
        ? interfaceAddress
        : docker('exec', name, 'ip', '-4', 'addr', 'show', 'dev', 'eth0').match(
            /\binet (198\.18\.\d+\.\d+)\/32\b/,
          )?.[1];
    if (!address)
      throw new Error('The synthetic public test alias is not attached to the fixture.');
    return `http://${address}:8080/`;
  }
  const privateURL = fixture('private');
  const publicURL = fixture('public');
  const login = await request.post('/v1/auth/login', {
    data: { email: 'demo@deos.local', password: 'demo1234' },
  });
  expect(login.status()).toBe(200);
  const { user, token } = (await login.json()) as LoginResult;
  const root = `/v1/orgs/${user.orgId}/workspaces`;
  const call = (path: string, method = 'GET', data?: object) =>
    request.fetch(path, { method, data, headers: { Authorization: `Bearer ${token}` } });
  const created = await call(root, 'POST', { kind: 'personal' });
  expect(created.status()).toBe(201);
  const { id } = (await created.json()) as ApiWorkspace;
  const path = `${root}/${id}`;
  const policyPath = `${path}/runtime-policy`;
  const started = await call(`${path}/start`, 'POST');
  expect(started.status()).toBe(200);
  const original = (await started.json()) as ApiWorkspace;
  expect(original.observedState).toBe('ready');
  expect(original.workloadId).toMatch(/^[a-f0-9-]{36}$/);
  expect(original.volumeId).toBeTruthy();
  const settings = page.getByRole('dialog', { name: '系统设置', exact: true });
  const panel = settings.getByRole('region', { name: '运行策略' });
  const networkSelect = panel.getByLabel('网络访问');
  async function openPolicy() {
    await page
      .getByRole('navigation', { name: '桌面快捷方式' })
      .getByRole('button', { name: '打开系统设置', exact: true })
      .press('Enter');
    await settings.getByRole('button', { name: '容器', exact: true }).click();
  }

  const workload = `deos-${original.workloadId}`;
  const runtimeArgs = ['exec', node, '/opt/nerdctl/nerdctl', 'exec', workload];
  const exec = (...args: string[]) =>
    spawnSync('docker.exe', ['--host', endpoint, ...runtimeArgs, ...args], {
      encoding: 'utf8',
      timeout: 8_000,
    });
  function expectTraffic(url: string, payload: string | null) {
    const result = exec('wget', '-T', '3', '-qO-', url);
    expect(result.error, `run wget against the isolated fixture at ${url}`).toBeUndefined();
    if (payload === null) {
      expect(result.status, `outbound traffic blocked to ${url}`).not.toBe(0);
      expect(result.stdout).toBe('');
    } else {
      expect(result.status, `outbound traffic allowed to ${url}: ${result.stderr.trim()}`).toBe(0);
      expect(result.stdout).toContain(payload);
    }
  }
  async function change(
    mode: ApiWorkspaceRuntimePolicy['networkMode'],
    revision: number,
    generation: number,
  ) {
    await networkSelect.selectOption(mode);
    const [response] = await Promise.all([
      page.waitForResponse(
        (candidate) =>
          candidate.request().method() === 'PUT' &&
          new URL(candidate.url()).pathname === policyPath,
      ),
      panel.getByRole('button', { name: '保存策略', exact: true }).click(),
    ]);
    expect(response.status(), `node confirmed ${mode}`).toBe(200);
    const applied = (await response.json()) as ApiWorkspaceRuntimePolicyView;
    expect(applied).toMatchObject({
      networkStatus: 'applied',
      networkMode: mode,
      revision: revision + 1,
    });
    await expect(panel.getByText('已保存运行策略')).toBeVisible();
    expect(await (await call(path)).json()).toMatchObject({
      workloadId: original.workloadId,
      volumeId: original.volumeId,
      desiredState: 'running',
      observedState: 'ready',
      generation,
    });
  }
  try {
    await signInWebOS(page);
    await openPolicy();
    await expect(networkSelect).toHaveValue('deployment');
    expectTraffic(privateURL, 'Directory listing');
    expectTraffic(publicURL, 'Directory listing');
    expect(exec('sh', '-ec', `printf '%s' '${marker}' > /workspace/network-proof`).status).toBe(0);

    await change('private', 0, original.generation + 1);
    expectTraffic(privateURL, 'Directory listing');
    expectTraffic(publicURL, null);

    await change('disabled', 1, original.generation + 2);
    expectTraffic(privateURL, null);
    expectTraffic(publicURL, null);
    expect(exec('cat', '/workspace/network-proof').stdout).toBe(marker);

    await settings.getByRole('button', { name: '关闭', exact: true }).click();
    await expect(settings).toBeHidden();
    await openPolicy();
    await expect(networkSelect).toHaveValue('disabled');

    expect(
      exec(
        'sh',
        '-ec',
        'nohup ttyd --interface 0.0.0.0 --port 8080 /bin/sh >/tmp/network-web.log 2>&1 </dev/null &',
      ).status,
    ).toBe(0);
    await expect
      .poll(() => exec('wget', '-T', '1', '-qO-', 'http://127.0.0.1:8080/token').status)
      .toBe(0);
    expect((await call(`${path}/web-apps`, 'POST', { port: 8080 })).status()).toBe(201);
    const session = await call(`${path}/web-sessions`, 'POST', { port: 8080 });
    expect(session.status()).toBe(201);
    const { entryUrl } = (await session.json()) as ApiWorkspaceWebSession;
    const origin = new URL(entryUrl);
    expect(origin.hostname).toMatch(/^ws-[a-f0-9-]{36}\.localhost$/);
    expect(origin.port).toBe(new URL(baseURL).port);
    expect((await page.goto(entryUrl))?.status()).toBe(200);
  } finally {
    expect.soft((await call(`${path}/stop`, 'POST')).status()).toBe(200);
  }
});
