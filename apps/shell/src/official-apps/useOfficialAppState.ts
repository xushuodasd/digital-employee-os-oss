import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { api, ApiError, type ApiOfficialAppUserState } from '../api/client';
import { useSessionStore } from '../session/sessionStore';
import { officialAppGrant } from '../shell/appRegistry';

type AppData = Record<string, unknown>;
type Status = 'unavailable' | 'loading' | 'ready' | 'saving' | 'conflict' | 'error';
type StateError = {
  phase: 'load' | 'save';
  kind: 'access' | 'request' | 'decode' | 'conflict';
  message: string;
};
type Identity = { token: string; orgId: string; userId: string };
type Session = ReturnType<typeof useSessionStore.getState>;
type RecordVersion<T> = { revision: number; data: T };

type Access<T> = Identity & {
  appId: string;
  scopeKey: number;
  controller: AbortController;
  record: RecordVersion<T> | null;
  needsReload: boolean;
  pendingWrites: number;
  lastWrite: Promise<boolean> | null;
  loadTask: Promise<T | null> | null;
};

type View<T> = {
  access: Access<T> | null;
  status: Status;
  revision: number | null;
  data: T | null;
  error: StateError | null;
};

function appIdentity(session: Session, appId: string): Identity | null {
  const { status, token, user, apps } = session;
  if (status !== 'signedIn' || !token || !user) return null;
  const installed = apps.find((app) => app.id === appId);
  if (!installed || !officialAppGrant(installed)) return null;
  return { token, orgId: user.orgId, userId: user.id };
}

function sameIdentity(left: Identity | null, right: Identity) {
  return left?.token === right.token && left.orgId === right.orgId && left.userId === right.userId;
}

class DecodeError extends Error {}

function decodeRecord<T extends AppData>(
  record: ApiOfficialAppUserState,
  decode: (data: AppData) => T,
): RecordVersion<T> {
  if (
    !record ||
    !Number.isSafeInteger(record.revision) ||
    record.revision < 0 ||
    !record.data ||
    typeof record.data !== 'object' ||
    Array.isArray(record.data)
  ) {
    throw new DecodeError('已保存的数据格式有误。请重新加载。');
  }
  try {
    return { revision: record.revision, data: decode(record.data) };
  } catch (error) {
    throw new DecodeError(error instanceof Error ? error.message : '无法读取已保存的数据。');
  }
}

function stateError(error: unknown, phase: StateError['phase']): StateError {
  if (error instanceof DecodeError) return { phase, kind: 'decode', message: error.message };
  if (error instanceof ApiError) {
    if (error.status === 409 && phase === 'save') {
      return { phase, kind: 'conflict', message: '其他窗口已保存新版本，请先重新加载。' };
    }
    if ([401, 402, 403, 404].includes(error.status)) {
      return {
        phase,
        kind: 'access',
        message: error.status === 401 ? '登录已过期，请重新登录。' : '当前账号无法访问应用数据。',
      };
    }
    if (error.status === 413) {
      return { phase, kind: 'request', message: '保存内容超过 256 KiB，请精简后重试。' };
    }
  }
  return {
    phase,
    kind: 'request',
    message: phase === 'load' ? '无法加载已保存的数据，请重试。' : '保存失败，请重试。',
  };
}

const unavailable = {
  access: null,
  status: 'unavailable',
  revision: null,
  data: null,
  error: null,
} as const;

export function useOfficialAppState<T extends AppData>(
  appId: string,
  decode: (data: AppData) => T,
) {
  const [view, setView] = useState<View<T>>(unavailable);
  const current = useRef<Access<T> | null>(null);
  const scopeSequence = useRef(0);
  const decodeRef = useRef(decode);
  useLayoutEffect(() => {
    decodeRef.current = decode;
  }, [decode]);

  function isCurrent(access: Access<T>) {
    return (
      current.current === access &&
      !access.controller.signal.aborted &&
      sameIdentity(appIdentity(useSessionStore.getState(), access.appId), access)
    );
  }

  function publish(access: Access<T>, status: Status, error: StateError | null = null) {
    if (!isCurrent(access)) return;
    setView({
      access,
      status,
      revision: access.record?.revision ?? null,
      data: access.record?.data ?? null,
      error,
    });
  }

  function fail(access: Access<T>, error: unknown, phase: StateError['phase']) {
    const issue = stateError(error, phase);
    if (issue.kind === 'access' || issue.kind === 'decode') access.record = null;
    if (phase === 'load' || issue.kind !== 'request') access.needsReload = true;
    publish(access, issue.kind === 'conflict' ? 'conflict' : 'error', issue);
  }

  function load(access: Access<T>): Promise<T | null> {
    if (!isCurrent(access)) return Promise.resolve(null);
    if (access.loadTask) return access.loadTask;
    access.loadTask = Promise.resolve(access.lastWrite)
      .then(async () => {
        if (!isCurrent(access)) return null;
        access.needsReload = true;
        publish(access, 'loading');
        try {
          const { token, orgId, appId, controller } = access;
          const record = await api.getOfficialAppState(token, orgId, appId, controller.signal);
          if (!isCurrent(access)) return null;
          access.record = decodeRecord(record, decodeRef.current);
          access.needsReload = false;
          publish(access, 'ready');
          return access.record.data;
        } catch (error) {
          fail(access, error, 'load');
          return null;
        }
      })
      .finally(() => {
        access.loadTask = null;
      });
    return access.loadTask;
  }

  function saveTo(access: Access<T>, data: T): Promise<boolean> {
    if (!isCurrent(access) || access.needsReload || !access.record || access.loadTask) {
      return Promise.resolve(false);
    }
    access.pendingWrites += 1;
    publish(access, 'saving');
    access.lastWrite = Promise.resolve(access.lastWrite).then(async () => {
      access.pendingWrites -= 1;
      if (!isCurrent(access) || access.needsReload || !access.record) return false;
      const { token, orgId, appId, controller, record } = access;
      publish(access, 'saving');
      try {
        const saved = await api.saveOfficialAppState(
          token,
          orgId,
          appId,
          { revision: record.revision, data },
          controller.signal,
        );
        if (!isCurrent(access)) return false;
        access.record = decodeRecord(saved, decodeRef.current);
        publish(access, access.pendingWrites ? 'saving' : 'ready');
        return true;
      } catch (error) {
        fail(access, error, 'save');
        return false;
      }
    });
    return access.lastWrite;
  }

  useEffect(() => {
    function sync(session: Session) {
      const identity = appIdentity(session, appId);
      const previous = current.current;
      if (previous && sameIdentity(identity, previous)) return;
      previous?.controller.abort();
      current.current = null;
      if (!identity) {
        setView(unavailable);
        return;
      }
      const access: Access<T> = {
        ...identity,
        appId,
        scopeKey: ++scopeSequence.current,
        controller: new AbortController(),
        record: null,
        needsReload: true,
        pendingWrites: 0,
        lastWrite: null,
        loadTask: null,
      };
      current.current = access;
      publish(access, 'loading');
      void load(access);
    }

    const unsubscribe = useSessionStore.subscribe(sync);
    sync(useSessionStore.getState());
    return () => {
      unsubscribe();
      current.current?.controller.abort();
      current.current = null;
    };
    // The app ID owns the subscription. Decoders can change without reopening a record.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [appId]);

  const visible = view.access?.appId === appId ? view : unavailable;
  const { access, status, data, revision, error } = visible;
  return {
    // Use as the editor key so drafts reset even if React batches a scope change and its read.
    scopeKey: access?.scopeKey ?? null,
    status,
    data,
    revision,
    error,
    save: (next: T) => (access ? saveTo(access, next) : Promise.resolve(false)),
    reload: () => (access ? load(access) : Promise.resolve(null)),
  };
}
