import { ApiError, api } from '../api/client';

const videoProbeDeadlineMs = 15 * 60 * 1000;

function waitForProbe(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    function onAbort() {
      window.clearTimeout(timer);
      reject(signal.reason);
    }
    const timer = window.setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
    if (signal.aborted) {
      signal.removeEventListener('abort', onAbort);
      onAbort();
    }
  });
}

export async function verifyVideoRoute(
  token: string,
  routeId: string,
  expectedRevision: number,
  signal: AbortSignal,
) {
  const deadline = Date.now() + videoProbeDeadlineMs;
  while (Date.now() < deadline) {
    signal.throwIfAborted();
    const result = await api.testModelRoute(token, routeId, 'video_generation', {
      expectedRevision,
      signal,
    });
    signal.throwIfAborted();
    if (result?.routeId !== routeId || result.capability !== 'video_generation') {
      throw new ApiError(502, 'INVALID_VIDEO_PROBE', '网关返回了另一条链路的测试结果');
    }
    if (result.status === 'verified') return result;
    if (result.status !== 'running') {
      throw new ApiError(502, 'INVALID_VIDEO_PROBE', '网关返回了未知的视频测试状态');
    }
    const wait = (result.retryAfterSeconds ?? 5) * 1000;
    await waitForProbe(Math.min(wait, Math.max(0, deadline - Date.now())), signal);
  }
  throw new ApiError(504, 'ROUTE_TEST_TIMEOUT', '等待视频探测完成超时');
}
