import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiUser } from '../../api/client';
import { useSessionStore } from '../../session/sessionStore';
import Collaboration from './App';

const user: ApiUser = {
  id: 'owner',
  orgId: 'org-a',
  displayName: '林青',
  email: 'owner@example.test',
  roles: ['owner'],
};
const other = {
  id: 'member',
  orgId: user.orgId,
  displayName: '林晓',
  email: 'member@example.test',
  roles: ['viewer'],
  status: 'active',
};
const createdAt = '2026-12-04T01:00:00Z';
const base = '/v1/orgs/org-a/collaboration-rooms';

function mockRooms() {
  const rooms: { id: string; name: string; ownerId: string; createdAt: string }[] = [];
  const messages: {
    id: string;
    authorId: string;
    body: string;
    clientId: string;
    createdAt: string;
  }[] = [];
  const members = [{ userId: 'owner', displayName: '林青' }];
  let revoked = false;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), 'https://local.example.test');
      const method = init?.method ?? 'GET';
      const headers = new Headers(init?.headers);
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
      const memberToken = headers.get('Authorization') === 'Bearer member-token';
      if (url.pathname === '/v1/orgs/org-a/members') {
        return Response.json({ items: [{ ...user, status: 'active' }, other] });
      }
      if (url.pathname === base) {
        if (method === 'POST') {
          const room = { id: 'room-1', name: body.name, ownerId: user.id, createdAt };
          rooms.push(room);
          return Response.json({ room }, { status: 201 });
        }
        return Response.json({ rooms: memberToken && revoked ? [] : rooms });
      }
      if (memberToken && revoked)
        return Response.json({ code: 'COLLABORATION_ROOM_NOT_FOUND' }, { status: 404 });
      if (url.pathname === base + '/room-1/members') return Response.json({ members });
      if (url.pathname === base + '/room-1/members/member' && method === 'PUT') {
        members.push({ userId: other.id, displayName: other.displayName });
        return new Response(null, { status: 204 });
      }
      if (url.pathname === base + '/room-1/messages') {
        if (method === 'POST') {
          const message = {
            id: 'm-1',
            authorId: user.id,
            body: body.body,
            clientId: body.clientId,
            createdAt,
          };
          messages.push(message);
          return Response.json({ message }, { status: 201 });
        }
        return Response.json({ messages, nextBefore: '' });
      }
      if (url.pathname === base + '/room-1/artifacts') {
        return Response.json({
          artifacts: [
            {
              id: 'a1',
              name: 'first.md',
              sourceWorkspaceId: 'w',
              sourcePath: 'reports/first.md',
              sourceAuthorId: 'owner',
              sourceRunId: 'r1',
              sourceSkill: 'daily-brief',
              sharedBy: 'owner',
              createdAt,
            },
            {
              id: 'a2',
              name: 'second.md',
              sourceWorkspaceId: 'w',
              sourcePath: 'reports/second.md',
              sourceAuthorId: 'owner',
              sourceRunId: 'r2',
              sourceSkill: 'csv-summary',
              sharedBy: 'owner',
              createdAt,
            },
          ],
        });
      }
      throw new Error(`Unexpected ${method} ${url.pathname}`);
    }),
  );
  return {
    revoke: () => {
      revoked = true;
    },
  };
}

describe('人机协作室', () => {
  beforeEach(() => useSessionStore.setState({ status: 'signedIn', token: 'owner-token', user }));
  afterEach(() => {
    cleanup();
    useSessionStore.setState({ status: 'signedOut', token: null, user: null });
    vi.unstubAllGlobals();
  });

  it('创建房间、邀请组织成员、发布纯文本，关闭后重开仍显示消息和多个独立产物', async () => {
    mockRooms();
    const window = render(<Collaboration />);
    fireEvent.change(await screen.findByRole('textbox', { name: '房间名称' }), {
      target: { value: '资料审阅' },
    });
    fireEvent.click(screen.getByRole('button', { name: '创建房间' }));
    expect(await screen.findByRole('heading', { name: '资料审阅' })).toBeVisible();

    fireEvent.click(await screen.findByRole('button', { name: '添加成员' }));
    fireEvent.change(await screen.findByRole('combobox', { name: '组织成员' }), {
      target: { value: 'member' },
    });
    fireEvent.click(screen.getByRole('button', { name: '确认添加' }));
    expect(await screen.findByRole('button', { name: '移除 林晓' })).toBeVisible();

    fireEvent.change(screen.getByRole('textbox', { name: '发送消息' }), {
      target: { value: '先评审 <议题>' },
    });
    fireEvent.click(screen.getByRole('button', { name: '发送' }));
    expect(await screen.findByText('先评审 <议题>')).toBeVisible();

    window.unmount();
    render(<Collaboration />);
    const messages = await screen.findByRole('region', { name: '讨论' });
    expect(await within(messages).findByText('先评审 <议题>')).toBeVisible();
    expect(await screen.findByText('first.md')).toBeVisible();
    expect(screen.getByText('second.md')).toBeVisible();
    expect(screen.getByText('政策简报')).toBeVisible();
    expect(screen.getByText('表格摘要')).toBeVisible();
  });

  it('撤权后刷新会移走房间及已显示的内容', async () => {
    const state = mockRooms();
    render(<Collaboration />);
    fireEvent.change(await screen.findByRole('textbox', { name: '房间名称' }), {
      target: { value: '授权房间' },
    });
    fireEvent.click(screen.getByRole('button', { name: '创建房间' }));
    await screen.findByText('first.md');
    act(() => useSessionStore.setState({ token: 'member-token', user: other }));
    expect(await screen.findByText('first.md')).toBeVisible();
    state.revoke();
    fireEvent.click(screen.getByRole('button', { name: '刷新房间' }));
    expect(await screen.findByText('你已无法访问该房间。')).toBeVisible();
    expect(screen.queryByText('first.md')).not.toBeInTheDocument();
  });
});

describe('replay of a shared workspace file', () => {
  beforeEach(() => useSessionStore.setState({ status: 'signedIn', token: 'owner-token', user }));
  afterEach(() => {
    cleanup();
    useSessionStore.setState({ status: 'signedOut', token: null, user: null });
    vi.unstubAllGlobals();
  });

  function shareFixture() {
    const rooms = [
      { id: 'room-1', name: '资料审阅', ownerId: user.id, createdAt },
      { id: 'room-2', name: '讨论其他资料', ownerId: user.id, createdAt },
    ];
    const posts: string[] = [];
    const artifacts = new Map<string, object>();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = new URL(String(input), 'https://local.example.test').pathname;
        if (path === base) return Response.json({ rooms });
        if (path.endsWith('/members'))
          return Response.json({ members: [{ userId: user.id, displayName: user.displayName }] });
        if (path.endsWith('/messages')) return Response.json({ messages: [], nextBefore: '' });
        if (path === '/v1/orgs/org-a/workspaces') {
          return Response.json({
            items: [
              {
                id: 'ws-1',
                orgId: user.orgId,
                kind: 'personal',
                desiredState: 'stopped',
                observedState: 'stopped',
                generation: 1,
              },
            ],
          });
        }
        if (path === '/v1/orgs/org-a/workspaces/ws-1/files') {
          return Response.json({
            items: [{ path: 'brief.md', name: 'brief.md', isDir: false, size: 5 }],
          });
        }
        if (path === base + '/room-2/artifacts') return Response.json({ artifacts: [] });
        if (path === base + '/room-1/artifacts') {
          if (init?.method !== 'POST') return Response.json({ artifacts: [...artifacts.values()] });
          const { clientId } = JSON.parse(String(init.body)) as { clientId: string };
          posts.push(clientId);
          if (!artifacts.has(clientId)) {
            artifacts.set(clientId, {
              id: 'artifact-' + posts.length,
              name: 'brief.md',
              sourceWorkspaceId: 'ws-1',
              sourcePath: 'brief.md',
              sourceAuthorId: user.id,
              sharedBy: user.id,
              createdAt,
            });
          }
          if (posts.length === 1) throw new Error('Connection lost after share committed');
          return Response.json({ artifact: artifacts.get(clientId) }, { status: 201 });
        }
        throw new Error(`Unexpected path ${path}`);
      }),
    );
    return posts;
  }

  async function openShare() {
    fireEvent.click(await screen.findByRole('button', { name: '分享工作区文件' }));
    const field = await screen.findByRole('combobox', { name: '共享文件' });
    fireEvent.change(field, { target: { value: 'brief.md' } });
  }

  it('deduplicates the share reply after the room refresh already loaded the committed copy', async () => {
    const posts = shareFixture();
    render(<Collaboration />);
    await openShare();
    fireEvent.click(screen.getByRole('button', { name: '复制到房间' }));
    await screen.findByRole('alert');

    fireEvent.click(screen.getByRole('button', { name: '刷新房间' }));
    await screen.findByRole('button', { name: '下载 brief.md' });
    fireEvent.click(screen.getByRole('button', { name: '复制到房间' }));
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: '复制到房间' })).not.toBeInTheDocument(),
    );
    expect(screen.getAllByRole('button', { name: '下载 brief.md' })).toHaveLength(1);
    expect(posts).toEqual([posts[0], posts[0]]);
  });

  it('reuses the share key after switching rooms and reloading the room list', async () => {
    const posts = shareFixture();
    render(<Collaboration />);
    await openShare();
    fireEvent.click(screen.getByRole('button', { name: '复制到房间' }));
    await screen.findByRole('alert');

    fireEvent.click(screen.getByRole('button', { name: '讨论其他资料' }));
    await screen.findByRole('heading', { name: '讨论其他资料' });
    fireEvent.click(screen.getByRole('button', { name: '刷新房间列表' }));
    fireEvent.click(await screen.findByRole('button', { name: '资料审阅' }));
    await openShare();
    fireEvent.click(screen.getByRole('button', { name: '复制到房间' }));
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: '复制到房间' })).not.toBeInTheDocument(),
    );
    expect(posts).toEqual([posts[0], posts[0]]);
    expect(screen.getAllByRole('button', { name: '下载 brief.md' })).toHaveLength(1);
  });
});
