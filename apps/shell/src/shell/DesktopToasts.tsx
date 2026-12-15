import { useEffect } from 'react';
import { X } from 'lucide-react';
import { useDesktopStore } from './desktopStore';
import type { DesktopToast } from './types';
import './desktop-toasts.css';

const TOAST_DURATION_MS = 6000;

function ToastItem({ toast }: { toast: DesktopToast }) {
  const dismissToast = useDesktopStore((state) => state.dismissToast);

  useEffect(() => {
    const timer = window.setTimeout(() => dismissToast(toast.id), TOAST_DURATION_MS);
    return () => window.clearTimeout(timer);
  }, [dismissToast, toast.id]);

  return (
    <article className="desktop-toast" role="status">
      <div className="desktop-toast-copy">
        <strong>{toast.title}</strong>
        {toast.body ? <p>{toast.body}</p> : null}
      </div>
      <button
        type="button"
        className="desktop-toast-close"
        aria-label="关闭提醒"
        title="关闭提醒"
        onClick={() => dismissToast(toast.id)}
      >
        <X size={14} aria-hidden="true" />
      </button>
    </article>
  );
}

export function DesktopToasts() {
  const toasts = useDesktopStore((state) => state.toasts);

  if (!toasts.length) {
    return null;
  }

  return (
    <section className="desktop-toasts" aria-label="桌面通知">
      {toasts.map((toast) => (
        <ToastItem key={toast.id} toast={toast} />
      ))}
    </section>
  );
}
