import { useEffect, useId, useRef, useState, type FormEvent } from 'react';

const authorizationPath = '/v1/auth/desktop/authorize';

type AuthorizationGrant = {
  csrf: string;
  displayName: string;
  orgName: string;
  deviceName: string;
};

type AuthorizationState =
  | { status: 'loading' }
  | { status: 'expired' }
  | { status: 'invalid' }
  | { status: 'unavailable' }
  | { status: 'ready'; grant: AuthorizationGrant };

async function loadAuthorization(query: string, signal: AbortSignal): Promise<AuthorizationState> {
  const response = await fetch(`${authorizationPath}?${query}`, {
    headers: { Accept: 'application/json' },
    mode: 'same-origin',
    credentials: 'same-origin',
    redirect: 'error',
    signal,
  });
  if (response.status === 401) return { status: 'expired' };
  if (response.status === 400 || response.status === 403) return { status: 'invalid' };
  if (!response.ok) return { status: 'unavailable' };

  const grant = (await response.json()) as AuthorizationGrant | null;
  if (
    !grant?.csrf ||
    typeof grant.csrf !== 'string' ||
    typeof grant.displayName !== 'string' ||
    typeof grant.orgName !== 'string' ||
    typeof grant.deviceName !== 'string'
  ) {
    return { status: 'unavailable' };
  }
  return { status: 'ready', grant };
}

export function DesktopAuthorizationDialog({
  query,
  onDismiss,
  onSessionExpired,
}: {
  query: string;
  onDismiss: () => void;
  onSessionExpired: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const heading = useId();
  const description = useId();
  const submitted = useRef(false);
  const [submitting, setSubmitting] = useState(false);
  const [state, setState] = useState<AuthorizationState>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    element.showModal();
    cancel.current?.focus({ preventScroll: true });
    return () => element.close();
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void loadAuthorization(query, controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) setState(result);
      })
      .catch(() => {
        if (!controller.signal.aborted) setState({ status: 'unavailable' });
      });
    return () => controller.abort();
  }, [query, attempt]);

  function dismiss() {
    if (submitted.current) return;
    dialog.current?.close();
    onDismiss();
  }

  function confirm(event: FormEvent<HTMLFormElement>) {
    if (state.status !== 'ready' || submitted.current) {
      event.preventDefault();
      return;
    }
    submitted.current = true;
    setSubmitting(true);
    // Let the browser submit the form before the SPA reacts to the clean URL.
    window.history.replaceState(window.history.state, '', '/account');
  }

  return (
    <dialog
      ref={dialog}
      className="portal-desktop-consent"
      aria-labelledby={heading}
      aria-describedby={description}
      onCancel={(event) => {
        event.preventDefault();
        dismiss();
      }}
    >
      <header>
        <h2 id={heading}>是否授权七曜桌面版？</h2>
        <p id={description}>授权后，此设备可使用当前账号登录七曜桌面版。</p>
      </header>
      <form method="post" action={authorizationPath} onSubmit={confirm}>
        {state.status === 'loading' && <p role="status">正在加载授权信息…</p>}
        {state.status === 'expired' && (
          <p className="portal-console-error" role="alert">
            网页会话已过期，请重新登录后继续。
          </p>
        )}
        {state.status === 'invalid' && (
          <p className="portal-console-error" role="alert">
            授权请求无效，请从七曜桌面版重新打开登录。
          </p>
        )}
        {state.status === 'unavailable' && (
          <p className="portal-console-error" role="alert">
            暂时无法加载授权信息。
          </p>
        )}
        {state.status === 'ready' && (
          <>
            {Array.from(new URLSearchParams(query), ([name, value]) => (
              <input key={name} type="hidden" name={name} value={value} />
            ))}
            <input type="hidden" name="csrf" value={state.grant.csrf} />
            <input type="hidden" name="action" value="continue" />
            <dl>
              <dt>账号</dt>
              <dd>{state.grant.displayName}</dd>
              {state.grant.orgName && (
                <>
                  <dt>组织</dt>
                  <dd>{state.grant.orgName}</dd>
                </>
              )}
              <dt>设备</dt>
              <dd>{state.grant.deviceName}</dd>
            </dl>
          </>
        )}
        <footer className="portal-desktop-consent-actions">
          <button
            ref={cancel}
            type="button"
            className="portal-console-button"
            onClick={dismiss}
            disabled={submitting}
          >
            取消
          </button>
          {(state.status === 'ready' || state.status === 'loading') && (
            <button
              type="submit"
              className="portal-console-button is-primary"
              disabled={state.status === 'loading' || submitting}
            >
              {submitting ? '正在授权…' : '授权并返回七曜'}
            </button>
          )}
          {state.status === 'expired' && (
            <button
              type="button"
              className="portal-console-button is-primary"
              onClick={onSessionExpired}
            >
              重新登录
            </button>
          )}
          {state.status === 'unavailable' && (
            <button
              type="button"
              className="portal-console-button is-primary"
              onClick={() => {
                setState({ status: 'loading' });
                setAttempt((current) => current + 1);
              }}
            >
              重试
            </button>
          )}
        </footer>
      </form>
    </dialog>
  );
}
