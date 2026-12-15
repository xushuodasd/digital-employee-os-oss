import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { api, ApiError, type ApiCollaborationRoom, type ApiUser } from '../../api/client';
import { useSessionStore } from '../../session/sessionStore';
import App from './App';
import { NOTE_COLORS, NODE_COLORS, STROKE_SWATCHES, type Board, type BoardElement } from './board';

vi.mock('../useOfficialAppState', () => ({
  useOfficialAppState: () => ({
    scopeKey: 1,
    status: 'ready',
    data: { version: 1, lastRoomId: '' },
    revision: 1,
    error: null,
    save: vi.fn(async () => true),
    reload: vi.fn(async () => null),
  }),
}));

vi.mock('../../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/client')>();
  return {
    ...actual,
    api: {
      ...actual.api,
      listCollaborationRooms: vi.fn(),
      getRoomWhiteboard: vi.fn(),
      saveRoomWhiteboard: vi.fn(),
    },
  };
});

type RoomApiMock = {
  listCollaborationRooms: Mock;
  getRoomWhiteboard: Mock;
  saveRoomWhiteboard: Mock;
};

const roomApi = api as unknown as RoomApiMock;

const user: ApiUser = {
  id: 'owner',
  orgId: 'org-a',
  email: 'owner@example.test',
  displayName: '林青',
  roles: ['member'],
};

const room: ApiCollaborationRoom = {
  id: 'room-a',
  name: '产品评审',
  ownerId: 'owner',
  createdAt: '2026-12-04T01:00:00Z',
};

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function drawStroke(canvas: HTMLElement) {
  fireEvent.click(screen.getByRole('button', { name: '画笔' }));
  fireEvent.keyDown(canvas, { key: 'Enter' });
  fireEvent.keyDown(canvas, { key: 'ArrowRight' });
  fireEvent.keyDown(canvas, { key: 'ArrowRight' });
  fireEvent.keyDown(canvas, { key: 'ArrowDown' });
  fireEvent.keyDown(canvas, { key: 'Enter' });
}

function externalBoard(): Board {
  return {
    version: 1,
    title: '共享白板',
    elements: [
      {
        id: 'external-node',
        kind: 'node',
        x: 420,
        y: 300,
        w: 190,
        h: 88,
        label: '外部节点',
        color: NODE_COLORS[0]!,
      },
    ],
    connections: [],
  };
}

beforeEach(() => {
  useSessionStore.setState({
    status: 'signedIn',
    token: 'token-owner',
    user,
    apps: [],
  });
});

afterEach(() => {
  cleanup();
  useSessionStore.setState({ status: 'signedOut', token: null, user: null, apps: [] });
  vi.clearAllMocks();
});

describe('共享白板', () => {
  it('draws with the keyboard, saves revision zero, and adopts a clean second-user update', async () => {
    let server: { revision: number; data: Record<string, unknown> } = {
      revision: 0,
      data: {},
    };
    roomApi.listCollaborationRooms.mockResolvedValue({ rooms: [room] });
    roomApi.getRoomWhiteboard.mockImplementation(async () => clone(server));
    roomApi.saveRoomWhiteboard.mockImplementation(
      async (
        _token: string,
        _orgId: string,
        _roomId: string,
        input: { revision: number; data: Record<string, unknown> },
      ) => {
        if (input.revision !== server.revision) {
          throw new ApiError(409, 'WHITEBOARD_CONFLICT', 'stale');
        }
        server = { revision: server.revision + 1, data: clone(input.data) };
        return clone(server);
      },
    );

    render(<App />);
    const canvas = await screen.findByRole('application', { name: /白板画布/ });
    drawStroke(canvas);
    expect(await screen.findByText('有未保存的修改')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '保存到房间' }));
    expect(await screen.findByText('已保存到协作房间。')).toBeInTheDocument();

    const write = roomApi.saveRoomWhiteboard.mock.calls[0]![3] as {
      revision: number;
      data: Board;
    };
    expect(write.revision).toBe(0);
    expect(write.data.version).toBe(1);
    expect(write.data.elements).toHaveLength(1);
    const stroke = write.data.elements[0]!;
    expect(stroke).toMatchObject({
      kind: 'stroke',
      color: STROKE_SWATCHES[0]!.value,
      width: 3,
    });
    expect(stroke.kind === 'stroke' && stroke.points.length).toBeGreaterThan(1);

    const remoteNote: BoardElement = {
      id: 'remote-note',
      kind: 'note',
      x: 300,
      y: 620,
      w: 210,
      h: 130,
      text: '外部便签',
      color: NOTE_COLORS[1]!,
    };
    server = {
      revision: 2,
      data: {
        ...write.data,
        elements: [...write.data.elements, remoteNote],
      },
    };

    fireEvent.click(screen.getByRole('button', { name: '立即同步共享白板' }));
    expect(await screen.findByText('外部便签')).toBeInTheDocument();
    expect(await screen.findByText('已同步其他成员的更新。')).toBeInTheDocument();
  });

  it('keeps local edits on a conflict, exposes the comparison, and writes only after an explicit choice', async () => {
    let server: { revision: number; data: Record<string, unknown> } = {
      revision: 0,
      data: {},
    };
    let conflictNext = false;
    const remote = externalBoard();
    roomApi.listCollaborationRooms.mockResolvedValue({ rooms: [room] });
    roomApi.getRoomWhiteboard.mockImplementation(async () => clone(server));
    roomApi.saveRoomWhiteboard.mockImplementation(
      async (
        _token: string,
        _orgId: string,
        _roomId: string,
        input: { revision: number; data: Record<string, unknown> },
      ) => {
        if (conflictNext) {
          conflictNext = false;
          server = { revision: 1, data: clone(remote) as unknown as Record<string, unknown> };
          throw new ApiError(409, 'WHITEBOARD_CONFLICT', 'stale');
        }
        if (input.revision !== server.revision) {
          throw new ApiError(409, 'WHITEBOARD_CONFLICT', 'stale');
        }
        server = { revision: server.revision + 1, data: clone(input.data) };
        return clone(server);
      },
    );

    render(<App />);
    const canvas = await screen.findByRole('application', { name: /白板画布/ });
    drawStroke(canvas);
    conflictNext = true;
    fireEvent.click(screen.getByRole('button', { name: '保存到房间' }));

    expect(await screen.findByText(/其他成员已保存修订 1/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '保存到房间' })).toBeDisabled();
    expect(screen.getByRole('heading', { name: '笔画' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '对比共享版本' }));
    expect(await screen.findByText(/共享版本新增「外部节点」/)).toBeInTheDocument();
    expect(screen.getByText(/你的版本包含「笔画/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '保留我的版本继续编辑' }));
    expect(await screen.findByText(/之后保存会以你的本地版本覆盖共享白板/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '保存到房间' })).toBeEnabled();

    fireEvent.click(screen.getByRole('button', { name: '保存到房间' }));
    expect(await screen.findByText('已保存到协作房间。')).toBeInTheDocument();

    const write = roomApi.saveRoomWhiteboard.mock.calls[
      roomApi.saveRoomWhiteboard.mock.calls.length - 1
    ]![3] as { revision: number; data: Board };
    expect(write.revision).toBe(1);
    expect(server.revision).toBe(2);
    const saved = server.data as unknown as Board;
    expect(saved.elements).toHaveLength(1);
    expect(saved.elements[0]?.kind).toBe('stroke');
  });

  it('hides protected board content immediately when room membership is revoked', async () => {
    roomApi.listCollaborationRooms
      .mockResolvedValueOnce({ rooms: [room] })
      .mockResolvedValue({ rooms: [] });
    roomApi.getRoomWhiteboard
      .mockResolvedValueOnce({ revision: 0, data: {} })
      .mockRejectedValue(new ApiError(404, 'COLLABORATION_ROOM_NOT_FOUND', 'missing'));

    render(<App />);
    const canvas = await screen.findByRole('application', { name: /白板画布/ });
    drawStroke(canvas);

    fireEvent.click(screen.getByRole('button', { name: '立即同步共享白板' }));
    expect(await screen.findByText('你已无法访问该房间，白板内容已隐藏。')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('application')).not.toBeInTheDocument());
  });
});
