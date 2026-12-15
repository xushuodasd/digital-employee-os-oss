import { useEffect, useState } from 'react';
import { ApiError } from '../api/client';
import { useSessionStore } from '../session/sessionStore';

export type BillingResource<T> =
  { status: 'loading' | 'forbidden' | 'error' } | { status: 'ready'; data: T };

export function useBillingResource<T>(load: (() => Promise<T>) | null, revision: number | string) {
  const [result, setResult] = useState<{
    load: () => Promise<T>;
    revision: number | string;
    value: BillingResource<T>;
  } | null>(null);

  useEffect(() => {
    if (!load) {
      return;
    }
    let current = true;
    void load().then(
      (data) => {
        if (current) setResult({ load, revision, value: { status: 'ready', data } });
      },
      (error: unknown) => {
        if (!current) return;
        if (error instanceof ApiError && error.status === 401) {
          useSessionStore.getState().signOut('登录已过期，请重新登录');
          return;
        }
        const status = error instanceof ApiError && error.status === 403 ? 'forbidden' : 'error';
        setResult({ load, revision, value: { status } });
      },
    );
    return () => {
      current = false;
    };
  }, [load, revision]);

  if (!load) {
    return { status: 'forbidden' } as const;
  }
  if (result?.load !== load || result.revision !== revision) {
    return { status: 'loading' } as const;
  }
  return result.value;
}
