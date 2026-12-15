import { afterEach, expect, it, vi } from 'vitest';
import { api, ApiError, OfficialVideoJobFailedError } from './client';

const invocation = {
  id: 'invocation-1',
  model: 'h3-team',
  capability: 'video_generation',
};

afterEach(() => vi.unstubAllGlobals());

it('submits a scoped H3 request with the caller key and polls the returned invocation', async () => {
  const clip = {
    data: 'AAAAAA==',
    mediaType: 'video/mp4',
    video: { durationSeconds: 4, resolution: '768P', aspectRatio: '16:9' },
  };
  const fetchModel = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json(
        { ...invocation, status: 'running' },
        { status: 202, headers: { 'Retry-After': '5' } },
      ),
    )
    .mockResolvedValueOnce(
      Response.json({
        ...invocation,
        status: 'completed',
        result: clip,
        usage: { video_768p_second: 4 },
        pointsMicros: 1200,
      }),
    );
  vi.stubGlobal('fetch', fetchModel);
  const { signal } = new AbortController();
  const input = { text: 'A still circle on white.', video: { durationSeconds: 4 } };
  await expect(
    api.submitOfficialVideo('token', 'my org', 'h3-team', input, 'same-intent-key', signal),
  ).resolves.toEqual({ ...invocation, status: 'running', retryAfterSeconds: 5 });
  expect(fetchModel).toHaveBeenNthCalledWith(1, '/v1/orgs/my%20org/qiyao/model-invocations', {
    method: 'POST',
    signal,
    headers: expect.objectContaining({
      Authorization: 'Bearer token',
      'Idempotency-Key': 'same-intent-key',
    }),
    body: JSON.stringify({ model: 'h3-team', capability: 'video_generation', input }),
  });
  await expect(api.getOfficialVideo('token', 'my org', 'invocation-1', signal)).resolves.toEqual({
    ...invocation,
    status: 'completed',
    result: clip,
    usage: { video_768p_second: 4 },
    pointsMicros: 1200,
  });
  expect(fetchModel).toHaveBeenNthCalledWith(
    2,
    '/v1/orgs/my%20org/qiyao/model-invocations/invocation-1',
    expect.objectContaining({ method: 'GET', signal }),
  );
});

it('brands only the validated failed wire and preserves the public ApiError shape', async () => {
  const fetchModel = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({
        ...invocation,
        status: 'failed',
        error: {
          code: 'VIDEO_GENERATION_FAILED',
          message: 'could not obtain the video',
          traceId: invocation.id,
        },
      }),
    )
    .mockResolvedValueOnce(
      Response.json({ ...invocation, id: 'different-job', status: 'running' }, { status: 202 }),
    );
  vi.stubGlobal('fetch', fetchModel);
  const failed = await api
    .getOfficialVideo('token', 'org', invocation.id)
    .catch((error: unknown) => error);
  expect(failed).toBeInstanceOf(OfficialVideoJobFailedError);
  expect(failed).toBeInstanceOf(ApiError);
  expect(failed).toMatchObject({
    status: 502,
    code: 'VIDEO_GENERATION_FAILED',
    traceId: invocation.id,
    invocationId: invocation.id,
  });
  const invalid = await api
    .getOfficialVideo('token', 'org', invocation.id)
    .catch((error: unknown) => error);
  expect(invalid).toBeInstanceOf(ApiError);
  expect(invalid).not.toBeInstanceOf(OfficialVideoJobFailedError);
  expect(invalid).toMatchObject({ code: 'INVALID_VIDEO_RESPONSE' });
});

it('leaves an intermediary HTTP 502 unmarked so the original job can still be polled', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      Response.json(
        { code: 'UPSTREAM_SUBMISSION_UNKNOWN', message: 'bad gateway' },
        { status: 502 },
      ),
    ),
  );
  const error = await api
    .getOfficialVideo('token', 'org', invocation.id)
    .catch((failure: unknown) => failure);
  expect(error).toBeInstanceOf(ApiError);
  expect(error).not.toBeInstanceOf(OfficialVideoJobFailedError);
  expect(error).toMatchObject({ status: 502, code: 'UPSTREAM_SUBMISSION_UNKNOWN' });
});

it('brands a terminal failed submission with the validated invocation id', async () => {
  const fetchModel = vi.fn(async () =>
    Response.json({
      ...invocation,
      status: 'failed',
      error: { code: 'UPSTREAM_SUBMISSION_UNKNOWN', message: 'unknown upstream state' },
    }),
  );
  vi.stubGlobal('fetch', fetchModel);
  const failed = await api
    .submitOfficialVideo('token', 'org', 'h3-team', { text: 'A circle.' }, 'intent-key')
    .catch((error: unknown) => error);
  expect(failed).toBeInstanceOf(OfficialVideoJobFailedError);
  expect(failed).toMatchObject({
    status: 502,
    code: 'UPSTREAM_SUBMISSION_UNKNOWN',
    invocationId: invocation.id,
  });
});

it('returns the operator retry interval from the existing authorized test endpoint', async () => {
  const response = { routeId: 'native-h3', capability: 'video_generation', status: 'running' };
  const fetchModel = vi.fn(async () =>
    Response.json(response, { status: 202, headers: { 'Retry-After': '7' } }),
  );
  vi.stubGlobal('fetch', fetchModel);
  const { signal } = new AbortController();
  await expect(
    api.testModelRoute('token', 'native-h3', 'video_generation', {
      expectedRevision: 12,
      signal,
    }),
  ).resolves.toEqual({
    ...response,
    retryAfterSeconds: 7,
  });
  expect(fetchModel).toHaveBeenCalledWith(
    '/v1/model-operations/test',
    expect.objectContaining({
      method: 'POST',
      signal,
      body: JSON.stringify({
        routeId: 'native-h3',
        capability: 'video_generation',
        expectedRevision: 12,
      }),
    }),
  );
});
