import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useDesktopStore } from './desktopStore';
import { RemoteAppHost } from './RemoteAppHost';
import type { RemoteAppWindow } from './types';

const sameOriginRemote: RemoteAppWindow = {
  appId: 'remote-demo',
  name: '远程演示',
  entryUrl: 'http://localhost:3000/remote-apps/demo/',
  origin: 'http://localhost:3000',
  permissions: ['host.notify', 'host.close'],
};

const crossOriginRemote: RemoteAppWindow = {
  appId: 'remote-demo',
  name: '远程演示',
  entryUrl: 'https://apps.example.com/demo/',
  origin: 'https://apps.example.com',
  permissions: ['host.notify'],
};

function setup(remote: RemoteAppWindow) {
  const view = render(<RemoteAppHost remote={remote} windowId="win-1" />);
  const iframe = screen.getByTitle(remote.name) as HTMLIFrameElement;
  const target = iframe.contentWindow;
  if (!target) throw new Error('iframe contentWindow missing');
  const post = vi.spyOn(target, 'postMessage');
  fireEvent.load(iframe);
  const handshake = post.mock.calls.at(0)?.[0] as { nonce?: string } | undefined;
  if (!handshake?.nonce) throw new Error('handshake missing');
  const nonce = handshake.nonce;

  const message = (data: unknown, options: { source?: Window | null; origin?: string } = {}) => {
    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          data,
          origin: options.origin ?? 'null',
          source: options.source ?? target,
        }),
      );
    });
  };

  const replies = () =>
    post.mock.calls
      .map((call) => call[0] as { type?: string; ok?: boolean; error?: string })
      .filter((value) => value.type === 'deos.response');

  return { ...view, iframe, post, nonce, message, replies };
}

beforeEach(() => {
  useDesktopStore.setState({ windows: [], notifications: [] });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('RemoteAppHost bridge', () => {
  it('uses the opaque-origin demo sandbox for a same-origin entry', () => {
    setup(sameOriginRemote);
    expect(screen.getByTitle('远程演示')).toHaveAttribute('sandbox', 'allow-scripts');
  });

  it('uses the cross-origin sandbox and requires the exact app origin', () => {
    const { iframe, message, nonce, replies } = setup(crossOriginRemote);
    expect(iframe).toHaveAttribute('sandbox', 'allow-scripts allow-same-origin');

    message({ type: 'deos.ready', nonce }, { origin: 'null' });
    expect(screen.getByText('正在连接远程应用')).toBeVisible();

    message({ type: 'deos.ready', nonce }, { origin: 'https://apps.example.com' });
    expect(screen.queryByText('正在连接远程应用')).toBeNull();

    message(
      {
        type: 'deos.request',
        nonce,
        id: 'req-1',
        method: 'host.notify',
        params: { title: '来源校验', body: '只接受精确来源' },
      },
      { origin: 'https://apps.example.com' },
    );
    expect(replies().some((reply) => reply.ok)).toBe(true);
  });

  it('ignores messages from a different source or unknown origin', () => {
    const { message, nonce, replies } = setup(crossOriginRemote);
    message({ type: 'deos.ready', nonce }, { origin: 'https://apps.example.com' });

    message(
      {
        type: 'deos.request',
        nonce,
        id: 'req-1',
        method: 'host.notify',
        params: { title: 't', body: 'b' },
      },
      { source: window, origin: 'https://apps.example.com' },
    );
    message(
      {
        type: 'deos.request',
        nonce,
        id: 'req-2',
        method: 'host.notify',
        params: { title: 't', body: 'b' },
      },
      { origin: 'https://evil.example' },
    );
    expect(replies()).toHaveLength(0);
    expect(useDesktopStore.getState().notifications).toHaveLength(0);
  });

  it('rejects requests before the ready handshake and after a reload', () => {
    const { iframe, message, nonce, replies, post } = setup(crossOriginRemote);
    const request = (id: string, token: string) => ({
      type: 'deos.request',
      nonce: token,
      id,
      method: 'host.notify',
      params: { title: 't', body: 'b' },
    });

    message(request('before-ready', nonce), { origin: 'https://apps.example.com' });
    expect(replies()).toHaveLength(0);

    message({ type: 'deos.ready', nonce }, { origin: 'https://apps.example.com' });
    fireEvent.load(iframe);
    const nextHandshake = post.mock.calls.at(-1)?.[0] as { nonce?: string };
    expect(nextHandshake.nonce).not.toBe(nonce);

    message(request('stale-nonce', nonce), { origin: 'https://apps.example.com' });
    expect(replies()).toHaveLength(0);

    message(
      { type: 'deos.ready', nonce: nextHandshake.nonce },
      { origin: 'https://apps.example.com' },
    );
    message(request('fresh-nonce', nextHandshake.nonce ?? ''), {
      origin: 'https://apps.example.com',
    });
    expect(replies().some((reply) => reply.ok)).toBe(true);
  });

  it('denies capabilities that were not granted and unknown methods', () => {
    const { message, nonce, replies } = setup(crossOriginRemote);
    message({ type: 'deos.ready', nonce }, { origin: 'https://apps.example.com' });

    message(
      { type: 'deos.request', nonce, id: 'close', method: 'host.close' },
      { origin: 'https://apps.example.com' },
    );
    message(
      { type: 'deos.request', nonce, id: 'unknown', method: 'files.read' },
      { origin: 'https://apps.example.com' },
    );
    message(
      { type: 'deos.request', nonce, id: 'blank', method: '   ' },
      { origin: 'https://apps.example.com' },
    );

    const errors = replies().map((reply) => reply.error);
    expect(errors).toContain('PERMISSION_DENIED');
    expect(errors).toContain('METHOD_NOT_ALLOWED');
    expect(errors).toContain('INVALID_REQUEST');
  });

  it('posts outbound messages to the exact app origin in strict mode', () => {
    const { message, nonce, post } = setup(crossOriginRemote);
    expect(post.mock.calls[0]?.[1]).toBe('https://apps.example.com');

    message({ type: 'deos.ready', nonce }, { origin: 'https://apps.example.com' });
    expect(post.mock.calls.at(-1)?.[1]).toBe('https://apps.example.com');

    message(
      {
        type: 'deos.request',
        nonce,
        id: 'req-1',
        method: 'host.notify',
        params: { title: '来源', body: '精确来源' },
      },
      { origin: 'https://apps.example.com' },
    );
    expect(post.mock.calls.at(-1)?.[1]).toBe('https://apps.example.com');
  });

  it('keeps the opaque-origin demo on the wildcard target', () => {
    const { post } = setup(sameOriginRemote);
    expect(post.mock.calls[0]?.[1]).toBe('*');
  });

  it('ignores a fake ready before the handshake is sent', () => {
    render(<RemoteAppHost remote={crossOriginRemote} windowId="win-1" />);
    const iframe = screen.getByTitle('远程演示') as HTMLIFrameElement;
    const target = iframe.contentWindow;
    if (!target) throw new Error('iframe contentWindow missing');
    const post = vi.spyOn(target, 'postMessage');
    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          data: { type: 'deos.ready', nonce: '' },
          origin: 'https://apps.example.com',
          source: target,
        }),
      );
      window.dispatchEvent(
        new MessageEvent('message', {
          data: {
            type: 'deos.request',
            nonce: '',
            id: 'forged',
            method: 'host.notify',
            params: { title: 't', body: 'b' },
          },
          origin: 'https://apps.example.com',
          source: target,
        }),
      );
    });
    expect(screen.getByText('正在连接远程应用')).toBeVisible();
    expect(useDesktopStore.getState().notifications).toHaveLength(0);
    expect(post).not.toHaveBeenCalled();
  });

  it('stays in the error state when ready arrives after the timeout', () => {
    vi.useFakeTimers();
    try {
      const { message, nonce } = setup(crossOriginRemote);
      act(() => {
        vi.advanceTimersByTime(5000);
      });
      expect(screen.getByRole('alert')).toHaveTextContent('未完成握手');

      message({ type: 'deos.ready', nonce }, { origin: 'https://apps.example.com' });
      expect(screen.getByRole('alert')).toHaveTextContent('未完成握手');
      expect(screen.queryByText('正在连接远程应用')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('caps message size and tolerates unserializable payloads', () => {
    const { message, nonce, replies } = setup(crossOriginRemote);
    message({ type: 'deos.ready', nonce }, { origin: 'https://apps.example.com' });

    message(
      {
        type: 'deos.request',
        nonce,
        id: 'large',
        method: 'host.notify',
        params: { title: 't', body: 'x'.repeat(70_000) },
      },
      { origin: 'https://apps.example.com' },
    );
    expect(replies().some((reply) => reply.error === 'MESSAGE_TOO_LARGE')).toBe(true);

    expect(() =>
      message(
        {
          type: 'deos.request',
          nonce,
          id: 'bigint',
          method: 'host.notify',
          params: { value: 1n },
        },
        { origin: 'https://apps.example.com' },
      ),
    ).not.toThrow();
  });

  it('shows an error when the handshake does not complete', () => {
    vi.useFakeTimers();
    try {
      setup(crossOriginRemote);
      act(() => {
        vi.advanceTimersByTime(5000);
      });
      expect(screen.getByRole('alert')).toHaveTextContent('未完成握手');
    } finally {
      vi.useRealTimers();
    }
  });
});
