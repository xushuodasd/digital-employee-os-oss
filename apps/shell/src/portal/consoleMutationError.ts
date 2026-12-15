import { ApiError } from '../api/client';
import { useSessionStore } from '../session/sessionStore';

export function mutationError(error: unknown, token: string, fallback: string) {
  if (error instanceof ApiError) {
    if (error.status === 401) {
      if (useSessionStore.getState().token === token) {
        useSessionStore.getState().signOut('登录已过期，请重新登录');
      }
      return '';
    }
    if (error.status === 403) return '当前账号没有执行此操作的权限。';
  }
  return fallback;
}
