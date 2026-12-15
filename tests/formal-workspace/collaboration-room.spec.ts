import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import type { ApiCollaborationArtifact, LoginResult } from '../../apps/shell/src/api/client';

const instance = process.env.DEOS_FORMAL_COLLABORATION_INSTANCE;

test('collaboration copies persist on the real Linux node and stop serving removed members', async ({
  baseURL,
  request,
}) => {
  test.skip(!instance, 'Run against a disposable formal collaboration instance.');
  expect(instance).toMatch(/^qiyao-room-[a-z0-9]{6,20}$/);
  if (!baseURL) throw new Error('Missing formal WebOS URL.');
  const nodeURL = process.env.DEOS_WORKSPACE_E2E_NODE_URL;
  if (!nodeURL) throw new Error('Missing formal node URL.');

  const docker = (...args: string[]) =>
    execFileSync('docker.exe', args, { encoding: 'utf8', timeout: 15_000 }).trim();
  const node = `deos-formal-node-${instance}`;
  for (const [container, endpoint] of [
    [node, nodeURL],
    [`deos-formal-web-${instance}`, baseURL],
  ]) {
    const url = new URL(endpoint);
    expect(url.protocol).toBe('http:');
    expect(url.hostname).toBe('127.0.0.1');
    expect(
      docker('inspect', '--format', '{{index .Config.Labels "deos.formal.instance"}}', container),
    ).toBe(instance);
    expect(docker('port', container)).toContain(`127.0.0.1:${url.port}`);
  }
  const nodeReady = async () => {
    const response = await request.get(new URL('/readyz', nodeURL).href);
    expect(response.status()).toBe(200);
    expect(await response.json()).toMatchObject({ status: 'ready', backend: 'nerdctl' });
  };
  await nodeReady();

  async function login(email: string, password: string) {
    const response = await fetch(new URL('/v1/auth/login', baseURL), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password }),
      signal: AbortSignal.timeout(10_000),
    });
    expect(response.status).toBe(200);
    const { user, token } = (await response.json()) as LoginResult;
    return {
      user,
      call: (
        path: string,
        method = 'GET',
        data?: object | Buffer,
        contentType = 'application/json',
      ) =>
        request.fetch(`/v1/orgs/${user.orgId}${path}`, {
          method,
          data,
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': contentType },
        }),
    };
  }
  // These accounts are seeded only in the disposable formal database.
  const [owner, member, outsider] = await Promise.all([
    login('demo@deos.local', 'demo1234'),
    login('viewer@deos.local', 'viewer1234'),
    login('other@deos.local', 'other1234'),
  ]);
  const rooms = '/collaboration-rooms';
  const created = await owner.call(rooms, 'POST', { name: '协作室真实卷验收' });
  expect(created.status()).toBe(201);
  const { room } = await created.json();
  expect(room.id).toMatch(/^[a-f0-9-]{36}$/);
  const roomPath = `${rooms}/${room.id}`;
  const artifacts = roomPath + '/artifacts';
  expect((await outsider.call(roomPath + '/messages')).status()).toBe(404);
  expect((await member.call(roomPath + '/messages')).status()).toBe(404);
  expect((await owner.call(roomPath + '/members/' + member.user.id, 'PUT')).status()).toBe(204);

  const message = { clientId: randomUUID(), body: '合成协作室验收消息' };
  const duplicate = await Promise.all([
    member.call(roomPath + '/messages', 'POST', message),
    member.call(roomPath + '/messages', 'POST', message),
  ]);
  expect(duplicate.map((item) => item.status())).toEqual([201, 201]);
  expect(await duplicate[0].json()).toEqual(await duplicate[1].json());

  const workspace = await owner.call('/workspaces', 'POST');
  expect([200, 201]).toContain(workspace.status());
  const { id: workspaceId } = await workspace.json();
  const filePath = 'formal-collaboration-' + randomUUID() + '.md';
  const source = `/workspaces/${workspaceId}/content?path=${filePath}`;
  async function writeSource(text: string) {
    const response = await owner.call(source, 'PUT', Buffer.from(text), 'application/octet-stream');
    expect(response.status()).toBe(204);
  }
  await writeSource('original synthetic report');
  const input = { workspaceId, path: filePath, clientId: randomUUID() };
  expect((await member.call(artifacts, 'POST', input)).status()).toBe(404);
  const share = await owner.call(artifacts, 'POST', input);
  expect(share.status()).toBe(201);
  const { artifact } = (await share.json()) as { artifact: ApiCollaborationArtifact };
  const repeat = await owner.call(artifacts, 'POST', input);
  expect(repeat.status()).toBe(201);
  expect(await repeat.json()).toEqual({ artifact });
  const volumePath = `/var/lib/deos/workspaces/${owner.user.orgId}/collaboration-${room.id}`;
  expect(docker('exec', node, 'ls', '-1', volumePath)).toBe(artifact.id);
  expect((await member.call(source)).status()).toBe(404);

  await writeSource('updated original after authorization');
  const nodePid = () => docker('exec', node, 'cat', '/run/deos-formal/node-agent.pid');
  const firstPid = nodePid();
  expect(firstPid).toMatch(/^\d+$/);
  docker('exec', node, 'kill', '-TERM', firstPid);
  await expect.poll(nodePid).not.toBe(firstPid);
  await expect(nodeReady).toPass();
  const download = `${artifacts}/${artifact.id}/content`;
  const copy = await member.call(download);
  expect(copy.status()).toBe(200);
  expect(await copy.text()).toBe('original synthetic report');
  expect(copy.headers()['cache-control']).toBe('private, no-store');
  expect((await owner.call(roomPath + '/members/' + member.user.id, 'DELETE')).status()).toBe(204);
  expect((await member.call(download)).status()).toBe(404);
  expect((await member.call(roomPath + '/messages')).status()).toBe(404);
  expect((await member.call(artifacts)).status()).toBe(404);
  expect(await (await member.call(rooms)).json()).toEqual({ rooms: [] });
  expect(await (await owner.call(artifacts)).json()).toEqual({ artifacts: [artifact] });
});
