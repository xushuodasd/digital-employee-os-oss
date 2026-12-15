import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError, MAX_BOUNDED_COLLABORATION_ARTIFACT_BYTES, api } from './client';

const encoder = new TextEncoder();
const contentPath = '/v1/orgs/org%201/collaboration-rooms/room%2F2/artifacts/artifact%2F3/content';

function streamedResponse(
  chunks: Uint8Array[],
  options: { declaredLength?: string; contentEncoding?: string; leaveOpen?: boolean } = {},
) {
  const cancel = vi.fn();
  const pending = [...chunks];
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      const chunk = pending.shift();
      if (chunk) {
        controller.enqueue(chunk);
      } else if (options.leaveOpen) {
        // Keep the stream open so cancellation reaches the underlying source
        // instead of resolving against an already-closed stream.
        return new Promise<void>(() => undefined);
      } else {
        controller.close();
      }
    },
    cancel,
  });
  const headers: Record<string, string> = {};
  if (options.declaredLength !== undefined) {
    headers['Content-Length'] = options.declaredLength;
  }
  if (options.contentEncoding) {
    headers['Content-Encoding'] = options.contentEncoding;
  }
  return { response: new Response(body, { headers }), cancel };
}

async function rejection(promise: Promise<unknown>): Promise<ApiError> {
  try {
    await promise;
  } catch (error) {
    return error as ApiError;
  }
  throw new Error('expected the bounded artifact read to reject');
}

describe('readBoundedCollaborationArtifact', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('reads the exact encoded content route with the common authorization header', async () => {
    const payload = encoder.encode('hello');
    const { response } = streamedResponse([payload]);
    const fetchMock = vi.fn(async () => response);
    vi.stubGlobal('fetch', fetchMock);
    const { signal } = new AbortController();

    const bytes = await api.readBoundedCollaborationArtifact(
      'token',
      'org 1',
      'room/2',
      'artifact/3',
      1024,
      signal,
    );

    // Compare concrete numeric bytes: the Uint8Arrays may come from different
    // JS realms, so deepEqual on the typed arrays themselves is unreliable.
    expect(Array.from(bytes)).toEqual(Array.from(payload));

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(contentPath, {
      method: 'GET',
      headers: { Accept: 'application/json', Authorization: 'Bearer token' },
      redirect: 'error',
      cache: 'no-store',
      signal,
    });
  });

  it('rejects a declared length above the limit before reading and cancels the body', async () => {
    const bodyText = 'source-label-secret';
    const { response, cancel } = streamedResponse([encoder.encode(bodyText)], {
      declaredLength: String(MAX_BOUNDED_COLLABORATION_ARTIFACT_BYTES + 1),
    });
    const getReader = vi.spyOn(response.body as ReadableStream<Uint8Array>, 'getReader');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => response),
    );

    const error = await rejection(
      api.readBoundedCollaborationArtifact('token', 'org', 'room', 'artifact', 1024),
    );

    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 413, code: 'ARTIFACT_TOO_LARGE' });
    expect(error.message).not.toContain(bodyText);
    expect(getReader).not.toHaveBeenCalled();
    expect(cancel).toHaveBeenCalled();
  });

  it('caps the stream when Content-Length is absent', async () => {
    const { response, cancel } = streamedResponse(
      [new Uint8Array([1, 2, 3]), new Uint8Array([4, 5]), new Uint8Array([6, 7, 8])],
      { leaveOpen: true },
    );
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => response),
    );

    const error = await rejection(
      api.readBoundedCollaborationArtifact('token', 'org', 'room', 'artifact', 4),
    );

    expect(error).toMatchObject({ status: 413, code: 'ARTIFACT_TOO_LARGE' });
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it('caps the stream when compressed or underreported Content-Length is smaller', async () => {
    const { response, cancel } = streamedResponse(
      [new Uint8Array([1, 2, 3, 4, 5]), new Uint8Array([6, 7, 8])],
      { declaredLength: '1', contentEncoding: 'gzip', leaveOpen: true },
    );
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => response),
    );

    const error = await rejection(
      api.readBoundedCollaborationArtifact('token', 'org', 'room', 'artifact', 4),
    );

    expect(error).toMatchObject({ status: 413, code: 'ARTIFACT_TOO_LARGE' });
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it('rejects content one byte above the effective maximum', async () => {
    const { response } = streamedResponse([
      new Uint8Array(MAX_BOUNDED_COLLABORATION_ARTIFACT_BYTES + 1),
    ]);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => response),
    );

    const error = await rejection(
      api.readBoundedCollaborationArtifact(
        'token',
        'org',
        'room',
        'artifact',
        MAX_BOUNDED_COLLABORATION_ARTIFACT_BYTES * 16,
      ),
    );

    expect(error).toMatchObject({ status: 413, code: 'ARTIFACT_TOO_LARGE' });
  });

  it('keeps the effective limit small and preserves 6500 UTF-16 characters', async () => {
    const text = '界'.repeat(6500);
    const payload = encoder.encode(String.fromCharCode(0xfeff) + text);
    expect(payload.byteLength).toBe(19_503);
    const { response } = streamedResponse([payload]);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => response),
    );

    const bytes = await api.readBoundedCollaborationArtifact(
      'token',
      'org',
      'room',
      'artifact',
      MAX_BOUNDED_COLLABORATION_ARTIFACT_BYTES * 32,
    );

    expect(bytes.byteLength).toBe(MAX_BOUNDED_COLLABORATION_ARTIFACT_BYTES);
    expect(new TextDecoder('utf-8', { fatal: true }).decode(bytes)).toBe(text);
  });

  it('never surfaces a response body or source label in an HTTP error', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('source-label-secret', { status: 404 })),
    );

    const error = await rejection(
      api.readBoundedCollaborationArtifact('token', 'org', 'room', 'artifact', 1024),
    );

    expect(error).toMatchObject({
      status: 404,
      code: 'HTTP_ERROR',
      message: '请求失败（404）',
    });
    expect(error.message).not.toContain('source-label-secret');
  });

  it('cancels the stream and rejects with AbortError when aborted', async () => {
    const cancel = vi.fn();
    const response = new Response(
      new ReadableStream<Uint8Array>({
        pull: () => new Promise<void>(() => undefined),
        cancel,
      }),
    );
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => response),
    );
    const controller = new AbortController();

    const reading = api.readBoundedCollaborationArtifact(
      'token',
      'org',
      'room',
      'artifact',
      1024,
      controller.signal,
    );
    controller.abort();

    await expect(reading).rejects.toMatchObject({ name: 'AbortError' });
    expect(cancel).toHaveBeenCalled();
  });
});
