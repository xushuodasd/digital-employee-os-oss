import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  ApiApp,
  ApiCollaborationArtifact,
  ApiCollaborationRoom,
  ApiUser,
} from '../../api/client';
import { useSessionStore } from '../../session/sessionStore';
import App from './App';

const appId = 'official-enterprise-qa';
const app: ApiApp = {
  id: appId,
  name: '企业知识问答助手',
  entry: 'builtin',
  version: '1.0.0',
  type: 'native',
  category: 'AI',
  permissions: [],
  distribution: 'builtin',
  installed: true,
  plan: 'free',
  priceCents: 0,
  trialDays: 0,
  ratingAvg: 0,
  ratingCount: 0,
  updateAvailable: false,
};
const user: ApiUser = {
  id: 'owner',
  orgId: 'org-a',
  email: 'owner@example.test',
  displayName: '林青',
  roles: ['owner'],
};
const createdAt = '2026-12-04T01:00:00Z';
const reviewSources = [
  {
    id: 'policy-a',
    title: '通行办法甲',
    body: '规定：访客通行证｜需提前一天申请。\n咨询：访客通行证｜前台 8012。',
  },
  {
    id: 'policy-b',
    title: '通行办法乙',
    body: '规定：访客通行证｜可当天申请。',
  },
];

type Post = { body: string; clientId: string };

function signIn(next: ApiUser = user) {
  useSessionStore.setState({
    status: 'signedIn',
    token: `token-${next.id}-${next.orgId}`,
    user: next,
    apps: [app],
  });
}

function handoffServer(options: {
  sources: { id: string; title: string; body: string }[];
  question: string;
  rooms?: ApiCollaborationRoom[];
}) {
  const posts: Post[] = [];
  let roomsDenied = false;
  let sendDenied = false;
  let offline = false;
  let holding = false;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = () => resolve();
  });
  const rooms = options.rooms ?? [
    { id: 'room-1', name: '知识问答协作室', ownerId: user.id, createdAt },
  ];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), 'https://os.example.test');
      const method = init?.method ?? 'GET';
      if (url.pathname === `/v1/orgs/org-a/apps/${appId}/user-state`) {
        return Response.json({
          revision: 1,
          data: { version: 1, question: options.question, sources: options.sources },
        });
      }
      if (url.pathname === '/v1/orgs/org-a/collaboration-rooms') {
        if (roomsDenied) return Response.json({ code: 'FORBIDDEN' }, { status: 403 });
        return Response.json({ rooms });
      }
      if (
        url.pathname === '/v1/orgs/org-a/collaboration-rooms/room-1/messages' &&
        method === 'POST'
      ) {
        const post = JSON.parse(String(init?.body)) as Post;
        posts.push(post);
        if (holding) await gate;
        if (offline) throw new Error('connection lost');
        if (sendDenied) {
          return Response.json({ code: 'COLLABORATION_ROOM_NOT_FOUND' }, { status: 404 });
        }
        return Response.json(
          {
            message: {
              id: `m-${posts.length}`,
              authorId: user.id,
              body: post.body,
              clientId: post.clientId,
              createdAt,
            },
          },
          { status: 201 },
        );
      }
      throw new Error(`Unexpected ${method} ${url.pathname}`);
    }),
  );
  return {
    posts,
    denyRooms: () => (roomsDenied = true),
    denySend: () => (sendDenied = true),
    allowSend: () => (sendDenied = false),
    failNetwork: () => (offline = true),
    recoverNetwork: () => (offline = false),
    hold: () => (holding = true),
    release: () => release(),
  };
}

async function openHandoffPanel() {
  fireEvent.click(await screen.findByRole('button', { name: '转人工' }));
}

async function openHandoff() {
  await openHandoffPanel();
  return screen.findByRole('combobox', { name: '目标协作室' });
}

function chooseRoom(value = 'room-1') {
  fireEvent.change(screen.getByRole('combobox', { name: '目标协作室' }), {
    target: { value },
  });
}

function reviewAndConfirm() {
  fireEvent.click(screen.getByRole('checkbox', { name: /我已核对/ }));
  fireEvent.click(screen.getByRole('button', { name: '确认发送' }));
}

const sharedRoom: ApiCollaborationRoom = {
  id: 'room-1',
  name: '知识问答协作室',
  ownerId: user.id,
  createdAt,
};
const sharedArtifact: ApiCollaborationArtifact = {
  id: 'artifact-1',
  name: '通行办法.txt',
  sourceWorkspaceId: 'ws-1',
  sourcePath: 'private/never-used.txt',
  sharedBy: user.id,
  createdAt,
};
const localPolicy = {
  id: 'local-policy',
  title: '本地通行办法',
  body: '规定：访客通行证｜本地需提前三天申请。\n咨询：访客通行证｜前台 8012。',
};
const sharedPolicyFirstLine = '规定：访客通行证｜须提前一天由共享制度确认。';
const sharedPolicyBody = `${sharedPolicyFirstLine}\n咨询：访客通行证｜共享前台 8012。`;
const sharedCitationName = '通行办法.txt · 共享制度 · 第 1 行';
const sharedQuote = '须提前一天由共享制度确认。';

/** Collaboration API mock for the shared-policy picker and bounded reads. */
function sharedPolicyServer(
  options: {
    privateSources?: { id: string; title: string; body: string }[];
    sharedBody?: string;
  } = {},
) {
  let artifactsDenied = false;
  let contentFails = false;
  let holdingContent = false;
  let releaseContent!: () => void;
  const contentGate = new Promise<void>((resolve) => {
    releaseContent = () => resolve();
  });
  const calls: string[] = [];
  const contentInits: RequestInit[] = [];
  const privateSources = options.privateSources ?? [localPolicy];
  const sharedBody = options.sharedBody ?? sharedPolicyBody;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), 'https://os.example.test');
      const method = init?.method ?? 'GET';
      calls.push(`${method} ${url.pathname}`);
      if (url.pathname === `/v1/orgs/org-a/apps/${appId}/user-state`) {
        return Response.json({
          revision: 1,
          data: {
            version: 1,
            question: '访客通行证怎么办理？',
            sources: privateSources,
          },
        });
      }
      if (url.pathname === '/v1/orgs/org-a/collaboration-rooms') {
        return Response.json({ rooms: [sharedRoom] });
      }
      if (url.pathname === '/v1/orgs/org-a/collaboration-rooms/room-1/artifacts') {
        if (artifactsDenied) return Response.json({ code: 'FORBIDDEN' }, { status: 403 });
        return Response.json({ artifacts: [sharedArtifact] });
      }
      if (
        url.pathname ===
        `/v1/orgs/org-a/collaboration-rooms/room-1/artifacts/${sharedArtifact.id}/content`
      ) {
        contentInits.push(init ?? {});
        if (holdingContent) await contentGate;
        if (contentFails) throw new Error('connection lost');
        return new Response(sharedBody, { status: 200 });
      }
      throw new Error(`Unexpected ${method} ${url.pathname}`);
    }),
  );
  return {
    calls,
    contentInits,
    denyArtifacts: () => {
      artifactsDenied = true;
    },
    allowArtifacts: () => {
      artifactsDenied = false;
    },
    failContent: () => {
      contentFails = true;
    },
    holdContent: () => {
      holdingContent = true;
    },
    releaseContent: () => {
      holdingContent = false;
      releaseContent();
    },
  };
}

async function selectSharedPolicy() {
  fireEvent.click(await screen.findByRole('button', { name: '引用共享制度' }));
  expect(await screen.findByRole('option', { name: sharedRoom.name })).toBeVisible();
  fireEvent.change(screen.getByRole('combobox', { name: '浏览协作室' }), {
    target: { value: sharedRoom.id },
  });
  fireEvent.click(await screen.findByRole('checkbox', { name: sharedArtifact.name }));
}

function searchKnowledge() {
  fireEvent.click(screen.getByRole('button', { name: '查找' }));
}

function sharedCitation() {
  return screen.findByRole('button', { name: sharedCitationName });
}

const clip = { top: 119, height: 634 };

type Offsets = {
  heading: number;
  line1: number;
  line2: number;
  cite1: number;
  cite2: number;
  doc: number;
  search: number;
};

const narrowOffsets: Offsets = {
  heading: 746,
  line1: 788,
  line2: 828,
  cite1: 500,
  cite2: 540,
  doc: 600,
  search: 60,
};

const wideOffsets: Offsets = {
  heading: 500,
  line1: 540,
  line2: 580,
  cite1: 300,
  cite2: 340,
  doc: 200,
  search: 40,
};

function rect(top: number, height: number): DOMRect {
  return {
    top,
    bottom: top + height,
    height,
    left: 0,
    right: 100,
    width: 100,
    x: 0,
    y: top,
    toJSON: () => ({}),
  } as DOMRect;
}

function offsetFor(node: HTMLElement, offsets: Offsets) {
  if (node.matches('.eq-source h3')) return offsets.heading;
  if (node.matches('li[data-highlight]')) {
    return node.textContent?.includes('需提前') ? offsets.line1 : offsets.line2;
  }
  if (node.matches('.eq-cite')) {
    return node.textContent?.includes('第 1 行') ? offsets.cite1 : offsets.cite2;
  }
  if (node.matches('.eq-doc-title')) return offsets.doc;
  if (node.matches('.eq-search input')) return offsets.search;
  return 0;
}

/**
 * Models the app scroller (119–753 clip) and content offsets. `scrollTop` is
 * written through so the mocked rects move exactly as they would in Chrome.
 */
function stubLayout(offsets: Offsets) {
  const layout = { scrollTop: 0 };
  const writes: number[] = [];
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: Element,
  ) {
    if (this.classList.contains('enterprise-qa')) return rect(clip.top, clip.height);
    return rect(clip.top + offsetFor(this as HTMLElement, offsets) - layout.scrollTop, 20);
  });
  return {
    writes,
    attach() {
      const scroller = document.querySelector<HTMLElement>('.enterprise-qa');
      if (!scroller) throw new Error('missing app scroller');
      Object.defineProperty(scroller, 'scrollHeight', { configurable: true, value: 1600 });
      Object.defineProperty(scroller, 'clientHeight', { configurable: true, value: clip.height });
      Object.defineProperty(scroller, 'scrollTop', {
        configurable: true,
        get: () => layout.scrollTop,
        set: (value: number) => {
          writes.push(value);
          layout.scrollTop = value;
        },
      });
      return scroller;
    },
    get scrollTop() {
      return layout.scrollTop;
    },
  };
}

function expectBounded(writes: number[]) {
  const max = 1600 - clip.height;
  for (const value of writes) {
    expect(value).toBeGreaterThanOrEqual(0);
    expect(value).toBeLessThanOrEqual(max);
  }
}

beforeEach(() => signIn());

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  act(() => useSessionStore.setState({ status: 'signedOut', token: null, user: null, apps: [] }));
});

describe('企业知识问答转人工', () => {
  it('sends only the question and reason to the selected room and ignores a double submit', async () => {
    const server = handoffServer({ sources: reviewSources, question: '访客通行证怎么办理？' });
    server.hold();
    render(<App />);
    await openHandoff();
    chooseRoom();
    const preview = screen.getByRole('region', { name: '转人工消息预览' });
    expect(preview).toHaveTextContent('访客通行证怎么办理？');
    expect(preview).toHaveTextContent('自动答复无法确认');
    expect(preview).not.toHaveTextContent('需提前一天申请');
    expect(preview).not.toHaveTextContent('通行办法甲');
    expect(preview).toHaveTextContent('不含制度原文或文件正文');
    expect(screen.getByText(/发送内容仅包含问题和转办原因/)).toBeVisible();
    expect(screen.queryByText(/不会读取或发送|不含[^。]*个人信息/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '确认发送' })).toBeDisabled();

    fireEvent.click(screen.getByRole('checkbox', { name: /我已核对/ }));
    expect(screen.getByRole('button', { name: '确认发送' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: '确认发送' }));
    fireEvent.click(screen.getByRole('button', { name: /正在发送|确认发送/ }));

    await waitFor(() => expect(server.posts).toHaveLength(1));
    server.release();
    expect(await screen.findByText(/已转人工：消息已发送到「知识问答协作室」/)).toBeVisible();
    expect(server.posts[0]?.body).toContain('问题：访客通行证怎么办理？');
    expect(server.posts[0]?.body).toContain('原因：现有制度存在多个版本或适用范围');
    expect(server.posts[0]?.body).not.toContain('需提前一天申请');
    expect(server.posts[0]?.clientId).toBeTruthy();
    expect(screen.getByRole('button', { name: '已转人工' })).toBeDisabled();
  });

  it('does not offer a handoff when a sourced answer is available', async () => {
    handoffServer({
      sources: [
        {
          id: 'policy-a',
          title: '通行办法',
          body: '规定：访客通行证｜需提前一天申请。\n咨询：访客通行证｜前台 8012。',
        },
      ],
      question: '访客通行证怎么办理？',
    });
    render(<App />);
    expect(await screen.findByText('需提前一天申请。')).toBeVisible();
    expect(screen.queryByRole('button', { name: '转人工' })).not.toBeInTheDocument();
  });

  it('does not offer a send action when the account cannot list collaboration rooms', async () => {
    const server = handoffServer({ sources: reviewSources, question: '访客通行证怎么办理？' });
    server.denyRooms();
    render(<App />);
    await openHandoffPanel();
    expect(await screen.findByText('当前账号无权访问协作室。')).toBeVisible();
    expect(screen.queryByRole('button', { name: '确认发送' })).not.toBeInTheDocument();
    expect(server.posts).toHaveLength(0);
  });

  it('keeps the draft and idempotency key when the selected room denies the send', async () => {
    const server = handoffServer({ sources: reviewSources, question: '访客通行证怎么办理？' });
    server.denySend();
    render(<App />);
    await openHandoff();
    chooseRoom();
    reviewAndConfirm();
    expect(
      await screen.findByText('当前账号无权访问所选协作室，消息未发送。内容已保留。'),
    ).toBeVisible();
    expect(screen.getByRole('combobox', { name: '目标协作室' })).toHaveValue('room-1');
    expect(screen.getByRole('checkbox', { name: /我已核对/ })).toBeChecked();
    expect(screen.getByRole('region', { name: '转人工消息预览' })).toHaveTextContent(
      '访客通行证怎么办理？',
    );

    server.allowSend();
    fireEvent.click(screen.getByRole('button', { name: '确认发送' }));
    expect(await screen.findByText(/已转人工：消息已发送到/)).toBeVisible();
    expect(server.posts).toHaveLength(2);
    expect(server.posts[1]?.clientId).toBe(server.posts[0]?.clientId);
  });

  it('keeps the draft after an unknown network failure and retries with the same key', async () => {
    const server = handoffServer({ sources: reviewSources, question: '访客通行证怎么办理？' });
    server.failNetwork();
    render(<App />);
    await openHandoff();
    chooseRoom();
    reviewAndConfirm();
    const uncertain = await screen.findByText(
      '无法连接协作室，无法确认消息是否已发送，请先到协作室核对。内容已保留。',
    );
    expect(uncertain).toBeVisible();
    expect(uncertain).not.toHaveTextContent('未发送');
    expect(screen.getByRole('combobox', { name: '目标协作室' })).toHaveValue('room-1');
    expect(screen.getByRole('checkbox', { name: /我已核对/ })).toBeChecked();

    server.recoverNetwork();
    fireEvent.click(screen.getByRole('button', { name: '确认发送' }));
    expect(await screen.findByText(/已转人工：消息已发送到/)).toBeVisible();
    expect(server.posts).toHaveLength(2);
    expect(server.posts[1]?.clientId).toBe(server.posts[0]?.clientId);
  });

  it('offers a handoff when saved sources contain no evidence and keeps bodies out of the message', async () => {
    const source = {
      id: 'policy-a',
      title: '合成保密制度',
      body: '合成机密原文｜不得外发。\n规定：访客通行证｜需提前一天申请。',
    };
    const server = handoffServer({ sources: [source], question: '生育津贴有多少？' });
    render(<App />);
    expect(await screen.findByText('没有找到直接相关的条款。', { exact: false })).toBeVisible();
    await openHandoff();
    expect(screen.getByText('原因：现有制度中没有找到直接依据。')).toBeVisible();
    expect(screen.getByRole('region', { name: '转人工消息预览' })).not.toHaveTextContent(
      '合成机密原文',
    );
    chooseRoom();
    reviewAndConfirm();
    expect(await screen.findByText(/已转人工：消息已发送到/)).toBeVisible();
    const body = server.posts[0]?.body ?? '';
    expect(body).toContain('问题：生育津贴有多少？');
    expect(body).toContain('原因：现有制度中没有找到直接依据。');
    expect(body).not.toContain('合成机密原文');
    expect(body).not.toContain('需提前一天申请');
    expect(body).not.toContain('合成保密制度');
  });

  it('drops the previous tenant draft and lists rooms with the new account scope', async () => {
    const other: ApiUser = {
      id: 'colleague',
      orgId: 'org-b',
      email: 'colleague@example.test',
      displayName: '周宁',
      roles: ['member'],
    };
    const posts: Post[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input), 'https://os.example.test');
        const method = init?.method ?? 'GET';
        if (url.pathname === `/v1/orgs/org-a/apps/${appId}/user-state`) {
          return Response.json({
            revision: 1,
            data: { version: 1, question: '访客通行证怎么办理？', sources: reviewSources },
          });
        }
        if (url.pathname === `/v1/orgs/org-b/apps/${appId}/user-state`) {
          return Response.json({ revision: 0, data: {} });
        }
        if (url.pathname === '/v1/orgs/org-a/collaboration-rooms') {
          return Response.json({
            rooms: [{ id: 'room-a', name: '旧租户房间', ownerId: user.id, createdAt }],
          });
        }
        if (url.pathname === '/v1/orgs/org-b/collaboration-rooms') {
          return Response.json({
            rooms: [{ id: 'room-b', name: '新租户房间', ownerId: other.id, createdAt }],
          });
        }
        if (
          url.pathname === '/v1/orgs/org-b/collaboration-rooms/room-b/messages' &&
          method === 'POST'
        ) {
          posts.push(JSON.parse(String(init?.body)) as Post);
          return Response.json(
            {
              message: {
                id: 'm-b',
                authorId: other.id,
                body: posts[0]?.body,
                clientId: posts[0]?.clientId,
                createdAt,
              },
            },
            { status: 201 },
          );
        }
        throw new Error(`Unexpected ${method} ${url.pathname}`);
      }),
    );
    render(<App />);
    await openHandoff();
    expect(await screen.findByRole('option', { name: '旧租户房间' })).toBeVisible();

    act(() => signIn(other));
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: '转人工' })).not.toBeInTheDocument(),
    );
    expect(screen.queryByRole('combobox', { name: '目标协作室' })).not.toBeInTheDocument();

    const search = await screen.findByLabelText('查找制度依据');
    expect(search).toHaveValue('');
    fireEvent.change(search, { target: { value: '生育津贴有多少？' } });
    fireEvent.click(screen.getByRole('button', { name: '查找' }));
    await openHandoff();
    expect(await screen.findByRole('option', { name: '新租户房间' })).toBeVisible();
    expect(screen.queryByRole('option', { name: '旧租户房间' })).not.toBeInTheDocument();
    chooseRoom('room-b');
    reviewAndConfirm();
    expect(await screen.findByText(/已转人工：消息已发送到「新租户房间」/)).toBeVisible();
    expect(posts).toHaveLength(1);
    expect(posts[0]?.body).toContain('问题：生育津贴有多少？');
  });
});

describe('企业知识问答共享制度权限', () => {
  it('masks a denied shared file everywhere after a re-search and recovers on an authorised reload', async () => {
    const server = sharedPolicyServer();
    render(<App />);
    await selectSharedPolicy();
    searchKnowledge();
    expect(await screen.findByText(sharedQuote)).toBeVisible();
    expect(screen.getAllByText(sharedArtifact.name).length).toBeGreaterThan(0);

    server.denyArtifacts();
    searchKnowledge();

    expect(await screen.findAllByText('当前账号无权读取所选共享文件。')).not.toHaveLength(0);
    expect(screen.queryByText(sharedQuote)).not.toBeInTheDocument();
    expect(screen.queryByText(sharedArtifact.name)).not.toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: sharedArtifact.name })).not.toBeInTheDocument();
    // A room-level denial removes the room's file list entirely, not just
    // the cached artifact title.
    expect(screen.queryByRole('checkbox', { name: '共享文件' })).not.toBeInTheDocument();
    const selectedRegion = screen.getByRole('region', { name: '已选共享文件' });
    expect(within(selectedRegion).queryByText(sharedRoom.name)).not.toBeInTheDocument();
    // A denied room listing also drops the cached combobox option.
    expect(screen.queryByRole('option', { name: sharedRoom.name })).not.toBeInTheDocument();

    server.allowArtifacts();
    fireEvent.click(screen.getByRole('button', { name: '引用共享制度' }));
    fireEvent.click(screen.getByRole('button', { name: '引用共享制度' }));
    expect(await screen.findByRole('option', { name: sharedRoom.name })).toBeVisible();
    fireEvent.change(screen.getByRole('combobox', { name: '浏览协作室' }), {
      target: { value: sharedRoom.id },
    });

    expect(await screen.findByRole('checkbox', { name: sharedArtifact.name })).toBeVisible();
    expect(screen.getAllByText(sharedArtifact.name).length).toBeGreaterThan(0);
    expect(screen.queryByRole('checkbox', { name: '共享文件' })).not.toBeInTheDocument();
  });

  it('keeps a denied quote masked when an older authorised search body settles late', async () => {
    const server = sharedPolicyServer();
    render(<App />);
    await selectSharedPolicy();
    searchKnowledge();
    expect(await screen.findByText(sharedQuote)).toBeVisible();

    // An authorised search is still in flight when the room's metadata turns
    // authoritative 404. Its body was requested before the denial.
    server.holdContent();
    searchKnowledge();
    expect(await screen.findByText('正在按当前权限读取共享制度…')).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: '引用共享制度' }));
    server.denyArtifacts();
    fireEvent.click(screen.getByRole('button', { name: '引用共享制度' }));
    expect(await screen.findByRole('option', { name: sharedRoom.name })).toBeVisible();
    fireEvent.change(screen.getByRole('combobox', { name: '浏览协作室' }), {
      target: { value: sharedRoom.id },
    });

    expect(await screen.findAllByText('当前账号无权读取所选共享文件。')).not.toHaveLength(0);
    // The invalidated search must not leave the turn loading forever.
    expect(screen.queryByText('正在按当前权限读取共享制度…')).not.toBeInTheDocument();
    expect(screen.queryByText(sharedQuote)).not.toBeInTheDocument();

    // The mock ignores AbortSignal, so the pre-denial body still settles. It
    // must not release the mask or publish the stale shared answer.
    await act(async () => {
      server.releaseContent();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(screen.queryByText(sharedQuote)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: sharedCitationName })).not.toBeInTheDocument();
    expect(screen.getAllByText('当前账号无权读取所选共享文件。')).not.toHaveLength(0);
  });

  it('masks a denied citation quote and picker labels but keeps a safe reason and handoff', async () => {
    const server = sharedPolicyServer();
    render(<App />);
    await selectSharedPolicy();
    searchKnowledge();
    expect(await screen.findByText(sharedQuote)).toBeVisible();

    server.denyArtifacts();
    fireEvent.click(await sharedCitation());

    expect(await screen.findAllByText('当前账号无权读取所选共享文件。')).not.toHaveLength(0);
    expect(screen.queryByText(sharedQuote)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: sharedCitationName })).not.toBeInTheDocument();
    expect(screen.queryByText(sharedArtifact.name)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '转人工' })).toBeVisible();
    const selectedRegion = screen.getByRole('region', { name: '已选共享文件' });
    expect(within(selectedRegion).queryByText(sharedRoom.name)).not.toBeInTheDocument();
    // The open picker must not keep the revoked room's cached option.
    expect(screen.queryByRole('option', { name: sharedRoom.name })).not.toBeInTheDocument();

    server.allowArtifacts();
    searchKnowledge();

    expect(await screen.findByText(sharedQuote)).toBeVisible();
    // A fresh authorised listing for the same room restores its option.
    expect(await screen.findByRole('option', { name: sharedRoom.name })).toBeVisible();
    expect(screen.getByRole('button', { name: sharedCitationName })).toBeVisible();
    expect(screen.getAllByText(sharedArtifact.name).length).toBeGreaterThan(0);
  });

  it('hides a stale quote, title and picker metadata while a citation revalidates, then restores focus', async () => {
    const server = sharedPolicyServer();
    render(<App />);
    await selectSharedPolicy();
    searchKnowledge();
    expect(await screen.findByText(sharedQuote)).toBeVisible();
    const trigger = await sharedCitation();

    server.holdContent();
    fireEvent.click(trigger);

    expect(await screen.findByText('正在按当前权限读取共享制度…')).toBeVisible();
    expect(screen.queryByText(sharedQuote)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: sharedCitationName })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '共享制度 · 第 1 行' })).toBe(trigger);
    expect(screen.queryByText(sharedArtifact.name)).not.toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: '共享文件' })).toBeVisible();

    server.releaseContent();

    expect(await screen.findByText(sharedQuote)).toBeVisible();
    expect(trigger).toHaveAccessibleName(sharedCitationName);
    expect(screen.getAllByText(sharedArtifact.name).length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole('button', { name: '关闭原文' }));
    expect(trigger).toHaveFocus();
  });

  it('cancels an in-flight citation read without leaving stale masks', async () => {
    const server = sharedPolicyServer();
    render(<App />);
    await selectSharedPolicy();
    searchKnowledge();
    expect(await screen.findByText(sharedQuote)).toBeVisible();
    const trigger = await sharedCitation();

    server.holdContent();
    fireEvent.click(trigger);
    expect(await screen.findByText('正在按当前权限读取共享制度…')).toBeVisible();
    expect(screen.queryByText(sharedQuote)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '关闭原文' }));

    expect(await screen.findByText(sharedQuote)).toBeVisible();
    expect(screen.getByRole('button', { name: sharedCitationName })).toBe(trigger);
    expect(trigger).toHaveFocus();
    expect(screen.getAllByText(sharedArtifact.name).length).toBeGreaterThan(0);
    expect(screen.queryByText('当前账号无权读取所选共享文件。')).not.toBeInTheDocument();

    await act(async () => {
      server.releaseContent();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(screen.queryByText('当前账号无权读取所选共享文件。')).not.toBeInTheDocument();
    expect(screen.getByText(sharedQuote)).toBeVisible();
  });

  it('drops an in-flight citation mask when the selected scope changes', async () => {
    const server = sharedPolicyServer();
    render(<App />);
    await selectSharedPolicy();
    searchKnowledge();
    expect(await screen.findByText(sharedQuote)).toBeVisible();

    server.holdContent();
    fireEvent.click(await sharedCitation());
    expect(await screen.findByText('正在按当前权限读取共享制度…')).toBeVisible();

    fireEvent.click(screen.getByRole('checkbox', { name: '共享文件' }));

    await waitFor(() => expect(screen.queryByText(sharedQuote)).not.toBeInTheDocument());
    expect(screen.queryByText('正在按当前权限读取共享制度…')).not.toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: sharedArtifact.name })).toBeVisible();

    await act(async () => {
      server.releaseContent();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(screen.queryByText('当前账号无权读取所选共享文件。')).not.toBeInTheDocument();
  });

  it('keeps authorised picker metadata after a temporary read failure', async () => {
    const server = sharedPolicyServer();
    render(<App />);
    await selectSharedPolicy();
    searchKnowledge();
    expect(await screen.findByText(sharedQuote)).toBeVisible();

    server.failContent();
    fireEvent.click(await sharedCitation());

    expect(await screen.findAllByText('无法读取共享文件，请重试。')).not.toHaveLength(0);
    expect(screen.queryByText(sharedQuote)).not.toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: sharedArtifact.name })).toBeVisible();
    expect(screen.getAllByText(sharedArtifact.name).length).toBeGreaterThan(0);
    expect(screen.getAllByText(sharedRoom.name).length).toBeGreaterThan(0);
  });

  it('answers from valid shared proof alone without the global missing result or handoff', async () => {
    const server = sharedPolicyServer({
      privateSources: [
        { id: 'local-expense', title: '报销制度', body: '规定：差旅报销｜须先开具发票。' },
      ],
    });
    render(<App />);
    await selectSharedPolicy();
    searchKnowledge();

    expect(await screen.findByText(sharedQuote)).toBeVisible();
    expect(
      screen.queryByText('没有找到直接相关的条款。请补充制度原文，或咨询制度维护人。'),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '转人工' })).not.toBeInTheDocument();
    // The bounded content read opts out of the browser cache too.
    expect(server.contentInits[server.contentInits.length - 1]?.cache).toBe('no-store');
  });

  it('keeps a private answer when an unrelated shared file has no matching clause', async () => {
    sharedPolicyServer({ sharedBody: '规定：差旅报销｜须先开具发票。' });
    render(<App />);
    await selectSharedPolicy();
    searchKnowledge();

    expect(await screen.findByText('本地需提前三天申请。')).toBeVisible();
    expect(await screen.findByText('共享制度答复')).toBeVisible();
    expect(screen.queryByText('共享制度中没有找到直接相关的条款。')).not.toBeInTheDocument();
    expect(
      screen.queryByText('没有找到直接相关的条款。请补充制度原文，或咨询制度维护人。'),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '转人工' })).not.toBeInTheDocument();
  });

  it('reviews contradictory private and shared rules and offers one safe handoff', async () => {
    sharedPolicyServer();
    render(<App />);
    await selectSharedPolicy();
    searchKnowledge();

    expect(await screen.findByText(sharedQuote)).toBeVisible();
    expect(screen.getByText('本地需提前三天申请。')).toBeVisible();
    expect(
      screen.getByText('相关条款存在多个版本或适用范围。请对照原文并向制度维护人确认。'),
    ).toBeVisible();
    expect(screen.getAllByRole('button', { name: '转人工' })).toHaveLength(1);
  });

  it('invalidates an open shared preview when the picker loses the room and recovers after reauthorisation', async () => {
    const server = sharedPolicyServer({
      privateSources: [
        { id: 'local-expense', title: '报销制度', body: '规定：差旅报销｜须先开具发票。' },
      ],
    });
    render(<App />);
    await selectSharedPolicy();
    searchKnowledge();
    expect(await screen.findByText(sharedQuote)).toBeVisible();

    fireEvent.click(await sharedCitation());
    const preview = await screen.findByRole('region', { name: '共享制度原文' });
    expect(preview).toHaveFocus();
    expect(await within(preview).findByText(sharedPolicyFirstLine)).toBeVisible();

    // Reopen the picker so it lists this room again while the preview is open.
    fireEvent.click(screen.getByRole('button', { name: '引用共享制度' }));
    server.denyArtifacts();
    fireEvent.click(screen.getByRole('button', { name: '引用共享制度' }));
    expect(await screen.findByRole('option', { name: sharedRoom.name })).toBeVisible();
    fireEvent.change(screen.getByRole('combobox', { name: '浏览协作室' }), {
      target: { value: sharedRoom.id },
    });

    expect(await screen.findAllByText('当前账号无权读取所选共享文件。')).not.toHaveLength(0);
    expect(screen.queryByText(sharedQuote)).not.toBeInTheDocument();
    expect(screen.queryByText(sharedPolicyFirstLine)).not.toBeInTheDocument();
    expect(screen.queryByText(sharedArtifact.name)).not.toBeInTheDocument();
    expect(preview).toHaveFocus();
    expect(within(preview).queryByText(sharedQuote)).not.toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: '转人工' })).toHaveLength(1);
    // The room-level denial removes the old combobox title as well.
    expect(screen.queryByRole('option', { name: sharedRoom.name })).not.toBeInTheDocument();

    // A fresh authorised listing clears the mask; a new search restores the
    // legal quote, and nothing stale returns on its own.
    server.allowArtifacts();
    fireEvent.click(screen.getByRole('button', { name: '引用共享制度' }));
    fireEvent.click(screen.getByRole('button', { name: '引用共享制度' }));
    expect(await screen.findByRole('option', { name: sharedRoom.name })).toBeVisible();
    fireEvent.change(screen.getByRole('combobox', { name: '浏览协作室' }), {
      target: { value: sharedRoom.id },
    });
    expect(await screen.findByRole('checkbox', { name: sharedArtifact.name })).toBeVisible();
    expect(screen.getAllByText(sharedArtifact.name).length).toBeGreaterThan(0);

    searchKnowledge();
    expect(await screen.findByText(sharedQuote)).toBeVisible();
  });
});

describe('企业知识问答原文定位', () => {
  const source = {
    id: 'policy-a',
    title: '通行办法',
    body: '规定：访客通行证｜需提前一天申请。\n咨询：访客通行证｜前台 8012。',
  };

  function sourceServer() {
    return handoffServer({ sources: [source], question: '访客通行证怎么办理？' });
  }

  async function citations() {
    return screen.findAllByRole('button', { name: /第 \d 行/ });
  }

  /**
   * Models a long source whose highlighted line sits deep inside the source
   * list's own 224px scroll box. The list scroll offset feeds back into the
   * mocked rects, matching what Chrome does after `scrollTop` is written.
   */
  function stubLongSourceLayout(appHeight: number) {
    const app = { scrollTop: 0 };
    const list = { scrollTop: 0 };
    const appWrites: number[] = [];
    const listWrites: number[] = [];
    const listHeight = 224;
    const lineHeight = 22;
    const lineCount = 80;
    const lineIndex = 64;
    const headingTop = 900;
    const listTop = 950;
    const maxListScroll = lineCount * lineHeight - listHeight;
    const saved = {
      scrollHeight: Object.getOwnPropertyDescriptor(HTMLOListElement.prototype, 'scrollHeight'),
      clientHeight: Object.getOwnPropertyDescriptor(HTMLOListElement.prototype, 'clientHeight'),
      scrollTop: Object.getOwnPropertyDescriptor(HTMLOListElement.prototype, 'scrollTop'),
    };
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: Element,
    ) {
      if (this.classList.contains('enterprise-qa')) return rect(clip.top, appHeight);
      const element = this as HTMLElement;
      if (element.matches('.eq-source ol')) {
        return rect(clip.top + listTop - app.scrollTop, listHeight);
      }
      if (element.matches('.eq-source h3')) {
        return rect(clip.top + headingTop - app.scrollTop, 20);
      }
      if (element.matches('li[data-highlight]')) {
        return rect(
          clip.top + listTop - app.scrollTop + lineIndex * lineHeight - list.scrollTop,
          20,
        );
      }
      return rect(0, 0);
    });
    Object.defineProperty(HTMLOListElement.prototype, 'scrollHeight', {
      configurable: true,
      get: () => lineCount * lineHeight,
    });
    Object.defineProperty(HTMLOListElement.prototype, 'clientHeight', {
      configurable: true,
      get: () => listHeight,
    });
    Object.defineProperty(HTMLOListElement.prototype, 'scrollTop', {
      configurable: true,
      get: () => list.scrollTop,
      set: (value: number) => {
        listWrites.push(value);
        list.scrollTop = value;
      },
    });
    return {
      appWrites,
      listWrites,
      maxListScroll,
      attach() {
        const scroller = document.querySelector<HTMLElement>('.enterprise-qa');
        if (!scroller) throw new Error('missing app scroller');
        Object.defineProperty(scroller, 'scrollHeight', { configurable: true, value: 2000 });
        Object.defineProperty(scroller, 'clientHeight', { configurable: true, value: appHeight });
        Object.defineProperty(scroller, 'scrollTop', {
          configurable: true,
          get: () => app.scrollTop,
          set: (value: number) => {
            appWrites.push(value);
            app.scrollTop = value;
          },
        });
        return scroller;
      },
      restore() {
        for (const key of ['scrollHeight', 'clientHeight', 'scrollTop'] as const) {
          const descriptor = saved[key];
          if (descriptor) Object.defineProperty(HTMLOListElement.prototype, key, descriptor);
          else Reflect.deleteProperty(HTMLOListElement.prototype, key);
        }
      },
    };
  }

  it('打开引用后聚焦原文并只在应用滚动区内显示标题和选中行，关闭后回到同一引用', async () => {
    sourceServer();
    const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
    const layout = stubLayout(narrowOffsets);
    render(<App />);
    const [opener] = await citations();
    if (!opener) throw new Error('missing citation');
    const scroller = layout.attach();

    fireEvent.click(opener);

    expect(screen.getByRole('region', { name: '制度原文' })).toHaveFocus();
    expect(scroller.scrollTop).toBe(182);
    expectBounded(layout.writes);
    expect(scrollTo).not.toHaveBeenCalled();

    const close = screen.getByRole('button', { name: '关闭原文' });
    close.focus();
    fireEvent.click(close);

    expect(screen.queryByRole('region', { name: '制度原文' })).not.toBeInTheDocument();
    expect(opener).toHaveFocus();
    expectBounded(layout.writes);
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it('打开另一条引用会替换定位，关闭后焦点回到最近一次点击的引用', async () => {
    sourceServer();
    const layout = stubLayout(narrowOffsets);
    render(<App />);
    const [first, second] = await citations();
    if (!first || !second) throw new Error('missing citations');
    layout.attach();

    fireEvent.click(first);
    expect(screen.getByRole('region', { name: '制度原文' })).toHaveFocus();
    expect(layout.scrollTop).toBe(182);

    fireEvent.click(second);
    expect(screen.getByRole('region', { name: '制度原文' })).toHaveFocus();
    expect(screen.getByText('咨询：访客通行证｜前台 8012。')).toHaveAttribute('data-highlight');
    expect(screen.getByText('规定：访客通行证｜需提前一天申请。')).not.toHaveAttribute(
      'data-highlight',
    );
    expect(layout.scrollTop).toBe(222);

    fireEvent.click(screen.getByRole('button', { name: '关闭原文' }));

    expect(second).toHaveFocus();
    expect(first).not.toHaveFocus();
    expectBounded(layout.writes);
  });

  it('打开制度文档时同样聚焦原文，关闭后回到原文档按钮', async () => {
    sourceServer();
    const layout = stubLayout(narrowOffsets);
    render(<App />);
    const opener = await screen.findByRole('button', { name: '通行办法' });
    layout.attach();

    fireEvent.click(opener);

    expect(screen.getByRole('region', { name: '制度原文' })).toHaveFocus();
    expect(layout.scrollTop).toBe(140);

    fireEvent.click(screen.getByRole('button', { name: '关闭原文' }));

    expect(opener).toHaveFocus();
    expectBounded(layout.writes);
  });

  it('原文打开时删除所看制度会落到安全控件，不留下失效焦点', async () => {
    sourceServer();
    const layout = stubLayout(narrowOffsets);
    render(<App />);
    const opener = await screen.findByRole('button', { name: '通行办法' });
    layout.attach();

    fireEvent.click(opener);
    expect(screen.getByRole('region', { name: '制度原文' })).toHaveFocus();

    fireEvent.click(screen.getByRole('button', { name: '移除 通行办法' }));

    expect(opener.isConnected).toBe(false);
    expect(screen.queryByRole('region', { name: '制度原文' })).not.toBeInTheDocument();
    expect(screen.getByLabelText('查找制度依据')).toHaveFocus();
    expectBounded(layout.writes);
  });

  it('宽屏下原文已可见时不做无谓滚动，仍把焦点放进原文区域', async () => {
    sourceServer();
    const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
    const layout = stubLayout(wideOffsets);
    render(<App />);
    const [opener] = await citations();
    if (!opener) throw new Error('missing citation');
    layout.attach();

    fireEvent.click(opener);

    expect(screen.getByRole('region', { name: '制度原文' })).toHaveFocus();
    expect(layout.writes).toHaveLength(0);

    fireEvent.click(screen.getByRole('button', { name: '关闭原文' }));

    expect(opener).toHaveFocus();
    expect(layout.writes).toHaveLength(0);
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it('长制度先滚动内部原文列表，再显示高亮行并优先保证该行可见', async () => {
    const longSource = {
      id: 'policy-long',
      title: '长篇通行办法',
      body: [
        ...Array.from({ length: 64 }, (_, index) => `第 ${index + 1} 行背景说明。`),
        '规定：访客通行证｜需提前一天申请。',
        '咨询：访客通行证｜前台 8012。',
      ].join('\n'),
    };
    handoffServer({ sources: [longSource], question: '访客通行证怎么办理？' });
    const layout = stubLongSourceLayout(220);
    try {
      render(<App />);
      const citation = await screen.findByRole('button', { name: /第 65 行/ });
      const scroller = layout.attach();

      fireEvent.click(citation);

      expect(screen.getByRole('region', { name: '制度原文' })).toHaveFocus();
      const list = document.querySelector<HTMLElement>('.eq-source ol');
      const highlighted = document.querySelector<HTMLElement>('li[data-highlight]');
      if (!list || !highlighted) throw new Error('missing highlighted source line');

      // The inner list scrolled within its own bounds to bring the line in.
      expect(list.scrollTop).toBeGreaterThan(0);
      expect(list.scrollTop).toBeLessThanOrEqual(layout.maxListScroll);
      for (const value of layout.listWrites) {
        expect(value).toBeGreaterThanOrEqual(0);
        expect(value).toBeLessThanOrEqual(layout.maxListScroll);
      }
      const listBounds = list.getBoundingClientRect();
      const lineBounds = highlighted.getBoundingClientRect();
      expect(lineBounds.top).toBeGreaterThanOrEqual(listBounds.top);
      expect(lineBounds.bottom).toBeLessThanOrEqual(listBounds.bottom);

      // The app scroller then reveals the line; the heading yields when both
      // cannot fit.
      const appBounds = scroller.getBoundingClientRect();
      expect(lineBounds.top).toBeGreaterThanOrEqual(appBounds.top);
      expect(lineBounds.bottom).toBeLessThanOrEqual(appBounds.bottom);
      const headingBounds = screen
        .getByRole('heading', { name: '长篇通行办法' })
        .getBoundingClientRect();
      expect(headingBounds.bottom).toBeLessThan(appBounds.top);
      for (const value of layout.appWrites) {
        expect(value).toBeGreaterThanOrEqual(0);
        expect(value).toBeLessThanOrEqual(2000 - 220);
      }

      fireEvent.click(screen.getByRole('button', { name: '关闭原文' }));
      expect(citation).toHaveFocus();
    } finally {
      layout.restore();
    }
  });
});
