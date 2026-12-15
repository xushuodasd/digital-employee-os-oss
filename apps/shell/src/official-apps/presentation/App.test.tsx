import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiDeck, ApiDeckInput, ApiUser } from '../../api/client';
import { useSessionStore } from '../../session/sessionStore';
import App from './App';

const account: ApiUser = {
  id: 'editor',
  orgId: 'studio',
  email: 'editor@example.test',
  displayName: '编辑者',
  roles: ['member'],
};

const existingDeck: ApiDeck = {
  id: 'existing',
  title: '上月汇报',
  theme: 'dark',
  slideCount: 1,
  version: 3,
  createdBy: account.id,
  updatedBy: account.id,
  createdAt: '2026-11-03T09:30:00.000Z',
  updatedAt: '2026-11-04T09:30:00.000Z',
  slides: [{ id: 'existing-slide', title: '交付结果', bullets: ['已提交材料'], layout: 'chart' }],
};

function mockDeckServer(initial: ApiDeck[] = []) {
  const decks = new Map(initial.map((deck) => [deck.id, deck]));
  const receipts = new Map<string, ApiDeck>();
  let created = 0;
  let incompleteCreateReply: 'network' | 'empty' | 'partial' | undefined;
  const serializeDeck = (deck: ApiDeck) => ({
    ...deck,
    slides: deck.slides.map((slide) => ({
      ...slide,
      // Go's in-memory store copies an empty bullet slice into a nil slice.
      bullets: slide.bullets.length ? slide.bullets : null,
    })),
  });
  let disconnected = false;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, options: RequestInit) => {
      const request = new Request(new URL(url, 'https://deos.example.test'), options);
      const { pathname } = new URL(request.url);
      const route = '/v1/orgs/studio/decks';
      if (request.headers.get('Authorization') !== 'Bearer studio-session') {
        return Response.json({ message: 'Forbidden' }, { status: 403 });
      }
      if (pathname === route && request.method === 'GET') {
        return Response.json({
          items: [...decks.values()].map(({ slides: _slides, ...deck }) => deck),
        });
      }
      const id = pathname.slice(route.length + 1);
      const previous = pathname.startsWith(route + '/') ? decks.get(id) : undefined;
      if (request.method === 'GET' && previous) return Response.json(serializeDeck(previous));
      const creating = pathname === route && request.method === 'POST';
      if (creating || (request.method === 'PUT' && previous)) {
        if (disconnected) {
          return Response.json({ message: '控制面暂不可用' }, { status: 503 });
        }
        const key = creating ? request.headers.get('Idempotency-Key') : null;
        const receipt = key && receipts.get(key);
        if (receipt) return Response.json(serializeDeck(receipt), { status: 201 });
        const ifMatch = request.headers.get('If-Match');
        if (previous && ifMatch !== null && ifMatch !== `"${previous.version}"`) {
          return Response.json(
            { code: 'VERSION_CONFLICT', message: '文稿已在其他会话中保存' },
            { status: 412 },
          );
        }
        const input: ApiDeckInput = await request.json();
        const deck: ApiDeck = {
          ...input,
          id: previous?.id ?? (++created === 1 ? 'generated' : `generated-${created}`),
          version: previous ? previous.version + 1 : 1,
          slideCount: input.slides.length,
          createdBy: account.id,
          updatedBy: account.id,
          createdAt: '2026-12-04T09:30:00.000Z',
          updatedAt: '2026-12-04T09:30:00.000Z',
        };
        decks.set(deck.id, deck);
        if (key) receipts.set(key, deck);
        if (creating && incompleteCreateReply) {
          const reply = incompleteCreateReply;
          incompleteCreateReply = undefined;
          if (reply === 'network') {
            throw new TypeError('connection closed before the response reached the browser');
          }
          if (reply === 'empty') return new Response(null, { status: 201 });
          return Response.json({ id: deck.id, version: deck.version }, { status: 201 });
        }
        return Response.json(serializeDeck(deck), { status: creating ? 201 : 200 });
      }
      return Response.json({ message: 'Not found' }, { status: 404 });
    }),
  );
  return {
    disconnect: () => (disconnected = true),
    reconnect: () => (disconnected = false),
    interruptNextCreateReply: (reply: 'network' | 'empty' | 'partial') =>
      (incompleteCreateReply = reply),
    replace: (deck: ApiDeck) => decks.set(deck.id, deck),
  };
}

function enterBrief() {
  fireEvent.change(screen.getByLabelText('汇报主题'), { target: { value: '北区交付复盘' } });
  fireEvent.change(screen.getByLabelText('汇报材料'), {
    target: {
      value: '主要论点：北区试点按期上线\n证据：验收 24 项全部通过\n行动项：周五完成南区培训',
    },
  });
  fireEvent.click(screen.getByRole('button', { name: '生成初稿' }));
}

const outline = () => within(screen.getByRole('navigation', { name: '页面列表' }));

beforeEach(() => {
  useSessionStore.setState({ status: 'signedIn', token: 'studio-session', user: account });
});

afterEach(() => {
  vi.unstubAllGlobals();
  act(() => useSessionStore.setState({ status: 'signedOut', token: null, user: null }));
});

describe('PPT 生成器', () => {
  it('要求提供可用的汇报材料', async () => {
    mockDeckServer();
    render(<App />);
    await screen.findByRole('option', { name: '暂无已保存文稿' });
    fireEvent.change(screen.getByLabelText('汇报主题'), { target: { value: '北区交付复盘' } });
    fireEvent.click(screen.getByRole('button', { name: '生成初稿' }));
    expect(screen.getByRole('alert')).toHaveTextContent(/请输入汇报材料/);
    expect(screen.queryByRole('navigation', { name: '页面列表' })).not.toBeInTheDocument();
  });

  it('把材料变成可编辑页面并从文稿目录重开已保存的页序和内容', async () => {
    mockDeckServer();
    const firstWindow = render(<App />);
    await screen.findByRole('option', { name: '暂无已保存文稿' });
    enterBrief();
    expect(screen.getByLabelText('页面标题')).toHaveValue('北区交付复盘');
    fireEvent.click(outline().getByRole('button', { name: /主要论点/ }));
    expect(screen.getByLabelText('页面要点')).toHaveValue('北区试点按期上线');
    fireEvent.click(outline().getByRole('button', { name: /证据/ }));
    expect(screen.getByLabelText('页面要点')).toHaveValue('验收 24 项全部通过');
    fireEvent.click(outline().getByRole('button', { name: /行动项/ }));
    expect(screen.getByLabelText('页面要点')).toHaveValue('周五完成南区培训');
    fireEvent.change(screen.getByLabelText('页面标题'), {
      target: { value: '落实南区培训' },
    });
    fireEvent.click(screen.getByRole('button', { name: '上移本页' }));
    fireEvent.click(screen.getByRole('button', { name: '保存' }));
    expect(await screen.findByText('已保存 v1')).toBeVisible();
    firstWindow.unmount();

    render(<App />);
    await screen.findByRole('option', { name: '北区交付复盘（4 页）' });
    fireEvent.change(screen.getByLabelText('打开已保存文稿'), { target: { value: 'generated' } });
    await screen.findByRole('navigation', { name: '页面列表' });
    expect(
      outline()
        .getAllByRole('button')
        .map((button) => button.textContent),
    ).toEqual(['01北区交付复盘', '02主要论点', '03落实南区培训', '04证据']);
    fireEvent.click(outline().getByRole('button', { name: /落实南区培训/ }));
    expect(screen.getByLabelText('页面要点')).toHaveValue('周五完成南区培训');
  });

  it('保留保存失败的修改并允许补存已有文稿', async () => {
    const server = mockDeckServer([existingDeck]);
    render(<App />);
    await screen.findByRole('option', { name: '上月汇报（1 页）' });
    fireEvent.change(screen.getByLabelText('打开已保存文稿'), { target: { value: 'existing' } });
    const title = await screen.findByLabelText('页面标题');
    expect(screen.getByLabelText('页面版式')).toHaveValue('chart');
    fireEvent.change(title, { target: { value: '编辑后的交付结果' } });
    server.disconnect();
    fireEvent.click(screen.getByRole('button', { name: '保存' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('控制面暂不可用');
    expect(title).toHaveValue('编辑后的交付结果');
    server.reconnect();
    fireEvent.click(screen.getByRole('button', { name: '保存' }));
    expect(await screen.findByText('已保存 v4')).toBeVisible();
  });

  it.each(['network', 'empty', 'partial'] as const)(
    '服务端创建成功后收到 %s 回执时重试并恢复同一份文稿',
    async (reply) => {
      const server = mockDeckServer();
      const firstWindow = render(<App />);
      await screen.findByRole('option', { name: '暂无已保存文稿' });
      enterBrief();
      server.interruptNextCreateReply(reply);
      fireEvent.click(screen.getByRole('button', { name: '保存' }));
      await screen.findByRole('alert');
      expect(screen.getByLabelText('页面标题')).toHaveValue('北区交付复盘');
      fireEvent.click(screen.getByRole('button', { name: '保存' }));
      await screen.findByText('已保存 v1');
      expect(screen.getByLabelText('打开已保存文稿')).toHaveValue('generated');

      firstWindow.unmount();
      render(<App />);
      await screen.findByRole('option', { name: '北区交付复盘（4 页）' });
      expect(screen.getAllByRole('option', { name: '北区交付复盘（4 页）' })).toHaveLength(1);
    },
  );

  it('并发覆盖被拒绝时保留本地修改，确认后可重新载入胜出的内容', async () => {
    const server = mockDeckServer([existingDeck]);
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    try {
      render(<App />);
      await screen.findByRole('option', { name: '上月汇报（1 页）' });
      fireEvent.change(screen.getByLabelText('打开已保存文稿'), { target: { value: 'existing' } });
      const title = await screen.findByLabelText('页面标题');
      fireEvent.change(title, { target: { value: '本地未保存' } });
      server.replace({
        ...existingDeck,
        version: 4,
        slides: existingDeck.slides.map((slide) => ({ ...slide, title: '另一会话已经保存' })),
      });
      fireEvent.click(screen.getByRole('button', { name: '保存' }));
      await screen.findByRole('alert');
      expect(title).toHaveValue('本地未保存');
      const reopen = screen.getByRole('button', { name: '重新载入已保存版本' });
      fireEvent.click(reopen);
      expect(title).toHaveValue('本地未保存');

      confirm.mockReturnValue(true);
      fireEvent.click(reopen);
      expect(await screen.findByText('已保存 v4')).toBeVisible();
      expect(screen.getByLabelText('页面标题')).toHaveValue('另一会话已经保存');
    } finally {
      confirm.mockRestore();
    }
  });

  it('指出阻止导出的备注字符并保留编辑内容', async () => {
    mockDeckServer();
    render(<App />);
    await screen.findByRole('option', { name: '暂无已保存文稿' });
    enterBrief();
    const pastedNotes = '已确认\uFFFF待复核';
    const notes = screen.getByLabelText('页面备注');
    fireEvent.change(notes, { target: { value: pastedNotes } });
    fireEvent.click(screen.getByRole('button', { name: '导出 PPTX' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      '第 1 页的备注包含无法导出到 PPTX 的字符',
    );
    expect(notes).toHaveValue(pastedNotes);
    expect(screen.getByRole('button', { name: '导出 PPTX' })).toBeEnabled();
  });
});
