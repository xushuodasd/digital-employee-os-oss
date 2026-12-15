import { Button } from '@deos/ui';
import { useEffect, useRef, useState } from 'react';
import { api, ApiError } from '../api/client';
import { useSessionStore } from '../session/sessionStore';
import { useDesktopStore } from './desktopStore';
import { notifyPersonalAppDeleted } from './releasedPersonalApps';
import './personal-app-delete.css';

export function PersonalAppDeleteDialog({ target }: { target: { appId: string; title: string } }) {
  const token = useSessionStore((state) => state.token);
  const orgId = useSessionStore((state) => state.user?.orgId);
  const userId = useSessionStore((state) => state.user?.id);
  const dialog = useRef<HTMLDialogElement>(null);
  const [name, setName] = useState('');
  const [versionCount, setVersionCount] = useState<number | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    setName('');
    setVersionCount(null);
    setError('');
    if (token && orgId) {
      void api
        .personalApp(token, orgId, target.appId, controller.signal)
        .then((app) => {
          if (controller.signal.aborted) return;
          if (app.id === target.appId && app.name === target.title) {
            setName(app.name);
            // Version summaries omit record content. The list endpoint returns at most 100.
            void api
              .personalAppVersions(token, orgId, app.id, controller.signal)
              .then(({ items }) => {
                if (!controller.signal.aborted && items) setVersionCount(items.length);
              })
              .catch(() => {
                // The scope remains all versions even when the optional count is unavailable.
              });
          } else {
            setError('应用名称已变更，请按当前名称重新发起删除。');
          }
        })
        .catch((cause: unknown) => {
          if (!controller.signal.aborted) {
            setError(
              cause instanceof ApiError && cause.status === 404
                ? '此应用已不存在或无权访问。'
                : '暂时无法核对应用，请关闭后重试。',
            );
          }
        });
    }
    return () => controller.abort();
  }, [target, token, orgId]);

  function cancel() {
    if (!sending.current) useDesktopStore.setState({ personalAppDeletion: null });
  }

  async function remove() {
    const currentRequest = () => {
      const session = useSessionStore.getState();
      return (
        session.status === 'signedIn' &&
        session.token === token &&
        session.user?.orgId === orgId &&
        session.user?.id === userId &&
        useDesktopStore.getState().personalAppDeletion === target
      );
    };
    if (!token || !orgId || !name || sending.current || !currentRequest()) return;
    sending.current = true;
    setBusy(true);
    setError('');
    try {
      await api.deletePersonalApp(token, orgId, target.appId);
      if (!currentRequest()) return;
      const desktop = useDesktopStore.getState();
      for (const win of desktop.windows) {
        if (win.personalProgram?.appId === target.appId) desktop.closeWindow(win.id);
      }
      const shortcutId = `personal-app:${target.appId}`;
      useDesktopStore.setState((state) => {
        const shortcutSpots = { ...state.shortcutSpots };
        delete shortcutSpots[shortcutId];
        return {
          personalAppDeletion: null,
          personalAppLaunch:
            state.personalAppLaunch?.appId === target.appId ? null : state.personalAppLaunch,
          hiddenShortcuts: state.hiddenShortcuts.filter((id) => id !== shortcutId),
          shortcutSpots,
        };
      });
      notifyPersonalAppDeleted(target.appId);
      desktop.pushNotification('个人应用', `已删除「${name}」。`);
    } catch (cause: unknown) {
      if (currentRequest()) {
        if (cause instanceof ApiError && cause.status === 404) {
          setName('');
          setError('此应用已不存在或无权访问。');
        } else if (cause instanceof ApiError && cause.code === 'PERSONAL_APP_BUILD_ACTIVE') {
          setError('应用正在制作中，请在制作完成或取消后重试。');
        } else if (
          cause instanceof ApiError &&
          cause.code === 'PERSONAL_PROGRAM_CLEANUP_UNAVAILABLE'
        ) {
          setError('应用程序暂时无法停止，应用仍然保留，请稍后重试。');
        } else {
          setError('删除未完成，请重试。');
        }
      }
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  return (
    <dialog
      ref={dialog}
      role="alertdialog"
      aria-labelledby="delete-app-title"
      aria-describedby="delete-app-impact"
      className="personal-app-delete"
      onCancel={(event) => {
        event.preventDefault();
        cancel();
      }}
    >
      <h2 id="delete-app-title">删除「{name || target.title}」？</h2>
      <div id="delete-app-impact">
        <p>
          将永久删除这个应用的所有版本（含草稿）及平台托管的应用记录，桌面和启动台入口也会移除。
        </p>
        {versionCount !== null && (
          <p>当前版本数：{versionCount >= 100 ? '100 或更多' : versionCount}</p>
        )}
        <p>巡星会话将保留。如有工作区项目源文件或 Linux 程序独立数据卷，也会保留。</p>
      </div>
      {!name && !error && <p role="status">正在核对应用…</p>}
      {error && <p role="alert">{error}</p>}
      <footer>
        <Button variant="ghost" autoFocus disabled={busy} onClick={cancel}>
          取消
        </Button>
        <Button
          className="personal-app-delete__confirm"
          disabled={!name || busy}
          onClick={() => void remove()}
        >
          {busy ? '正在删除…' : '确认删除'}
        </Button>
      </footer>
    </dialog>
  );
}
