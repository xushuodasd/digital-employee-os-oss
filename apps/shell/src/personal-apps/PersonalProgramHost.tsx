import { Button } from '@deos/ui';
import { useEffect, useState } from 'react';
import { api, ApiError, type ApiWorkspaceWebSession } from '../api/client';
import { useSessionStore } from '../session/sessionStore';
import type { PersonalProgramWindow } from '../shell/types';

function isolatedEntry(session: ApiWorkspaceWebSession, orgId: string, userId: string) {
  const entry = new URL(session.entryUrl);
  if (
    session.orgId !== orgId ||
    session.userId !== userId ||
    !['https:', 'http:'].includes(entry.protocol) ||
    entry.origin !== session.origin ||
    entry.origin === window.location.origin ||
    entry.username ||
    entry.password ||
    entry.pathname !== '/__deos/enter' ||
    !entry.searchParams.get('ticket')
  ) {
    throw new Error('Invalid embedded program entry');
  }
  return entry.href;
}

export default function PersonalProgramHost({
  personalProgram,
}: {
  personalProgram?: PersonalProgramWindow;
}) {
  const token = useSessionStore((state) => (state.status === 'signedIn' ? state.token : null));
  const user = useSessionStore((state) => state.user);
  if (!token || !user || !personalProgram) return null;
  return (
    <ProgramSession
      key={JSON.stringify([
        user.orgId,
        user.id,
        token,
        personalProgram.versionId,
        personalProgram.preview,
      ])}
      orgId={user.orgId}
      userId={user.id}
      token={token}
      program={personalProgram}
    />
  );
}

function ProgramSession({
  orgId,
  userId,
  token,
  program,
}: {
  orgId: string;
  userId: string;
  token: string;
  program: PersonalProgramWindow;
}) {
  const { appId, versionId, preview } = program;
  const [revision, retry] = useState(0);
  const [entry, setEntry] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    void api
      .createPersonalProgramWebSession(token, orgId, appId, versionId, preview, {
        mode: 'window',
        signal: controller.signal,
      })
      .then((session) => {
        if (!controller.signal.aborted) setEntry(isolatedEntry(session, orgId, userId));
      })
      .catch((cause: unknown) => {
        if (controller.signal.aborted) return;
        if (cause instanceof ApiError && cause.code === 'PERSONAL_PROGRAM_RELEASE_CHANGED') {
          setError('应用版本已更新，请从桌面或启动台重新打开。');
        } else if (
          cause instanceof ApiError &&
          cause.code === 'PERSONAL_PROGRAM_WINDOW_UNAVAILABLE'
        ) {
          setError('部署未开放程序窗口，请联系管理员。');
        } else {
          setError('程序窗口暂时无法打开，请重试。');
        }
      });
    return () => controller.abort();
  }, [appId, orgId, preview, revision, token, userId, versionId]);

  if (error) {
    return (
      <div className="app-error">
        <p role="alert">{error}</p>
        <Button
          onClick={() => {
            setError('');
            retry((value) => value + 1);
          }}
        >
          重试
        </Button>
      </div>
    );
  }
  if (!entry)
    return (
      <p className="app-loading" role="status">
        正在打开程序…
      </p>
    );
  return (
    <iframe
      className="remote-app-frame"
      title={program.name}
      src={entry}
      sandbox="allow-forms allow-scripts allow-same-origin"
      referrerPolicy="origin"
    />
  );
}
