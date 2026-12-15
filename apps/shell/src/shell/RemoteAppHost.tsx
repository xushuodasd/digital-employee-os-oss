import { useCallback, useEffect, useRef, useState } from 'react';
import { LoaderCircle, ShieldAlert } from 'lucide-react';
import { useDesktopStore } from './desktopStore';
import type { RemoteAppWindow } from './types';

type Props = {
  remote?: RemoteAppWindow;
  windowId?: string;
};

type BridgeRequest = {
  type: 'deos.request';
  nonce: string;
  id: string;
  method: string;
  params?: unknown;
};

const HANDSHAKE_TIMEOUT_MS = 5000;
const MAX_MESSAGE_BYTES = 64 * 1024;
const RATE_WINDOW_MS = 60_000;
const RATE_LIMIT = 20;
// 默认拒绝：只有这里登记的方法可以过桥，且仍需应用目录明确授权同名权限。
const CAPABILITIES: Record<string, string> = {
  'host.notify': 'host.notify',
  'host.close': 'host.close',
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function shortText(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > max) return null;
  return trimmed;
}

function messageBytes(value: unknown): number | null {
  try {
    return new TextEncoder().encode(JSON.stringify(value)).length;
  } catch {
    return null;
  }
}

function freshNonce(): string {
  return crypto.randomUUID();
}

export function RemoteAppHost({ remote, windowId }: Props) {
  const iframeRef = useRef<HTMLIFrameElement>(null);
  // 握手前的 nonce 也不能为空，否则页面在解析阶段可以伪造 ready。
  const nonceRef = useRef(freshNonce());
  const handshakeSentRef = useRef(false);
  const readyRef = useRef(false);
  const erroredRef = useRef(false);
  const timerRef = useRef<number | undefined>(undefined);
  const requestLogRef = useRef<number[]>([]);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const theme = useDesktopStore((state) => state.theme);

  // 与宿主同源时才走不透明源演示模式；真实第三方应用必须来自独立来源。
  const sameOriginDemo = Boolean(
    remote && typeof window !== 'undefined' && remote.origin === window.location.origin,
  );
  const sandbox = sameOriginDemo ? 'allow-scripts' : 'allow-scripts allow-same-origin';
  // 不透明源只能用 '*'；严格模式发往应用的确切来源。
  const targetOrigin = sameOriginDemo ? '*' : (remote?.origin ?? '*');

  const reply = useCallback(
    (id: string, payload: { ok: boolean; result?: unknown; error?: string }) => {
      const target = iframeRef.current?.contentWindow;
      if (!target) return;
      target.postMessage(
        {
          type: 'deos.response',
          nonce: nonceRef.current,
          id,
          ok: payload.ok,
          result: payload.result,
          error: payload.error,
        },
        targetOrigin,
      );
    },
    [targetOrigin],
  );

  useEffect(() => {
    handshakeSentRef.current = false;
    readyRef.current = false;
    erroredRef.current = false;
    window.clearTimeout(timerRef.current);
    setStatus('loading');
  }, [remote?.appId, remote?.entryUrl]);

  useEffect(() => {
    if (!remote) return;
    const originAccepted = (eventOrigin: string) => {
      if (sameOriginDemo) return eventOrigin === 'null';
      return eventOrigin === remote.origin;
    };

    const onMessage = (event: MessageEvent) => {
      const iframe = iframeRef.current;
      if (!iframe || event.source !== iframe.contentWindow) return;
      if (!handshakeSentRef.current || erroredRef.current) return;
      if (!originAccepted(event.origin)) return;
      if (typeof event.data === 'string' && event.data.length > MAX_MESSAGE_BYTES) return;
      if (!isRecord(event.data)) return;
      if (!nonceRef.current || event.data.nonce !== nonceRef.current) return;

      if (event.data.type === 'deos.ready') {
        readyRef.current = true;
        window.clearTimeout(timerRef.current);
        setStatus('ready');
        iframe.contentWindow?.postMessage(
          { type: 'deos.event', nonce: nonceRef.current, event: 'theme', theme },
          targetOrigin,
        );
        return;
      }
      // 未完成握手的文档不能发起能力请求。
      if (event.data.type !== 'deos.request' || !readyRef.current) return;

      const request = event.data as unknown as BridgeRequest;
      const id = typeof request.id === 'string' ? request.id : '';
      if (!id || id.length > 64) {
        // Reply on the empty id so the app sees a protocol error instead of silence.
        reply('', { ok: false, error: 'INVALID_REQUEST' });
        return;
      }
      if (typeof request.method !== 'string' || !request.method.trim()) {
        reply(id, { ok: false, error: 'INVALID_REQUEST' });
        return;
      }
      const bytes = messageBytes(event.data);
      if (bytes === null) return;
      if (bytes > MAX_MESSAGE_BYTES) {
        reply(id, { ok: false, error: 'MESSAGE_TOO_LARGE' });
        return;
      }

      const now = Date.now();
      requestLogRef.current = requestLogRef.current.filter((at) => now - at < RATE_WINDOW_MS);
      if (requestLogRef.current.length >= RATE_LIMIT) {
        reply(id, { ok: false, error: 'RATE_LIMITED' });
        return;
      }
      requestLogRef.current.push(now);

      const required = CAPABILITIES[request.method];
      if (!required) {
        reply(id, { ok: false, error: 'METHOD_NOT_ALLOWED' });
        return;
      }
      if (!remote.permissions.includes(required)) {
        reply(id, { ok: false, error: 'PERMISSION_DENIED' });
        return;
      }

      if (request.method === 'host.notify') {
        const params = isRecord(request.params) ? request.params : {};
        const title = shortText(params.title, 120);
        const body = shortText(params.body, 500);
        if (!title || !body) {
          reply(id, { ok: false, error: 'INVALID_PARAMS' });
          return;
        }
        useDesktopStore.getState().pushNotification(title, body);
        reply(id, { ok: true, result: null });
        return;
      }

      if (request.method === 'host.close') {
        if (windowId) useDesktopStore.getState().closeWindow(windowId);
        reply(id, { ok: true, result: null });
        return;
      }

      reply(id, { ok: false, error: 'METHOD_NOT_ALLOWED' });
    };

    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [remote, windowId, theme, reply, sameOriginDemo, targetOrigin]);

  useEffect(() => {
    if (status !== 'ready' || !remote) return;
    iframeRef.current?.contentWindow?.postMessage(
      { type: 'deos.event', nonce: nonceRef.current, event: 'theme', theme },
      targetOrigin,
    );
  }, [theme, status, remote, targetOrigin]);

  if (!remote) {
    return (
      <div className="remote-app-host remote-app-host--error" role="alert">
        <ShieldAlert size={20} aria-hidden="true" />
        缺少远程应用信息，请从应用市场重新打开。
      </div>
    );
  }

  return (
    <div className="remote-app-host">
      <iframe
        ref={iframeRef}
        className="remote-app-frame"
        title={remote.name}
        src={remote.entryUrl}
        sandbox={sandbox}
        referrerPolicy="no-referrer"
        allow=""
        onLoad={() => {
          // 每次文档加载都换一次 nonce；旧文档握手成功后也不能继续发起请求。
          nonceRef.current = freshNonce();
          handshakeSentRef.current = true;
          readyRef.current = false;
          erroredRef.current = false;
          requestLogRef.current = [];
          window.clearTimeout(timerRef.current);
          timerRef.current = window.setTimeout(() => {
            erroredRef.current = true;
            setStatus('error');
          }, HANDSHAKE_TIMEOUT_MS);
          iframeRef.current?.contentWindow?.postMessage(
            {
              type: 'deos.handshake',
              nonce: nonceRef.current,
              appId: remote.appId,
              name: remote.name,
              permissions: remote.permissions,
              theme,
            },
            targetOrigin,
          );
        }}
      />
      {status === 'loading' ? (
        <div className="remote-app-status" role="status">
          <LoaderCircle size={18} className="spin" aria-hidden="true" />
          正在连接远程应用
        </div>
      ) : null}
      {status === 'error' ? (
        <div className="remote-app-status remote-app-status--error" role="alert">
          <ShieldAlert size={18} aria-hidden="true" />
          远程应用未完成握手，已停止加载。请检查应用来源或稍后重试。
        </div>
      ) : null}
    </div>
  );
}

export default RemoteAppHost;
