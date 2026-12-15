import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ApiCollaborationArtifact, ApiCollaborationRoom } from '../../api/client';
import SharedPolicySources from './SharedPolicySources';
import type { SharedPolicyRef } from './roomPolicySources';
import { sharedPolicyRefKey } from './roomPolicySources';

const createdAt = '2026-12-04T01:00:00Z';

function uuid(index: number) {
  return `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
}

const room: ApiCollaborationRoom = {
  id: 'room-1',
  name: '制度协作室',
  ownerId: 'owner',
  createdAt,
};
const room2: ApiCollaborationRoom = {
  id: 'room-2',
  name: '流程协作室',
  ownerId: 'owner',
  createdAt,
};
const artifact: ApiCollaborationArtifact = {
  id: uuid(1),
  name: '通行办法.txt',
  sourceWorkspaceId: 'ws-1',
  sourcePath: 'private/never-used.txt',
  sharedBy: 'owner',
  createdAt,
};
const artifact2: ApiCollaborationArtifact = {
  id: uuid(2),
  name: '流程说明.md',
  sourceWorkspaceId: 'ws-2',
  sourcePath: 'private/other.txt',
  sharedBy: 'owner',
  createdAt,
};
const ref: SharedPolicyRef = { roomId: 'room-1', artifactId: artifact.id };

type MockOptions = {
  rooms?: ApiCollaborationRoom[];
  roomsStatus?: number;
  artifactsByRoom?: Record<string, ApiCollaborationArtifact[]>;
  artifactsStatusByRoom?: Record<string, number>;
};

function installFetch(options: MockOptions = {}) {
  const calls: string[] = [];
  const cacheModes: (RequestCache | undefined)[] = [];
  const rooms = options.rooms ?? [room, room2];
  const artifactsByRoom = options.artifactsByRoom ?? {
    'room-1': [artifact],
    'room-2': [artifact2],
  };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), 'https://os.example.test');
      calls.push(url.pathname);
      cacheModes.push(init?.cache);
      const match = /^\/v1\/orgs\/[^/]+\/collaboration-rooms(?:\/([^/]+)\/artifacts)?$/.exec(
        url.pathname,
      );
      if (!match) throw new Error(`Unexpected ${url.pathname}`);
      const roomId = match[1];
      if (!roomId) {
        return options.roomsStatus
          ? Response.json({ code: 'FORBIDDEN' }, { status: options.roomsStatus })
          : Response.json({ rooms });
      }
      const status = options.artifactsStatusByRoom?.[roomId];
      if (status) return Response.json({ code: 'FORBIDDEN' }, { status });
      return Response.json({ artifacts: artifactsByRoom[roomId] ?? [] });
    }),
  );
  return { calls, cacheModes, options };
}

function Harness({
  token = 'token-owner-org-a',
  user = { id: 'owner', orgId: 'org-a' },
  initialRefs = [],
  maskedRefKeys,
  onAuthorized,
  onDenied,
}: {
  token?: string;
  user?: { id: string; orgId: string };
  initialRefs?: SharedPolicyRef[];
  maskedRefKeys?: string[];
  onAuthorized?: (roomId: string) => void;
  onDenied?: (denial: {
    actorKey: string;
    roomId: string;
    refs: SharedPolicyRef[];
    reason: 'forbidden' | 'missing';
  }) => void;
}) {
  const [refs, setRefs] = useState<SharedPolicyRef[]>(initialRefs);
  return (
    <>
      <SharedPolicySources
        token={token}
        user={user}
        refs={refs}
        onChange={setRefs}
        maskedRefKeys={maskedRefKeys}
        onAuthorized={onAuthorized}
        onDenied={onDenied}
      />
      <output data-testid="refs">{JSON.stringify(refs)}</output>
    </>
  );
}

function readRefs() {
  return JSON.parse(screen.getByTestId('refs').textContent ?? '[]') as SharedPolicyRef[];
}

function openPicker() {
  fireEvent.click(screen.getByRole('button', { name: '引用共享制度' }));
}

function roomsSelect() {
  return screen.getByRole('combobox', { name: '浏览协作室' });
}

async function browseRoom(optionName = '制度协作室') {
  expect(await screen.findByRole('option', { name: optionName })).toBeVisible();
  fireEvent.change(roomsSelect(), {
    target: { value: optionName === '制度协作室' ? 'room-1' : 'room-2' },
  });
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('共享制度来源', () => {
  it('stays collapsed and performs no request until explicitly opened', () => {
    const { calls } = installFetch();
    render(
      <SharedPolicySources
        token="token-owner-org-a"
        user={{ id: 'owner', orgId: 'org-a' }}
        refs={[]}
        onChange={vi.fn()}
      />,
    );
    expect(screen.getByRole('button', { name: '引用共享制度' })).toBeVisible();
    expect(calls).toHaveLength(0);
  });

  it('lists authorised metadata and adds a ref without reading file content', async () => {
    const { calls, cacheModes } = installFetch();
    render(<Harness />);
    openPicker();
    await browseRoom();
    expect(await screen.findByRole('checkbox', { name: '通行办法.txt' })).toBeVisible();

    fireEvent.click(screen.getByRole('checkbox', { name: '通行办法.txt' }));
    await waitFor(() => expect(readRefs()).toEqual([ref]));
    expect(screen.getByText('已选 1/5')).toBeVisible();
    expect(screen.queryByText('private/never-used.txt')).not.toBeInTheDocument();
    expect(calls.some((path) => path.endsWith('/content'))).toBe(false);
    // Room and artifact metadata reads must always revalidate with the server.
    expect(cacheModes.length).toBeGreaterThan(0);
    expect(cacheModes.every((mode) => mode === 'no-store')).toBe(true);
  });

  it('reports a denied room list and offers no picker', async () => {
    const { calls } = installFetch({ roomsStatus: 403 });
    render(<Harness />);
    openPicker();
    expect(await screen.findByText('当前账号无权访问协作室。')).toBeVisible();
    expect(screen.queryByRole('combobox', { name: '浏览协作室' })).not.toBeInTheDocument();
    expect(calls.some((path) => path.endsWith('/artifacts'))).toBe(false);
  });

  it('reports denied artifact metadata for the selected room', async () => {
    installFetch({ artifactsStatusByRoom: { 'room-1': 403 } });
    render(<Harness />);
    openPicker();
    await browseRoom();
    expect(await screen.findByText('当前账号无权读取该协作室的共享文件。')).toBeVisible();
  });

  it('stops explicit selection at five artifacts', async () => {
    const artifacts = Array.from({ length: 6 }, (_, index) => ({
      ...artifact,
      id: uuid(index + 1),
      name: `制度-${index + 1}.txt`,
    }));
    installFetch({ artifactsByRoom: { 'room-1': artifacts } });
    render(<Harness />);
    openPicker();
    await browseRoom();

    for (let index = 1; index <= 5; index += 1) {
      fireEvent.click(await screen.findByRole('checkbox', { name: `制度-${index}.txt` }));
    }
    await waitFor(() => expect(readRefs()).toHaveLength(5));
    expect(screen.getByRole('checkbox', { name: '制度-6.txt' })).toBeDisabled();
  });

  it('shows a generic title for a ref until the current room is re-authorised', async () => {
    installFetch();
    render(<Harness initialRefs={[ref]} />);
    openPicker();

    expect(screen.getByText('已选 1/5')).toBeVisible();
    expect(screen.getByText('已选共享文件')).toBeVisible();
    expect(screen.queryByText('通行办法.txt')).not.toBeInTheDocument();

    await browseRoom();
    expect(await screen.findByRole('checkbox', { name: '通行办法.txt' })).toBeVisible();
    expect(screen.queryByText('已选共享文件')).not.toBeInTheDocument();
  });

  it('drops a previous room title when switching rooms', async () => {
    installFetch();
    render(<Harness />);
    openPicker();
    await browseRoom();
    fireEvent.click(await screen.findByRole('checkbox', { name: '通行办法.txt' }));
    await waitFor(() => expect(readRefs()).toEqual([ref]));
    expect(screen.getAllByText('通行办法.txt').length).toBeGreaterThan(0);

    fireEvent.change(roomsSelect(), { target: { value: 'room-2' } });

    expect(await screen.findByRole('checkbox', { name: '流程说明.md' })).toBeVisible();
    expect(screen.queryByText('通行办法.txt')).not.toBeInTheDocument();
    expect(screen.getByText('已选共享文件')).toBeVisible();
  });

  it('drops a previous title after the room metadata becomes denied', async () => {
    const { options } = installFetch();
    const { rerender } = render(<Harness initialRefs={[ref]} />);
    openPicker();
    await browseRoom();
    expect(await screen.findByRole('checkbox', { name: '通行办法.txt' })).toBeVisible();

    options.artifactsStatusByRoom = { 'room-1': 403 };
    rerender(<Harness token="token-rotated-org-a" initialRefs={[ref]} />);

    expect(await screen.findByText('当前账号无权读取该协作室的共享文件。')).toBeVisible();
    expect(screen.queryByText('通行办法.txt')).not.toBeInTheDocument();
    expect(screen.getByText('已选共享文件')).toBeVisible();
  });

  it('drops a previous title when the picker is closed and reopened', async () => {
    installFetch();
    render(<Harness initialRefs={[ref]} />);
    openPicker();
    await browseRoom();
    expect(await screen.findByRole('checkbox', { name: '通行办法.txt' })).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: '引用共享制度' }));
    expect(screen.queryByText('通行办法.txt')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '引用共享制度' }));
    expect(await screen.findByText('已选共享文件')).toBeVisible();
    expect(screen.queryByText('通行办法.txt')).not.toBeInTheDocument();
  });

  it('masks cached titles and room labels while a ref is re-authorised', async () => {
    installFetch();
    const { rerender } = render(<Harness initialRefs={[ref]} />);
    openPicker();
    await browseRoom();
    expect(await screen.findByRole('checkbox', { name: '通行办法.txt' })).toBeVisible();
    expect(screen.getAllByText('通行办法.txt').length).toBeGreaterThan(0);

    rerender(<Harness maskedRefKeys={[sharedPolicyRefKey(ref)]} />);

    expect(screen.queryByText('通行办法.txt')).not.toBeInTheDocument();
    expect(screen.getByText('已选共享文件')).toBeVisible();
    expect(screen.getByRole('checkbox', { name: '共享文件' })).toBeVisible();

    rerender(<Harness />);

    expect(await screen.findByRole('checkbox', { name: '通行办法.txt' })).toBeVisible();
    expect(screen.getAllByText('通行办法.txt').length).toBeGreaterThan(0);
  });

  it('announces a room as authorised only after its metadata listing succeeds', async () => {
    const onAuthorized = vi.fn();
    installFetch({ artifactsStatusByRoom: { 'room-1': 403 } });
    render(<Harness onAuthorized={onAuthorized} />);
    openPicker();
    await browseRoom();

    expect(await screen.findByText('当前账号无权读取该协作室的共享文件。')).toBeVisible();
    expect(onAuthorized).not.toHaveBeenCalled();

    fireEvent.change(roomsSelect(), { target: { value: 'room-2' } });
    expect(await screen.findByRole('checkbox', { name: '流程说明.md' })).toBeVisible();
    expect(onAuthorized).toHaveBeenCalledWith('room-2');
  });

  it('drops the previous account selection and titles without reading content', async () => {
    installFetch();
    const { rerender } = render(
      <Harness user={{ id: 'owner', orgId: 'org-a' }} initialRefs={[ref]} />,
    );
    openPicker();
    await browseRoom();
    expect(await screen.findByRole('checkbox', { name: '通行办法.txt' })).toBeVisible();
    expect(readRefs()).toEqual([ref]);

    rerender(<Harness user={{ id: 'other', orgId: 'org-b' }} initialRefs={[ref]} />);

    await waitFor(() => expect(readRefs()).toEqual([]));
    expect(screen.queryByText('通行办法.txt')).not.toBeInTheDocument();
  });

  it('reports an authoritative artifact denial for every selected ref in the room', async () => {
    const onDenied = vi.fn();
    installFetch({ artifactsStatusByRoom: { 'room-1': 403 } });
    render(<Harness initialRefs={[ref]} onDenied={onDenied} />);
    openPicker();
    await browseRoom();

    expect(await screen.findByText('当前账号无权读取该协作室的共享文件。')).toBeVisible();
    // The denied room and its files disappear from the still-open picker.
    expect(screen.queryByRole('option', { name: '制度协作室' })).not.toBeInTheDocument();
    expect(screen.getByRole('option', { name: '流程协作室' })).toBeVisible();
    await waitFor(() =>
      expect(onDenied).toHaveBeenCalledWith(
        expect.objectContaining({
          roomId: 'room-1',
          refs: [ref],
          reason: 'forbidden',
          roomDenied: true,
        }),
      ),
    );
  });

  it('reports a selected ref missing from an authorised listing', async () => {
    const onDenied = vi.fn();
    installFetch({ artifactsByRoom: { 'room-1': [] } });
    render(<Harness initialRefs={[ref]} onDenied={onDenied} />);
    openPicker();
    await browseRoom();

    expect(await screen.findByText('该协作室暂无 .txt 或 .md 共享文件。')).toBeVisible();
    // A missing file never revokes the room itself.
    expect(screen.getByRole('option', { name: '制度协作室' })).toBeVisible();
    await waitFor(() =>
      expect(onDenied).toHaveBeenCalledWith(
        expect.objectContaining({
          roomId: 'room-1',
          refs: [ref],
          reason: 'missing',
          roomDenied: false,
        }),
      ),
    );
  });

  it('keeps an authorised room visible after a transient listing failure', async () => {
    const onDenied = vi.fn();
    installFetch({ artifactsStatusByRoom: { 'room-1': 500 } });
    render(<Harness initialRefs={[ref]} onDenied={onDenied} />);
    openPicker();
    await browseRoom();

    expect(await screen.findByText('无法读取共享文件，请重试。')).toBeVisible();
    expect(screen.getByRole('option', { name: '制度协作室' })).toBeVisible();
    expect(onDenied).not.toHaveBeenCalled();
  });

  it('recovers a denied room after a fresh listing authorises it again', async () => {
    installFetch({ artifactsStatusByRoom: { 'room-1': 403 } });
    render(<Harness />);
    openPicker();
    await browseRoom();
    expect(await screen.findByText('当前账号无权读取该协作室的共享文件。')).toBeVisible();
    expect(screen.queryByRole('option', { name: '制度协作室' })).not.toBeInTheDocument();

    // Closing and reopening always performs a fresh no-store listing.
    fireEvent.click(screen.getByRole('button', { name: '引用共享制度' }));
    fireEvent.click(screen.getByRole('button', { name: '引用共享制度' }));

    expect(await screen.findByRole('option', { name: '制度协作室' })).toBeVisible();
  });
});
