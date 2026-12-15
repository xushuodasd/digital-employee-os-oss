import { FitAddon } from '@xterm/addon-fit';
import { Terminal as XTerm } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';
import { useEffect, useRef, useState, type SyntheticEvent } from 'react';
import { api, ApiError } from '../api/client';
import { useSessionStore } from '../session/sessionStore';
import { isWindowOverviewShortcut } from './useSystemWindowActions';

const localTerminalPath = import.meta.env.DEOS_LOCAL_TERMINAL_PATH as string | undefined;

export default function SystemTerminal() {
  if (import.meta.env.DEV && localTerminalPath) {
    return <LocalPreviewTerminal />;
  }
  return <FormalTerminal />;
}

function LocalPreviewTerminal() {
  function connectWindowControls(event: SyntheticEvent<HTMLIFrameElement>) {
    const terminal = event.currentTarget;
    const titlebar = terminal
      .closest('.system-window')
      ?.querySelector<HTMLElement>('[data-system-window-menu]');
    const terminalDocument = terminal.contentDocument;
    if (!terminalDocument) return;

    terminalDocument.addEventListener(
      'pointerdown',
      () => {
        terminal.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
      },
      true,
    );
    terminalDocument.addEventListener(
      'keydown',
      (keyEvent) => {
        if (!isWindowOverviewShortcut(keyEvent)) return;
        const desktopHandledShortcut = !window.dispatchEvent(
          new KeyboardEvent('keydown', {
            code: keyEvent.code,
            altKey: keyEvent.altKey,
            shiftKey: keyEvent.shiftKey,
            cancelable: true,
          }),
        );
        if (desktopHandledShortcut) {
          keyEvent.preventDefault();
          keyEvent.stopPropagation();
        }
      },
      true,
    );

    if (document.activeElement === titlebar) {
      terminal.focus();
    }
  }

  return (
    <iframe
      className="system-terminal-frame"
      title="Linux 工作区终端"
      src={localTerminalPath}
      sandbox="allow-scripts allow-same-origin"
      referrerPolicy="same-origin"
      onLoad={connectWindowControls}
    />
  );
}

function FormalTerminal() {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const [status, setStatus] = useState('正在准备 Linux 工作区…');
  const token = useSessionStore((state) => state.token);
  const orgId = useSessionStore((state) => state.user?.orgId);

  useEffect(() => {
    const host = hostRef.current;
    if (!host || !token || !orgId) {
      setStatus('需要登录后才能打开正式终端');
      return;
    }

    let disposed = false;
    let socket: WebSocket | null = null;
    let sessionId: string | null = null;
    let workspaceId: string | null = null;
    const term = new XTerm({
      cursorBlink: true,
      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
      fontSize: 13,
      theme: { background: '#101418', foreground: '#d7e0ea' },
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(host);
    fit.fit();

    const observer = new ResizeObserver(([entry]) => {
      if (entry && entry.contentRect.width > 0 && entry.contentRect.height > 0) fit.fit();
    });
    observer.observe(host);

    async function connect() {
      try {
        setStatus('创建或获取个人工作区…');
        const workspace = await api.ensureWorkspace(token!, orgId!);
        workspaceId = workspace.id;
        if (disposed) return;
        setStatus('启动工作区…');
        const started = await api.startWorkspace(token!, orgId!, workspace.id);
        if (disposed) return;
        if (started.observedState === 'error') {
          setStatus(started.lastError || '工作区启动失败');
          term.writeln(`\r\n${started.lastError || '工作区启动失败'}`);
          return;
        }
        setStatus('申请终端会话…');
        const session = await api.createTerminalSession(token!, orgId!, workspace.id);
        sessionId = session.id;
        if (disposed) return;
        const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
        const wsURL = `${protocol}//${window.location.host}${session.websocketPath}`;
        socket = new WebSocket(wsURL, ['deos.terminal.v1', session.token]);
        socket.binaryType = 'arraybuffer';
        socket.onopen = () => {
          setStatus('已连接');
          const dims = { type: 'resize', cols: term.cols, rows: term.rows };
          socket?.send(JSON.stringify(dims));
        };
        socket.onmessage = (event) => {
          if (typeof event.data === 'string') {
            try {
              const message = JSON.parse(event.data) as { type?: string; message?: string };
              if (message.type === 'exit') {
                setStatus('会话已结束');
                term.writeln('\r\n[会话已结束]');
              }
              if (message.type === 'error' && message.message) {
                setStatus(message.message);
                term.writeln(`\r\n${message.message}`);
              }
            } catch {
              term.write(event.data);
            }
            return;
          }
          term.write(new Uint8Array(event.data as ArrayBuffer));
        };
        socket.onclose = () => setStatus('会话已结束');
        socket.onerror = () => setStatus('终端连接失败');
        term.onData((data) => {
          if (socket?.readyState === WebSocket.OPEN) {
            socket.send(new TextEncoder().encode(data));
          }
        });
        term.onResize(({ cols, rows }) => {
          if (socket?.readyState === WebSocket.OPEN) {
            socket.send(JSON.stringify({ type: 'resize', cols, rows }));
          }
        });
      } catch (error) {
        if (disposed) return;
        let message = error instanceof Error ? error.message : '终端启动失败';
        if (error instanceof ApiError && error.code === 'TERMINAL_DISABLED') {
          message = '管理员已停用工作区终端。';
        } else if (error instanceof ApiError && error.status === 503) {
          message = '工作区服务暂不可用，请稍后重新打开终端。';
        }
        setStatus(message);
        term.writeln(`\r\n${message}`);
      }
    }

    void connect();

    return () => {
      disposed = true;
      observer.disconnect();
      socket?.close();
      if (token && orgId && workspaceId && sessionId) {
        void api.closeTerminalSession(token, orgId, workspaceId, sessionId).catch(() => undefined);
      }
      term.dispose();
    };
  }, [token, orgId]);

  return (
    <div className="system-terminal-formal">
      <div className="system-terminal-formal__status">{status}</div>
      <div ref={hostRef} className="system-terminal-formal__host" />
    </div>
  );
}
